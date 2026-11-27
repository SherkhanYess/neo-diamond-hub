// ФП план/факт — по правилам Google-таблицы (лист «фп планфакт мес», владелец 23.11.2026):
//   • план выручки = факт выручки (ФП контролирует расходы, пока растёт доход);
//   • план расходов = процент эталона из таблицы × выручка (прямые) или × маржа плана (остальное);
//   • факт расходов — абсолютные суммы, у каждой строки свой источник (дата оплаты / начисления —
//     столбец B таблицы, переносится в fin_funds.fact_source); процент факта — следствие;
//   • фонды владельца (дивиденды, благотворительность, развитие, резерв) — процент × маржа и в плане,
//     и в факте (реальные выводы — отдельно, `actual`); благотворительность — доля от дивидендов.
// Отклонение суммой по смыслу: у расходов план − факт, у выручки, маржи, прибыли и фондов владельца —
// факт − план (плюс — лучше плана). Процент — как в листе (владелец 27.11, «просто =G4-I4»): ЦЕЛЬ % −
// % факта во всех строках; % факта — от выручки (прямые, маржа, прибыль) или маржи факта (остальное),
// у фондов владельца % факта = ЦЕЛЬ. goodPct: у выручки, маржи, прибыли и фондов владельца доля выше
// цели — хорошо (минус процента — зелёный), у расходов — наоборот.
// Чистая прибыль = выручка − все расходы, кроме фондов владельца.
import { revenueOf, factsOf, monthsBetween, monthEnd, weeksOf, monthOf } from './layer.js'

const div = (a, b) => (b ? a / b : 0)

/**
 * @param entries buildEntries(...)
 * @param et      эталон месяца из таблицы (etalonFor(parseSheetEtalon(...), month))
 * @param R       prepareRules(...) — фонды хаба (порядок, названия, блоки)
 * @param period  { from, to, prorate } — месяц или неделя (prorate: неделя внутри месяца)
 */
export function buildFp({ entries, et, R, period, revenueCats }) {
  const { from, to, prorate = false } = period
  const rev = revenueOf(entries, from, to, revenueCats)
  const facts = factsOf(entries, from, to, { prorate })
  const revenue = rev.sum
  const pctOf = (key) => et?.funds?.[key]?.pct ?? 0
  const sourceOf = (f, ops) => {
    const by = new Set(ops.map((o) => o.by))
    return f.fact_source === 'accrual' ? 'accrual' : by.has('accrual') ? 'mixed' : 'date'
  }
  const mk = (f, plan, fact, actual, ops, base) => ({
    key: f.key,
    name: f.name,
    block: f.block,
    owner: !!f.owner_fund,
    fund: f,
    source: f.owner_fund ? 'pct' : sourceOf(f, ops),
    prorated: prorate && f.fact_source === 'accrual',
    pct: f.key === 'charity' && et?.funds?.charity?.pct == null ? null : pctOf(f.key),
    base,
    plan,
    fact,
    actual,
    ops,
  })
  // 1) прямые: % × выручка
  const variable = R.funds.filter((f) => f.block === 'variable').map((f) => {
    const x = facts.funds.get(f.key)
    return mk(f, revenue * pctOf(f.key), x?.total ?? 0, x?.total ?? 0, x?.ops ?? [], 'revenue')
  })
  const marginPlan = revenue - variable.reduce((a, r) => a + r.plan, 0)
  const marginFact = revenue - variable.reduce((a, r) => a + r.fact, 0)
  // 2) остальное: % × маржа плана; владелец — и факт % × маржа факта
  const ofDiv = et?.funds?.charity?.ofDividends ?? 0
  const rest = R.funds.filter((f) => f.block !== 'variable').map((f) => {
    const x = facts.funds.get(f.key)
    const actual = x?.total ?? 0
    if (!f.owner_fund) return mk(f, marginPlan * pctOf(f.key), actual, actual, x?.ops ?? [], 'margin')
    if (f.key === 'charity' && et?.funds?.charity?.pct == null) {
      const d = pctOf('dividends')
      return mk(f, marginPlan * d * ofDiv, marginFact * d * ofDiv, actual, x?.ops ?? [], 'margin')
    }
    return mk(f, marginPlan * pctOf(f.key), marginFact * pctOf(f.key), actual, x?.ops ?? [], 'margin')
  })
  const pctOfBase = (v, base) => (Math.abs(base) >= 1 ? v / base : null)
  const rows = variable.concat(rest).map((r) => {
    const dev = r.owner ? r.fact - r.plan : r.plan - r.fact
    const goalPct = r.pct
    const factPct = r.owner ? goalPct : pctOfBase(r.fact, r.base === 'revenue' ? revenue : marginFact)
    const devPct = goalPct != null && factPct != null ? goalPct - factPct : null
    return { ...r, dev, goalPct, factPct, devPct, goodPct: r.owner }
  })
  const sum = (pred, k) => rows.filter(pred).reduce((a, r) => a + r[k], 0)
  const costs = (k) => sum((r) => !r.owner, k)
  // Остаток — как в таблице: благотворительность внутри дивидендов, в остаток не вычитается.
  const ownerNoCharity = (k) => sum((r) => r.owner && r.key !== 'charity', k)
  const netPlan = revenue - costs('plan')
  const netFact = revenue - costs('fact')
  // Итоговая строка: % от выручки (ЦЕЛЬ — по плану), отклонение % = ЦЕЛЬ − факт; рост доли — хорошо.
  const line = (plan, fact, withPct = true) => {
    const goalPct = withPct ? pctOfBase(plan, revenue) : null
    const factPct = withPct ? pctOfBase(fact, revenue) : null
    return { plan, fact, dev: fact - plan, goalPct, factPct, devPct: goalPct != null && factPct != null ? goalPct - factPct : null, goodPct: true }
  }
  // Дыры: перерасходы по расходам (не фонды владельца), сверху вниз — прямые важнее постоянных.
  const holes = rows
    .filter((r) => !r.owner && r.dev < -0.5)
    .sort((a, b) => a.dev - b.dev)
    .slice(0, 3)
  return {
    from,
    to,
    prorate,
    revenue: { ...line(revenue, revenue, false), gross: rev.gross, acquiring: rev.acquiring, ops: rev.ops },
    rows,
    margin: line(marginPlan, marginFact),
    netProfit: line(netPlan, netFact),
    profitability: { plan: div(netPlan, revenue), fact: div(netFact, revenue) },
    remainder: line(netPlan - ownerNoCharity('plan'), netFact - ownerNoCharity('fact'), false),
    owner: line(sum((r) => r.owner, 'plan'), sum((r) => r.owner, 'fact'), false),
    holes,
    unassigned: facts.unassigned,
    refunds: facts.refunds,
  }
}

