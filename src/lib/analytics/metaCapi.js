// Conversions API for Business Messaging (Meta): этапы хаба → события по ctwa_clid.
// Meta принимает event_time не старше 7 дней до отправки; если в пачке есть хоть одно
// более старое событие, отклоняется вся пачка, поэтому берём с запасом в час.
// Из списка событий business_messaging встреч нет: «Встреча назначена» = AddToCart,
// «Встреча состоялась» = InitiateCheckout (порядок воронки Meta: … → корзина → оформление → покупка).
export const CAPI_MAX_AGE_MS = 7 * 86400e3 - 3600e3

export const CAPI_DEFAULT_EVENTS = {
  'Квалифицирован': 'QualifiedLead',
  'Встреча назначена': 'AddToCart',
  'Встреча состоялась': 'InitiateCheckout',
  'Продажа': 'Purchase',
}

// Номер WhatsApp сделки — по тегу Kelesu («+77766708505»). Без тега номера не шлём:
// не знаем, к какому WABA относится клик.
export function waPhoneOf(tags = []) {
  for (const x of tags) {
    const t = String(x?.name ?? x).replace(/[\s()-]/g, '')
    if (/^\+\d{10,15}$/.test(t)) return t
  }
  return null
}

// row: { crm_id, ctwa_clid, wa_phone, revenue, stage, entered_at }
// → { send: true, line, event } | { send: false, why }
export function capiEvent(row, cfg, now = Date.now()) {
  const name = (cfg.events || CAPI_DEFAULT_EVENTS)[row.stage]
  if (!name) return { send: false, why: 'stage' }
  if (!row.ctwa_clid) return { send: false, why: 'no_clid' }
  const line = cfg.lines?.[row.wa_phone]
  if (!line?.dataset || !line?.waba || line.enabled === false) return { send: false, why: 'line' }
  const t = Date.parse(row.entered_at)
  if (!Number.isFinite(t)) return { send: false, why: 'time' }
  if (now - t > CAPI_MAX_AGE_MS) return { send: false, why: 'old' }
  const event_time = Math.min(Math.floor(t / 1000), Math.floor(now / 1000))
  const event = {
    event_name: name,
    event_time,
    event_id: `${row.crm_id}:${name}`,
    action_source: 'business_messaging',
    messaging_channel: 'whatsapp',
    user_data: { whatsapp_business_account_id: String(line.waba), ctwa_clid: String(row.ctwa_clid) },
  }
  if (name === 'Purchase') {
    const value = Number(row.revenue)
    if (!(value > 0)) return { send: false, why: 'no_value' }
    event.custom_data = { currency: 'KZT', value }
  }
  return { send: true, line, event }
}
