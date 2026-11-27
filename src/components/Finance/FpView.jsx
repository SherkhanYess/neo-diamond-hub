import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { money } from '../../lib/format'
import ProfitChart from './ProfitChart'

// ФП план/факт: график чистой прибыли (главное), подсказка по положению графика, «Где дыра»,
// таблица план · факт · отклонение по строкам эталона, фонды владельца.
const MON = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const MON_S = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const BLOCK = { variable: 'Прямые переменные затраты', management: 'Расходы управления', fixed: 'Условно-постоянные расходы' }
const n0 = (v) => (Math.round(v || 0) || 0).toLocaleString('ru-RU').replace(/,/g, ' ')
const sgn = (v) => (Math.round(v) > 0 ? `+${n0(v)}` : Math.round(v) < 0 ? `−${n0(-v)}` : '0')
const pc = (v) => (Number.isFinite(v) && Math.abs(v) >= 0.00005 ? `${(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(v) < 0.001 ? 2 : 1 })}%` : '')
const dm = (d) => `${Number(d.slice(8, 10))} ${MON_S[Number(d.slice(5, 7)) - 1]}`

// Отклонение суммой уже со знаком «по смыслу»: плюс — лучше плана (зелёный), минус — хуже (красный), как в листе.
const devTone = (dev) => (dev > 0.5 ? 'fp__dev--good' : dev < -0.5 ? 'fp__dev--bad' : '')
// Отклонение % = ЦЕЛЬ % − % факта (как в листе): у расходов плюс — хорошо, у выручки, маржи, прибыли и
// фондов владельца (goodPct) доля выше цели — хорошо, т. е. минус — зелёный.
const pctTone = (v, goodPct) => {
  if (!Number.isFinite(v) || Math.abs(v) < 0.00005) return ''
  return (goodPct ? v < 0 : v > 0) ? 'fp__dev--good' : 'fp__dev--bad'
}

function sourceLabel(r, partial) {
  if (r.owner) return r.key === 'charity' && r.pct == null ? 'доля от фонда дивидендов (эталон)' : '% эталона × маржа факта'
  if (r.key === 'purchases') return 'оплаты поставщикам (ДДС)'
  const base = r.source === 'accrual' ? 'начислено за период' : r.source === 'mixed' ? 'подписки — начислено, остальное — оплачено' : 'оплачено (ДДС)'
  if (partial && r.source === 'accrual' && !r.fact) return `${base} — за идущий месяц ещё не начислено`
  return r.prorated ? `${base}; в неделе — доля дней` : base
}

