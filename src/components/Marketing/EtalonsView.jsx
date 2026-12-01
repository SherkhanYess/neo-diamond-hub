import { useEffect, useMemo, useState } from 'react'
import { useSession } from '../../context/SessionContext'
import { useToast } from '../common/Toast'
import { useV2Data } from '../../lib/v2/useV2Data'
import { loadAdEntities } from '../../lib/v2/loaders'
import { BOTH } from '../../lib/v2/city'
import { listEtalons, promoteEtalon } from '../../lib/api/etalons'
import { creativesOf, suggest, lastTwoWeeks, permalinkKey, isProfileConverter, combine, isEtalonCreative, etalonKeys } from '../../lib/etalons'
import './Etalons.css'

// Маркетинг → «Эталоны» (владелец 02.12.2026): реестр эталонов креативов по связкам и подсказки
// кандидатов по алгоритму теста креативов. Считаем по Алматы — там у заявок есть объявление.
const WINDOWS = [14, 28, 60]
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const yesterday = () => addDays(new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10), -1)
const money = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(v).toLocaleString('ru-RU')} ₸`)
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`)
const dmy = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

export default function EtalonsView() {
  const { profile } = useSession()
  const toast = useToast()
  const [days, setDays] = useState(28)
  const win = useMemo(() => ({ from: addDays(yesterday(), -(days - 1)), to: yesterday() }), [days])
  const d = useV2Data({ period: win })
  const [entities, setEntities] = useState(null)
  const [etalons, setEtalons] = useState(null)
  const [promoting, setPromoting] = useState(null) // { candidate, reason }
  const [manual, setManual] = useState(false)
  const [history, setHistory] = useState({})

  const brandId = d.brandId
  useEffect(() => {
    if (!brandId) return
    loadAdEntities(brandId).then(setEntities)
    listEtalons(brandId).then(setEtalons)
  }, [brandId])

  const converters = d.dict.converters
  const tasks = useMemo(() => d.dict.tasks.filter((t) => !t.is_archived), [d.dict.tasks])
  const astana = d.city.cities?.find((c) => /астан/i.test(c.name))?.id

  const creatives = useMemo(() => {
    if (!entities || d.loading || !d.city.ads) return null
    return creativesOf({
      entities, stats: d.adStats, deals: d.deals, events: d.events, stages: d.stages, tasks,
      cityOf: (id) => d.city.ads.byEntity.get(id) ?? null,
      excluded: (c) => c === BOTH || (astana && c === astana),
    })
  }, [entities, d.loading, d.adStats, d.deals, d.events, d.stages, d.city, tasks, astana])

  const active = useMemo(() => (etalons ?? []).filter((e) => e.status === 'active'), [etalons])
  const result = useMemo(() => {
    if (!creatives) return null
    const weekly = (et) => {
      const c = combine([...creatives.values()].filter((x) => isEtalonCreative(et, x)))
      return c ? lastTwoWeeks(c, { stats: d.adStats, deals: d.deals, window: win }) : null
    }
    return suggest({ creatives, converters, etalons: active, window: win, weekly })
  }, [creatives, converters, active, win, d.adStats, d.deals])

  if (d.isAll) return <p className="et__muted">Эталоны ведутся по бренду — выберите бренд в шапке.</p>
  if (d.error) return <p className="et__err">Не удалось загрузить: {d.error}</p>

  const convName = (id) => converters.find((c) => c.id === id)?.name ?? '—'
  const taskName = (id) => tasks.find((t) => t.id === id)?.name ?? d.dict.tasks.find((t) => t.id === id)?.name ?? null
  const short = (name) => (name ? name.replace(/^Сделать |^Покупка /, '').replace(/,.*$/, '') : 'без задачи')
  const linkName = (convId, taskId) => {
    const c = converters.find((x) => x.id === convId)
    return isProfileConverter(c) ? convName(convId) : `${convName(convId)} · ${short(taskName(taskId))}`
  }
  // Превью эталона — первая публикация идеи, у которой есть картинка.
  const entityOf = (et) => {
    const keys = etalonKeys(et)
    const ads = (entities ?? []).filter((e) => e.level === 'ad' && keys.has(permalinkKey(e.permalink)))
    return ads.find((e) => e.thumbnail_url) ?? ads[0] ?? null
  }

  // Связки на экране: WhatsApp × задачи и профиль — даже без эталона; плюс все, где эталон есть.
  // Связки Instagram: «Реклама → WhatsApp» и «Профиль» источника Instagram (не TikTok и не «Без источника»).
  const ig = d.dict.sources.find((x) => x.name.trim().toLowerCase() === 'instagram' && !x.is_archived && (!x.brand_id || x.brand_id === brandId))?.id
  const igConv = converters.filter((c) => !c.is_archived && (!c.brand_id || c.brand_id === brandId) && (!ig || c.demand_source_id === ig))
  const wa = igConv.find((c) => /whatsapp/i.test(c.name))
  const prof = igConv.find((c) => isProfileConverter(c))
  const slots = []
  const push = (convId, taskId) => {
    if (convId && !slots.some((s) => s.convId === convId && s.taskId === taskId)) slots.push({ convId, taskId })
  }
  for (const t of tasks.filter((t) => !/обручал/i.test(t.name))) push(wa?.id, t.id)
  push(prof?.id, null)
  for (const e of active) push(e.converter_id, e.client_task_id ?? null)

  const doPromote = async () => {
    const { candidate: x, reason } = promoting
    const c = x.creative
    const profileKind = isProfileConverter(converters.find((v) => v.id === c.converter_id))
    try {
      await promoteEtalon(
        {
          brand_id: brandId,
          converter_id: c.converter_id,
          client_task_id: profileKind ? null : c.task_id,
          permalink: c.permalink,
          ad_external_ids: c.ads,
          title: c.name,
          cpl: profileKind ? c.cpv : c.cpl,
          cpl_kind: profileKind ? 'profile_visit' : 'lead',
          cpq: profileKind ? null : c.cpq,
          period_from: win.from,
          period_to: win.to,
          stats: { spend: c.spend, leads: c.leads, quals: c.quals, held: c.held, sales: c.sales, revenue: c.revenue, profile_visits: c.profile_visits },
          reason,
        },
        profile?.id
      )
      setPromoting(null)
      setEtalons(await listEtalons(brandId))
      toast.show({ message: 'Эталон обновлён. Прежний помечен «заменён».' })
    } catch (e) {
      toast.show({ message: `Не удалось: ${e.message}` })
    }
  }

  return (
    <div className="et">
      <div className="et__head">
        <p className="et__muted">
          Связка = направление × задача клиента. Креатив = одна публикация Instagram. Считаем по Алматы — там у заявок есть объявление. Правила — алгоритм теста креативов: кандидат тратит не меньше 4 × К эталона, даёт 3+ квала, квал дешевле эталона за те же дни и «заявка → квал» не ниже.
        </p>
        <div className="rep__tabs">
          {WINDOWS.map((w) => (
            <button key={w} className={days === w ? 'is-active' : ''} onClick={() => setDays(w)}>
              {w} дней
            </button>
          ))}
        </div>
      </div>

      <h3 className="et__title">Реестр эталонов</h3>
      {!etalons || !entities ? (
        <p className="et__muted">Загрузка…</p>
      ) : (
        <div className="et__grid">
          {slots.map(({ convId, taskId }) => {
            const et = active.find((e) => e.converter_id === convId && (e.client_task_id ?? null) === (taskId ?? null))
            const old = (etalons ?? []).filter((e) => e.status === 'replaced' && e.converter_id === convId && (e.client_task_id ?? null) === (taskId ?? null))
            const ent = et ? entityOf(et) : null
            const now = et ? result?.etalonNow.get(et.id) : null
            const key = `${convId}|${taskId ?? ''}`
            return (
              <article className="et__card" key={key}>
                <header>
                  <span className="et__link">{linkName(convId, taskId)}</span>
                  {et && <span className="et__since">эталон с {dmy(et.since)}</span>}
                </header>
                {et ? (
                  <>
                    <div className="et__body">
                      {ent?.thumbnail_url ? <img src={ent.thumbnail_url} alt="" loading="lazy" /> : <div className="et__noimg" />}
                      <div>
                        {et.permalink ? (
                          <a className="et__name" href={et.permalink} target="_blank" rel="noreferrer">
                            {et.title}
                          </a>
                        ) : (
                          <span className="et__name">{et.title}</span>
                        )}
                        <div className="et__nums">
                          <span>
                            {et.cpl_kind === 'profile_visit' ? 'Переход' : 'З'} <b>{money(et.cpl)}</b>
                          </span>
                          {et.cpl_kind === 'lead' && (
                            <span>
                              К <b>{money(et.cpq)}</b>
                            </span>
                          )}
                        </div>
                        {(et.permalinks ?? []).length > 1 && <p className="et__muted">идея · {et.permalinks.length} публикаций</p>}
                        {et.period_from && (
                          <p className="et__muted">
                            посчитано за {dmy(et.period_from)} – {dmy(et.period_to)}
                          </p>
                        )}
                      </div>
                    </div>
                    {et.reason && <p className="et__reason">{et.reason}</p>}
                    {now && (
                      <p className="et__muted">
                        За {days} дней: {money(now.spend)} расхода
                        {et.cpl_kind === 'lead' ? ` · заявка ${money(now.cpl)} · квалов ${now.quals}${now.quals ? ` · квал ${money(now.cpq)}` : ''}` : ` · переход ${money(now.cpv)}`}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="et__muted">Эталона нет — первый креатив, прошедший проверку квалами, станет эталоном.</p>
                )}
                {old.length > 0 && (
                  <button className="et__hist" onClick={() => setHistory((h) => ({ ...h, [key]: !h[key] }))}>
                    {history[key] ? 'Скрыть историю' : `История · ${old.length}`}
                  </button>
                )}
                {history[key] &&
                  old.map((o) => (
                    <p key={o.id} className="et__old">
                      {o.title} — {o.cpl_kind === 'lead' ? `З ${money(o.cpl)}, К ${money(o.cpq)}` : `переход ${money(o.cpl)}`}, с {dmy(o.since)}, заменён {dmy(o.replaced_at)}
                    </p>
                  ))}
              </article>
            )
          })}
        </div>
      )}
      <button className="btn btn--ghost et__manual" onClick={() => setManual(true)}>
        + Внести эталон вручную
      </button>

      <h3 className="et__title">Кандидаты в эталоны</h3>
      {!result ? (
        <p className="et__muted">Считаю…</p>
      ) : result.candidates.length === 0 ? (
        <p className="et__muted">За {days} дней ни один креатив не прошёл условия алгоритма.</p>
      ) : (
        <div className="et__list">
          {result.candidates.map((x) => (
            <CandidateRow key={x.creative.key} x={x} link={linkName(x.creative.converter_id, x.creative.task_id)} onPromote={() => setPromoting({ candidate: x, reason: x.reason })} />
          ))}
        </div>
      )}

      {result && result.warnings.length > 0 && (
        <>
          <h3 className="et__title">Предупреждения</h3>
          <div className="et__list">
            {result.warnings.map((w, i) => (
              <div className="et__warn" key={i}>
                {w.creative?.thumbnail_url && <img src={w.creative.thumbnail_url} alt="" loading="lazy" />}
                <div>
                  <b>{w.creative ? w.creative.name : w.etalon.title}</b>
                  {w.creative && <span className="et__muted"> · {linkName(w.creative.converter_id, w.creative.task_id)}</span>}
                  <p>{w.text}</p>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {promoting && (
        <div className="confirm__backdrop" onClick={() => setPromoting(null)}>
          <div className="confirm et__modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3 className="confirm__title">Сделать эталоном?</h3>
            <p className="et__muted">
              «{promoting.candidate.creative.name}» станет эталоном связки «{linkName(promoting.candidate.creative.converter_id, promoting.candidate.creative.task_id)}».
              {promoting.candidate.etalon ? ` Прежний эталон «${promoting.candidate.etalon.title}» будет помечен «заменён» и останется в истории.` : ''}
            </p>
            <div className="field">
              <label>За какие заслуги</label>
              <textarea className="input et__text" rows={5} value={promoting.reason} onChange={(e) => setPromoting((p) => ({ ...p, reason: e.target.value }))} />
            </div>
            <div className="confirm__actions">
              <button className="btn btn--ghost" onClick={() => setPromoting(null)}>
                Отмена
              </button>
              <button className="btn btn--primary" onClick={doPromote}>
                Сделать эталоном
              </button>
            </div>
          </div>
        </div>
      )}
      {manual && (
        <ManualEtalon
          brandId={brandId}
          converters={converters.filter((c) => !c.is_archived)}
          tasks={tasks}
          onClose={() => setManual(false)}
          onSaved={async () => setEtalons(await listEtalons(brandId))}
        />
      )}
    </div>
  )
}

function CandidateRow({ x, link, onPromote }) {
  const c = x.creative
  const lead = c.leads > 0 || c.quals > 0
  return (
    <div className={`et__cand ${x.primary ? '' : 'is-second'}`}>
      {c.thumbnail_url ? <img src={c.thumbnail_url} alt="" loading="lazy" /> : <div className="et__noimg" />}
      <div className="et__candbody">
        <div className="et__candhead">
          <div>
            {c.permalink ? (
              <a className="et__name" href={c.permalink} target="_blank" rel="noreferrer">
                {c.name}
              </a>
            ) : (
              <span className="et__name">{c.name}</span>
            )}
            <span className="et__muted"> · {link}</span>
          </div>
          <button className="btn btn--primary" onClick={onPromote}>
            Сделать эталоном
          </button>
        </div>
        <div className="et__nums">
          <span>
            Расход <b>{money(c.spend)}</b>
          </span>
          {lead ? (
            <>
              <span>
                Заявки <b>{c.leads}</b> · З <b>{money(c.cpl)}</b>
              </span>
              <span>
                Квалы <b>{c.quals}</b> · К <b>{money(c.cpq)}</b>
              </span>
              <span>
                Заявка → квал <b>{pct(c.cr)}</b>
              </span>
            </>
          ) : (
            <span>
              Переходы <b>{c.profile_visits.toLocaleString('ru-RU')}</b> · <b>{money(c.cpv)}</b>
            </span>
          )}
        </div>
        <p className="et__reason">{x.reason}</p>
      </div>
    </div>
  )
}

function ManualEtalon({ brandId, converters, tasks, onClose, onSaved }) {
  const { profile } = useSession()
  const toast = useToast()
  const [f, setF] = useState({ converter_id: '', client_task_id: '', permalink: '', title: '', cpl: '', cpq: '', since: '', reason: '' })
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }))
  const isProf = isProfileConverter(converters.find((c) => c.id === f.converter_id))
  const num = (v) => (v === '' ? null : Number(String(v).replace(/\s/g, '').replace(',', '.')))
  const save = async () => {
    if (!f.converter_id || !f.title.trim()) return toast.show({ message: 'Нужны направление и название.' })
    try {
      await promoteEtalon(
        {
          brand_id: brandId,
          converter_id: f.converter_id,
          client_task_id: isProf ? null : f.client_task_id || null,
          permalinks: f.permalink.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
          ad_external_ids: [],
          title: f.title.trim(),
          cpl: num(f.cpl),
          cpl_kind: isProf ? 'profile_visit' : 'lead',
          cpq: isProf ? null : num(f.cpq),
          since: f.since || null,
          reason: f.reason.trim(),
        },
        profile?.id
      )
      await onSaved()
      onClose()
    } catch (e) {
      toast.show({ message: `Не удалось: ${e.message}` })
    }
  }
  return (
    <div className="confirm__backdrop" onClick={onClose}>
      <div className="confirm et__modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3 className="confirm__title">Эталон вручную</h3>
        <p className="et__muted">Если в связке уже есть эталон, он будет помечен «заменён» и останется в истории.</p>
        <div className="et__form">
          <div className="field">
            <label>Направление</label>
            <select className="select" value={f.converter_id} onChange={(e) => set('converter_id', e.target.value)}>
              <option value="">—</option>
              {converters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          {!isProf && (
            <div className="field">
              <label>Задача клиента</label>
              <select className="select" value={f.client_task_id} onChange={(e) => set('client_task_id', e.target.value)}>
                <option value="">—</option>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label>Публикации идеи (по одной ссылке в строке)</label>
            <textarea className="input et__text" rows={2} value={f.permalink} placeholder="https://www.instagram.com/p/…" onChange={(e) => set('permalink', e.target.value)} />
          </div>
          <div className="field">
            <label>Название</label>
            <input className="input" value={f.title} onChange={(e) => set('title', e.target.value)} />
          </div>
          <div className="field">
            <label>{isProf ? 'Цена перехода, ₸' : 'З — цена заявки, ₸'}</label>
            <input className="input" inputMode="numeric" value={f.cpl} onChange={(e) => set('cpl', e.target.value)} />
          </div>
          {!isProf && (
            <div className="field">
              <label>К — цена квала, ₸</label>
              <input className="input" inputMode="numeric" value={f.cpq} onChange={(e) => set('cpq', e.target.value)} />
            </div>
          )}
          <div className="field">
            <label>Эталон с</label>
            <input className="input" type="date" value={f.since} onChange={(e) => set('since', e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>За какие заслуги</label>
          <textarea className="input et__text" rows={3} value={f.reason} onChange={(e) => set('reason', e.target.value)} />
        </div>
        <div className="confirm__actions">
          <button className="btn btn--ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn btn--primary" onClick={save}>
            Сохранить
          </button>
        </div>
      </div>
    </div>
  )
}
