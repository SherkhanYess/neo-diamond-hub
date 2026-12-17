// Вкладка «Статистика» (Коммерция): графики по неделям и месяцам из «Аналитики дохода» (владелец
// 01.12.2026, пример «Статистики»: разделы по отделам, карточки по шагам воронки, тренд, конверсии).
// Числа — те же строки dds-sheet?kind=analytics (buildDaily), что пишутся в лист, сложенные по дням.
import { addDays, weekStartOf } from '../finance/weeks.js'

const DAY = 864e5

const NEW = 'новые клиенты'
const OLD = 'постоянные клиенты'
const PROD = 'производство'

// Карточка: label, kind (count | money), parts — строки листа [раздел, строка], значения складываются.
// co — то же «по неделе заявки» (cohort.js): [сегмент, шаг (нет — все заявки), 'revenue' — сумма]; без co
// карточка и в этом режиме по дате (byDate — пояснение: бюджет по дню расхода, деньги по дню оплаты).
export const SECTIONS = [
  {
    key: 'new',
    title: 'Новые клиенты',
    cards: [
      { label: 'Бюджет', kind: 'money', parts: [[NEW, 'кол-во бюджета']], neutral: true, byDate: 'по дню расхода' },
      { label: 'Заявки', parts: [[NEW, 'кол-во заявок']], co: [['new']] },
      { label: 'Состоявшиеся диалоги', parts: [[NEW, 'кол-во состоявшихся диалогов']], co: [['new', 'dialog']] },
      { label: 'Квал-лиды', parts: [[NEW, 'кол-во квалифицированных лидов']], co: [['new', 'qual']] },
      { label: 'Назначенные примерки', parts: [[NEW, 'кол-во назначенных примерок']], co: [['new', 'set']] },
      { label: 'Состоявшиеся примерки', parts: [[NEW, 'кол-во состоявшихся примерок']], co: [['new', 'held']] },
      { label: 'Продажи', parts: [[NEW, 'кол-во продаж - новые клиенты']], co: [['new', 'sale']] },
      { label: 'Сумма продаж', kind: 'money', parts: [[NEW, 'сумма продаж']], co: [['new', 'sale', 'revenue']] },
    ],
  },
  {
    key: 'old',
    title: 'Постоянные клиенты',
    cards: [
      { label: 'Исходящие диалоги', parts: [[OLD, 'кол-во исходящих диалогов']], co: [['old', 'out']] },
      { label: 'Состоявшиеся диалоги', parts: [[OLD, 'кол-во состоявшихся диалогов']], co: [['old', 'dialog']] },
      { label: 'Квал-лиды', parts: [[OLD, 'кол-во квалифицированных лидов']], co: [['old', 'qual']] },
      { label: 'Продажи', parts: [[OLD, 'кол-во продаж - постоянные клиенты']], co: [['old', 'sale']] },
      { label: 'Сумма продаж', kind: 'money', parts: [[OLD, 'сумма продаж']], co: [['old', 'sale', 'revenue']] },
    ],
  },
  {
    key: 'total',
    title: 'Итого по компании',
    cards: [
      { label: 'Продажи', parts: [[NEW, 'кол-во продаж - новые клиенты'], [OLD, 'кол-во продаж - постоянные клиенты']], co: [['new', 'sale'], ['old', 'sale']] },
      { label: 'Сумма продаж', kind: 'money', parts: [[NEW, 'сумма продаж'], [OLD, 'сумма продаж']], co: [['new', 'sale', 'revenue'], ['old', 'sale', 'revenue']] },
      // = выручка ФП: все поступления клиентов в Adesk за день (владелец 10.12).
      { label: 'Деньги от клиентов', kind: 'money', parts: [['итого', 'сумма факт']], noLink: true, byDate: 'по дню оплаты: с заявками пока не связаны' },
    ],
  },
]

