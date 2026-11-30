// Вкладка «Статистика» (Коммерция): графики по неделям и месяцам из «Аналитики дохода» (владелец
// 01.12.2026, пример «Статистики»: разделы по отделам, карточки по шагам воронки, тренд, конверсии).
// Числа — те же строки dds-sheet?kind=analytics (buildDaily), что пишутся в лист, сложенные по дням.
import { addDays, weekStartOf } from '../finance/weeks.js'

const NEW = 'новые клиенты'
const OLD = 'постоянные клиенты'
const PROD = 'производство'

// Карточка: label, kind (count | money), parts — строки листа [раздел, строка], значения складываются.
export const SECTIONS = [
  {
    key: 'new',
    title: 'Новые клиенты',
    cards: [
      { label: 'Бюджет', kind: 'money', parts: [[NEW, 'кол-во бюджета']], neutral: true },
      { label: 'Заявки', parts: [[NEW, 'кол-во заявок']] },
      { label: 'Состоявшиеся диалоги', parts: [[NEW, 'кол-во состоявшихся диалогов']] },
      { label: 'Квал-лиды', parts: [[NEW, 'кол-во квалифицированных лидов']] },
      { label: 'Назначенные примерки', parts: [[NEW, 'кол-во назначенных примерок']] },
      { label: 'Состоявшиеся примерки', parts: [[NEW, 'кол-во состоявшихся примерок']] },
      { label: 'Продажи', parts: [[NEW, 'кол-во продаж - новые клиенты']] },
      { label: 'Сумма продаж', kind: 'money', parts: [[NEW, 'сумма продаж']] },
    ],
  },
  {
    key: 'old',
    title: 'Постоянные клиенты',
    cards: [
      { label: 'Исходящие диалоги', parts: [[OLD, 'кол-во исходящих диалогов']] },
      { label: 'Состоявшиеся диалоги', parts: [[OLD, 'кол-во состоявшихся диалогов']] },
      { label: 'Квал-лиды', parts: [[OLD, 'кол-во квалифицированных лидов']] },
      { label: 'Продажи', parts: [[OLD, 'кол-во продаж - постоянные клиенты']] },
      { label: 'Сумма продаж', kind: 'money', parts: [[OLD, 'сумма продаж']] },
    ],
  },
  {
    key: 'total',
    title: 'Итого по компании',
    cards: [
      { label: 'Продажи', parts: [[NEW, 'кол-во продаж - новые клиенты'], [OLD, 'кол-во продаж - постоянные клиенты']] },
      { label: 'Сумма продаж', kind: 'money', parts: [[NEW, 'сумма продаж'], [OLD, 'сумма продаж']] },
      // = выручка ФП: первые платежи по заказам + доплаты.
      { label: 'Деньги от клиентов', kind: 'money', parts: [[NEW, 'сумма факт оплат'], [OLD, 'сумма факт оплат'], [PROD, 'сумма доплат']], noLink: true },
    ],
  },
]

const RU_MON = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`

/**
 * Законченные периоды. week: n последних полных недель (начало — weekStart), до вчерашней включительно.
 * month: законченные месяцы с firstMonth.
 */
export function statPeriods(grain, today, { weekStart = 1, n = 12, firstMonth = '2026-08' } = {}) {
  const t = String(today).slice(0, 10)
  if (grain === 'week') {
    const cur = weekStartOf(t, weekStart)
    const out = []
    for (let i = n; i >= 1; i--) {
      const from = addDays(cur, -7 * i)
      const to = addDays(from, 6)
      out.push({ key: from, from, to, label: `${dm(from)}–${dm(to)}`, short: dm(from) })
    }
    return out
  }
  const out = []
  for (let m = firstMonth; m < t.slice(0, 7); ) {
    const [y, mm] = m.split('-').map(Number)
    const next = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`
    const last = addDays(`${next}-01`, -1)
    const name = RU_MON[mm - 1]
    out.push({ key: m, from: `${m}-01`, to: last, label: `${name} ${y}`, short: name })
    m = next
  }
  return out.slice(-n)
}

/** Месяцы (YYYY-MM), которые нужно загрузить для периодов. */
export function monthsFor(periods) {
  if (!periods.length) return []
  const out = []
  for (let m = periods[0].from.slice(0, 7); m <= periods[periods.length - 1].to.slice(0, 7); ) {
    out.push(m)
    const [y, mm] = m.split('-').map(Number)
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`
  }
  return out
}

/** Сумма строки по дням периода; дней нет в данных — null. */
function rowSum(byDayOf, part, p) {
  let sum = 0
  let seen = false
  for (let d = p.from; d <= p.to; d = addDays(d, 1)) {
    const v = byDayOf(part)?.[d]
    if (v == null) continue
    sum += Number(v) || 0
    seen = true
  }
  return seen ? sum : null
}

/** Наклон тренда (МНК) → изменение за весь показанный отрезок относительно среднего. */
export function trendOf(values) {
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => v != null)
  if (pts.length < 2) return { dir: null, slope: 0, line: null }
  const n = pts.length
  const mx = pts.reduce((a, [x]) => a + x, 0) / n
  const my = pts.reduce((a, [, y]) => a + y, 0) / n
  const den = pts.reduce((a, [x]) => a + (x - mx) ** 2, 0)
  const slope = den ? pts.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0) / den : 0
  const change = my ? (slope * (values.length - 1)) / Math.abs(my) : 0
  const dir = Math.abs(change) < 0.02 ? 'flat' : change > 0 ? 'up' : 'down'
  return { dir, slope, line: [my - slope * mx, my + slope * (values.length - 1 - mx)] }
}

/** Связь соседних карточек за весь показанный отрезок: конверсия, цена шага или средний чек. */
export function linkOf(a, b) {
  const sa = a.values.reduce((s, v) => s + (v ?? 0), 0)
  const sb = b.values.reduce((s, v) => s + (v ?? 0), 0)
  if (!sa || b.noLink) return null
  const ka = a.kind ?? 'count'
  const kb = b.kind ?? 'count'
  if (ka === 'count' && kb === 'count') return { kind: 'pct', value: sb / sa, hint: 'конверсия' }
  if (ka === 'money' && kb === 'count') return sb ? { kind: 'money', value: sa / sb, hint: 'цена' } : null
  if (ka === 'count' && kb === 'money') return { kind: 'money', value: sb / sa, hint: 'ср. чек' }
  return null
}

/**
 * Карточки разделов: [{ key, title, cards: [{ label, kind, values[], trend, link }] }].
 * months — ответ dds-sheet kind=analytics (months[].rows[] с byDay).
 */
export function buildStats(months, periods) {
  const idx = new Map()
  for (const m of months) for (const r of m.rows) if (!r.parent) {
    const k = `${r.section}|${r.match}`
    idx.set(k, { ...(idx.get(k) ?? {}), ...r.byDay })
  }
  const byDayOf = ([s, m]) => idx.get(`${s}|${m}`)
  return SECTIONS.map((sec) => {
    const cards = sec.cards.map((c) => {
      const values = periods.map((p) => {
        const xs = c.parts.map((part) => rowSum(byDayOf, part, p))
        return xs.every((x) => x == null) ? null : xs.reduce((a, x) => a + (x ?? 0), 0)
      })
      return { ...c, kind: c.kind ?? 'count', values, trend: trendOf(values) }
    })
    for (let i = 1; i < cards.length; i++) cards[i].link = linkOf(cards[i - 1], cards[i])
    return { key: sec.key, title: sec.title, cards }
  })
}
