// Эталон (идеальная картина по расходам; в ТЗ назван «Уровнем необходимости», владелец 20.11 развёл
// понятия: Уровень необходимости — картина по доходам, model.js) — распределение текущего среднего дохода по фондам, чтобы
// остаток был ровно 0 (ТЗ 20.11.2026, методика «ФП план/факт»). Не привязан к месяцу: есть версии
// (fin_levels), действующая — пока не пересчитаем.
//
// Доход — средний за прошлое (поступления от клиентов за N месяцев), расходы — текущие обязательства:
//   прямые переменные (налоги, ЗП %, сдельная, закупки, транспорт, Kaspi Pay) — % = расход за период ÷
//     выручка за период, по источнику строки (начисление или оплата); можно перебить вводом;
//   реклама, долги, постоянные (аренда, оклады, офис, прочие) — суммой (строки — по людям/договорам)
//     или % от маржи; подсказка — среднее факта за период;
//   развитие и резерв — % от маржи;
//   дивиденды + благотворительность — всё, что осталось; из этого charity_pct — благотворительность.
// Прибыль = дивиденды + благотворительность + развитие + резерв (деньги, никому не обещанные).
import { revenueOf, factsOf, monthsBetween, monthEnd } from './layer.js'

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const div = (a, b) => (b ? a / b : 0)
/** Доля в процентах, округлённая до сотых: 1,67. */
export const pctOf = (part, whole) => (whole ? Math.round((part / whole) * 10000) / 100 : 0)

const BLOCKS = [
  { key: 'variable', label: 'Прямые переменные затраты' },
  { key: 'management', label: 'Расходы управления' },
  { key: 'fixed', label: 'Условно-постоянные расходы' },
]
const POOL = new Set(['dividends', 'charity'])

/**
 * Средние из Adesk за период версии: выручка в месяц и расходы фондов в месяц.
 * @returns { from, to, months, revenueByMonth, revenue, funds: {key: ₸/мес}, items: {key: ₸/мес} }
 */
export function levelAverages(entries, from, to, revenueCats) {
  const months = monthsBetween(from, to)
  const revenueByMonth = {}
  for (const m of months) revenueByMonth[m] = revenueOf(entries, `${m}-01`, monthEnd(m), revenueCats).sum
  const facts = factsOf(entries, from, to)
  const k = months.length || 1
  const funds = {}
  const items = {}
  for (const [key, f] of facts.funds) {
    funds[key] = f.total / k
    for (const [ik, v] of f.items) items[ik] = v / k
  }
  const revenue = Object.values(revenueByMonth).reduce((a, v) => a + v, 0) / k
  return { from, to, months, revenueByMonth, revenue, funds, items, unassigned: facts.unassigned.total / k }
}

/**
 * Строки версии. owner — показывать фонды владельца (право «Фонды владельца»).
 * @param version fin_levels (inputs)
 * @param avg     levelAverages(...) или снимок версии
 * @param R       prepareRules(...)
 */
