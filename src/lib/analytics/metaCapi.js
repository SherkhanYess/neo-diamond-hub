// Conversions API for Business Messaging (Meta): этапы хаба → события по ctwa_clid.
// Meta принимает event_time не старше 7 дней до отправки; если в пачке есть хоть одно
// более старое событие, отклоняется вся пачка, поэтому берём с запасом в час.
// Из списка событий business_messaging встреч нет: «Встреча назначена» = AddToCart,
// «Встреча состоялась» = InitiateCheckout (порядок воронки Meta: … → корзина → оформление → покупка).
import { dialogOf, DIALOG_REPLIES } from './daily.js'

export const CAPI_MAX_AGE_MS = 7 * 86400e3 - 3600e3

export const CAPI_DEFAULT_EVENTS = {
  'Квалифицирован': 'QualifiedLead',
  'Встреча назначена': 'AddToCart',
  'Встреча состоялась': 'InitiateCheckout',
  'Продажа': 'Purchase',
  'Диалог 3+': 'LeadSubmitted',
}

// «Диалог 3+» — не этап воронки, а правило «Аналитики дохода» (dialogOf): клиент ответил 3+ раза,
// подряд идущие сообщения клиента = 1 ответ, самое первое не считается. Время события — третий ответ.
// У пачки перезагрузки WhatsApp (is_reload) старая переписка первых 15 минут не считается (как в dialogStage.js).
export const CAPI_DIALOG_STAGE = 'Диалог 3+'
const RELOAD_MS = 15 * 60000
export function dialogStageRow(deal, messages) {
  const ms = deal.is_reload ? messages.filter((m) => Date.parse(m.at) > Date.parse(deal.created_at) + RELOAD_MS) : messages
  const d = dialogOf(ms)
  if (d.replies < DIALOG_REPLIES || !d.dialog_at) return null
  return { crm_id: String(deal.crm_id), ctwa_clid: deal.ctwa_clid, wa_phone: deal.wa_phone, revenue: null, stage: CAPI_DIALOG_STAGE, entered_at: d.dialog_at }
}

// Номер WhatsApp сделки — по тегу номера («+77766708505»: ставил Kelesu, с 12.12.2026 — хаб по Polygram). Без тега не шлём:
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
