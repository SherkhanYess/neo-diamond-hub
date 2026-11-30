// Один слой данных для трёх блоков: ДДС по фондам, Уровень необходимости, ФП план/факт
// (ТЗ 20.11.2026: «привязываться к слою данных, а не к таблице ДДС»). Блоки различаются только
// тем, как читают одни и те же операции:
//   ДДС — по дате оплаты, только проведённые;
//   Уровень необходимости и ФП — каждая строка фонда по своему источнику: дата оплаты или дата
//   начисления (плановые операции — только с подтверждённым начислением, как ОПиУ Adesk).
// Справочник «статья → фонд» (classify) один на все блоки.
import { classify, partsOf } from './classify.js'
import { isWeekEnd } from './weeks.js'

const round2 = (v) => Math.round(v * 100) / 100
export const monthOf = (d) => String(d ?? '').slice(0, 7)
const dayOf = (d) => String(d ?? '').slice(0, 10)

/**
 * Разбитая операция Adesk → её части: у каждой своя статья и дата начисления. Тенге делятся
 * по курсу самой операции, последняя часть забирает округление — сумма частей = операции.
 */
export function explode(t) {
  const parts = Array.isArray(t.parts) ? t.parts : null
  if (!parts?.length) return [t]
  const total = Number(t.amount) || 0
  const kzt = Number(t.amount_kzt) || 0
  let left = kzt
  return parts.map((p, i) => {
    const v = i === parts.length - 1 ? round2(left) : round2(total ? (kzt * Number(p.amount)) / total : 0)
    left -= v
    return {
      ...t,
      id: `${t.id}.${i + 1}`,
      tx_id: t.id,
      parts: null,
      amount: Number(p.amount),
      amount_kzt: v,
      category_id: p.category_id ?? null,
      related_date: p.related_date ?? t.related_date,
      confirm_accrual: p.confirm_accrual ?? t.confirm_accrual,
    }
  })
}

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : Number(a.id) - Number(b.id))
const dayDiff = (a, b) => Math.abs(new Date(a) - new Date(b)) / 86400000

/**
 * Поступление без сделки + возврат на ту же сумму в пределах 7 дней (решение владельца, «Султан»):
 * деньги вернули — это не выручка и не возврат по продаже.
 * @param pre [{ t, c }] — операции с результатом classify
 */
export function pairIds(pre) {
  const ids = new Set()
  const loose = pre.filter(({ t, c }) => c.kind === 'income' && !t.project_type)
  const backs = pre.filter(({ c }) => c.kind === 'refund')
  for (const inc of loose) {
    const back = backs.find(({ t, c }) => !ids.has(t.id) && Math.abs(c.amount - inc.c.amount) < 1 && dayDiff(t.date, inc.t.date) <= 7)
    if (back) {
      ids.add(inc.t.id)
      ids.add(back.t.id)
    }
  }
  return ids
}

/** Откуда берём факт строки: своё правило строки, иначе фонда; без фонда — по оплате. */
export function sourceOf(R, fundId, itemId) {
  const item = itemId ? R.itemById.get(itemId) : null
  if (item?.fact_source) return item.fact_source
  return R.funds.find((f) => f.id === fundId)?.fact_source ?? 'date'
}

/**
 * Все операции → записи слоя: части, фонд и строка каждой части, обе даты, признак пары.
 * @param okladFor (person, month 'YYYY-MM') → оклад месяца из действующего Уровня необходимости
 */
export function buildEntries(txs, R, { okladFor = null } = {}) {
  const ops = txs.flatMap(explode).sort(byDate)
  const ctx = { okladUsed: new Map(), oklad: okladFor }
  const pre = ops.map((t) => ({ t, c: classify(t, R, ctx) }))
  const paired = pairIds(pre.filter(({ t }) => !t.is_planned))
  const fundKey = new Map(R.funds.map((f) => [f.id, f.key]))
  return pre.map(({ t, c }) => ({
    t,
    c,
    kind: paired.has(t.id) ? 'paired' : c.kind,
    planned: !!t.is_planned,
    // Плановая операция в начислении — только если начисление подтверждено.
    accrualOk: !t.is_planned || !!t.confirm_accrual,
    payDay: dayOf(t.date),
    accDay: dayOf(t.related_date || t.date),
    parts: c.kind === 'expense'
      ? partsOf(c).map((p) => ({ ...p, fundKey: fundKey.get(p.fundId) ?? null, itemKey: p.itemId ? R.itemById.get(p.itemId)?.key ?? null : null, source: sourceOf(R, p.fundId, p.itemId) }))
      : [],
  }))
}

const inRange = (d, from, to) => d >= from && d <= to

