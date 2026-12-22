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

/**
 * Номера WhatsApp каналов Polygram, у которых в названии нет цифр. Астану подключили 17.12.2026 как «WA Astana»:
 * без этой таблицы её сделкам ставился номер Алматы — и события Meta уходили в набор данных Алматы.
 */
export const CHANNEL_NUMBERS = {
  byId: { cmxjbb6yi026rh232ojprrnk0: '77766708505', cmxrom3wy04eitf326bfyf112: '77776908505' },
  byName: { 'wa astana': '77776908505', 'whatsapp: almaty': '77766708505' },
}

/** Номер WhatsApp канала: по id, из названия «WhatsApp: +7 776 670 8505» или по таблице названий → '77766708505'. */
export function channelNumber(name, id) {
  if (id && CHANNEL_NUMBERS.byId[id]) return CHANNEL_NUMBERS.byId[id]
  const d = digits(name)
  if (d.length >= 10) return d
  return CHANNEL_NUMBERS.byName[String(name ?? '').trim().toLowerCase()] ?? null
}

/** Тег номера в сделке — как ставил Kelesu: '+77766708505'. */
export function phoneTag(channelName, channelId) {
  const n = channelNumber(channelName, channelId)
  return n ? `+${n}` : null
}

/**
 * origin для crm_chat_events: 'polygram.wa.77766708505' — номер нужен, чтобы знать шоурум
 * (siteClick.showroomOf) и канал (inquiry.channelOf: всё, что не Директ, — WhatsApp).
 */
export function originOf(channelType, channelName, channelId) {
  const t = String(channelType ?? '').toUpperCase()
  if (t === 'WHATSAPP') return `polygram.wa.${channelNumber(channelName, channelId) ?? 'unknown'}`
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
  const tag = phoneTag(conv.channel_name, conv.channel_id)
  const has = (lead?._embedded?.tags || []).some((t) => String(t.name).replace(/\s/g, '') === tag)
  return { set, tag: tag && !has ? tag : null }
}

/** Сделку Polygram по Директу / Telegram хаб не считает: Директ уже приходит своей сделкой amoCRM. */
export function ignoredPolygramLead(name) {
  return /^Обращение: .*\((Instagram|Telegram|TikTok)\)\s*$/.test(String(name ?? ''))
}

// ── Сделку создаёт хаб (владелец 13.12.2026) ─────────────────────────────────────────────────────
// Polygram создаёт сделку только новому клиенту и только пока жива его связка с amoCRM. Повторный
// клиент по рекламе и все обращения во время сбоя связки (13.12 03:11 доступ к amo отозван) остаются
// без сделки — тогда реклама не считается, а CAPI «Диалог 3+» не уходит. Как было при Kelesu, у такого
// рекламного обращения должна быть своя открытая сделка: если её нет через HUB_LEAD_AFTER_MS, хаб
// создаёт её сам (Первичная → «Новая заявка»), дальше поля пишутся обычным convPlan.

/** Сколько ждём сделку от Polygram, прежде чем создать её самим. */
export const HUB_LEAD_AFTER_MS = 15 * 60e3
export const HUB_PIPELINE = 9907362 // Первичная продажа
export const HUB_STATUS = 86428934 // Новая заявка

/**
 * Нужна ли сделка от хаба.
 * mode: 'ads' — только рекламные обращения (есть ad_id или click_id); 'all' — ещё и любой новый клиент,
 * у которого в amo нет ни одной сделки; иначе выключено.
 * hit — результат pickConvLead: null (сделок нет) или how='last' (только закрытые) → своей открытой нет.
 * @returns {'no'|'wait'|'create'}
 */
export function hubLeadDue({ conv, hit, now, mode }) {
  if (mode !== 'ads' && mode !== 'all') return 'no'
  if (String(conv?.channel_type ?? '').toUpperCase() !== 'WHATSAPP') return 'no'
  if (conv.started_by !== 'customer') return 'no'
  const noLead = !hit
  const closedOnly = hit?.how === 'last'
  if (!noLead && !closedOnly) return 'no'
  const ad = !!(conv.ad_id || conv.click_id)
  if (!ad && !(mode === 'all' && noLead)) return 'no'
  const t = Date.parse(conv.first_message_at ?? conv.received_at)
  if (!Number.isFinite(t)) return 'wait'
  return now - t >= HUB_LEAD_AFTER_MS ? 'create' : 'wait'
}

const last10 = (s) => digits(s).slice(-10)

/** Контакт amo с этим телефоном (поле PHONE, сравнение по последним 10 цифрам). */
export function pickPhoneContact(contacts, phone) {
  const p = last10(phone)
  if (p.length < 10) return null
  const hit = (contacts ?? []).find((c) =>
    (c.custom_fields_values ?? []).some((f) => f.field_code === 'PHONE' && (f.values ?? []).some((v) => last10(v.value) === p))
  )
  return hit ? Number(hit.id) : null
}

// amoCRM обрезает название на эмодзи (символы вне BMP) — убираем их и невидимые знаки.
const cleanName = (name, phone) =>
  String(name ?? '').replace(/[\u{10000}-\u{10FFFF}\u2600-\u27BF\u200B-\u200F\u2060-\u206F\uFE0F]/gu, '').replace(/\s+/g, ' ').trim() || `+${digits(phone)}`

/** Новый контакт amo: имя из Polygram (или номер) и телефон. */
export function hubContactPayload(name, phone) {
  return {
    name: cleanName(name, phone),
    custom_fields_values: [{ field_code: 'PHONE', values: [{ value: `+${digits(phone)}`, enum_code: 'WORK' }] }],
  }
}

/** Сделка от хаба — названа как у Polygram, тег номера сразу. */
export function hubLeadPayload({ name, phone, contactId, channelName, status = HUB_STATUS }) {
  const tag = phoneTag(channelName)
  return {
    name: `Обращение: ${cleanName(name, phone)} (WhatsApp)`,
    pipeline_id: HUB_PIPELINE,
    status_id: status,
    _embedded: { contacts: [{ id: Number(contactId) }], ...(tag ? { tags: [{ name: tag }] } : {}) },
  }
}

/** Примечание: та же ссылка, что ставит Polygram (её понимает convIdOfNote), и почему сделку создал хаб. */
export function hubLeadNote(convId, adId) {
  return [
    `Сделку создал инфоцентр: Polygram её не создал (повторный клиент или сбой связки Polygram → amoCRM).`,
    adId ? `Обращение из рекламы, ID объявления: ${adId}.` : null,
    `Диалог в Polygram: https://polygram.chat/inbox?conversation=${convId}`,
  ].filter(Boolean).join('\n')
}
