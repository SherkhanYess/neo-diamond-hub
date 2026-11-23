// Эталон ФП из Google-таблицы (лист «фп планфакт мес», столбцы A–D) — источник правды для хаба
// (владелец 23.11.2026). Скрипт таблицы присылает строки как есть: { row, label, source, sum, pct }
// и проценты ЦЕЛИ каждого месяца { 'YYYY-MM': { row: pct } } (снимок эталона на момент создания месяца).
// Здесь — разбор в фонды хаба.
import { FP_SHEET_ROWS, FP_SHEET_ITEMS } from './sheet.js'

export const OWNER_ROWS = {
  dividends: 'Фонд дивидендов',
  charity: 'Фонд благотворительности',
  development: 'Фонд развития',
  reserve: 'Резервный фонд',
}
const VARIABLE = new Set(['taxes', 'pct_sales', 'piece', 'purchases', 'transport'])
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * @param data fin_sheet_etalon.data
 * @returns { revenue, margin, profit, profitability, funds: { key: { row, label, source, sum, pct, base, owner, ofDividends? } },
 *            items: { itemKey: sum }, itemLabels: { itemKey: label }, months: { 'YYYY-MM': { key: pct } } } | null
 */
export function parseSheetEtalon(data) {
  const rows = data?.rows ?? []
  if (!rows.length) return null
  const find = (prefix, from = 0, to = Infinity) => rows.find((r) => r.row > from && r.row < to && norm(r.label).indexOf(norm(prefix)) === 0)
  const revenue = find('выручка')
  const margin = find('маржа')
  const profit = find('прибыль')
  const rest = find('остаток')
  const funds = {}
  for (const [key, prefix] of Object.entries({ ...FP_SHEET_ROWS, ...OWNER_ROWS })) {
    const r = find(prefix)
    if (!r) continue
    funds[key] = {
      row: r.row,
      label: r.label,
      source: /начисл/i.test(r.source ?? '') ? 'accrual' : 'date',
      sum: num(r.sum),
      pct: typeof r.pct === 'number' ? r.pct : null,
      base: VARIABLE.has(key) ? 'revenue' : 'margin',
      owner: key in OWNER_ROWS,
    }
  }
  // Благотворительность без процента в эталоне = доля от дивидендов (в таблице C18 = C17 × 2,5%).
  if (funds.charity && funds.charity.pct == null && funds.dividends?.sum) funds.charity.ofDividends = funds.charity.sum / funds.dividends.sum
  const fundRows = Object.values(funds).map((f) => f.row).sort((a, b) => a - b)
  const items = {}
  const itemLabels = {}
  for (const [ik, prefix] of Object.entries(FP_SHEET_ITEMS)) {
    const fr = funds[ik.split('.')[0]]?.row
    if (!fr) continue
    const next = fundRows.find((r) => r > fr) ?? rest?.row ?? Infinity
    const r = find(prefix, fr, next)
    if (r && typeof r.sum === 'number') {
      items[ik] = r.sum
      itemLabels[ik] = r.label
    }
  }
  const months = {}
  for (const [m, byRow] of Object.entries(data?.months ?? {})) {
    months[m] = {}
    for (const [k, f] of Object.entries(funds)) if (typeof byRow?.[f.row] === 'number') months[m][k] = byRow[f.row]
  }
  return {
    revenue: num(revenue?.sum),
    margin: num(margin?.sum),
    profit: num(profit?.sum),
    profitability: typeof profit?.pct === 'number' ? profit.pct : revenue?.sum ? num(profit?.sum) / revenue.sum : 0,
    funds,
    items,
    itemLabels,
    months,
  }
}

/** Эталон месяца: проценты ЦЕЛИ блока месяца (если месяц уже есть в таблице), иначе — текущие (D). */
export function etalonFor(et, month) {
  if (!et) return null
  const m = et.months?.[month]
  if (!m) return et
  const funds = {}
  for (const [k, f] of Object.entries(et.funds)) funds[k] = k in m ? { ...f, pct: m[k] } : f
  return { ...et, funds }
}

/** Оклады по людям из эталона (ключ строки хаба → сумма) — для деления выплат «до оклада / сверх». */
export const okladsFromEtalon = (et) => new Map(Object.entries(et?.items ?? {}).filter(([k]) => k.startsWith('salaries.')))

/**
 * «Откуда факт» — из столбца B таблицы: R с fact_source фондов из эталона (кроме фондов владельца).
 * Исходный R не меняется. В базе то же делает dds-sheet при приёме эталона; здесь — чтобы расчёт
 * не ждал синхронизации.
 */
export function withSheetSources(R, et) {
  if (!et) return R
  const funds = R.funds.map((f) => {
    const s = et.funds[f.key]
    return s && !s.owner && !f.owner_fund && s.source !== f.fact_source ? { ...f, fact_source: s.source } : f
  })
  return { ...R, funds }
}