/**
 * Ряды для графика и подсказок: по месяцам, нарастающим итогом с 1-го числа на конец каждой недели
 * (главный недельный вид, ТЗ: план = выручка с начала месяца × доли уровня) и по отдельным неделям
 * (справочно: внутри недели закупки скачут).
 * @param etalonFor (month) → эталон месяца из таблицы
 */
export function buildSeries({ entries, etalonFor, R, firstMonth, today, revenueCats }) {
  const cur = monthOf(today)
  const point = (fp, key, label, partial) => ({
    key,
    label,
    partial,
    from: fp.from,
    to: fp.to,
    revenue: fp.revenue.fact,
    netPlan: fp.netProfit.plan,
    netFact: fp.netProfit.fact,
    profitabilityPlan: fp.profitability.plan,
    profitabilityFact: fp.profitability.fact,
    overspends: fp.rows.filter((r) => !r.owner && r.dev < -0.5).length,
    fp,
  })
  const months = []
  const weeks = []
  const mtd = []
  for (const m of monthsBetween(`${firstMonth}-01`, `${cur}-01`)) {
    const et = etalonFor(m)
    if (!et) continue
    const to = m === cur ? String(today).slice(0, 10) : monthEnd(m)
    months.push(point(buildFp({ entries, et, R, period: { from: `${m}-01`, to }, revenueCats }), m, m, m === cur))
    for (const w of weeksOf(m)) {
      if (w.from > String(today).slice(0, 10)) break
      const wTo = w.to > String(today).slice(0, 10) ? String(today).slice(0, 10) : w.to
      const mon = w.label.split(' ').pop()
      mtd.push(point(buildFp({ entries, et, R, period: { from: `${m}-01`, to: wTo, prorate: true }, revenueCats }), w.key, `1–${Number(wTo.slice(8, 10))} ${mon}`, wTo !== w.to))
    }
  }
  // Недели — только полные пн–вс, через границу месяца (владелец 24.11.2026: «все недели ровно», как
  // в листе «фп план/факт неделя»). Неделя — в месяце своего четверга (там большая часть дней): по нему
  // эталон и подпись; начисляемое помесячно — долей дней в каждом из месяцев (factsOf, prorate).
  const t = String(today).slice(0, 10)
  for (const w of fullWeeks(`${firstMonth}-01`, t)) {
    const et = etalonFor(w.month)
    if (!et) continue
    const wTo = w.to > t ? t : w.to
    weeks.push(point(buildFp({ entries, et, R, period: { from: w.from, to: wTo, prorate: true }, revenueCats }), w.key, w.label, wTo !== w.to))
  }
  return { months, weeks, mtd }
}

