// Недели хаба (владелец 01.12.2026: «начало недели — в настройках, у нас планёрка в пятницу»).
// День начала — display_settings.week_start, как getDay(): 0 — вс, 1 — пн … 5 — пт, 6 — сб.
// Неделя всегда полная (7 дней) и относится к месяцу своего среднего, четвёртого дня — там
// большая часть её дней (при пн–вс это четверг, как было). Общий для фронтенда и Edge Function.

export const WEEKDAYS = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота']

export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const weekday = (d) => new Date(`${d}T00:00:00Z`).getUTCDay()
export const normStart = (ws) => (Number.isInteger(Number(ws)) && ws !== null && ws !== '' ? ((Number(ws) % 7) + 7) % 7 : 1)

/** Первый день недели, в которую входит день d. */
export function weekStartOf(d, ws = 1) {
  return addDays(d, -((weekday(d) - normStart(ws) + 7) % 7))
}

/** Месяц недели — месяц её среднего дня. */
export const weekMonth = (start) => addDays(start, 3).slice(0, 7)

/** Последний день недели — день перед следующим началом. */
export const isWeekEnd = (d, ws = 1) => weekday(d) === (normStart(ws) + 6) % 7

/** Полные недели от недели с днём from до недели с днём to: [{ from, to, month }]. */
export function weeksCovering(from, to, ws = 1) {
  const out = []
  for (let s = weekStartOf(from, ws); s <= to; s = addDays(s, 7)) out.push({ from: s, to: addDays(s, 6), month: weekMonth(s) })
  return out
}
