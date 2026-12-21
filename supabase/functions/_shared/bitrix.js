// Производство из Битрикс24 в Polygram (владелец 18.12.2026).
// Сделки воронки «Производство» (CATEGORY_ID 2) создают и двигают производственники в Битриксе.
// Хаб только читает Битрикс: этап сделки → тег категории «Производство» у клиента Polygram
// (по телефону), поля заказа → список «Заказы Битрикс» в карточке клиента.
export const PROD_CATEGORY = '2'
export const PG_CATEGORY = 'Производство'

// Наш собственный WhatsApp: в Битриксе он записан вторым номером у части клиентов — по нему не ищем.
const OWN_PHONES = ['77766708505']

// Битрикс хранит телефоны как попало: 8 701…, +7 (701)…, 701… — Polygram сравнивает цифры.
// Иностранные номера берём, только если они записаны с кодом страны.
export function normPhone(v) {
  let d = String(v ?? '').replace(/\D/g, '')
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1)
  if (d.length === 10 && d[0] === '7') d = '7' + d
  if (OWN_PHONES.includes(d)) return null
  if (d.length === 11 && d[0] === '7') return '+' + d
  return String(v ?? '').trim()[0] === '+' && d.length >= 10 && d.length <= 15 ? '+' + d : null
}

export function phonesOf(contact) {
  const out = []
  for (const p of contact?.PHONE ?? []) {
    const n = normPhone(p?.VALUE)
    if (n && !out.includes(n)) out.push(n)
  }
  return out
}

// Поля заказа для карточки: ключ колонки списка → поле сделки Битрикса.
export const CARD_FIELDS = [
  ['type', 'Тип украшения', 'UF_CRM_1759665859738'],
  ['model', 'Модель', 'UF_CRM_1759690067261'],
  ['metal', 'Цвет золота', 'UF_CRM_1759690191871'],
  ['probe', 'Проба', 'UF_CRM_1759690257486'],
  ['size', 'Размер', 'UF_CRM_1759671963209'],
  ['carat', 'Каратность', 'UF_CRM_1762420336106'],
  ['carat_pair', 'Каратность (серьги)', 'UF_CRM_1767366651113'],
  ['carat_text', 'Караты (серьги/пусеты)', 'UF_CRM_1767366455513'],
  ['engraving', 'Гравировка', 'UF_CRM_1762421821873'],
  ['deadline', 'Дедлайн', 'UF_CRM_1762421778737'],
]

// Значение поля сделки как текст: списки — названия вариантов, даты — ДД.ММ.ГГГГ.
export function fieldText(value, meta) {
  const vals = (Array.isArray(value) ? value : [value]).filter((v) => v !== null && v !== undefined && v !== '' && v !== false)
  if (!vals.length) return ''
  if (meta?.type === 'enumeration') {
    const byId = new Map((meta.items ?? []).map((i) => [String(i.ID), i.VALUE]))
    return vals.map((v) => byId.get(String(v))).filter((v) => v && v !== '-').join(', ')
  }
  if (meta?.type === 'date' || meta?.type === 'datetime') {
    const m = String(vals[0]).match(/^(\d{4})-(\d{2})-(\d{2})/)
    return m ? `${m[3]}.${m[2]}.${m[1]}` : ''
  }
  const s = vals.map(String).join(', ').trim()
  return s === '-' ? '' : s
}

export function money(v) {
  const n = Math.round(Number(v) || 0)
  return n ? n.toLocaleString('ru-RU').replace(/ /g, ' ') + ' ₸' : ''
}

// Запись списка «Заказы Битрикс»: id — номер сделки (уникальная колонка).
export function buildCard(deal, stageName, fields, portal) {
  const card = {
    id: String(deal.ID),
    title: String(deal.TITLE ?? '').trim(),
    stage: stageName ?? '',
    sum: money(deal.OPPORTUNITY),
  }
  for (const [key, , uf] of CARD_FIELDS) card[key] = fieldText(deal[uf], fields?.[uf])
  card.url = `https://${portal}/crm/deal/details/${deal.ID}/`
  return card
}

// Отпечаток того, что видно в карточке: не гоняем workflow, если ничего не поменялось.
export function cardHash(card) {
  const s = JSON.stringify(card)
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

// Исходящий вебхук Битрикса шлёт form-urlencoded: event, data[FIELDS][ID], auth[application_token].
export function parseBitrixEvent(params) {
  const get = (k) => params.get(k) ?? ''
  return {
    event: get('event').toUpperCase(),
    dealId: get('data[FIELDS][ID]'),
    token: get('auth[application_token]'),
  }
}

// Сверка (раз в 5 минут): какие сделки производства догнать, если событие Битрикса потерялось.
// deal — { ID, STAGE_ID }, log — строка b24_deals (что уже передано) или undefined.
const HOUR = 3600e3
export function needSync(deal, log, now = Date.now()) {
  if (!log) return true
  if (log.stage_id !== deal.STAGE_ID) return true
  const age = now - Date.parse(log.updated_at)
  // Клиента ещё не было в Polygram или тег не встал — пробуем раз в час; карточка не записалась — раз в 6 часов.
  if (log.tag_stage_id !== deal.STAGE_ID) return age > HOUR
  return !!log.last_error && age > 6 * HOUR
}
