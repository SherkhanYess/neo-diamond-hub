// Карточка клиента в Polygram заполняется сама (владелец 23.12.2026: «Polygram не считывает код и не ставит
// источник — хаб тоже не видит, кто откуда пришёл»). Раньше это делал Kelesu/хаб в сделке amo; в Polygram никто.
//
// Хаб уже знает источник обращения (код [N·…], объявление Meta, Директ, сайт) — после разбора он пишет его
// в карточку: «Конвертер» (те же варианты, что в amo), «Источник (хаб)» — понятной строкой, «Город заказа» —
// по номеру, на который написал клиент. Пишется только в пустые поля: выбор менеджера не перебиваем.
// Запись идёт сценарием Polygram «Хаб: источник в карточку» (публичного метода записи поля нет):
// хаб запускает его с данными → сценарий шлёт их в polygram-card вместе с текущими значениями полей →
// функция возвращает только то, что можно записать → Polygram сохраняет ответ в поля.
//
// Встреча: на тег «Встреча назначена» сценарий спрашивает у менеджера дату и время (форма Polygram) —
// хаб получает их здесь же (meetingPayload) и кладёт дату и время в карточку.
import { channelNumber } from './polygram.js'

/** Варианты поля «Конвертер» в Polygram (ключ konverter) — как в amo (411029). */
export const KONVERTER = {
  site: 'Сайт (Каталог -> WhatsApp)',
  guide: 'Сайт (Гайд -> WhatsApp)',
  profile: 'Профиль (WhatsApp Bio/Direct)',
  tiktok: 'TikTok-эфир',
  gis: '2GIS',
  ads: 'Таргет. реклама (WhatsApp)',
}

/** Конвертер хаба (converters.name) → вариант поля Polygram; нет пары — null (не пишем). */
export function konverterOf(converterName) {
  switch (String(converterName ?? '').trim()) {
    case 'Реклама → WhatsApp':
    case 'Реклама':
      return KONVERTER.ads
    case 'Профиль (bio, сторис)':
    case 'Профиль':
    case 'Директ':
      return KONVERTER.profile
    case 'Сайт-каталог':
      return KONVERTER.site
    case 'Гайд-каталог':
      return KONVERTER.guide
    case 'Карточка 2ГИС':
      return KONVERTER.gis
    case 'Эфир':
      return KONVERTER.tiktok
    default:
      return null
  }
}

/** Номер WhatsApp → город шоурума (поле «Город заказа»). */
export const LINE_CITY = { '77766708505': 'Алматы', '77776908505': 'Астана' }

export function cityOfChannel(channelType, channelName, channelId) {
  if (String(channelType ?? '').toUpperCase() !== 'WHATSAPP') return null
  return LINE_CITY[channelNumber(channelName, channelId)] ?? null
}

// Кнопки-вопросы WhatsApp Manager (владелец 23.12: «настраивал через вопросы в WhatsApp-менеджере»). Их видит
// любой, кто впервые открыл чат, поэтому текст говорит только «нажал кнопку», а не откуда пришёл.
const ICE_BREAKERS = [
  [/хочу получить каталог!?\s*\(простой вариант\)/i, 'каталог'],
  [/хочу получить ссылку на конструктор/i, 'конструктор'],
  [/хочу получить каталог и ссылку на конструктор/i, 'каталог и конструктор'],
]
export function iceBreakerOf(text) {
  const t = String(text ?? '')
  for (const [re, name] of ICE_BREAKERS) if (re.test(t)) return name
  return null
}

const PAGE = { feed: 'лента', model: 'модель', guide: 'гайд', other: 'сайт' }

/** Подпись входа по UTM — из ENTRIES (inquiry.js): { ib: { source, medium, label } }. */
export function entryLabel(utmSource, utmMedium, entries) {
  for (const e of Object.values(entries ?? {})) if (e.source === utmSource && e.medium === utmMedium) return e.label
  return null
}

/**
 * Строка «Источник (хаб)».
 * @param p { channelType, converterName, adId, adName, utmSource, utmMedium, utmCampaign, utmContent, firstText, entries }
 */
export function sourceLabel(p) {
  const ig = /instagram/i.test(p.channelType ?? '')
  if (p.adId) return `Реклама Meta${ig ? ' → Директ' : ''}: ${p.adName || p.adId}`
  const conv = String(p.converterName ?? '')
  const entry = entryLabel(p.utmSource, p.utmMedium, p.entries)
  if (p.utmMedium === 'site' || conv === 'Сайт-каталог' || conv === 'Гайд-каталог') {
    const page = PAGE[p.utmCampaign] ?? 'сайт'
    // Вход на сайт — ключ ENTRIES в utm_content (ib, is, ia…); nk — код стёрт, вход неизвестен.
    const e = p.entries?.[p.utmContent]
    const from = e && p.utmContent !== 'nk' ? e.label : null
    return `Сайт neodiamond.kz (${page})${from ? ` ← ${from}` : ''}`
  }
  if (ig) return 'Instagram Директ'
  if (entry) return entry
  if (conv === 'Карточка 2ГИС') return '2ГИС · карточка'
  if (conv === 'QR → WhatsApp') return 'Билборд (QR)'
  const btn = iceBreakerOf(p.firstText)
  if (btn) return `Кнопка-вопрос WhatsApp: «${btn}»`
  return 'Без источника: написал сам'
}

/** Что записать в карточку по обращению. Пустое значение не пишем. */
export function cardFill(p) {
  const out = {
    konverter: p.adId ? KONVERTER.ads : konverterOf(p.converterName),
    istochnik: sourceLabel(p),
    gorod: cityOfChannel(p.channelType, p.channelName, p.channelId),
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v))
}

const blank = (v) => v == null || String(v).trim() === '' || /^\$contact\./.test(String(v))

/**
 * Ответ функции polygram-card на запрос сценария «Хаб: источник в карточку».
 * body: { konverter, istochnik, gorod } — что предлагает хаб; cur_* — что уже стоит в карточке.
 * Возвращает { set: { konverter?, istochnik?, gorod_zakaza? } } — только для пустых полей.
 */
export function fillResponse(body = {}) {
  const set = {}
  if (!blank(body.konverter) && blank(body.cur_konverter) && Object.values(KONVERTER).includes(body.konverter)) set.konverter = body.konverter
  if (!blank(body.istochnik) && blank(body.cur_istochnik)) set.istochnik = String(body.istochnik).slice(0, 200)
  if (!blank(body.gorod) && blank(body.cur_gorod) && Object.values(LINE_CITY).includes(body.gorod)) set.gorod_zakaza = body.gorod
  return { set }
}

/** Время встречи в форме — шаг 30 минут с 10:00 до 20:30 (шоурумы работают 10–21). */
export const MEETING_SLOTS = Array.from({ length: 22 }, (_, i) => {
  const m = 600 + i * 30
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
})

/**
 * Встреча из формы сценария: { meeting_date: 'YYYY-MM-DD', meeting_time: 'ЧЧ:ММ' } (время Алматы, UTC+5).
 * @returns {{ at: ISO, date, time, label } | null}
 */
export function meetingPayload(b = {}) {
  const d = String(b.meeting_date ?? '').trim().slice(0, 10)
  const t = String(b.meeting_time ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) return null
  const at = new Date(`${d}T${t}:00+05:00`)
  if (Number.isNaN(at.getTime())) return null
  const [y, m, dd] = d.split('-')
  return { at: at.toISOString(), date: d, time: t, label: `${dd}.${m}.${y} в ${t}` }
}
