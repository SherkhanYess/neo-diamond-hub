import { useState } from 'react'
import { money } from '../../lib/format'
import { PCT_OF_REVENUE, PCT_OF_MARGIN, SUM_INPUT, ITEM_FUNDS } from '../../lib/finance/etalon'

// Эталон — ведётся в хабе (мастер, владелец 23.11.2026), формулы — как в листе «фп планфакт мес».
// Поля ввода (жёлтые, как в листе): выручка, % прямых, резерва и рекламы, суммы дивидендов, развития,
// долгов, коммуналки и строки (города, люди, подписки); остальное считается. Правит владелец
// (finance_owner); в Google-таблицу уходит раз в час. План ФП месяца — по ЦЕЛИ % его начала.
const nf = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('ru-RU', { maximumFractionDigits: d }).replace(/\u00a0/g, ' ') : '')
const pc = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 })}%` : '—')
const parse = (s) => {
  const v = Number(String(s).replace(/\s/g, '').replace(',', '.').replace('%', ''))
  return Number.isFinite(v) ? v : 0
}
const GROUPS = [
  { title: 'Прямые переменные затраты — % от выручки', keys: PCT_OF_REVENUE },
  { title: 'Фонды владельца — от маржи', keys: ['dividends', 'charity', 'development', 'reserve'] },
  { title: 'Расходы управления', keys: ['ads'] },
  { title: 'Условно-постоянные расходы', keys: ['debts', 'rent', 'utilities', 'salaries', 'other'] },
]

function Num({ value, onSave, suffix, decimals = 0, width = 130, disabled, label }) {
  const [draft, setDraft] = useState(null)
  if (disabled) return <span>{nf(value, decimals)}{suffix ? ` ${suffix}` : ''}</span>
  const shown = draft ?? nf(Number(value) || 0, decimals)
  return (
    <span className="fm__in" style={{ width }}>
      <input
        inputMode="decimal"
        aria-label={label}
        value={shown}
        onFocus={(e) => {
          setDraft(String(Math.round((Number(value) || 0) * 10 ** decimals) / 10 ** decimals))
          requestAnimationFrame(() => e.target.select())
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const v = parse(draft)
          setDraft(null)
          if (Math.abs(v - Number(value)) > 1e-9) onSave(v)
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {suffix && <em>{suffix}</em>}
    </span>
  )
}

export default function EtalonView({ et, row, ownerOk, onChange, onSource }) {
  if (!et || !row) return <div className="v2__banner">Эталона нет.</div>
  const I = row.inputs
  const ro = !ownerOk
  const set = (patch) => onChange({ ...I, ...patch })
  const setPct = (k, v) => set({ pct: { ...I.pct, [k]: v / 100 } })
  const setSum = (k, v) => set({ sums: { ...I.sums, [k]: v } })
  const setItem = (ik, v) => set({ items: { ...I.items, [ik]: { ...I.items[ik], sum: v } } })
  const itemsOf = (k) => Object.keys(I.items ?? {}).filter((ik) => ik.startsWith(`${k}.`))
  const off = Math.abs(et.remainder) >= 1
  const fundRow = (k) => {
    const f = et.funds[k]
    if (!f) return null
    const pctCell = [...PCT_OF_REVENUE, ...PCT_OF_MARGIN].includes(k) ? (
      <Num value={f.pct * 100} decimals={2} suffix="%" width={110} disabled={ro} label={`${f.label}, %`} onSave={(v) => setPct(k, v)} />
    ) : k === 'charity' ? (
      `${pc(f.ofDividends)} от дивидендов`
    ) : (
      pc(f.pct)
    )
    const sumCell = SUM_INPUT.includes(k) ? <Num value={f.sum} disabled={ro} label={`${f.label}, сумма`} onSave={(v) => setSum(k, v)} /> : nf(f.sum)
    return [
      <tr key={k} className={`dds__row dds__row--fund ${ITEM_FUNDS.includes(k) ? '' : 'lv__input'}`}>
        <td className="dds__name">{f.label}</td>
        <td>{sumCell}</td>
        <td>{pctCell}</td>
        <td className="fp__src">
          {f.owner ? (
            '% × маржа'
          ) : ro ? (
            f.source === 'accrual' ? 'по начислению' : 'по оплате (ДДС)'
          ) : (
            <select value={f.source} onChange={(e) => onSource(k, e.target.value)} aria-label={`${f.label}: откуда факт`}>
              <option value="date">по оплате (ДДС)</option>
              <option value="accrual">по начислению</option>
            </select>
          )}
        </td>
      </tr>,
      ...itemsOf(k).map((ik) => (
        <tr key={ik} className="dds__row">
          <td className="dds__name" style={{ paddingLeft: 24 }}>{I.items[ik].label}</td>
          <td><Num value={I.items[ik].sum} disabled={ro} label={`${I.items[ik].label}, сумма`} onSave={(v) => setItem(ik, v)} /></td>
          <td>{pc(et.margin ? I.items[ik].sum / et.margin : null)}</td>
          <td />
        </tr>
      )),
    ]
  }
  return (
    <section className="fp__holes">
      <h3>Эталон — идеальная картина по расходам</h3>
      <p className="fin__legend">
        Ведётся здесь (хаб — главный), формулы — как в листе «фп планфакт мес»; в Google-таблицу уходит раз в час (ячейки ввода C/D и «откуда факт»).
        План ФП месяца — по процентам на его начало (ЦЕЛЬ, как в листе): правка действует со следующего месяца, план текущего не меняет.
        {row.updated_at ? ` Изменён ${new Date(row.updated_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.` : ''}
        {ro ? ' Править может владелец.' : ''}
      </p>
      <div className="fin__cards">
        <div className="fin__card">
          <span>Выручка</span>
          <b><Num value={et.revenue} disabled={ro} label="Выручка" width={160} onSave={(v) => set({ revenue: v })} /></b>
        </div>
        <div className="fin__card"><span>Маржа</span><b>{money(et.margin)}</b><small>{pc(et.revenue ? et.margin / et.revenue : null)} выручки</small></div>
        <div className="fin__card"><span>Прибыль</span><b>{money(et.profit)}</b><small>рентабельность {pc(et.profitability)}</small></div>
        <div className={`fin__card ${off ? 'fin__card--bad' : ''}`}>
          <span>Остаток</span>
          <b>{money(Math.abs(et.remainder) < 0.5 ? 0 : et.remainder)}</b>
          <small>{off ? 'должен быть 0 — распределено не всё' : 'всё распределено'}</small>
          {off && !ro && (
            <button className="lv__btn" onClick={() => setSum('dividends', Math.max(0, I.sums.dividends + et.remainder))}>Дивиденды = остаток</button>
          )}
        </div>
      </div>
      <div className="fin__scroll">
        <table className="dds fm">
          <thead>
            <tr>
              <th className="dds__name">Фонд</th>
              <th>Сумма</th>
              <th>%</th>
              <th className="fp__src">Откуда факт</th>
            </tr>
          </thead>
          <tbody>
            {GROUPS.map((g) => [
              <tr key={g.title} className="dds__row dds__row--l0">
                <td className="dds__name" colSpan={4}>{g.title}</td>
              </tr>,
              ...g.keys.flatMap(fundRow),
              g.keys === PCT_OF_REVENUE ? (
                <tr key="margin" className="dds__row dds__row--l0 fm__hl">
                  <td className="dds__name">МАРЖА</td>
                  <td>{nf(et.margin)}</td>
                  <td>{pc(et.revenue ? et.margin / et.revenue : null)}</td>
                  <td className="fp__src">выручка − прямые</td>
                </tr>
              ) : null,
            ])}
          </tbody>
        </table>
      </div>
      <p className="fin__legend">Ниже — расчёт эталона по средним Adesk: подсказка, на план ФП не влияет.</p>
    </section>
  )
}