export function computeLevel(version, avg, R) {
  const inputs = version?.inputs ?? {}
  const fIn = inputs.funds ?? {}
  const iIn = inputs.items ?? {}
  const revenue = n(avg?.revenue)
  const itemsOf = (f) => R.items.filter((i) => i.fund_id === f.id).sort((a, b) => a.sort - b.sort)
  const hintOf = (key) => n(avg?.funds?.[key])

  const variable = R.funds.filter((f) => f.block === 'variable').map((f) => {
    const input = fIn[f.key] ?? null
    let sum
    let kind = 'auto'
    if (input) {
      kind = 'input'
      sum = input.mode === 'pct' ? (revenue * n(input.value)) / 100 : n(input.value)
    } else {
      // Методика: % = расход за период ÷ выручка за период (до сотых процента), сумма = % × средняя
      // выручка — тогда «выручка × %» на экране бьётся с суммой, и план ФП считается по тому же %.
      sum = revenue ? (revenue * pctOf(hintOf(f.key), revenue)) / 100 : 0
    }
    return { key: f.key, name: f.name, block: 'variable', fund: f, owner: !!f.owner_fund, input, kind, sum, hint: hintOf(f.key), items: [] }
  })
  const variableTotal = variable.reduce((a, r) => a + r.sum, 0)
  const margin = revenue - variableTotal

  const commitment = (f) => {
    const input = fIn[f.key] ?? null
    const its = itemsOf(f).map((i) => ({ key: i.key, name: i.name, sum: n(iIn[i.key]), input: iIn[i.key] ?? null, hint: n(avg?.items?.[i.key]) }))
    const byItems = f.block === 'fixed' && (its.some((i) => i.input != null) || !input)
    let sum = 0
    if (byItems) sum = its.reduce((a, i) => a + i.sum, 0)
    else if (input) sum = input.mode === 'pct' ? (margin * n(input.value)) / 100 : n(input.value)
    return {
      key: f.key,
      name: f.name,
      block: f.block,
      fund: f,
      owner: !!f.owner_fund,
      input: byItems ? null : input,
      byItems,
      kind: byItems ? 'items' : input ? 'input' : 'empty',
      sum,
      hint: hintOf(f.key),
      items: byItems ? its : [],
    }
  }
  const mgmt = R.funds.filter((f) => f.block === 'management')
  const fixed = R.funds.filter((f) => f.block === 'fixed').map(commitment)
  const mgmtRows = mgmt.filter((f) => !POOL.has(f.key)).map(commitment)
  const committed = [...mgmtRows, ...fixed].reduce((a, r) => a + r.sum, 0)
  const pool = margin - committed
  const charityPct = n(inputs.charity_pct)
  const charity = pool > 0 ? (pool * charityPct) / 100 : 0
  const dividends = pool - charity
  const poolRow = (f) => ({
    key: f.key,
    name: f.name,
    block: 'management',
    fund: f,
    owner: true,
    input: null,
    kind: 'formula',
    sum: f.key === 'charity' ? charity : dividends,
    hint: hintOf(f.key),
    items: [],
    note: f.key === 'charity' ? `${charityPct.toLocaleString('ru-RU')}% от остатка` : 'всё, что осталось',
  })
  const management = mgmt.map((f) => (POOL.has(f.key) ? poolRow(f) : mgmtRows.find((r) => r.key === f.key)))

  const rows = { variable, management, fixed }
  for (const r of [...variable, ...management, ...fixed]) {
    r.pctRevenue = div(r.sum, revenue)
    r.pctMargin = r.block === 'variable' ? null : div(r.sum, margin)
  }
  const blocks = BLOCKS.map((b) => {
    const total = rows[b.key].reduce((a, r) => a + r.sum, 0)
    return { ...b, rows: rows[b.key], total, pctRevenue: div(total, revenue), pctMargin: b.key === 'variable' ? null : div(total, margin) }
  })
  const ownerSum = management.filter((r) => r.owner).reduce((a, r) => a + r.sum, 0)
  const spent = blocks[1].total + blocks[2].total
  const remainder = margin - spent
  const pctSum = div(spent, margin)
  const errors = []
  if (!revenue) errors.push('Нет выручки за период — нечего распределять.')
  if (dividends < 0) errors.push('Дивидендный остаток в минусе: обязательств больше, чем позволяет средний доход. Сначала режем расходы, потом развитие и резерв.')
  if (Math.abs(remainder) > 0.5) errors.push(`Остаток не 0: ${Math.round(remainder).toLocaleString('ru-RU')} ₸.`)
  if (margin > 0 && Math.abs(pctSum - 1) > 0.0005) errors.push(`Проценты от маржи в сумме ${(pctSum * 100).toFixed(1)}%, а должно быть 100%.`)

  return {
    revenue,
    margin,
    marginPct: div(margin, revenue),
    variableTotal,
    blocks,
    rows: [...variable, ...management, ...fixed],
    pool,
    dividends,
    charity,
    profit: ownerSum, // дивиденды + благотворительность + развитие + резерв
    netProfit: margin - spent + ownerSum, // выручка − все расходы, кроме фондов владельца (то же число)
    profitability: div(ownerSum, revenue),
    remainder,
    pctSum,
    errors,
  }
}

/** Доля строки в выручке версии — по ней ФП план раскладывает фактическую выручку периода. */
export const ratioOf = (level, key) => div(level.rows.find((r) => r.key === key)?.sum ?? 0, level.revenue)

/**
 * Версия для месяца 'YYYY-MM': последняя утверждённая, действующая с этого месяца или раньше;
 * месяцы до первой версии — по первой. Утверждённых нет — черновик (с пометкой).
 */
export function versionFor(versions, month) {
  const ok = versions.filter((v) => v.status === 'approved').sort((a, b) => String(a.valid_from).localeCompare(String(b.valid_from)))
  if (ok.length) {
    const start = `${month}-01`
    return [...ok].reverse().find((v) => String(v.valid_from) <= start) ?? ok[0]
  }
  return [...versions].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] ?? null
}

/** Черновик новой версии: вводы прошлой, свежий период (последние N полных месяцев). */
export function draftFrom(prev, { today, months = 3, reason = '', actorId = null }) {
  const cur = String(today).slice(0, 7)
  const all = monthsBetween('2000-01', cur)
  const last = all.slice(-months - 1, -1)
  return {
    reason,
    period_from: `${last[0]}-01`,
    period_to: monthEnd(last[last.length - 1]),
    valid_from: `${cur}-01`,
    status: 'draft',
    inputs: JSON.parse(JSON.stringify(prev?.inputs ?? {})),
    created_by: actorId,
  }
}

/** Оклады людей из версии (строки фонда оплаты труда) — для разнесения выплат «до оклада / сверх». */
export const okladOf = (version) => new Map(Object.entries(version?.inputs?.items ?? {}).map(([k, v]) => [k, n(v)]))
