import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useSession } from '../../context/SessionContext'
import './Integrations.css'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
const INGEST_URL = `${SUPABASE_URL}/functions/v1/ingest-deal`

const EXAMPLE = `POST ${INGEST_URL}
x-ingest-key: <ключ доступа>
Content-Type: application/json

{
  "crm_id": "12345678",
  "brand": "neodiamond",            // или "taena"
  "branch": "Есентай Сити",
  "created_at": "2026-11-10T10:00:00+05:00",
  "stage": "Встреча назначена",      // текущий этап (или "stages": [{ "stage", "at" }])
  "utm_source": "instagram",
  "utm_medium": "ctwa",
  "utm_campaign": "PRED_meta_ctwa_1126",
  "utm_term": "120210000000001",     // id объявления
  "client_task": "Сделать подарок, показать своё отношение",
  "lead_manager": "Алмас",           // имя или email сотрудника
  "consultant": "Данеля",
  "account_manager": null,
  "is_repeat": false,
  "revenue": 850000,
  "sale_at": null,
  "first_response_minutes": 6
}`

// External data sources and how the hub receives their data.
const INTEGRATIONS = [
  {
    key: 'tiktok',
    name: 'TikTok Ads',
    status: 'ждёт ключей',
    desc: 'Расход, показы и клики по дням из TikTok Ads.',
    needs: ['Access token', 'Advertiser ID'],
  },
]

