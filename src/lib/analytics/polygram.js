// Polygram вместо Kelesu (владелец 12.12.2026): WhatsApp Алматы +7 776 670 8505 теперь в Polygram.
//
// Polygram в amoCRM только создаёт сделку «Обращение: Имя (Канал)» и примечание со ссылкой на диалог
// («Диалог в Polygram: https://polygram.chat/inbox?conversation=<id>»). Сообщений, рекламы, тега номера и
// «Кода обращения» он в amoCRM не пишет — это делал Kelesu. Теперь то же делает хаб:
//   вебхук polygram-hook → pg_conversations / pg_messages → amocrm-sync (syncPolygram):
//     1. диалог → сделка amoCRM (примечание со ссылкой, иначе по времени, иначе последняя открытая);
//     2. сообщения WhatsApp → crm_chat_events (диалоги, скорость ответа, «Диалог состоялся»);
//     3. реклама и код обращения → поля сделки, как Kelesu: «ID объявления Meta», «CTWA», тег номера,
//        «Код обращения» — сырым текстом, дальше его разбирает amocrm-hook (UTM, источник, crm_inquiries).
// Здесь чистые функции; сеть — в supabase/functions/polygram-hook и amocrm-sync.

export const FIELDS = { ad: 421871, ctwa: 422091, code: 424891 }
/** Сделка, созданная по времени первого сообщения: не дальше стольких мс. */
export const CREATE_WINDOW_MS = 10 * 60e3
const WON = 142
const LOST = 143

const digits = (s) => String(s ?? '').replace(/\D/g, '')

/** Номер WhatsApp канала из названия «WhatsApp: +7 776 670 8505» → '77766708505'. */
export function channelNumber(name) {
  const d = digits(name)
  return d.length >= 10 ? d : null
}

/** Тег номера в сделке — как ставил Kelesu: '+77766708505'. */
export function phoneTag(channelName) {
  const n = channelNumber(channelName)
  return n ? `+${n}` : null
}

/**
 * origin для crm_chat_events: 'polygram.wa.77766708505' — номер нужен, чтобы знать шоурум
 * (siteClick.showroomOf) и канал (inquiry.channelOf: всё, что не Директ, — WhatsApp).
 */
export function originOf(channelType, channelName) {
  const t = String(channelType ?? '').toUpperCase()
  if (t === 'WHATSAPP') return `polygram.wa.${channelNumber(channelName) ?? 'unknown'}`
  if (t === 'INSTAGRAM') return 'polygram.instagram'
  return `polygram.${t.toLowerCase() || 'unknown'}`
}

/** id диалога из примечания Polygram в сделке. */
export function convIdOfNote(text) {
  const m = String(text ?? '').match(/polygram\.chat\/inbox\?conversation=([a-z0-9]+)/i)
  return m ? m[1] : null
}

/**
 * Вебхук Polygram → строки для pg_conversations / pg_messages. Текст сообщений не храним,
 * первый текст диалога — только до записи «Кода обращения» (потом обнуляется).
 * @returns {{ conversation?: object, message?: object } | null}
 */
export function hookRows(type, p) {
  if (!p || typeof p !== 'object') return null
  if (type === 'conversation.started') {
    const src = p.source ?? null
    return {
      conversation: {
        conversation_id: p.conversation_id,
        channel_id: p.channel_id ?? null,
        channel_type: p.channel_type ?? null,
        contact_id: p.contact_id ?? null,
        phone: digits(p.contact?.phone) || null,
        first_message_at: p.first_message_at ?? null,
        first_inbound_at: p.first_inbound_at ?? null,
        started_by: p.started_by ?? null,
        ad_id: src?.ad_id ? String(src.ad_id) : src?.utm?.ad_id ? String(src.utm.ad_id) : null,
        click_id: src?.click_id ? String(src.click_id) : null,
        utm: src?.utm ?? null,
        first_text: p.first_inbound_text ? String(p.first_inbound_text).slice(0, 500) : null,
        started_event_at: p.occurred_at ?? new Date().toISOString(),
      },
    }
  }
  if (type === 'message.received' || type === 'message.sent') {
    if (!p.message_id || !p.conversation_id) return null
    const dir = type === 'message.received' ? 'in' : 'out'
    return {
      message: {
        message_id: p.message_id,
        conversation_id: p.conversation_id,
        channel_id: p.channel_id ?? null,
        channel_type: p.channel_type ?? null,
        contact_id: p.contact_id ?? null,
        phone: digits(p.contact?.phone) || null,
        dir,
        at: p.sent_at ?? p.occurred_at,
        sender_user_id: p.sender_user_id ?? null,
        // Исходящее без сотрудника — сценарий, автоответ или API: не ответ менеджера.
        bot: dir === 'out' && !p.sender_user_id,
        message_type: p.message_type ?? null,
      },
    }
  }
  return null
}

