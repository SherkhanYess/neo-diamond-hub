// Астана без Kelesu (0055): входящее с рекламой из Cloud API → сделка amoCRM и что в неё записать.
// Сделка — та, где хаб видит входящее сообщение этого человека в пределах ±3 минут (Wazzup кладёт чат
// в сделку, иногда в старую), иначе созданная в пределах ±10 минут; иначе не нашли (повтор, потом not_found).
// Пишем только пустые поля — как Kelesu в Алматы (теперь Polygram, analytics/polygram.js): «ID объявления Meta», «CTWA», «Код обращения», тег номера.
export const CHAT_WINDOW_MS = 3 * 60e3
export const CREATE_WINDOW_MS = 10 * 60e3
export const FIELDS = { ad: 421871, ctwa: 422091, code: 424891 }

const ts = (x) => (typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(String(x).replace(' ', 'T').replace(/\+00$/, 'Z')))

/**
 * @param at время входящего (ISO)
 * @param leads [{ id, created_at (сек или ISO), is_deleted }]
 * @param chatIns [{ lead_id, at }] — входящие сообщения этих сделок из crm_chat_events
 * @returns { lead_id, how } | null
 */
export function pickLead({ at, leads, chatIns }) {
  const t = ts(at)
  const live = leads.filter((l) => !l.is_deleted)
  const ids = new Set(live.map((l) => Number(l.id)))
  let best = null
  for (const c of chatIns) {
    if (!ids.has(Number(c.lead_id))) continue
    const d = Math.abs(ts(c.at) - t)
    if (d <= CHAT_WINDOW_MS && (!best || d < best.d)) best = { lead_id: Number(c.lead_id), how: 'chat', d }
  }
  if (best) return { lead_id: best.lead_id, how: best.how }
  for (const l of live) {
    const d = Math.abs(ts(l.created_at) - t)
    if (d <= CREATE_WINDOW_MS && (!best || d < best.d)) best = { lead_id: Number(l.id), how: 'created', d }
  }
  return best ? { lead_id: best.lead_id, how: best.how } : null
}

/** Что записать в сделку: только пустые поля; тег номера, если его нет. */
export function planFor(lead, row, tag) {
  const val = (id) => (lead.custom_fields_values || []).find((f) => f.field_id === id)?.values?.[0]?.value
  const want = { [FIELDS.ad]: row.ad_id, [FIELDS.ctwa]: row.ctwa_clid, [FIELDS.code]: row.ad_id ? `[ad·${row.ad_id}]` : null }
  const set = {}
  const keep = {}
  for (const [id, v] of Object.entries(want)) {
    if (!v) continue
    const cur = val(Number(id))
    if (cur == null || cur === '') set[id] = String(v)
    else keep[id] = String(cur)
  }
  const tags = (lead._embedded?.tags || []).map((t) => String(t.name).replace(/\s/g, ''))
  return { set, keep, tag: tag && !tags.includes(tag.replace(/\s/g, '')) ? tag : null }
}
