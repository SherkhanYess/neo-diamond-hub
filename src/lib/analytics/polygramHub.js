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
  // Директ (владелец 22.12.2026): обращения Instagram — тоже из Polygram. Реклама в Директ — конвертер
  // профиля, как было у сделок Директа amo (instagram / direct), а не «Реклама → WhatsApp».
  const ig = /instagram/i.test(conv.channel_type ?? '')
  const r = ig && conv.ad_id ? { ...parse('', 'direct'), adId: String(conv.ad_id), utm: { utm_source: 'instagram', utm_medium: 'direct', utm_term: String(conv.ad_id) } } : parse(ig ? conv.first_text ?? '' : text, ig ? 'direct' : 'whatsapp')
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

// ── Этапы из тегов Polygram (шаг 3, владелец 17.12.2026) ─────────────────────────────────────────────
// Менеджеры ставят этапы тегами категории «Первичная продажа», а в amo они не доходят. Тег → этап хаба
// (те же, что этапы amo в integrations.amocrm.config.status_stage). «Сделка успешна» и «Договор
// подписан» → «Продажа»: продажа считается только по выигранной сделке amo (там сумма), но ступени ниже
// (квал, встречи) тег продажи засчитывает.
export const STAGE_CATEGORY = 'Первичная продажа'
export const TAG_STAGE = {
  'Квалификация пройдена': 'Квалифицирован',
  'Встреча назначена': 'Встреча назначена',
  'Встреча проведена': 'Встреча состоялась',
  'Договор подписан': 'Продажа',
  'Сделка успешна': 'Продажа',
}
const ALMATY = 5 * 3600e3
/**
 * Дата отметки. Ночные отметки считаем (владелец 21.12.2026; раньше ночные пачки пропускали и теряли встречи).
 * Поставили с полуночи до 06:00 по Алматы — это итоги прошедшего рабочего дня, поэтому 23:59 предыдущего дня.
 */
export function markAt(iso) {
  const local = new Date(Date.parse(iso) + ALMATY)
  if (local.getUTCHours() >= 6) return iso
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - 60e3 - ALMATY).toISOString()
}

/**
 * События tag.added → строки pg_stage_marks. convs — строки pg_conversations этих контактов
 * ({ conversation_id, contact_id, lead_id, first_message_at }); pgDeals — Map conversation_id → crm_id 'pg:…'.
 * Сделка — из диалога события, иначе последний диалог контакта со сделкой.
 */
export function stageMarks(events, convs, pgDeals) {
  const byConv = new Map(convs.map((c) => [c.conversation_id, c]))
  const byContact = new Map()
  for (const c of [...convs].sort((a, b) => String(b.first_message_at ?? '').localeCompare(String(a.first_message_at ?? '')))) {
    if (!byContact.has(c.contact_id)) byContact.set(c.contact_id, [])
    byContact.get(c.contact_id).push(c)
  }
  const pick = (list) => {
    for (const c of list) {
      if (c?.lead_id) return { lead_id: Number(c.lead_id), pg_crm_id: null }
      const pg = c && pgDeals.get(c.conversation_id)
      if (pg) return { lead_id: null, pg_crm_id: pg }
    }
    return { lead_id: null, pg_crm_id: null }
  }
  return events
    .filter((e) => e.category === STAGE_CATEGORY && TAG_STAGE[e.tag])
    .map((e) => {
      let target = pick((e.conversation_ids ?? []).map((id) => byConv.get(id)))
      if (!target.lead_id && !target.pg_crm_id) target = pick(byContact.get(e.contact_id) ?? [])
      return { event_id: e.id, contact_id: e.contact_id, tag: e.tag, stage_name: TAG_STAGE[e.tag], at: markAt(e.at), backfill: false, ...target }
    })
}

/**
 * Сделка amo для диалога Instagram: обе интеграции видят одно первое сообщение с разницей в несколько секунд.
 * firsts — crm_lead_first_in ({ lead_id, at, origin }). Больше одной подходящей — не привязываем.
 */