const fmtTime = (t) => (t ? new Date(t).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—')

function useIntegration(key) {
  const [row, setRow] = useState(null)
  useEffect(() => {
    supabase
      .from('integrations')
      .select('last_run_at, last_ok_at, last_error, last_stats, config')
      .eq('key', key)
      .maybeSingle()
      .then(({ data }) => setRow(data))
  }, [key])
  const failing = row?.last_error && (!row.last_ok_at || row.last_run_at > row.last_ok_at)
  return [row, failing]
}

function MetaCard() {
  const [row, failing] = useIntegration('meta')
  const accounts = Object.entries(row?.config?.accounts ?? {})
  const usd = (row?.last_stats?.results ?? []).reduce((a, r) => a + (r.usd ?? 0), 0)
  const vat = row?.config?.vat_pct
  return (
    <div className="integr__card integr__card--ready">
      <div className="integr__head">
        <h3>Meta Ads</h3>
        <span className={`integr__status ${failing ? '' : 'integr__status--ready'}`}>{failing ? 'ошибка' : 'подключено'}</span>
      </div>
      <p className="integr__desc">
        Кампании, группы и объявления всех кабинетов; расход, показы и клики по дням на уровне объявления. Обновление
        каждый час за последние {row?.config?.incremental_days ?? 3} дня (Meta уточняет цифры задним числом), только
        чтение.
      </p>
      <div className="integr__needs">
        <span className="eyebrow">Последняя синхронизация</span>
        <p className="integr__desc">
          {fmtTime(row?.last_ok_at)}
          {row?.last_stats ? ` · ${row.last_stats.from} — ${row.last_stats.to}, ${usd} $` : ''}
          {failing ? ` · ошибка: ${row.last_error}` : ''}
        </p>
        <span className="eyebrow">Кабинеты → бренд</span>
        <ul>
          {accounts.map(([id, a]) => (
            <li key={id}>
              {a.name} <span className="mono">{id}</span> → {a.brand === 'taena' ? 'taena' : 'Neo Diamond'}
            </li>
          ))}
        </ul>
        <span className="eyebrow">Как считается</span>
        <ul>
          <li>Расход в тенге: доллары × официальный курс Нацбанка РК на день расхода{vat ? ` + НДС ${vat}%` : ''}.</li>
          <li>
            Бренд — по кабинету. Источник — Instagram. Конвертер — по тому, куда ведёт группа: WhatsApp → «Реклама →
            WhatsApp», сайт → «Сайт-каталог», профиль или Директ → «Профиль».
          </li>
          <li>Привязку кампании можно поправить в «Рекламных кампаниях» — синхронизация её больше не перезапишет.</li>
          <li>Заявка из рекламы получает бренд по кабинету объявления (номер — из вебхука Polygram, до 11.12.2026 — из сообщения Kelesu, или из кода сайта).</li>
        </ul>
      </div>
    </div>
  )
}

// Дубли Wazzup (ТЗ 24.11.2026): вебхук amocrm-hook закрывает «Сделку #ID», если у того же
// контакта в пределах порога появилась «Заявка от (…)» с тегом WZ. Выключатель — на случай,
// когда Wazzup исправит баг № 2308985.
function WazzupDedup() {
  const { caps } = useSession()
  const canEdit = caps.includes('settings')
  const [cfg, setCfg] = useState(null)
  const [log, setLog] = useState([])
  const [err, setErr] = useState(null)
  useEffect(() => {
    supabase.from('wazzup_dedup').select('enabled, seconds, loss_reason_id, updated_at').eq('id', 1).maybeSingle().then(({ data }) => setCfg(data))
    supabase
      .from('wazzup_dedup_log')
      .select('closed_lead_id, kept_lead_id, contact_id, gap_seconds, closed_at, error')
      .order('closed_at', { ascending: false })
      .limit(8)
      .then(({ data }) => setLog(data ?? []))
  }, [])
  if (!cfg) return null
  const save = async (patch) => {
    setErr(null)
    const next = { ...cfg, ...patch }
    setCfg(next)
    const { error } = await supabase.from('wazzup_dedup').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1)
    if (error) {
      setErr(error.message)
      setCfg(cfg)
    }
  }
  const lead = (id) => (
    <a href={`https://neodiamondkz.amocrm.ru/leads/detail/${id}`} target="_blank" rel="noreferrer">
      #{id}
    </a>
  )
  return (
    <>
      <span className="eyebrow">Дубли Wazzup</span>
      <p className="integr__desc">
        Wazzup на одно обращение в WhatsApp создаёт две сделки: «Заявка от (Имя)» с тегом WZ и «Сделка #ID». Центр закрывает
        «Сделку #» с причиной «Дубль», если обе у одного контакта и созданы не дальше порога друг от друга. Ничего не
        склеивает и не удаляет; повторное обращение позже порога — не дубль. В отчётах пара считается одной сделкой, код
        и UTM «Сделки #» переходят к «Заявке».
      </p>
      <label className="integr__row">
        <input type="checkbox" checked={!!cfg.enabled} disabled={!canEdit} onChange={(e) => save({ enabled: e.target.checked })} />
        <span>{cfg.enabled ? 'Закрывать дубли — включено' : 'Закрывать дубли — выключено'}</span>
      </label>
      <label className="integr__row">
        <span>Порог, секунд</span>
        <input
          type="number"
          min={1}
          max={600}
          defaultValue={cfg.seconds}
          disabled={!canEdit}
          className="integr__num"
          onBlur={(e) => {
            const v = Math.round(Number(e.target.value))
            if (v >= 1 && v <= 600 && v !== cfg.seconds) save({ seconds: v })
          }}
        />
      </label>
      {err && <p className="integr__desc">Не сохранилось: {err}</p>}
      {log.length > 0 && (
        <ul>
          {log.map((r) => (
            <li key={r.closed_lead_id}>
              {fmtTime(r.closed_at)} · закрыта {lead(r.closed_lead_id)}, в работе {lead(r.kept_lead_id)} · {r.gap_seconds} с
              {r.error ? ` · ошибка: ${r.error}` : ''}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function AmoCard() {
  const [row, failing] = useIntegration('amocrm')
  return (
    <div className="integr__card integr__card--ready">
      <div className="integr__head">
        <h3>amoCRM</h3>
        <span className={`integr__status ${failing ? '' : 'integr__status--ready'}`}>{failing ? 'ошибка' : 'подключено'}</span>
      </div>
      <p className="integr__desc">
        Сделки воронок «Первичная продажа» и «Повторная продажа» с {row?.config?.since ? new Date(row.config.since).toLocaleDateString('ru-RU') : '—'},
        этапы с датами, суммы, ответственные. Обновление каждую минуту. В amoCRM центр пишет «Код обращения» и пустые UTM-поля / «Источник лида» —
        по первому сообщению клиента, и закрывает дубли Wazzup (ниже).
        Автосделки воронки «Производство» не считаются (это копии проданных сделок).
      </p>
      <div className="integr__needs">
        <span className="eyebrow">Последняя синхронизация</span>
        <p className="integr__desc">
          {fmtTime(row?.last_ok_at)}
          {row?.last_stats ? ` · сделок обновлено: ${row.last_stats.processed ?? 0}` : ''}
          {failing ? ` · ошибка: ${row.last_error}` : ''}
        </p>
        <span className="eyebrow">Как считается</span>
        <ul>
          <li>Источник спроса — по UTM, иначе по полю «Источник лида», иначе по «ID объявления Meta» (→ Instagram, реклама).</li>
          <li>Клиентская задача — по полю «Повод покупки»; филиал — по «Город заказа».</li>
          <li>Лид-менеджер — кто перевёл сделку в «примерка назначена»; консультант — кто провёл встречу или закрыл продажу.</li>
          <li>Повторная продажа — воронка «Повторная продажа» (засчитывается аккаунт-менеджеру).</li>
        </ul>
        <WazzupDedup />
      </div>
    </div>
  )
}

export default function Integrations() {
  return (
    <div className="integr">
      <AmoCard />
      <MetaCard />
      <div className="integr__card integr__card--ready">
        <div className="integr__head">
          <h3>Приём сделок</h3>
          <span className="integr__status integr__status--ready">готово</span>
        </div>
        <p className="integr__desc">
          Точка, в которую amoCRM (вебхуком) или любая автоматизация (Make, n8n, синк) отправляет сделки. Центр сам
          находит бренд, филиал, этап, задачу и сотрудников по названиям, а источник спроса, конвертер и объявление
          определяет по UTM — тем же правилом, что в «UTM-правилах». Повторная отправка той же сделки (тот же crm_id)
          обновляет её, а не дублирует. До 500 сделок за запрос.
        </p>
        <div className="integr__needs">
          <span className="eyebrow">Адрес</span>
          <code className="integr__code">{INGEST_URL}</code>
          <span className="eyebrow">Формат</span>
          <pre className="integr__pre">{EXAMPLE}</pre>
          <p className="integr__desc">
            Ключ доступа хранится у владельца (в файле доступов на компьютере) и передаётся тому, кто настраивает
            автоматизацию. В браузер и в код сайта он не попадает.
          </p>
        </div>
      </div>

      <div className="integr__grid">
        {INTEGRATIONS.map((it) => (
          <div className="integr__card" key={it.key}>
            <div className="integr__head">
              <h3>{it.name}</h3>
              <span className="integr__status">{it.status}</span>
            </div>
            <p className="integr__desc">{it.desc}</p>
            <div className="integr__needs">
              <span className="eyebrow">Что нужно</span>
              <ul>
                {it.needs.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
