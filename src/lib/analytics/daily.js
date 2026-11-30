// Лист «Аналитика дохода» (Google-таблица владельца, 25.11.2026): воронка новых и постоянных
// клиентов по дням месяца + итог месяца. Считает хаб, лист только показывает.
//
// Новые клиенты — первичная продажа (не повторная), без двойников; заявки и этапы — только первое
// обращение клиента (is_unique), как в отчётах хаба. Постоянные — повторная продажа.
// Даты — по Алматы. Этапы — по дню, когда сделка их прошла; продажи — по дню продажи.
// Состоявшийся диалог (владелец 27.11) — клиент ответил нам 3 раза и больше «в шахматном порядке»
// (DIALOG_REPLIES, dialogOf.replies), считается в день заявки — только заявки этого месяца; процент
// игнора — формула листа 1 − диалоги / заявки (всё, что не состоявшийся диалог, — игнор);
// исходящий диалог (постоянные) — первыми написали мы (first_out раньше первого входящего).
// Деньги от клиентов по дню оплаты (владелец 27.11) делятся на две строки, вместе = выручка ФП:
//   «сумма факт оплат» — первый платёж по заказу Adesk, продажа из наличия, платёж без заказа, минус эквайринг;
//   «сумма доплат» (производство) — второй и следующие платежи по тому же заказу (paidSplit).
// Постоянных в оплатах пока не отличить (нет связки Adesk ↔ amoCRM) — всё в новых, у постоянных 0.
// Не считаем (ведутся в листе вручную): заявки «ТикТок эфиры», бюджет 2ГИС и «Без источника»,
// база постоянных клиентов, маржа, производство.

const day = (ts) => (ts ? new Date(Date.parse(ts) + 5 * 3600000).toISOString().slice(0, 10) : null)
const MONTHS = ['ЯНВАРЬ', 'ФЕВРАЛЬ', 'МАРТ', 'АПРЕЛЬ', 'МАЙ', 'ИЮНЬ', 'ИЮЛЬ', 'АВГУСТ', 'СЕНТЯБРЬ', 'ОКТЯБРЬ', 'НОЯБРЬ', 'ДЕКАБРЬ']

/**
 * Сколько ответов клиента нужно для состоявшегося диалога (владелец 27.11.2026, как «звонок от 30 секунд»).
 * Ответ — сообщения клиента после нашего сообщения; несколько подряд — один ответ; его первое сообщение
 * (до нашего) — не ответ. «Ок, спасибо, подумаю» — 1–2 ответа; по ноябрю 3+ ответа — 35% заявок и 94% квалов.
 */
export const DIALOG_REPLIES = 3

/**
 * Диалог сделки по её сообщениям чата [{ at, dir: 'in'|'out' }] (владелец 25.11: считать только ответ
 * на сообщение менеджера). amoCRM не помечает автоответы, поэтому: исходящее не позже autoSec после
 * сообщения клиента или следом за другим автоответом — автоответ (бот отвечает сразу), иначе — менеджер.
 * @returns { first_in, first_out — первое сообщение менеджера, reply_at — первое входящее после него,
 *   any_out — первое наше сообщение (и автоответ), any_reply — клиент вообще ответил после него,
 *   n_in — сколько сообщений написал клиент, replies — сколько раз клиент ответил на наши сообщения
 *   (смена «мы → клиент»; бот и менеджер — одинаково «мы»), dialog_at — когда ответов стало DIALOG_REPLIES }
 */
export function dialogOf(messages, autoSec = 30) {
  const ms = [...messages].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  let prev = null
  let first_in = null
  let first_out = null
  let reply_at = null
  let any_out = null
  let any_reply = false
  let n_in = 0
  let replies = 0
  let dialog_at = null
  let last = null
  for (const m of ms) {
    const t = Date.parse(m.at)
    if (m.dir === 'in' && last === 'out' && ++replies === DIALOG_REPLIES) dialog_at = m.at
    last = m.dir
    if (m.dir === 'in') {
      n_in++
      first_in ??= m.at
      if (any_out && t > Date.parse(any_out)) any_reply = true
      if (first_out && !reply_at && t > Date.parse(first_out)) reply_at = m.at
      prev = { t, kind: 'in' }
      continue
    }
    any_out ??= m.at
    const auto = !!prev && prev.kind !== 'mgr' && t - prev.t <= autoSec * 1000
    if (!auto) first_out ??= m.at
    prev = { t, kind: auto ? 'auto' : 'mgr' }
  }
  return { first_in, first_out, reply_at, any_out, any_reply, n_in, replies, dialog_at }
}

