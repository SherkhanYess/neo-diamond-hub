// Хаб ориентирован на Polygram (владелец 13.12.2026: «забудь про amo»). Здесь чистые функции для
// supabase/functions/polygram-sync:
//   • контроль вебхука: диалог пришёл (conversation.started), а его сообщений нет — вебхук теряет
//     message.received / message.sent (так было 13.12 17:28–19:10), тогда догружаем через API;
//   • этап «Диалог состоялся» двигаем в Polygram (тег категории «Первичная продажа»), а не в amo:
//     хаб решает, что клиент ответил 3+ раза, и запускает сценарий Polygram; сценарий сам проверяет
//     текущий этап и не двигает назад.
// Вебхук — главный источник событий; API — действия и разовая догрузка пропусков, не опрос в цикле.
import { dialogOf, DIALOG_REPLIES } from './daily.js'

/** Через сколько после начала диалога его первое сообщение уже должно было прийти вебхуком. */
export const GAP_GRACE_MS = 3 * 60e3
/** Насколько далеко назад смотрим диалоги без сообщений. */
export const GAP_LOOKBACK_MS = 6 * 3600e3

const ts = (x) => Date.parse(x ?? '')

/**
 * Диалоги, у которых нет ни одного сообщения, хотя вебхук о начале пришёл давно.
 * @param convs [{ conversation_id, received_at, started }]
 * @param withMessages Set conversation_id, у которых есть хоть одно сообщение
 * @returns {{ gaps: string[], since: string|null }} since — самое раннее начало такого диалога
 */
export function messageGaps(convs, withMessages, now) {
  const gaps = []
  let since = null
  for (const c of convs ?? []) {
    if (!c.started) continue
    const t = ts(c.received_at)
    if (!Number.isFinite(t) || now - t < GAP_GRACE_MS || now - t > GAP_LOOKBACK_MS) continue
    if (withMessages.has(c.conversation_id)) continue
    gaps.push(c.conversation_id)
    if (!since || t < ts(since)) since = c.received_at
  }
  return { gaps, since }
}

/**
 * Пора ли запускать сценарий «Диалог состоялся» в Polygram.
 * @param messages [{ at, dir }] — переписка диалога (бот и менеджер — одинаково «мы»)
 * @param since ISO — клиент писал не раньше (старые диалоги сами не трогаем)
 * @returns {{ due: true, replies, dialog_at } | { due: false, why }}
 */
export function dialogDue(messages, since) {
  const ms = (messages ?? []).filter((m) => m && m.at && (m.dir === 'in' || m.dir === 'out'))
  const d = dialogOf(ms)
  if (d.replies < DIALOG_REPLIES) return { due: false, why: 'replies' }
  if (since && !ms.some((m) => m.dir === 'in' && ts(m.at) >= ts(since))) return { due: false, why: 'old' }
  return { due: true, replies: d.replies, dialog_at: d.dialog_at }
}

/** Тело запуска сценария: контакт Polygram по id (точнее всего), иначе по номеру; ключ повтора — диалог. */
export function triggerBody(conv, rule) {
  const contact = conv.contact_id ? { id: String(conv.contact_id) } : conv.phone ? { external_id: String(conv.phone) } : null
  if (!contact) return null
  return { contact, request_id: `${rule}:${conv.conversation_id}`, data: { conversation_id: conv.conversation_id, source: 'infocenter' } }
}

// ── Обращения по диалогам Polygram (шаг 2, владелец 13.12.2026) ─────────────────────────────────────
// Строка deals 'pg:<диалог>' — обращение, у которого нет сделки amo (сбой связки, Polygram её не создал).
// Если сделка amo есть, считается она (источник в неё пишет хаб из Polygram); строка Polygram тогда не нужна.
// Полный переворот (строка Polygram главная, amo — приложение) — вместе с переводом CAPI на Polygram:
// события Meta, касания рекламы и классы квалов в SQL пока берут сделки amo.

/** Рабочее окно отдела продаж по Алматы (0059): 10:00–21:00. */
const ALMATY_MS = 5 * 3600e3
function workStart(firstInMs) {
  const loc = new Date(firstInMs + ALMATY_MS)
  const h = loc.getUTCHours() + loc.getUTCMinutes() / 60 + loc.getUTCSeconds() / 3600
  const day = Date.UTC(loc.getUTCFullYear(), loc.getUTCMonth(), loc.getUTCDate()) - ALMATY_MS
  if (h < 10) return { start: day + 10 * 3600e3, off: true }
  if (h >= 21) return { start: day + 34 * 3600e3, off: true }
  return { start: firstInMs, off: false }
}

/**
 * Скорость первого ответа и диалог по переписке Polygram — то же правило, что refresh_first_response (0059/0061)
 * и «Диалог 3+» (0052): ответ = первое исходящее человека после первого входящего; бот Polygram (исходящее без
 * сотрудника) — не ответ, его время отдельно.
 * @param messages [{ at, dir, bot }]
 */
export function chatStats(messages) {
  const ms = [...(messages ?? [])].filter((m) => m?.at).sort((a, b) => ts(a.at) - ts(b.at))
  const firstIn = ms.find((m) => m.dir === 'in')
  const d = dialogOf(ms)
  const out = { first_in_at: null, first_reply_at: null, bot_reply_at: null, first_response_sec: null, first_response_minutes: null, first_response_offhours: null, reply_at: d.reply_at ?? null, dialog_at: d.dialog_at ?? null }
  if (!firstIn) return out
  const t0 = ts(firstIn.at)
  const human = ms.find((m) => m.dir === 'out' && !m.bot && ts(m.at) >= t0)
  const bot = ms.find((m) => m.dir === 'out' && m.bot && ts(m.at) >= t0)
  const w = workStart(t0)
  out.first_in_at = firstIn.at
  out.first_reply_at = human?.at ?? null
  out.bot_reply_at = bot?.at ?? null
  out.first_response_offhours = w.off
  if (human) {
    out.first_response_sec = Math.max(0, Math.round((ts(human.at) - w.start) / 1000))
    out.first_response_minutes = Math.round(out.first_response_sec / 60)
  }
  return out
}

/**
 * Строка deals для обращения из Polygram.
 * @param conv pg_conversations; parse — inquiry.parseInquiry; brands { neodiamond, taena } — id брендов
 */
export function inquiryDeal(conv, messages, parse, brands) {
  const text = conv.ad_id ? `Реклама WhatsApp (Polygram) · ad_id: ${conv.ad_id}` : conv.first_text ?? ''
  const r = parse(text, 'whatsapp')
  const u = r.utm ?? {}
  return {
    crm_id: `pg:${conv.conversation_id}`,
    pg_conversation_id: conv.conversation_id,
    pg_contact_id: conv.contact_id ?? null,
    brand_id: r.brand === 'taena' ? brands.taena : brands.neodiamond,
    created_at: conv.first_message_at ?? conv.first_inbound_at ?? conv.received_at,
    utm_source: u.utm_source ?? null,
    utm_medium: u.utm_medium ?? null,
    utm_campaign: u.utm_campaign ?? null,
    utm_content: u.utm_content ?? null,
    utm_term: u.utm_term ?? null,
    ad_id: r.adId ?? (conv.ad_id ? String(conv.ad_id) : null),
    ctwa_clid: conv.click_id ?? null,
    wa_phone: conv.phone ?? null,
    is_repeat: false,
    is_unique: true,
    is_ignored: false,
    ...chatStats(messages),
    inquiry: { kind: r.kind, code: r.code, brand: r.brand, entry: r.entry, type: r.type, page: r.page, ad_id: r.adId, ad_short: r.adShort, utm: u },
  }
}