// Маркетинг → «По неделям» (владелец 01.12.2026: бюджет перенесли на профиль — заявок меньше, зато квал
// дешевле; видеть это по неделям). Только «по неделе заявки»: квалы по конвертерам есть лишь в когортах.
// Расход — строки бюджета листа по конвертеру; ratio — карточка-отношение двух карточек раздела.
const CONVERTERS = [
  ['wa', 'Реклама → WhatsApp', 'Таргет вотсап'],
  ['profile', 'Профиль (bio, сторис)', 'Таргет на профиль'],
  ['site', 'Сайт-каталог', 'Таргет сайт'],
]
export const CONVERTER_SECTIONS = CONVERTERS.map(([via, title, budget]) => ({
  key: via,
  title,
  cards: [
    { label: 'Расход', kind: 'money', parts: [[NEW, budget, 'кол-во бюджета']], neutral: true, byDate: 'по дню расхода' },
    { label: 'Заявки', co: [['new', null, null, via]] },
    { label: 'Квал-лиды', co: [['new', 'qual', null, via]] },
    { label: 'Продажи', co: [['new', 'sale', null, via]] },
    { label: 'Сумма продаж', kind: 'money', co: [['new', 'sale', 'revenue', via]] },
    // ROAS = выручка / расход, в процентах (владелец 01.12; порог окупаемости — 220%).
    { label: 'ROAS', kind: 'roas', ratio: ['Сумма продаж', 'Расход'], noLink: true },
    { label: 'Цена квала', kind: 'money', ratio: ['Расход', 'Квал-лиды'], inverse: true, noLink: true },
  ],
}))

