// ФП план/факт (ТЗ 20.11.2026, методика «ФП план/факт»).
//
// План = фактическая выручка периода × доли Уровня необходимости, действовавшего в этом периоде
//        («пришло 58 млн — вот так они должны были разойтись»); все строки, включая постоянные, — долей.
// Факт = у каждой строки свой источник (дата оплаты / начисления; см. layer.js).
// Отклонение: у расходов план − факт (минус — перерасход), у выручки, маржи и прибыли факт − план
// (минус — меньше плана). Плюс везде — хорошо.
// Чистая прибыль = выручка − все расходы, кроме фондов владельца (дивиденды, благотворительность,
// развитие, резерв). Фонды владельца в поиск дыр не входят.
import { revenueOf, factsOf, monthsBetween, monthEnd, weeksOf, monthOf, daysIn } from './layer.js'
import { ratioOf } from './level.js'

const div = (a, b) => (b ? a / b : 0)
const spanShare = (from, to) => (Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000) + 1) / daysIn(monthOf(from))

/**
 * @param entries buildEntries(...)
 * @param level   computeLevel(...) версии этого периода
 * @param period  { from, to, prorate } — месяц или неделя (prorate: неделя внутри месяца)
 */
export function buildFp({ entries, level, period, revenueCats }) {
  const { from, to, prorate = false } = period
  const rev = revenueOf(entries, from, to, revenueCats)
  const facts = factsOf(entries, from, to, { prorate })
  const revenue = rev.sum
  const rows = level.rows.map((lr) => {
    const f = facts.funds.get(lr.key)
    const plan = revenue * ratioOf(level, lr.key)
    const fact = f?.total ?? 0
    const sources = new Set((f?.ops ?? []).map((o) => o.by))
    const source = lr.fund.fact_source === 'accrual' ? 'accrual' : sources.has('accrual') ? 'mixed' : 'date'
    return {
      key: lr.key,
      name: lr.name,
      block: lr.block,
      owner: lr.owner,
      fund: lr.fund,
      source,
      prorated: prorate && (source === 'accrual' || source === 'mixed'),
      plan,
      fact,
      dev: plan - fact,
      devPct: Math.abs(plan) >= 1 ? (plan - fact) / Math.abs(plan) : null,
      ops: f?.ops ?? [],
    }
  })
  const sum = (pred, k) => rows.filter(pred).reduce((a, r) => a + r[k], 0)
  const variable = (k) => sum((r) => r.block === 'variable', k)
  const costs = (k) => sum((r) => !r.owner, k)
  const owner = (k) => sum((r) => r.owner, k)
  const line = (plan, fact) => ({ plan, fact, dev: fact - plan, devPct: Math.abs(plan) >= 1 ? (fact - plan) / Math.abs(plan) : null })

  const marginPlan = revenue - variable('plan')
  const marginFact = revenue - variable('fact')
  const netPlan = revenue - costs('plan')
  const netFact = revenue - costs('fact')
  // Дыры: перерасходы по расходам (не фонды владельца), сверху вниз — прямые важнее постоянных.
  const holes = rows
    .filter((r) => !r.owner && r.dev < -0.5)
    .sort((a, b) => a.dev - b.dev)
    .slice(0, 3)
  return {
    from,
    to,
    prorate,
    // План выручки — средняя выручка версии; неделя и идущий месяц — долей прошедших дней.
    revenue: { ...line(level.revenue * spanShare(from, to), revenue), gross: rev.gross, acquiring: rev.acquiring, ops: rev.ops },
    rows,
    margin: line(marginPlan, marginFact),
    netProfit: line(netPlan, netFact),
    profitability: { plan: div(netPlan, revenue), fact: div(netFact, revenue) },
    remainder: line(netPlan - owner('plan'), netFact - owner('fact')),
    owner: line(owner('plan'), owner('fact')),
    holes,
    unassigned: facts.unassigned,
    refunds: facts.refunds,
  }
}

/**
 * Ряды для графика и подсказок: по месяцам, нарастающим итогом с 1-го числа на конец каждой недели
 * (главный недельный вид, ТЗ: план = выручка с начала месяца × доли уровня) и по отдельным неделям
 * (справочно: внутри недели закупки скачут).
 * @param levelFor (month) → computeLevel(...) версии месяца
 */
export function buildSeries({ entries, levelFor, firstMonth, today, revenueCats }) {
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
    const level = levelFor(m)
    if (!level) continue
    const to = m === cur ? String(today).slice(0, 10) : monthEnd(m)
    months.push(point(buildFp({ entries, level, period: { from: `${m}-01`, to }, revenueCats }), m, m, m === cur))
    for (const w of weeksOf(m)) {
      if (w.from > String(today).slice(0, 10)) break
      const wTo = w.to > String(today).slice(0, 10) ? String(today).slice(0, 10) : w.to
      weeks.push(point(buildFp({ entries, level, period: { from: w.from, to: wTo, prorate: true }, revenueCats }), w.key, w.label, wTo !== w.to))
      const mon = w.label.split(' ').pop()
      mtd.push(point(buildFp({ entries, level, period: { from: `${m}-01`, to: wTo, prorate: true }, revenueCats }), w.key, `1–${Number(wTo.slice(8, 10))} ${mon}`, wTo !== w.to))
    }
  }
  return { months, weeks, mtd }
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
      const plan = r?.plan ?? 0
      const fact = r?.fact ?? 0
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
      withdrawn: divRow?.fact ?? 0,
    })
  }
  return out
}

/**
 * Положение графика и что делать (ТЗ, таблица «Индикаторы»). Смотрим последний закрытый период
 * (неделю и месяц) к предыдущему.
 * @param s { months, weeks } buildSeries; level — действующая версия; avgRevenue — средняя выручка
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
  if (level && level.dividends < 0) out.push({ key: 'level_negative', tone: 'bad', state: 'В Уровне необходимости остаток меньше 0', todo: 'Сначала резать расходы, если нельзя — развитие и резерв, в последнюю очередь дивиденды' })
  if (debt) out.push({ key: 'debt', tone: 'warn', state: 'Появился долг, кредит или рассрочка', todo: 'Завести фонд долгов и пересчитать Уровень необходимости: долг уменьшает прибыль с первого дня' })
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
    out.push({ key: 'recalc', tone: 'warn', state: `Средняя выручка ${Math.round(avgRevenue).toLocaleString('ru-RU')} ₸ ушла от версии больше чем на ${Math.round(recalc * 100)}%`, todo: 'Пересчитать Уровень необходимости' })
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
export function openOrders({ entries, projects, level }) {
  const pct = level ? ratioOf(level, 'purchases') : 0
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
