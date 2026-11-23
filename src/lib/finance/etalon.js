// Эталон ФП — мастер в хабе (владелец 23.11.2026: «хаб — мастер-документ, как с ДДС»).
// Ввод владельца (fin_etalon.inputs) и расчёт — те же формулы, что в листе «фп планфакт мес»:
//   прямые: сумма = % × выручка; маржа = выручка − прямые;
//   резерв и реклама: сумма = % × маржа;
//   дивиденды, развитие, долги, коммуналка: вводится сумма, % = сумма ÷ маржа;
//   аренда, оклады, прочие: сумма = строки (города, люди, подписки), % = сумма ÷ маржа;
//   благотворительность = дивиденды × 2,5% (внутри дивидендов, в остаток не вычитается);
//   остаток = выручка − все фонды (кроме благотворительности) — должен быть 0;
//   прибыль = дивиденды + развитие + резерв + остаток.
// Результат — та же форма, что parseSheetEtalon (sheetEtalon.js): по нему считается ФП.
// В таблицу уходит только ввод (sheetCells) — формулы листа не трогаются.
import { FP_SHEET_ROWS, FP_SHEET_ITEMS } from './sheet.js'
import { OWNER_ROWS } from './sheetEtalon.js'

export const PCT_OF_REVENUE = ['taxes', 'pct_sales', 'piece', 'purchases', 'transport']
export const PCT_OF_MARGIN = ['reserve', 'ads']
export const SUM_INPUT = ['dividends', 'development', 'debts', 'utilities']
export const ITEM_FUNDS = ['rent', 'salaries', 'other']
const LABELS = { ...FP_SHEET_ROWS, ...OWNER_ROWS }
const ORDER = ['taxes', 'pct_sales', 'piece', 'purchases', 'transport', 'dividends', 'charity', 'development', 'reserve', 'ads', 'debts', 'rent', 'utilities', 'salaries', 'other']
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const div = (a, b) => (b ? a / b : 0)

/** Стартовый ввод из эталона таблицы (parseSheetEtalon). */
export function inputsFromSheet(et) {
  const f = (k) => et.funds[k] ?? {}
  const items = {}
  for (const [k, sum] of Object.entries(et.items)) items[k] = { label: et.itemLabels?.[k] ?? FP_SHEET_ITEMS[k] ?? k, sum }
  return {
    revenue: et.revenue,
    pct: Object.fromEntries([...PCT_OF_REVENUE, ...PCT_OF_MARGIN].map((k) => [k, f(k).pct ?? 0])),
    sums: Object.fromEntries(SUM_INPUT.map((k) => [k, f(k).sum ?? 0])),
    items,
    sources: Object.fromEntries(Object.entries(et.funds).map(([k, x]) => [k, x.source])),
    labels: Object.fromEntries(Object.entries(et.funds).map(([k, x]) => [k, x.label])),
    charity_of_dividends: et.funds.charity?.ofDividends ?? 0.025,
  }
}

/** Расчёт эталона из ввода; months — ЦЕЛЬ % месяцев ({ 'YYYY-MM': { key: pct } }). */
export function computeEtalon(inputs, months = {}) {
  if (!inputs) return null
  const revenue = num(inputs.revenue)
  const funds = {}
  const mk = (key, sum, pct, base, extra = {}) => {
    funds[key] = {
      key,
      label: inputs.labels?.[key] ?? LABELS[key] ?? key,
      source: inputs.sources?.[key] ?? 'date',
      sum,
      pct,
      base,
      owner: key in OWNER_ROWS,
      ...extra,
    }
  }
  for (const k of PCT_OF_REVENUE) mk(k, revenue * num(inputs.pct?.[k]), num(inputs.pct?.[k]), 'revenue')
  const variable = PCT_OF_REVENUE.reduce((a, k) => a + funds[k].sum, 0)
  const margin = revenue - variable
  for (const k of PCT_OF_MARGIN) mk(k, margin * num(inputs.pct?.[k]), num(inputs.pct?.[k]), 'margin')
  for (const k of SUM_INPUT) mk(k, num(inputs.sums?.[k]), div(num(inputs.sums?.[k]), margin), 'margin')
  const items = {}
  const itemLabels = {}
  for (const [ik, x] of Object.entries(inputs.items ?? {})) {
    items[ik] = num(x.sum)
    itemLabels[ik] = x.label
  }
  for (const k of ITEM_FUNDS) {
    const sum = Object.entries(items).filter(([ik]) => ik.startsWith(`${k}.`)).reduce((a, [, v]) => a + v, 0)
    mk(k, sum, div(sum, margin), 'margin')
  }
  const ofDividends = inputs.charity_of_dividends ?? 0.025
  mk('charity', funds.dividends.sum * ofDividends, null, 'margin', { ofDividends })
  const spent = Object.values(funds).filter((f) => f.key !== 'charity').reduce((a, f) => a + f.sum, 0)
  const remainder = revenue - spent
  const profit = funds.dividends.sum + funds.development.sum + funds.reserve.sum + remainder
  const ordered = Object.fromEntries(ORDER.filter((k) => funds[k]).map((k) => [k, funds[k]]))
  return {
    revenue,
    variable,
    margin,
    remainder,
    profit,
    profitability: div(profit, revenue),
    funds: ordered,
    items,
    itemLabels,
    months: months ?? {},
  }
}

/** ЦЕЛЬ % месяца — снимок процентов эталона (фиксируется, когда месяц впервые попадает в расчёт). */
export const monthSnapshot = (et) => Object.fromEntries(Object.entries(et.funds).filter(([, f]) => f.pct != null).map(([k, f]) => [k, f.pct]))

/**
 * Ячейки ввода листа «фп планфакт мес» (только те, что в листе — числа, не формулы):
 * { match: начало названия в A, under?: начало названия фонда (для строк-расшифровок), col: 'B'|'C'|'D', value }.
 */
export function sheetCells(inputs, et) {
  const out = [{ match: 'ВЫРУЧКА', col: 'C', value: et.revenue }]
  for (const k of [...PCT_OF_REVENUE, ...PCT_OF_MARGIN]) out.push({ match: LABELS[k], col: 'D', value: et.funds[k].pct })
  for (const k of SUM_INPUT) out.push({ match: LABELS[k], col: 'C', value: et.funds[k].sum })
  for (const [ik, x] of Object.entries(inputs.items ?? {})) {
    out.push({ match: FP_SHEET_ITEMS[ik] ?? x.label, under: LABELS[ik.split('.')[0]], col: 'C', value: num(x.sum), label: x.label })
  }
  for (const [k, s] of Object.entries(inputs.sources ?? {})) {
    if (!(k in OWNER_ROWS) && LABELS[k]) out.push({ match: LABELS[k], col: 'B', value: s === 'accrual' ? 'По начислению' : 'ДДС' })
  }
  return out
}