export function monthDays(month) {
  const [y, m] = month.split('-').map(Number)
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)
}

/**
 * @param month 'YYYY-MM'; today 'YYYY-MM-DD' (дни после него — пустые)
 * @param deals [{ id, crm_id, is_repeat, is_ignored, is_unique, created_at, sale_at, revenue, demand_source_id, converter_id }]
 * @param events [{ deal_id, stage_id, entered_at }]; stages { qual, set, held }
 * @param spend [{ day, amount, demand_source_id, converter_id, ad_id }] — кабинет (ad_id) и ручные записи
 * @param dialogs [{ lead_id, first_in, first_out, reply_at }]
 * @param groups { instagram, gis, none } — id источников; { site: [id], wa: [id], profile: [id] } — конвертеры Instagram
 * @returns { month, title, days, rows: [{ section, parent, match, kind, total, byDay }] }
 */
/**
 * Деньги дня → { paid, extra }: факт оплат и доплаты.
 * @param ops   операции выручки дня (revenueOf(...).ops: транзакция Adesk и part; part < 0 — эквайринг)
 * @param firstTx Map проект → id первого платежа клиента по нему (за всю историю)
 */
export function paidSplit(ops, firstTx) {
  let paid = 0
  let extra = 0
  for (const o of ops) {
    const v = Number(o.part) || 0
    const later = v > 0 && o.project_type === 'deal' && o.project_id && firstTx.has(Number(o.project_id)) && firstTx.get(Number(o.project_id)) !== o.id
    if (later) extra += v
    else paid += v
  }
  return { paid: Math.round(paid * 100) / 100, extra: Math.round(extra * 100) / 100 }
}

/** Кто заявка: новый клиент, без двойников; диалоги сделок — по crm_id. Общие для листа и когорт. */
export function leadRules(dialogs, groups) {
  const dialogOf = new Map(dialogs.map((x) => [String(x.lead_id), x]))
  const isNew = (d) => !d.is_repeat && d.is_unique !== false
  // «Без источника» (и пустой источник) — заявка, только если клиент написал 2+ сообщения
  // (владелец 26.11: одно «здравствуйте» и тишина — холодное обращение, не заявка).
  const sourceless = (d) => !d.demand_source_id || d.demand_source_id === groups.none
  const isLead = (d) => isNew(d) && (!sourceless(d) || (dialogOf.get(String(d.crm_id))?.n_in || 0) >= 2)
  return { dialogOf, isNew, sourceless, isLead }
}

