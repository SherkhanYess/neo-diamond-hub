import { qualClass } from './qualClass.js'
// Повторные клиенты с рекламы (владелец 09.12.2026): касание объявления у клиента, у которого уже
// есть сделка, — лид этого объявления, как «начатая переписка» в Meta: засчитываем, только если
// человек 7+ дней ничего не писал и ему не писали (prev_msg_at — последнее сообщение за 7 дней,
// из SQL ad_touches, 0053), и не чаще раза в 7 дней на сделку (пачка обращений с разных объявлений).
// Ответ / диалог 3+ / этапы — первые после касания и до следующего засчитанного касания этой сделки.
// Продажа и выручка остаются на сделке (её объявлении) — здесь их нет.
export const TOUCH_WINDOW_MS = 7 * 86400e3

const ts = (x) => (x ? Date.parse(String(x).replace(' ', 'T').replace(/\+00$/, 'Z')) : null)

/**
 * @param rows [{ deal_id, ad_id, at, kind, prev_msg_at, reply_at, dialog_at, qual_at, set_at, held_at }]
 * @param from, to — границы периода (Date / ISO); касания до from нужны только для окна 7 дней
 * @returns засчитанные касания периода: [{ deal_id, ad_id, at, kind, replied, dialog, qual, set, held }]
 */
export function countedTouches(rows, { from, to }) {
  const lo = ts(from)
  const hi = ts(to)
  const sorted = [...rows].filter((r) => r.ad_id && ts(r.at) != null).sort((a, b) => ts(a.at) - ts(b.at))
  const counted = []
  const last = new Map()
  for (const r of sorted) {
    const t = ts(r.at)
    if (r.prev_msg_at && t - ts(r.prev_msg_at) < TOUCH_WINDOW_MS) continue
    const prev = last.get(r.deal_id)
    if (prev != null && t - prev < TOUCH_WINDOW_MS) continue
    last.set(r.deal_id, t)
    counted.push(r)
  }
  const next = new Map()
  const bound = new Map()
  for (const r of [...counted].reverse()) {
    bound.set(r, next.get(r.deal_id) ?? Infinity)
    next.set(r.deal_id, ts(r.at))
  }
  const before = (r, x) => x != null && ts(x) < bound.get(r)
  return counted
    .filter((r) => ts(r.at) >= lo && ts(r.at) < hi)
    .map((r) => ({
      deal_id: r.deal_id,
      ad_id: r.ad_id,
      at: r.at,
      kind: r.kind,
      replied: before(r, r.reply_at),
      dialog: before(r, r.dialog_at),
      qual: before(r, r.qual_at),
      qual_class: qualClass(r.qual_when),
      set: before(r, r.set_at),
      held: before(r, r.held_at),
    }))
}

/** Засчитанные касания → по объявлению: { returned, replied, dialogs, quals, set, held }. */
export function touchesByAd(touches) {
  const m = new Map()
  for (const t of touches) {
    const c = m.get(t.ad_id) ?? { returned: 0, replied: 0, dialogs: 0, quals: 0, quals_a: 0, quals_b: 0, set: 0, held: 0 }
    c.returned++
    if (t.replied) c.replied++
    if (t.dialog) c.dialogs++
    if (t.qual) {
      c.quals++
      if (t.qual_class === 'A') c.quals_a++
      else if (t.qual_class === 'B') c.quals_b++
    }
    if (t.set) c.set++
    if (t.held) c.held++
    m.set(t.ad_id, c)
  }
  return m
}