/** Сообщение из API Polygram (GET /public/conversations/{id}/messages) → строка pg_messages. */
export function apiMessageRow(m, conv) {
  const dir = m.direction === 'inbound' ? 'in' : 'out'
  const sender = m.sender?.user_id ?? null
  return {
    message_id: m.id,
    conversation_id: m.conversation_id ?? conv?.id,
    channel_id: m.channel_id ?? conv?.channel_id ?? null,
    channel_type: conv?.channel_type ?? null,
    contact_id: conv?.contact?.id ?? null,
    phone: digits(conv?.contact?.external_id) || null,
    dir,
    at: m.sent_at ?? m.created_at,
    sender_user_id: sender,
    bot: dir === 'out' && !sender,
    message_type: m.type ?? null,
  }
}

const ts = (x) => (typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(String(x)))

/**
 * Сделка amoCRM для диалога Polygram.
 * @param leads [{ id, created_at (сек), status_id, is_deleted }] — сделки контакта
 * @param noteConv Map<leadId, convId[]> — id диалогов из примечаний Polygram
 * @returns {{ lead_id, how } | null}  how: note / created / open / last
 */
export function pickConvLead({ convId, firstAt, leads, noteConv = new Map() }) {
  const live = (leads ?? []).filter((l) => !l.is_deleted)
  if (!live.length) return null
  for (const l of live) if ((noteConv.get(Number(l.id)) ?? []).includes(convId)) return { lead_id: Number(l.id), how: 'note' }
  const t = firstAt ? ts(firstAt) : NaN
  if (Number.isFinite(t)) {
    let best = null
    for (const l of live) {
      const d = Math.abs(ts(l.created_at) - t)
      if (d <= CREATE_WINDOW_MS && (!best || d < best.d)) best = { lead_id: Number(l.id), d }
    }
    if (best) return { lead_id: best.lead_id, how: 'created' }
  }
  const byNew = [...live].sort((a, b) => ts(b.created_at) - ts(a.created_at))
  const open = byNew.find((l) => l.status_id !== WON && l.status_id !== LOST)
  if (open) return { lead_id: Number(open.id), how: 'open' }
  return { lead_id: Number(byNew[0].id), how: 'last' }
}

/**
 * Что записать в сделку по началу диалога. Как Kelesu: «ID объявления Meta» и «CTWA» — только в пустые
 * поля, тег номера — если его нет. «Код обращения» — сырой текст (реклама или первое сообщение с кодом),
 * его разберёт amocrm-hook; пишем, только если текст что-то даёт (parse — inquiry.parseInquiry).
 */
export function convPlan(lead, conv, parse, attributable) {
  const val = (id) => (lead?.custom_fields_values || []).find((f) => f.field_id === id)?.values?.[0]?.value
  const set = {}
  if (conv.ad_id && !val(FIELDS.ad)) set[FIELDS.ad] = String(conv.ad_id)
  if (conv.click_id && !val(FIELDS.ctwa)) set[FIELDS.ctwa] = String(conv.click_id)
  let text = null
  if (conv.ad_id) text = `Реклама WhatsApp (Polygram) · ad_id: ${conv.ad_id}`
  else if (conv.first_text) {
    const r = parse(conv.first_text, 'whatsapp')
    if (attributable(r.kind)) text = conv.first_text
  }
  if (text) set[FIELDS.code] = text
  const tag = phoneTag(conv.channel_name)
  const has = (lead?._embedded?.tags || []).some((t) => String(t.name).replace(/\s/g, '') === tag)
  return { set, tag: tag && !has ? tag : null }
}

/** Сделку Polygram по Директу / Telegram хаб не считает: Директ уже приходит своей сделкой amoCRM. */
export function ignoredPolygramLead(name) {
  return /^Обращение: .*\((Instagram|Telegram|TikTok)\)\s*$/.test(String(name ?? ''))
}