export function directLead(conv, firsts, windowMs = 30e3) {
  const t = Date.parse(conv.first_inbound_at ?? conv.first_message_at ?? '')
  const hit = firsts.filter((f) => /^instagram/i.test(f.origin ?? '') && Math.abs(Date.parse(f.at) - t) <= windowMs)
  return hit.length === 1 ? Number(hit[0].lead_id) : null
}

/** Ступени для сделки хаба без amo: этап и все ниже него, кроме «Продажи» (её даёт только amo с суммой). */
export function ladderStages(stageName, stages) {
  const top = stages.find((s) => s.name === stageName)
  if (!top) return []
  return stages
    .filter((s) => s.sort_order <= top.sort_order && s.sort_order >= 2 && !s.is_sale && s.name !== 'Продажа')
    .map((s) => s.name)
}

// ── Карточка клиента из сценария Polygram (0072, владелец 22.12.2026) ──────────────────────────────────
// Сценарий на тег этапа шлёт поля карточки и сотрудника. Пустая переменная приходит своим именем
// («$contact.custom.povod») или пустой строкой — это «не заполнено».
const blank = (v) => {
  const s = String(v ?? '').trim()
  return !s || s.startsWith('$') || s === 'null' ? null : s.slice(0, 200)
}
export function cardPayload(b = {}) {
  const contact_id = blank(b.contact_id)
  if (!contact_id || !/^[a-z0-9]{10,40}$/i.test(contact_id)) return null
  return {
    contact_id,
    conversation_id: blank(b.conversation_id),
    tag: blank(b.tag),
    actor: blank(b.actor),
    card: { city: blank(b.city), qual_when: blank(b.qual_when), povod: blank(b.povod), otkuda: blank(b.otkuda) },
  }
}

// ── Повторные продажи (владелец 22.12.2026: «бери из Polygram») ─────────────────────────────────────────
// Постоянный клиент пишет в тот же чат, что и в первый раз, поэтому каждый заход — своя строка хаба
// 'pgr:<контакт>:<дата первого этапа>' (is_repeat). Заход открыт, пока нет продажи или «Закрыто не реализовано».
export const REPEAT_CATEGORY = 'Повторные продажи'
export const REPEAT_CLOSE = 'Закрыто не реализовано'
const almatyDate = (iso) => new Date(Date.parse(iso) + 5 * 3600e3).toISOString().slice(0, 10)
/**
 * events — tag.added категории «Повторные продажи» одного контакта ({ id, tag, at }), cycles — уже заведённые
 * заходы { crm_id, created_at, closed } по возрастанию. Отдаёт отметки этапов с crm_id захода и новые заходы.
 */
export function repeatMarks(contactId, events, cycles) {
  const list = cycles.map((c) => ({ ...c }))
  const marks = []
  const created = []
  for (const e of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    let open = [...list].reverse().find((c) => !c.closed && c.created_at <= e.at)
    if (e.tag === REPEAT_CLOSE || e.tag === 'Сделка успешна') {
      if (!open && e.tag === REPEAT_CLOSE) continue
    }
    if (!TAG_STAGE[e.tag] && e.tag !== REPEAT_CLOSE) continue
    if (!open) {
      const id = `pgr:${contactId}:${almatyDate(e.at)}`
      // Повторный прогон тех же событий: заход уже заведён — это он.
      open = list.find((c) => c.crm_id === id && !c.closed)
      if (!open) {
        open = { crm_id: list.some((c) => c.crm_id === id) ? `${id}-${e.at.slice(11, 16).replace(':', '')}` : id, created_at: e.at, closed: false }
        list.push(open)
        created.push(open)
      }
    }
    if (TAG_STAGE[e.tag]) marks.push({ event_id: e.id, contact_id: contactId, tag: e.tag, stage_name: TAG_STAGE[e.tag], at: markAt(e.at), backfill: false, lead_id: null, pg_crm_id: open.crm_id })
    if (e.tag === REPEAT_CLOSE || e.tag === 'Сделка успешна') open.closed = true
  }
  return { marks, created }
}