export function buildDaily({ month, today, deals, events, stages, spend, dialogs, groups, paid = new Map(), extra = new Map() }) {
  const days = monthDays(month)
  const live = new Set(days.filter((d) => d <= today))
  const inMonth = (d) => d && d.slice(0, 7) === month && live.has(d)
  const counter = () => new Map()
  const add = (m, d, v = 1) => {
    if (inMonth(d)) m.set(d, (m.get(d) || 0) + v)
  }
  const ok = deals.filter((d) => !d.is_ignored)
  const { isNew, isLead, sourceless, dialogOf } = leadRules(dialogs, groups)
  const byId = new Map(ok.map((d) => [d.id, d]))
  const conv = (d, ids) => ids.includes(d.converter_id)

  // Бюджет
  const budget = counter()
  const budgetIg = counter()
  const budgetSite = counter()
  const budgetWa = counter()
  const budgetProfile = counter()
  const ads = new Map() // день → Set(ad)
  for (const s of spend) {
    const v = Number(s.amount) || 0
    if (!v) continue
    add(budget, s.day, v)
    if (s.demand_source_id === groups.instagram) add(budgetIg, s.day, v)
    if (groups.site.includes(s.converter_id)) add(budgetSite, s.day, v)
    if (groups.wa.includes(s.converter_id)) add(budgetWa, s.day, v)
    if (groups.profile.includes(s.converter_id)) add(budgetProfile, s.day, v)
    if (s.ad_id && inMonth(s.day)) {
      if (!ads.has(s.day)) ads.set(s.day, new Set())
      ads.get(s.day).add(s.ad_id)
    }
  }
  const adsCount = new Map([...ads].map(([d, set]) => [d, set.size]))

  // Заявки новых клиентов
  const leads = counter()
  const leadsIg = counter()
  const leadsSite = counter()
  const leadsWa = counter()
  const leadsProfile = counter()
  const leadsGis = counter()
  const leadsNone = counter()
  // Игнор (владелец 25.11): заявки дня, где мы написали (и автоответ тоже), а клиент не ответил вообще.
  const wrote = counter()
  const silent = counter()
  for (const d of ok.filter(isLead)) {
    const at = day(d.created_at)
    add(leads, at)
    const g = dialogOf.get(String(d.crm_id))
    if (g?.any_out) {
      add(wrote, at)
      if (!g.any_reply) add(silent, at)
    }
    if (d.demand_source_id === groups.instagram) add(leadsIg, at)
    if (conv(d, groups.site)) add(leadsSite, at)
    if (conv(d, groups.wa)) add(leadsWa, at)
    if (conv(d, groups.profile)) add(leadsProfile, at)
    if (d.demand_source_id === groups.gis) add(leadsGis, at)
    // Источник не определён вовсе (пустое поле в amoCRM) — тоже «Без источника»: строки листа складываются в итог.
    if (sourceless(d)) add(leadsNone, at)
  }

  // Этапы, продажи, диалоги
  const funnel = () => ({ dialogs: counter(), out: counter(), qual: counter(), set: counter(), held: counter(), sales: counter(), revenue: counter() })
  const N = funnel()
  const P = funnel()
  for (const e of events) {
    const d = byId.get(e.deal_id)
    if (!d) continue
    const F = d.is_repeat ? P : isNew(d) ? N : null
    if (!F) continue
    const at = day(e.entered_at)
    if (e.stage_id === stages.qual) add(F.qual, at)
    if (e.stage_id === stages.set) add(F.set, at)
    if (e.stage_id === stages.held) add(F.held, at)
  }
  for (const d of ok) {
    const F = d.is_repeat ? P : N
    if (d.sale_at) {
      add(F.sales, day(d.sale_at))
      add(F.revenue, day(d.sale_at), Number(d.revenue) || 0)
    }
    if (!d.is_repeat && !isLead(d)) continue
    const g = dialogOf.get(String(d.crm_id))
    if (!g) continue
    // В день заявки, только сделки месяца: «диалоги / заявки» — об одних и тех же сделках.
    if ((g.replies || 0) >= DIALOG_REPLIES) add(F.dialogs, day(d.created_at))
    if (d.is_repeat && g.first_out && (!g.first_in || g.first_out <= g.first_in)) add(F.out, day(g.first_out))
  }

  const sum = (m) => [...m.values()].reduce((a, v) => a + v, 0)
  const rows = []
  const row = (section, parent, match, kind, m, total = sum(m)) => {
    const byDay = {}
    for (const d of days) byDay[d] = live.has(d) ? m.get(d) || 0 : null
    rows.push({ section, parent, match, kind, total, byDay })
  }
  // Отношение двух рядов (конверсия, средний чек, стоимость заявки): по дню и по месяцу.
  const ratio = (section, parent, match, kind, a, b) => {
    const byDay = {}
    for (const d of days) byDay[d] = live.has(d) && b.get(d) ? (a.get(d) || 0) / b.get(d) : null
    rows.push({ section, parent, match, kind, total: sum(b) ? sum(a) / sum(b) : null, byDay })
  }
  const NEW = 'новые клиенты'
  const OLD = 'постоянные клиенты'
  row(NEW, null, 'кол-во бюджета', 'money', budget)
  row(NEW, 'кол-во бюджета', 'Инстаграм', 'money', budgetIg)
  row(NEW, 'кол-во бюджета', 'Таргет сайт', 'money', budgetSite)
  row(NEW, 'кол-во бюджета', 'Таргет вотсап', 'money', budgetWa)
  row(NEW, 'кол-во бюджета', 'Таргет на профиль', 'money', budgetProfile)
  // За месяц — разные объявления с расходом (не сумма по дням).
  row(NEW, null, 'кол-во рекламных объявлений', 'count', adsCount, new Set([...ads.values()].flatMap((x) => [...x])).size)
  ratio(NEW, null, 'стоимость заявки', 'money', budgetIg, leadsIg)
  row(NEW, null, 'кол-во заявок', 'count', leads)
  row(NEW, 'кол-во заявок', 'Инстаграм', 'count', leadsIg)
  row(NEW, 'кол-во заявок', 'Таргет сайт', 'count', leadsSite)
  row(NEW, 'кол-во заявок', 'Таргет вотсап', 'count', leadsWa)
  row(NEW, 'кол-во заявок', 'Таргет на профиль', 'count', leadsProfile)
  row(NEW, 'кол-во заявок', '2гис', 'count', leadsGis)
  row(NEW, 'кол-во заявок', 'Без источника', 'count', leadsNone)
  ratio(NEW, null, 'процент игнора', 'pct', silent, wrote)
  row(NEW, null, 'кол-во состоявшихся диалогов', 'count', N.dialogs)
  ratio(NEW, null, 'конверсия из диалога в квал.лид', 'pct', N.qual, N.dialogs)
  row(NEW, null, 'кол-во квалифицированных лидов', 'count', N.qual)
  ratio(NEW, null, 'конверсия из квал.лидов в назначенные примерки', 'pct', N.set, N.qual)
  row(NEW, null, 'кол-во назначенных примерок', 'count', N.set)
  ratio(NEW, null, 'конверсия из назначенных в состоявшиеся примерки', 'pct', N.held, N.set)
  row(NEW, null, 'кол-во состоявшихся примерок', 'count', N.held)
  ratio(NEW, null, 'конверсия из состоявшихся примерок в продажу', 'pct', N.sales, N.held)
  row(NEW, null, 'кол-во продаж - новые клиенты', 'count', N.sales)
  ratio(NEW, null, 'средний чек', 'money', N.revenue, N.sales)
  row(NEW, null, 'сумма продаж', 'money', N.revenue)
  const paidNew = counter()
  for (const [d, v] of paid) add(paidNew, d, v)
  row(NEW, null, 'сумма факт оплат', 'money', paidNew)
  row(OLD, null, 'кол-во исходящих диалогов', 'count', P.out)
  ratio(OLD, null, 'конверсия из исходящего в состоявшийся диалог', 'pct', P.dialogs, P.out)
  row(OLD, null, 'кол-во состоявшихся диалогов', 'count', P.dialogs)
  ratio(OLD, null, 'конверсия из диалога в квал.лид', 'pct', P.qual, P.dialogs)
  row(OLD, null, 'кол-во квалифицированных лидов', 'count', P.qual)
  ratio(OLD, null, 'конверсия из квал.лида в продажу', 'pct', P.sales, P.qual)
  row(OLD, null, 'кол-во продаж - постоянные клиенты', 'count', P.sales)
  ratio(OLD, null, 'средний чек', 'money', P.revenue, P.sales)
  row(OLD, null, 'сумма продаж', 'money', P.revenue)
  row(OLD, null, 'сумма факт оплат', 'money', counter())
  const extraDays = counter()
  for (const [d, v] of extra) add(extraDays, d, v)
  row('производство', null, 'сумма доплат', 'money', extraDays)
  return { month, title: MONTHS[Number(month.slice(5, 7)) - 1], days, rows }
}