const RU_MON_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
/** Полные недели пн–вс от недели с днём from до недели с днём to; month — месяц четверга. */
export function fullWeeks(from, to) {
  const day = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
  const dm = (d) => `${Number(d.slice(8, 10))} ${RU_MON_SHORT[Number(d.slice(5, 7)) - 1]}`
  const out = []
  for (let mon = day(from, -((new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7)); mon <= to; mon = day(mon, 7)) {
    const sun = day(mon, 6)
    const label = mon.slice(5, 7) === sun.slice(5, 7) ? `${Number(mon.slice(8, 10))}–${dm(sun)}` : `${dm(mon)} – ${dm(sun)}`
    out.push({ key: mon, month: day(mon, 3).slice(0, 7), from: mon, to: sun, label })
  }
  return out
}

/**
 * Фонды владельца: накопленный остаток развития, резерва и благотворительности и рекомендуемые
 * дивиденды месяца (ТЗ). Остаток: + отложено по плану − потрачено; не потратили — копится.
 * Рекомендуемые дивиденды = чистая прибыль факт − отложенное в развитие и резерв − перерасход
 * развития сверх накопленного остатка; из этого charityPct — благотворительность, остальное — дивиденды.
 * @param months buildSeries(...).months
 * @param charityPctFor (month) → % благотворительности версии
 */
export function ownerFunds(months, { start, opening = {}, charityPctFor = () => 2.5 }) {
  const keys = ['development', 'reserve', 'charity']
  const bal = Object.fromEntries(keys.map((k) => [k, Number(opening[k]) || 0]))
  const out = []
  for (const p of months) {
    if (p.key < start) continue
    const row = (k) => p.fp.rows.find((r) => r.key === k)
    const funds = {}
    for (const k of keys) {
      const r = row(k)
      const before = bal[k]
      // Отложено = % × маржа факта (так фонд и пополняется по методике); потрачено — реальные операции.
      const plan = r?.fact ?? 0
      const fact = r?.actual ?? 0
      const over = Math.max(0, fact - Math.max(before + plan, 0))
      bal[k] = before + plan - fact
      funds[k] = { before, plan, fact, after: bal[k], over }
    }
    const pool = p.fp.netProfit.fact - funds.development.plan - funds.reserve.plan - funds.development.over
    const charityPct = Number(charityPctFor(p.key)) || 0
    const charity = pool > 0 ? (pool * charityPct) / 100 : 0
    const divRow = row('dividends')
    out.push({
      month: p.key,
      partial: p.partial,
      funds,
      pool,
      charity,
      recommended: pool - charity,
      withdrawn: divRow?.actual ?? 0,
    })
  }
  return out
}

/**
 * Положение графика и что делать (ТЗ, таблица «Индикаторы»). Смотрим последний закрытый период
 * (неделю и месяц) к предыдущему.
 * @param s { months, weeks } buildSeries; level — { profitability, dividends, revenue } эталона; avgRevenue — средняя выручка
 *        за последние 3 закрытых месяца; debt — в периоде пришли кредит/заём или есть платежи по долгам
 */
export function indicators({ points, level, settings = {}, debt = false, avgRevenue = null }) {
  const strong = (Number(settings.strong_growth_pct) || 20) / 100
  const flat = (Number(settings.flat_pct) || 5) / 100
  const norm = settings.norm_profitability_pct != null ? Number(settings.norm_profitability_pct) / 100 : level?.profitability ?? null
  const recalc = (Number(settings.recalc_pct) || 15) / 100
  const closed = points.filter((p) => !p.partial)
  const cur = closed[closed.length - 1]
  const prev = closed[closed.length - 2]
  const out = []
  if (level && level.dividends < 0) out.push({ key: 'level_negative', tone: 'bad', state: 'В эталоне остаток меньше 0', todo: 'Сначала резать расходы, если нельзя — развитие и резерв, в последнюю очередь дивиденды' })
  if (debt) out.push({ key: 'debt', tone: 'warn', state: 'Появился долг, кредит или рассрочка', todo: 'Завести фонд долгов и пересчитать эталон: долг уменьшает прибыль с первого дня' })
  if (cur && prev) {
    const g = div(cur.netFact - prev.netFact, Math.abs(prev.netFact))
    const revUp = cur.revenue > prev.revenue
    if (revUp && cur.netFact < prev.netFact && cur.profitabilityFact < prev.profitabilityFact) {
      out.push({ key: 'diverge', tone: 'bad', state: 'Выручка растёт, а прибыль и рентабельность падают', todo: 'Расходы вышли из-под контроля: стоп новым обязательствам (люди, договоры), поиск дыры сверху вниз' })
    } else if (g > strong) {
      out.push({ key: 'growth', tone: 'good', state: 'Прибыль сильно растёт', todo: 'Экономить: не раздувать расходы и не брать обязательства на эмоциях, закрыть долги, отложить в резерв и развитие' })
    } else if (cur.netFact < prev.netFact && cur.netFact < cur.netPlan) {
      out.push({ key: 'fall', tone: 'bad', state: 'Прибыль падает', todo: 'Вкладывать в продвижение, а не резать рекламу; параллельно разобрать самое большое отклонение в ФП' })
    } else if (!cur.overspends && Math.abs(g) <= flat) {
      out.push({ key: 'flat', tone: 'info', state: 'Расходы в плане, прибыль не растёт', todo: 'Наращивать только доход: реклама, конверсия, средний чек' })
    }
    if (norm != null && cur.profitabilityFact < norm) {
      out.push({ key: 'norm', tone: 'warn', state: `Рентабельность ниже нормы (${(cur.profitabilityFact * 100).toFixed(1)}% при норме ${(norm * 100).toFixed(1)}%)`, todo: 'Разобрать, какие фонды съели прибыль' })
    }
  }
  if (level && avgRevenue != null && level.revenue && Math.abs(avgRevenue - level.revenue) / level.revenue > recalc) {
    out.push({ key: 'recalc', tone: 'warn', state: `Средняя выручка ${Math.round(avgRevenue).toLocaleString('ru-RU')} ₸ ушла от версии больше чем на ${Math.round(recalc * 100)}%`, todo: 'Пересчитать эталон' })
  }
  return { current: cur ?? null, previous: prev ?? null, hints: out }
}

/**
 * «Обязательства по открытым заказам» (ТЗ; информационно, в факт не входит): по открытым сделкам
 * с предоплатой, где изделие ещё не выдано (нет акта, сделка не закрыта), — сколько ещё уйдёт на
 * производство: сумма сделки × % фонда производства уровня − уже оплаченное на производство по сделке;
 * меньше нуля — 0.
 * @param projects adesk_projects (type, act_date, archived, finished, deal_amount)
 */
export function openOrders({ entries, projects, et }) {
  const pct = et?.funds?.purchases?.pct ?? 0
  const by = new Map()
  for (const e of entries) {
    const pid = Number(e.t.project_id)
    if (e.planned || !pid) continue
    const b = by.get(pid) ?? { prepaid: 0, paid: 0 }
    if (e.kind === 'income') b.prepaid += e.c.amount
    else if (e.kind === 'refund') b.prepaid -= e.c.amount
    else if (e.kind === 'expense') for (const p of e.parts) if (p.fundKey === 'purchases') b.paid += p.amount
    by.set(pid, b)
  }
  const list = projects
    .filter((p) => p.type === 'deal' && !p.archived && !p.finished && !p.act_date)
    .map((p) => {
      const b = by.get(Number(p.id)) ?? { prepaid: 0, paid: 0 }
      const amount = Number(p.deal_amount) || b.prepaid
      return { id: Number(p.id), name: p.name, amount, prepaid: b.prepaid, paid: b.paid, need: Math.max(0, amount * pct - b.paid) }
    })
    .filter((x) => x.prepaid > 0.5)
    .sort((a, b) => b.need - a.need)
  return { pct, total: list.reduce((a, x) => a + x.need, 0), count: list.length, list, top: list.slice(0, 10) }
}

/** Деньги на счетах Adesk сейчас, ₸ (валютные — по курсу счёта). */
export const cashNow = (accounts) =>
  accounts.filter((a) => a.status !== 'closed').reduce((s, a) => s + (Number(a.amount) || 0) * (a.currency === 'KZT' ? 1 : Number(a.rate) || 0), 0)
