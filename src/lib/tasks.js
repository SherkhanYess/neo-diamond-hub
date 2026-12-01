// «Задачи» (владелец 01.12.2026): доска как в Trello вместо «Журнала решений».
// Чистая логика доски: колонки, порядок при перетаскивании, фильтры, просрочка.

export const COLUMNS = [
  { key: 'todo', label: 'Сделать' },
  { key: 'doing', label: 'В работе' },
  { key: 'review', label: 'На проверке' },
  { key: 'done', label: 'Готово' },
]

// Цвета тегов: различимы между собой, текст карточки остаётся тёмным.
export const TAG_COLORS = ['#3B6EA8', '#2F7D55', '#B08A1E', '#B4532A', '#7A4FA0', '#C0425E', '#2B8A8A', '#5B6B7F']

/** Позиция между соседями при вставке: до первого, после последнего или посередине. */
export function positionBetween(prev, next) {
  if (prev == null && next == null) return 1
  if (prev == null) return next - 1
  if (next == null) return prev + 1
  return (prev + next) / 2
}

/** Позиция карточки, брошенной в колонку перед карточкой beforeId (null — в конец). */
export function dropPosition(columnTasks, movingId, beforeId) {
  const rest = columnTasks.filter((t) => t.id !== movingId)
  const i = beforeId ? rest.findIndex((t) => t.id === beforeId) : -1
  if (i === -1) return positionBetween(rest.length ? rest[rest.length - 1].position : null, null)
  return positionBetween(i > 0 ? rest[i - 1].position : null, rest[i].position)
}

/** Задачи по колонкам, в каждой — по позиции. */
export function byColumn(tasks) {
  const out = Object.fromEntries(COLUMNS.map((c) => [c.key, []]))
  for (const t of tasks) (out[t.status] ?? out.todo).push(t)
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.position - b.position)
  return out
}

/** Просрочена: срок прошёл, а задача не готова. today — 'YYYY-MM-DD'. */
export const isOverdue = (t, today) => !!t.due_date && t.status !== 'done' && t.due_date < today

export function checklistProgress(t) {
  const items = Array.isArray(t.checklist) ? t.checklist : []
  return { done: items.filter((x) => x.done).length, total: items.length }
}

/**
 * Фильтры доски: tagIds — хотя бы один из тегов; ownerId — ответственный ('none' — без ответственного);
 * overdue — только просроченные; q — поиск по названию и описанию.
 */
export function filterTasks(tasks, { tagIds = [], ownerId = '', overdue = false, q = '', today = '' } = {}) {
  const query = q.trim().toLowerCase()
  return tasks.filter((t) => {
    if (tagIds.length && !tagIds.some((id) => (t.tag_ids ?? []).includes(id))) return false
    if (ownerId === 'none' ? t.owner_id : ownerId && t.owner_id !== ownerId) return false
    if (overdue && !isOverdue(t, today)) return false
    if (query && !`${t.title} ${t.description ?? ''}`.toLowerCase().includes(query)) return false
    return true
  })
}

/** Инициалы для аватара ответственного. */
export const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?'
