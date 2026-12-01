// Планирование → «Рекламный бюджет» (владелец 01.12.2026). Строка — направление × город на месяц:
// бюджет, граница ROAS, условие по продажам, потолок, доли сегментов. Факт считает хаб:
// расход — кабинет Meta (город — по названию кампании), продажи — новые клиенты по дате продажи
// (город — филиал сделки или кампания объявления). ROAS = продажи ÷ расход.

export const EARLY_DAYS = 7 // первую неделю месяца ROAS ещё не судим

const ymd = (d) => d.toISOString().slice(0, 10)
export function daysInMonth(month) {
  const [y, m] = month.slice(0, 7).split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** Сколько дней месяца прошло к today (включительно): прошлый месяц — все, будущий — 0. */
export function elapsedDays(month, today) {
  const m = month.slice(0, 7)
  const t = String(today).slice(0, 10)
  if (t.slice(0, 7) > m) return daysInMonth(month)
  if (t.slice(0, 7) < m) return 0
  return Number(t.slice(8, 10))
}

const isNewClient = (d) => !d.is_repeat && d.is_unique !== false

/**
 * Факт строки. spendRows: [{ converter_id, ad_entity_id, spend }] за месяц; sales: сделки, проданные в месяце
 * ({ converter_id, revenue, client_task_id, is_repeat, is_unique, … }); cityOfEntity(adEntityId), cityOfDeal(deal) → city_id | null.
 */
export function lineFact(line, { spendRows = [], sales = [], cityOfEntity = () => null, cityOfDeal = () => null, month, today }) {
  const inCity = (c) => !line.city_id || c === line.city_id
  let spend = 0
  for (const r of spendRows) if (r.converter_id === line.converter_id && inCity(cityOfEntity(r.ad_entity_id))) spend += Number(r.spend) || 0
  let revenue = 0
  let salesN = 0
  const byTask = {}
  for (const d of sales) {
    if (!isNewClient(d) || d.converter_id !== line.converter_id || !inCity(cityOfDeal(d))) continue
    const v = Number(d.revenue) || 0
    revenue += v
    salesN += 1
    const k = d.client_task_id ?? 'none'
    byTask[k] = (byTask[k] ?? 0) + v
  }
  const days = daysInMonth(month)
  const elapsed = elapsedDays(month, today)
  const budget = Number(line.budget) || 0
  const planToDate = (budget * elapsed) / days
  const roas = spend > 0 ? revenue / spend : null
  const pace = planToDate > 0 ? spend / planToDate : null
  const forecastSales = elapsed > 0 ? (revenue * days) / elapsed : null
  const status = {
    spend: pace == null ? null : pace < 0.8 ? 'under' : pace > 1.2 ? 'over' : 'ok',
    roas: line.roas_min == null || roas == null ? null : elapsed < EARLY_DAYS ? 'early' : roas >= Number(line.roas_min) ? 'ok' : 'minus',
    sales: line.sales_min == null || forecastSales == null ? null : elapsed < EARLY_DAYS ? 'early' : forecastSales >= Number(line.sales_min) ? 'ok' : 'behind',
    cap: line.cap != null && budget > Number(line.cap),
  }
  return { spend, planToDate, pace, revenue, salesN, roas, byTask, forecastSales, elapsed, days, status }
}

/** Итог по строкам: бюджет, расход, продажи, ROAS. */
export function budgetTotals(lines, facts) {
  const t = { budget: 0, spend: 0, planToDate: 0, revenue: 0, salesN: 0 }
  lines.forEach((l, i) => {
    t.budget += Number(l.budget) || 0
    t.spend += facts[i]?.spend ?? 0
    t.planToDate += facts[i]?.planToDate ?? 0
    t.revenue += facts[i]?.revenue ?? 0
    t.salesN += facts[i]?.salesN ?? 0
  })
  return { ...t, roas: t.spend > 0 ? t.revenue / t.spend : null }
}

/** Строки прошлого месяца как черновик нового: без id и дат. */
export const copyLines = (prev, month) =>
  prev.map(({ converter_id, city_id, budget, roas_min, sales_min, cap, segment_split, note, sort, brand_id }) => ({
    brand_id, month, converter_id, city_id, budget, roas_min, sales_min, cap, segment_split, note, sort,
  }))

export const prevMonth = (month) => {
  const [y, m] = month.slice(0, 7).split('-').map(Number)
  return ymd(new Date(Date.UTC(m === 1 ? y - 1 : y, m === 1 ? 11 : m - 2, 1)))
}
