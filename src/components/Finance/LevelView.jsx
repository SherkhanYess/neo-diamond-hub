import { useState } from 'react'
import { money } from '../../lib/format'

// Эталон — идеальная картина по расходам (владелец 20.11.2026): распределение среднего дохода по фондам,
// остаток 0. Версии (дата, кто, причина, утверждена), вводы — поля (жёлтые, как в таблице
// Махача), формулы — текст. Черновик правится; утверждённая версия не меняется — для изменений
// «Пересчитать» создаёт новую.
const MON = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const MON_G = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
const nf = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('ru-RU', { maximumFractionDigits: d }).replace(/,/g, ' ') : '')
const pc = (v) => (v == null || !Number.isFinite(v) ? '' : `${(v * 100).toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`)
const mLabel = (d) => `${MON[Number(String(d).slice(5, 7)) - 1]} ${String(d).slice(0, 4)}`
const span = (a, b) => `${MON[Number(String(a).slice(5, 7)) - 1]}–${MON[Number(String(b).slice(5, 7)) - 1]} ${String(b).slice(0, 4)}`
const dt = (v) => (v ? new Date(v).toLocaleDateString('ru-RU') : '')
const parse = (s) => {
  const v = Number(String(s).replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(v) ? v : 0
}

function Num({ value, onSave, suffix, decimals = 0, width = 120, disabled }) {
  const [draft, setDraft] = useState(null)
  if (disabled) return <span className="lv__ro">{nf(value, decimals)}{suffix ? ` ${suffix}` : ''}</span>
  const shown = draft ?? nf(Number(value) || 0, decimals)
  return (
    <span className="fm__in" style={{ width }}>
      <input
        inputMode="decimal"
        value={shown}
        onFocus={(e) => {
          setDraft(String(value ?? 0))
          requestAnimationFrame(() => e.target.select())
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const v = parse(draft)
          setDraft(null)
          if (v !== Number(value)) onSave(v)
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {suffix && <em>{suffix}</em>}
    </span>
  )
}

export default function LevelView({ versions, selectedId, onSelect, calc, ownerOk, people, onCreate, onSave, onApprove, onDelete, busy }) {
  const v = versions.find((x) => x.id === selectedId) ?? versions[0]
  const [open, setOpen] = useState(() => new Set(['salaries', 'rent']))
  const [recalc, setRecalc] = useState(null)
  if (!v) return <div className="v2__banner">Версий эталона ещё нет.</div>
  const { level: L, avg } = calc(v)
  const draft = v.status === 'draft'
  const inputs = v.inputs ?? {}
  const setFund = (key, patch) =>
    onSave(v.id, { inputs: { ...inputs, funds: { ...(inputs.funds ?? {}), [key]: { ...(inputs.funds?.[key] ?? { mode: 'amount', value: 0 }), ...patch } } } })
  const setItem = (key, val) => onSave(v.id, { inputs: { ...inputs, items: { ...(inputs.items ?? {}), [key]: val } } })
  const toggle = (k) => setOpen((s) => {
    const x = new Set(s)
    x.has(k) ? x.delete(k) : x.add(k)
    return x
  })
  const author = (id) => people.get(id) ?? ''
  const months = avg?.months ?? []

  const inputCell = (r) => {
    if (r.block === 'variable') return <span className="fm__muted">из Adesk</span>
    if (r.kind === 'formula') return <span className="fm__muted">{r.note}</span>
    if (r.byItems) return <span className="fm__muted">сумма строк</span>
    const input = r.input ?? { mode: 'amount', value: 0 }
    return (
      <span className="fm__mode">
        <Num disabled={!draft} value={input.value} decimals={input.mode === 'pct' ? 2 : 0} width={input.mode === 'pct' ? 80 : 120} onSave={(val) => setFund(r.key, { value: val })} />
        {draft ? (
          <select
            value={input.mode}
            onChange={(e) => {
              const mode = e.target.value
              const value = mode === 'pct' ? Math.round((r.sum / (L.margin || 1)) * 10000) / 100 : Math.round(r.sum)
              setFund(r.key, { mode, value })
            }}
          >
            <option value="amount">₸ в месяц</option>
            <option value="pct">% маржи</option>
          </select>
        ) : (
          <span className="fm__muted">{input.mode === 'pct' ? '% маржи' : '₸'}</span>
        )}
      </span>
    )
  }
  const rows = (b) => b.rows.filter((r) => ownerOk || !r.owner)

  return (
    <>
      <div className="lv__head">
        <select value={v.id} onChange={(e) => onSelect(e.target.value)} aria-label="Версия">
          {versions.map((x) => (
            <option key={x.id} value={x.id}>
              {dt(x.created_at)} · {x.status === 'approved' ? 'утверждена' : 'черновик'}
              {x.reason ? ` · ${x.reason}` : ''}
            </option>
          ))}
        </select>
        <span className={`lv__badge ${draft ? 'is-draft' : ''}`}>{draft ? 'черновик' : 'утверждена'}</span>
        <div className="lv__actions">
          {draft && (
            <>
              <button className="lv__btn lv__btn--main" disabled={busy || L.errors.length > 0} onClick={() => onApprove(v, avg)} title={L.errors.join(' ')}>
                Утвердить
              </button>
              <button className="lv__btn" disabled={busy} onClick={() => onDelete(v)}>Удалить черновик</button>
            </>
          )}
          <button className="lv__btn" disabled={busy} onClick={() => setRecalc({ reason: '', months: 3 })}>Пересчитать</button>
        </div>
      </div>

      {recalc && (
        <div className="lv__recalc">
          <label>
            Причина
            <input value={recalc.reason} placeholder="выручка выросла до 70 млн / наняли двух людей" onChange={(e) => setRecalc({ ...recalc, reason: e.target.value })} />
          </label>
          <label>
            Средние за
            <select value={recalc.months} onChange={(e) => setRecalc({ ...recalc, months: Number(e.target.value) })}>
              <option value={3}>3 месяца</option>
              <option value={6}>6 месяцев</option>
            </select>
          </label>
          <button className="lv__btn lv__btn--main" disabled={busy || !recalc.reason.trim()} onClick={() => onCreate(recalc).then(() => setRecalc(null))}>
            Создать черновик
          </button>
          <button className="lv__btn" onClick={() => setRecalc(null)}>Отмена</button>
          <small>Новая версия берёт свежие средние из Adesk и вводы текущей. Старые версии и прошлые ФП не меняются.</small>
        </div>
      )}

      <p className="lv__meta">
        Средние за {span(v.period_from, v.period_to)} ({months.length} мес.)
        {' · '}действует с {MON_G[Number(String(v.valid_from).slice(5, 7)) - 1]} {String(v.valid_from).slice(0, 4)}
        {draft && (
          <>
            {' '}
            <input
              type="month"
              className="lv__month"
              value={String(v.valid_from).slice(0, 7)}
              onChange={(e) => e.target.value && onSave(v.id, { valid_from: `${e.target.value}-01` })}
              aria-label="Действует с"
            />
          </>
        )}
        {' · '}создал {author(v.created_by) || '—'} {dt(v.created_at)}
        {v.approved_at && ` · утвердил ${author(v.approved_by) || '—'} ${dt(v.approved_at)}`}
        {!draft && ' · цифры Adesk зафиксированы на момент утверждения'}
      </p>

      {L.errors.length > 0 ? (
        <div className="v2__banner">{L.errors.map((e) => <div key={e}>{e}</div>)}</div>
      ) : (
        <p className="lv__ok">✓ Остаток 0 · ✓ проценты от маржи в сумме 100% {draft && '— версию можно утвердить'}</p>
      )}

      <div className="fin__cards">
        <div className="fin__card fm__need">
          <span>Средняя выручка в месяц</span>
          <b>{money(L.revenue)}</b>
          <small>{months.map((m) => `${MON[Number(m.slice(5, 7)) - 1].slice(0, 3)} ${nf(avg.revenueByMonth[m])}`).join(' · ')}</small>
        </div>
        <div className="fin__card">
          <span>Маржа</span>
          <b>{money(L.margin)}</b>
          <small>{pc(L.marginPct)} выручки</small>
        </div>
        {ownerOk && (
          <div className="fin__card">
            <span>Прибыль (дивиденды, благотворительность, развитие, резерв)</span>
            <b>{money(L.profit)}</b>
            <small>рентабельность {pc(L.profitability)}</small>
          </div>
        )}
      </div>

      <div className="fin__scroll">
        <table className="dds fm">
          <thead>
            <tr>
              <th className="dds__name">Фонд</th>
              <th>Ввод</th>
              <th>Сумма в месяц</th>
              <th>% выручки</th>
              <th>% маржи</th>
              <th title="Среднее факта в месяц за период версии">Факт в месяц (среднее)</th>
            </tr>
          </thead>
          <tbody>
            <tr className="dds__row dds__row--l0 fm__hl">
              <td className="dds__name">ВЫРУЧКА</td>
              <td><span className="fm__muted">из Adesk</span></td>
              <td>{nf(L.revenue)}</td>
              <td>100%</td>
              <td />
              <td>{nf(L.revenue)}</td>
            </tr>
            {L.blocks.map((b) => (
              <Block key={b.key} b={b} rows={rows(b)} L={L} ownerOk={ownerOk} open={open} toggle={toggle} inputCell={inputCell} draft={draft} setItem={setItem} inputs={inputs} onSave={(p) => onSave(v.id, p)} />
            ))}
            {ownerOk && (
              <tr className="dds__row dds__row--l0 fm__hl">
                <td className="dds__name">ПРИБЫЛЬ</td>
                <td />
                <td>{nf(L.profit)}</td>
                <td>{pc(L.profitability)}</td>
                <td>{pc(L.profit / (L.margin || 1))}</td>
                <td />
              </tr>
            )}
            <tr className="dds__row dds__row--l0">
              <td className="dds__name">ОСТАТОК</td>
              <td />
              <td>{nf(L.remainder)}</td>
              <td />
              <td>{pc(L.pctSum)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      <p className="fin__legend">
        <span className="lv__swatch" /> вводится вручную · белое — считается формулой или берётся из Adesk. Прямые переменные — % от выручки за период
        (налоги, ЗП — по начислению, производство и транспорт — по оплатам). Выручка — поступления от клиентов за вычетом эквайринга. Реклама, постоянные, развитие и резерв — вводом; дивиденды и благотворительность — всё, что осталось.
        {avg?.unassigned > 0.5 && ` Не распределено по фондам в среднем ${money(avg.unassigned)} в месяц — в проценты не вошло.`}
      </p>
    </>
  )
}

function Block({ b, rows, L, ownerOk, open, toggle, inputCell, draft, setItem, inputs, onSave }) {
  const hideTotal = !ownerOk && b.key === 'management'
  return (
    <>
      <tr className="dds__row dds__row--l0">
        <td className="dds__name">{b.label}</td>
        <td />
        <td>{hideTotal ? '' : nf(b.total)}</td>
        <td>{hideTotal ? '' : pc(b.pctRevenue)}</td>
        <td>{hideTotal ? '' : pc(b.pctMargin)}</td>
        <td />
      </tr>
      {rows.map((r) => (
        <FundRow key={r.key} r={r} open={open} toggle={toggle} inputCell={inputCell} draft={draft} setItem={setItem} inputs={inputs} onSave={onSave} />
      ))}
      {b.key === 'variable' && (
        <tr className="dds__row dds__row--l0 fm__hl">
          <td className="dds__name">МАРЖА</td>
          <td />
          <td>{nf(L.margin)}</td>
          <td>{pc(L.marginPct)}</td>
          <td>100%</td>
          <td />
        </tr>
      )}
    </>
  )
}

function FundRow({ r, open, toggle, inputCell, draft, setItem, inputs, onSave }) {
  return (
    <>
      <tr className={`dds__row dds__row--fund ${r.kind === 'input' || r.kind === 'items' ? 'lv__input' : ''}`}>
        <td className="dds__name">
          {r.byItems && r.items.length ? (
            <button className="dds__toggle" onClick={() => toggle(r.key)}>
              <span>{open.has(r.key) ? '▾' : '▸'}</span> {r.name}
            </button>
          ) : (
            r.name
          )}
        </td>
        <td>{inputCell(r)}</td>
        <td>{nf(r.sum)}</td>
        <td>{pc(r.pctRevenue)}</td>
        <td>{pc(r.pctMargin)}</td>
        <td>{r.hint ? nf(r.hint) : ''}</td>
      </tr>
      {r.key === 'charity' && (
        <tr className="dds__row dds__row--l2">
          <td className="dds__name">% благотворительности от остатка (закят)</td>
          <td>
            <Num disabled={!draft} value={inputs.charity_pct ?? 0} decimals={2} width={80} onSave={(val) => onSave({ inputs: { ...inputs, charity_pct: val } })} suffix="%" />
          </td>
          <td colSpan={4} />
        </tr>
      )}
      {r.byItems &&
        open.has(r.key) &&
        r.items.map((i) => (
          <tr key={i.key} className="dds__row dds__row--l2">
            <td className="dds__name">{i.name}</td>
            <td>
              <Num disabled={!draft} value={i.sum} onSave={(val) => setItem(i.key, val)} suffix="₸" />
            </td>
            <td>{nf(i.sum)}</td>
            <td />
            <td />
            <td>{i.hint ? nf(i.hint) : ''}</td>
          </tr>
        ))}
    </>
  )
}
