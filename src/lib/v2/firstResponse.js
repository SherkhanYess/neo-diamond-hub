// Скорость первого ответа отдела продаж (владелец 09.12.2026). Время считает база (0059):
// first_in_at — первое сообщение клиента, first_reply_at — первый ответ человека,
// bot_reply_at — автоответ Wazzup (не ответ), first_response_sec — рабочие секунды до ответа:
// окно 10:00–21:00 по Алматы, написал вне окна — отсчёт с 10:00 ближайшего утра.
// Чистые функции.

const ALMATY_MS = 5 * 3600e3 // Казахстан — UTC+5 круглый год

// Начало отсчёта: само сообщение в 10:00–21:00, иначе 10:00 ближайшего утра (Алматы).
export function workStart(at) {
  const t = Date.parse(at)
  const loc = new Date(t + ALMATY_MS)
  const h = loc.getUTCHours()
  if (h >= 10 && h < 21) return t
  const day = Date.UTC(loc.getUTCFullYear(), loc.getUTCMonth(), loc.getUTCDate()) + (h >= 21 ? 86400e3 : 0)
  return day + 10 * 3600e3 - ALMATY_MS
}

// Без ответа = прошло больше часа рабочего отсчёта, а человек так и не написал.
const NO_REPLY_AFTER_MS = 3600e3

const median = (xs) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// Считаем диалоги: не служебные сделки, где клиент написал.
export const inScope = (d) => d.first_in_at && !d.is_ignored && !d.is_reload

export function responseStats(deals, now = Date.now()) {
  const ds = deals.filter(inScope)
  const mins = ds.filter((d) => d.first_response_sec != null).map((d) => d.first_response_sec / 60)
  const noReply = ds.filter((d) => d.first_response_sec == null && now - workStart(d.first_in_at) > NO_REPLY_AFTER_MS).length
  const share = (f) => (mins.length ? mins.filter(f).length / mins.length : null)
  return {
    dialogs: ds.length,
    answered: mins.length,
    median: median(mins),
    avg: mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null,
    le5: share((m) => m <= 5),
    gt60: share((m) => m > 60),
    no_reply: noReply,
    no_reply_share: ds.length ? noReply / ds.length : null,
    bot: ds.filter((d) => d.bot_reply_at).length,
  }
}

// Источник для разреза: по конвертеру (как в Маркетинге).
export function sourceOf(d, converters) {
  const name = converters[d.converter_id]?.name ?? ''
  if (/^Реклама/i.test(name)) return 'Реклама'
  if (/^Профиль/i.test(name)) return 'Профиль'
  if (/^Сайт/i.test(name)) return 'Сайт'
  if (/2ГИС/i.test(name)) return '2ГИС'
  if (/WhatsApp/i.test(name)) return 'WhatsApp без источника'
  return 'Прочее'
}

export const SOURCE_ORDER = ['Реклама', 'Профиль', 'Сайт', '2ГИС', 'WhatsApp без источника', 'Прочее']

// Строки разреза: keyOf(deal) → ключ; порядок — order (если задан), иначе по числу диалогов.
export function responseBy(deals, keyOf, { order = null, now = Date.now() } = {}) {
  const groups = new Map()
  for (const d of deals.filter(inScope)) {
    const k = keyOf(d) ?? null
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(d)
  }
  const rows = [...groups].map(([key, ds]) => ({ key, ...responseStats(ds, now) }))
  if (order) return rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
  return rows.sort((a, b) => b.dialogs - a.dialogs)
}

export const workKey = (d) => (d.first_response_offhours ? 'off' : 'work')