export default function FpView({ series, sheet, ownerOk, owner, hints, refs, actRevenue, orders, cash }) {
  const navigate = useNavigate()
  const [mode, setMode] = useState('month')
  const points = mode === 'month' ? series.months : mode === 'mtd' ? series.mtd : series.weeks
  const [picked, setPicked] = useState({ month: null, mtd: null, week: null })
  const sel = points.find((p) => p.key === picked[mode]) ?? points[points.length - 1]
  const [drill, setDrill] = useState(null)
  const accounts = useMemo(() => new Map(refs.raw.accounts.map((a) => [Number(a.id), a.name])), [refs])
  const categories = useMemo(() => new Map(refs.raw.categories.map((c) => [Number(c.id), c.name])), [refs])
  if (!sheet) return <div className="v2__banner">Эталона нет — план ФП считать не по чему. Заполните вкладку «Эталон».</div>
  if (!sel) return <div className="v2__banner">Нет данных Adesk для ФП.</div>
  const fp = sel.fp
  const labelOf = (p, long) => {
    if (mode === 'month') return long ? `${MON[Number(p.key.slice(5, 7)) - 1]} ${p.key.slice(0, 4)}` : MON_S[Number(p.key.slice(5, 7)) - 1]
    if (mode === 'mtd') return long ? `с начала месяца: ${p.label}` : p.label.replace(/^1–/, 'по ').split(' ').slice(0, 2).join(' ')
    return long ? `неделя ${p.label}` : p.label.replace(/ [а-я]+/g, '').replace(' – ', '–') // «5–11», «28–4»
  }
  const hintList = hints[mode === 'week' ? 'week' : 'month'] ?? []
  const periodLabel = `${dm(fp.from)} — ${dm(fp.to)}${sel.partial ? ' (нарастающим итогом)' : ''}`
  const own = mode === 'month' ? owner.find((o) => o.month === sel.key) : null
  const act = mode === 'month' ? actRevenue?.(sel.key) : null

  const visible = fp.rows.filter((r) => ownerOk || !r.owner)
  const costs = visible.filter((r) => !r.owner)
  const ownerRows = visible.filter((r) => r.owner)
  const open = (title, ops) => setDrill({ title, ops })
  const Row = ({ r }) => {
    const bad = !r.owner && r.dev < -0.5
    return (
      <tr className={`dds__row dds__row--fund ${bad ? 'fp__bad' : ''}`}>
        <td className="dds__name">{r.name}</td>
        <td>{n0(r.plan)}</td>
        <td>{pc(r.goalPct)}</td>
        <td className={r.ops.length ? 'is-click' : ''} onClick={() => r.ops.length && open(r.name, r.ops)}>{n0(r.fact)}</td>
        <td>{pc(r.factPct)}</td>
        <td className={devTone(r.dev)}>{sgn(r.dev)}</td>
        <td className={pctTone(r.devPct, r.goodPct)}>{pc(r.devPct)}</td>
        <td className="fp__src">{sourceLabel(r, sel.partial)}</td>
      </tr>
    )
  }
  const Total = ({ label, line, extra, ops }) => (
    <tr className="dds__row dds__row--l0 fm__hl">
      <td className="dds__name">{label}</td>
      <td>{n0(line.plan)}</td>
      <td>{pc(line.goalPct)}</td>
      <td className={ops?.length ? 'is-click' : ''} onClick={() => ops?.length && open(label, ops)}>{n0(line.fact)}</td>
      <td>{pc(line.factPct)}</td>
      <td className={devTone(line.dev)}>{sgn(line.dev)}</td>
      <td className={pctTone(line.devPct, line.goodPct)}>{pc(line.devPct)}</td>
      <td className="fp__src">{extra}</td>
    </tr>
  )

  return (
    <>

      <section className="fp__chart">
        <div className="fp__chart-head">
          <h3>Чистая прибыль</h3>
          <div className="fp__seg" role="tablist">
            <button className={mode === 'month' ? 'is-active' : ''} onClick={() => setMode('month')}>По месяцам</button>
            <button className={mode === 'mtd' ? 'is-active' : ''} onClick={() => setMode('mtd')} title="Нарастающим итогом с 1-го числа на конец каждой недели">С начала месяца</button>
            <button className={mode === 'week' ? 'is-active' : ''} onClick={() => setMode('week')} title="Справочно: внутри недели закупки скачут">Отдельная неделя</button>
          </div>
        </div>
        <ProfitChart points={points} selected={sel.key} onSelect={(k) => setPicked((s) => ({ ...s, [mode]: k }))} labelOf={labelOf} />
        {mode === 'week' && <p className="fin__legend">Отдельная неделя — справочно: внутри недели оплаты производства скачут, сравнивать неделю с неделей по фонду производства некорректно.</p>}
        {hintList.length > 0 && (
          <ul className="fp__hints">
            {hintList.map((h) => (
              <li key={h.key} className={`fp__hint fp__hint--${h.tone}`}>
                <b>{h.state}.</b> {h.todo}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="fp__period">
        <select value={sel.key} onChange={(e) => setPicked((s) => ({ ...s, [mode]: e.target.value }))} aria-label="Период">
          {[...points].reverse().map((p) => (
            <option key={p.key} value={p.key}>
              {labelOf(p, true)}
              {p.partial ? ' — идёт' : ''}
            </option>
          ))}
        </select>
        <span>{periodLabel}</span>
      </div>

      {sel.partial && fp.rows.some((r) => r.source === 'accrual' && !r.fact && r.plan > 0.5) && (
        <p className="fin__legend">
          Период ещё идёт: налоги, ЗП и оклады начисляются в конце месяца, поэтому прибыль сейчас предварительная — выше, чем будет.
        </p>
      )}
      <div className="fin__cards">
        <Card label="Выручка (живые деньги − эквайринг)" value={fp.revenue.fact} hint={`план = факт · эквайринг ${money(fp.revenue.acquiring)}${act != null ? ` · по актам ${money(act)}` : ''}`} tone={fp.revenue.dev < 0 ? 'bad' : 'good'} />
        <Card label="Маржа" value={fp.margin.fact} hint={`план ${money(fp.margin.plan)}`} tone={fp.margin.dev < 0 ? 'bad' : 'good'} />
        <Card label="Чистая прибыль" value={fp.netProfit.fact} hint={`план ${money(fp.netProfit.plan)} · ${pc(fp.profitability.fact)} (план ${pc(fp.profitability.plan)})`} tone={fp.netProfit.dev < 0 ? 'bad' : 'good'} />
        {ownerOk && <Card label="Остаток" value={fp.remainder.fact} hint="прибыль − фонды владельца" />}
      </div>

      <section className="fp__holes">
        <h3>Где дыра</h3>
        {fp.holes.length ? (
          <ol>
            {fp.holes.map((h) => (
              <li key={h.key}>
                <button onClick={() => open(h.name, h.ops)}>{h.name}</button>
                <span className="fm__neg">перерасход {money(-h.dev)}</span>
                <small>{BLOCK[h.block]} · план {money(h.plan)}, факт {money(h.fact)}</small>
              </li>
            ))}
          </ol>
        ) : (
          <p>Перерасходов нет — в расходах искать нечего, наращиваем выручку.</p>
        )}
      </section>

      {fp.unassigned.total > 0.5 && (
        <div className="fin__warn">
          Не распределено по фондам {money(fp.unassigned.total)} — в прибыль не входит.
          <button onClick={() => open('Не распределено', fp.unassigned.ops)}>операции</button>
          <button onClick={() => navigate('/settings#fin_rules')}>привязать статьи</button>
        </div>
      )}

      <div className="fin__scroll">
        <table className="dds fm fp">
          <thead>
            <tr>
              <th className="dds__name">Строка</th>
              <th>План</th>
              <th>ЦЕЛЬ %</th>
              <th>Факт</th>
              <th>% факта</th>
              <th>Отклонение</th>
              <th title="ЦЕЛЬ % − % факта">Отклонение %</th>
              <th className="fp__src">Откуда берём факт</th>
            </tr>
          </thead>
          <tbody>
            <Total label="ВЫРУЧКА" line={fp.revenue} ops={fp.revenue.ops} extra="поступления от клиентов за вычетом эквайринга (ДДС); план = факт — ФП контролирует расходы" />
            {['variable', 'management', 'fixed'].map((b) => {
              const rows = costs.filter((r) => r.block === b)
              if (!rows.length) return null
              return [
                <tr key={b} className="dds__row dds__row--l0">
                  <td className="dds__name">{BLOCK[b]}</td>
                  <td colSpan={7} />
                </tr>,
                ...rows.map((r) => <Row key={r.key} r={r} />),
                b === 'variable' ? <Total key="margin" label="МАРЖА" line={fp.margin} extra="выручка − прямые переменные" /> : null,
              ]
            })}
            <Total label="ЧИСТАЯ ПРИБЫЛЬ" line={fp.netProfit} extra={`рентабельность ${pc(fp.profitability.fact)} · план ${pc(fp.profitability.plan)}`} />
            {ownerRows.length > 0 && (
              <>
                <tr className="dds__row dds__row--l0">
                  <td className="dds__name">Фонды владельца</td>
                  <td colSpan={7} className="fp__src">в поиск дыр не входят</td>
                </tr>
                {ownerRows.map((r) => (
                  <Row key={r.key} r={r} />
                ))}
                <Total label="ОСТАТОК" line={fp.remainder} extra="прибыль − фонды владельца" />
              </>
            )}
          </tbody>
        </table>
      </div>
      <p className="fin__legend">
        План = проценты эталона (вкладка «Эталон», ЦЕЛЬ месяца — снимок на его начало): прямые — × выручка, остальное — × маржа плана; план выручки = факт.
        Фонды владельца — % × маржа и в плане, и в факте. Отклонение по смыслу: у расходов план − факт (минус — перерасход),
        у маржи, прибыли и фондов владельца — факт − план. Отклонение % = ЦЕЛЬ % − % факта (как в листе): у расходов плюс — хорошо,
        у маржи, прибыли и фондов владельца доля выше цели — хорошо (зелёный минус). Клик по факту — операции Adesk.
      </p>

      {orders && <OrdersPanel orders={orders} cash={cash} />}

      {ownerOk && own && <OwnerPanel own={own} fp={fp} act={act} orders={orders} cash={cash} />}
      {ownerOk && mode === 'month' && !own && <p className="fin__legend">Остатки фондов владельца ведутся с месяца, указанного в настройках ФП.</p>}

      {drill && (
        <div className="fin__drawer" role="dialog" onClick={() => setDrill(null)}>
          <div className="fin__sheet" onClick={(e) => e.stopPropagation()}>
            <div className="fin__sheet-head">
              <b>{drill.title}</b>
              <span>{periodLabel}</span>
              <button onClick={() => setDrill(null)} aria-label="Закрыть">×</button>
            </div>
            <table className="fin__ops">
              <tbody>
                {drill.ops.map((t, i) => (
                  <tr key={`${t.id}-${i}`}>
                    <td>
                      {dm(String(t.date))}
                      {t.by === 'accrual' && t.related_date && <small>за {dm(String(t.related_date))}</small>}
                    </td>
                    <td>
                      {categories.get(Number(t.category_id)) ?? 'без статьи'}
                      <small>
                        {[accounts.get(Number(t.account_id)), t.project_name, t.description, t.contractor, t.person && `→ ${t.person}`, t.is_planned && 'плановая, начисление подтверждено']
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </td>
                    <td className="fin__ops-sum">{money(t.part)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}

function OrdersPanel({ orders, cash }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="fp__holes">
      <h3>Обязательства по открытым заказам</h3>
      <p>
        Из денег на счетах зарезервировано под открытые заказы ≈ <b>{money(orders.total)}</b> — столько ещё уйдёт на производство под уже полученные предоплаты
        ({orders.count} заказов, фонд производства {pc(orders.pct)} выручки). На счетах сейчас {money(cash)}. В факт ФП не входит.
      </p>
      {orders.top.length > 0 && (
        <button className="lv__btn" onClick={() => setOpen(!open)}>{open ? 'Скрыть' : 'Топ-10 по недовложению'}</button>
      )}
      {open && (
        <div className="fin__scroll fp__orders">
          <table className="dds fm">
            <thead>
              <tr>
                <th className="dds__name">Заказ</th>
                <th>Сумма сделки</th>
                <th>Предоплата</th>
                <th>Оплачено на производство</th>
                <th>Ещё предстоит</th>
              </tr>
            </thead>
            <tbody>
              {orders.top.map((o) => (
                <tr key={o.id} className="dds__row">
                  <td className="dds__name">{o.name}</td>
                  <td>{n0(o.amount)}</td>
                  <td>{n0(o.prepaid)}</td>
                  <td>{n0(o.paid)}</td>
                  <td>{n0(o.need)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function OwnerPanel({ own, fp, act, orders, cash }) {
  const NAMES = { development: 'Фонд развития', reserve: 'Резервный фонд', charity: 'Фонд благотворительности' }
  // Подстраховка «по ОПиУ»: ОПиУ Adesk через API недоступна — сравниваем с выручкой по актам.
  const byActs = act != null ? fp.netProfit.fact - (fp.revenue.fact - act) : null
  return (
    <section className="fp__owner">
      <h3>Фонды владельца и дивиденды</h3>
      <div className="fin__scroll">
        <table className="dds fm">
          <thead>
            <tr>
              <th className="dds__name">Фонд</th>
              <th>Остаток на начало</th>
              <th>Отложено по плану</th>
              <th>Потрачено</th>
              <th>Остаток</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(own.funds).map(([k, f]) => (
              <tr key={k} className="dds__row">
                <td className="dds__name">{NAMES[k]}</td>
                <td>{n0(f.before)}</td>
                <td>{n0(f.plan)}</td>
                <td>{n0(f.fact)}</td>
                <td className={f.after < 0 ? 'fm__neg' : ''}>{n0(f.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="fin__cards">
        <div className="fin__card fm__need">
          <span>Рекомендуемые дивиденды месяца</span>
          <b>{money(Math.max(own.recommended, 0))}</b>
          <small>
            прибыль {money(fp.netProfit.fact)} − развитие {money(own.funds.development.plan)} − резерв {money(own.funds.reserve.plan)}
            {own.funds.development.over > 0 ? ` − перерасход развития ${money(own.funds.development.over)}` : ''} − благотворительность {money(own.charity)}
          </small>
        </div>
        <div className="fin__card">
          <span>Уже вывели за месяц</span>
          <b>{money(own.withdrawn)}</b>
          <small>{own.partial ? 'месяц ещё идёт' : ''}</small>
        </div>
      </div>
      {orders && own.recommended > cash - orders.total && (
        <div className="fin__warn">
          Не выводить всё: деньги клиентов ещё не отработаны. На счетах {money(cash)}, из них под открытые заказы ≈ {money(orders.total)} — свободно {money(cash - orders.total)}, а рекомендуемые дивиденды {money(own.recommended)}.
        </div>
      )}
      {orders && (
        <p className="fin__legend">Из остатка зарезервировано под открытые заказы ≈ {money(orders.total)}.</p>
      )}
      {byActs != null && own.recommended > byActs && (
        <div className="fin__warn">
          По выданным заказам (выручка по актам {money(act)}) прибыль меньше — около {money(byActs)}. Часть денег — предоплаты по ещё не закрытым заказам. Решение, сколько выводить, за владельцем.
        </div>
      )}
    </section>
  )
}

function Card({ label, value, hint, tone }) {
  return (
    <div className={`fin__card ${tone ? `fin__card--${tone}` : ''}`}>
      <span>{label}</span>
      <b>{money(value)}</b>
      {hint && <small>{hint}</small>}
    </div>
  )
}