/**
 * Выручка периода: поступления от клиентов по дате оплаты (без пар, исключённого, переводов)
 * за вычетом эквайринга — деньги, реально пришедшие на счёт (ТЗ, Махач).
 */
export function revenueOf(entries, from, to, revenueCats) {
  const cats = new Set((revenueCats ?? []).map(Number))
  let gross = 0
  let acquiring = 0
  const ops = []
  for (const e of entries) {
    if (e.planned || !inRange(e.payDay, from, to)) continue
    if (e.kind === 'acquiring') {
      acquiring += e.c.amount
      ops.push({ ...e.t, part: -e.c.amount })
      continue
    }
    if (e.kind !== 'income') continue
    if (cats.size && !cats.has(Number(e.t.category_id))) continue
    gross += e.c.amount
    ops.push({ ...e.t, part: e.c.amount })
  }
  return { sum: gross - acquiring, gross, acquiring, ops }
}

/** Дней в месяце 'YYYY-MM'. */
export const daysIn = (month) => {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}
const spanDays = (from, to) => Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000) + 1

/**
 * Факт расходов периода по фондам и строкам, каждая часть — по своему источнику.
 * prorate — неделя: начисляемое помесячно (оклады, аренда, подписки, налоги) берётся долей дней
 * периода в месяце начисления, иначе вся зарплата падает в одну неделю. Неделя на стыке месяцев
 * берёт долю от каждого из двух месяцев.
 * @returns { funds: Map fundKey → { total, items: Map itemKey → total, ops }, unassigned: { total, ops }, refunds }
 */
export function factsOf(entries, from, to, { prorate = false } = {}) {
  const funds = new Map()
  const unassigned = { total: 0, ops: [] }
  let refunds = 0
  // Доля периода в месяце начисления: дней пересечения ÷ дней в месяце.
  const shares = new Map()
  const shareOf = (m) => {
    if (!shares.has(m)) {
      const a = from > `${m}-01` ? from : `${m}-01`
      const end = `${m}-${String(daysIn(m)).padStart(2, '0')}`
      const b = to < end ? to : end
      shares.set(m, a > b ? 0 : spanDays(a, b) / daysIn(m))
    }
    return shares.get(m)
  }
  const fund = (k) => {
    if (!funds.has(k)) funds.set(k, { total: 0, items: new Map(), ops: [] })
    return funds.get(k)
  }
  for (const e of entries) {
    if (e.kind === 'refund' && !e.planned && inRange(e.payDay, from, to)) refunds += e.c.amount
    if (e.kind !== 'expense') continue
    for (const p of e.parts) {
      let v = 0
      if (p.source === 'accrual' && p.fundKey) {
        if (!e.accrualOk) continue
        if (prorate) v = p.amount * shareOf(monthOf(e.accDay))
        else if (inRange(e.accDay, from, to)) v = p.amount
      } else if (!e.planned && inRange(e.payDay, from, to)) v = p.amount
      if (!v) continue
      const op = { ...e.t, part: v, by: p.source === 'accrual' && p.fundKey ? 'accrual' : 'date', person: e.c.person ?? null }
      if (!p.fundKey) {
        unassigned.total += v
        unassigned.ops.push(op)
        continue
      }
      const f = fund(p.fundKey)
      f.total += v
      if (p.itemKey) f.items.set(p.itemKey, (f.items.get(p.itemKey) ?? 0) + v)
      f.ops.push(op)
    }
  }
  return { funds, unassigned, refunds }
}

/** Месяцы от from до to включительно: ['2026-08', …]. */
export function monthsBetween(from, to) {
  const out = []
  let [y, m] = monthOf(from).split('-').map(Number)
  const [ty, tm] = monthOf(to).split('-').map(Number)
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  return out
}
export const monthEnd = (month) => `${month}-${String(daysIn(month)).padStart(2, '0')}`

const RU_MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

/**
 * Недели месяца (начало — weekStart из настроек, по умолчанию пн), обрезанные границей месяца
 * (1–2 ноября — своя неделя), поэтому сумма недель = месяц.
 */
export function weeksOf(month, weekStart = 1) {
  const n = daysIn(month)
  const out = []
  let start = 1
  for (let d = 1; d <= n; d++) {
    if (isWeekEnd(`${month}-${String(d).padStart(2, '0')}`, weekStart) || d === n) {
      const from = `${month}-${String(start).padStart(2, '0')}`
      const to = `${month}-${String(d).padStart(2, '0')}`
      const mon = RU_MON[Number(month.slice(5, 7)) - 1]
      out.push({ key: `${month}:${start}`, month, from, to, label: start === d ? `${d} ${mon}` : `${start}–${d} ${mon}` })
      start = d + 1
    }
  }
  return out
}