// Маркетинг → «По неделям» — как графики листа «Статистики недели» (владелец 17.12.2026): ряд расхода,
// ряд заявок (итого, сайт, вотсап, профиль) и ряд воронки. Считается как «Коммерция»: по умолчанию
// по дате события (строки «Аналитики дохода»), по неделе заявки — переключателем.
const SHEET_COLS = [
  ['site', 'сайт', 'Таргет сайт'],
  ['wa', 'вотсап', 'Таргет вотсап'],
  ['profile', 'профиль', 'Таргет на профиль'],
]
export const MARKETING_SHEET_SECTIONS = [
  {
    key: 'sheet-spend',
    title: 'Расход',
    cards: [
      { label: 'Бюджет итого', kind: 'money', parts: [[NEW, 'кол-во бюджета']], neutral: true, byDate: 'по дню расхода', noLink: true },
      ...SHEET_COLS.map(([, , row]) => ({ label: row, kind: 'money', parts: [[NEW, row, 'кол-во бюджета']], neutral: true, byDate: 'по дню расхода', noLink: true })),
    ],
  },
  {
    key: 'sheet-leads',
    title: 'Заявки',
    cards: [
      { label: 'Заявки итого', parts: [[NEW, 'кол-во заявок']], co: [['new']], noLink: true },
      ...SHEET_COLS.map(([via, name, row]) => ({ label: `Заявки ${name}`, parts: [[NEW, row, 'кол-во заявок']], co: [['new', null, null, via]], noLink: true })),
    ],
  },
  {
    key: 'sheet-funnel',
    title: 'Воронка',
    cards: [
      { label: 'Состоявшиеся диалоги', parts: [[NEW, 'кол-во состоявшихся диалогов']], co: [['new', 'dialog']] },
      { label: 'Квал-лиды', parts: [[NEW, 'кол-во квалифицированных лидов']], co: [['new', 'qual']] },
      { label: 'Назначенные примерки', parts: [[NEW, 'кол-во назначенных примерок']], co: [['new', 'set']] },
      { label: 'Состоявшиеся примерки', parts: [[NEW, 'кол-во состоявшихся примерок']], co: [['new', 'held']] },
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
  // day: n последних законченных дней, до вчерашнего включительно (владелец 17.12.2026: «аналитика по дням»).
  if (grain === 'day') {
    const out = []
    for (let i = n; i >= 1; i--) {
      const d = addDays(t, -i)
      const wd = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][new Date(`${d}T00:00:00Z`).getUTCDay()]
      out.push({ key: d, from: d, to: d, label: `${dm(d)}, ${wd}`, short: dm(d) })
    }
    return out
  }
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

/** Карточки-отношения (ratio: [числитель, знаменатель] — подписи карточек раздела) — по периодам. */
function withRatios(cards) {
  const by = new Map(cards.map((c) => [c.label, c]))
  return cards.map((c) => {
    if (!c.ratio) return c
    const [a, b] = c.ratio.map((l) => by.get(l))
    // Нет расхода — нет точки; у цены (inverse) и ноль в числителе — нет точки: органика цену не удешевляет.
    const div = (x, y) => (x == null || !y || (c.inverse && !x) ? null : x / y)
    const values = a.values.map((v, i) => div(v, b.values[i]))
    const out = { ...c, values, trend: trendOf(values) }
    if (a.pending || b.pending) {
      out.pending = values.map((_, i) => !!(a.pending?.[i] || b.pending?.[i]))
      out.raw = values.map((_, i) => div((a.raw ?? a.values)[i], (b.raw ?? b.values)[i]))
      out.left = values.map((_, i) => Math.max(a.left?.[i] ?? 0, b.left?.[i] ?? 0))
    }
    return out
  })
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
  // Только периоды, где есть оба значения (в режиме «по неделе заявки» дозревающие — без значения).
  const both = a.values.map((v, i) => v != null && b.values[i] != null)
  const sa = a.values.reduce((s, v, i) => s + (both[i] ? v : 0), 0)
  const sb = b.values.reduce((s, v, i) => s + (both[i] ? v : 0), 0)
  if (!sa || b.noLink || a.ratio) return null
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
export function buildStats(months, periods, sections = SECTIONS) {
  const idx = new Map()
  for (const m of months) for (const r of m.rows) {
    const k = `${r.section}|${r.parent ?? ''}|${r.match}`
    idx.set(k, { ...(idx.get(k) ?? {}), ...r.byDay })
  }
  // Часть — [раздел, строка] или [раздел, подстрока, строка-родитель].
  const byDayOf = ([s, m, parent]) => idx.get(`${s}|${parent ?? ''}|${m}`)
  return sections.map((sec) => {
    const cards = withRatios(sec.cards.map((c) => {
      const values = periods.map((p) => {
        const xs = (c.parts ?? []).map((part) => rowSum(byDayOf, part, p))
        return xs.every((x) => x == null) ? null : xs.reduce((a, x) => a + (x ?? 0), 0)
      })
      return { ...c, kind: c.kind ?? 'count', values, trend: trendOf(values) }
    }))
    for (let i = 1; i < cards.length; i++) cards[i].link = linkOf(cards[i - 1], cards[i])
    return { key: sec.key, title: sec.title, cards }
  })
}

/**
 * «По неделе заявки»: шаги заявок периода, случившиеся не позже окна (дней) после заявки.
 * months — analytics (для карточек без co: бюджет, деньги), cohorts — dds-sheet?kind=cohort
 * ([{ month, days, deals }]). Период дозревает, пока окно его последней заявки не закончилось
 * (конец периода + окно ≥ сегодня): точка без значения в тренде и конверсиях, left — сколько дней ждать.
 */
export function buildCohortStats(months, cohorts, periods, { window = 14, today, sections = SECTIONS }) {
  const event = buildStats(months, periods, sections)
  const known = new Set(cohorts.flatMap((c) => c.days))
  const byDay = new Map()
  for (const c of cohorts) for (const r of c.deals) {
    if (!byDay.has(r.day)) byDay.set(r.day, [])
    byDay.get(r.day).push(r)
  }
  const t = String(today).slice(0, 10)
  const ripe = periods.map((p) => addDays(p.to, window) < t)
  const left = periods.map((p, i) => (ripe[i] ? 0 : Math.round((Date.parse(addDays(p.to, window)) - Date.parse(t)) / DAY) + 1))
  const sumOf = (co, p) => {
    let v = 0
    let seen = false
    for (let d = p.from; d <= p.to; d = addDays(d, 1)) {
      if (!known.has(d)) continue
      seen = true
      for (const r of byDay.get(d) ?? []) for (const [seg, step, money, via] of co) {
        if (r.seg !== seg || (via && r.via !== via) || (step && (r[step] == null || r[step] > window))) continue
        v += money ? r.revenue : 1
      }
    }
    return seen ? v : null
  }
  return sections.map((sec, si) => {
    const cards = withRatios(sec.cards.map((c, ci) => {
      if (!c.co || c.ratio) return { ...event[si].cards[ci], link: null }
      const all = periods.map((p) => sumOf(c.co, p))
      // Сами заявки окна не ждут — дозревают только шаги после заявки.
      const waits = c.co.some(([, step]) => step)
      const pending = periods.map((_, i) => waits && !ripe[i] && all[i] != null)
      const values = all.map((v, i) => (pending[i] ? null : v))
      return { ...c, kind: c.kind ?? 'count', values, raw: all, pending, left: waits ? left : periods.map(() => 0), trend: trendOf(values) }
    }))
    for (let i = 1; i < cards.length; i++) cards[i].link = linkOf(cards[i - 1], cards[i])
    return { key: sec.key, title: sec.title, cards }
  })
}
