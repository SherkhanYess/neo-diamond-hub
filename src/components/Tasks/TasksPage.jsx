import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from '../../context/SessionContext'
import { useToast } from '../common/Toast'
import { listTasks, listTags, listPeople, updateTask } from '../../lib/api/tasks'
import { COLUMNS, byColumn, dropPosition, filterTasks, isOverdue, checklistProgress, initials } from '../../lib/tasks'
import TaskModal from './TaskModal'
import TagsDialog from './TagsDialog'
import './Tasks.css'

// «Задачи» — доска как в Trello вместо «Журнала решений» (владелец 01.12.2026).
// Карточки перетаскиваются между колонками; цветные теги различают направления; все видят всё.
const today = () => new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)
const FILTER_KEY = 'tasks.filters'
const readFilters = () => {
  try {
    return { tagIds: [], ownerId: '', overdue: false, ...JSON.parse(localStorage.getItem(FILTER_KEY) || '{}') }
  } catch {
    return { tagIds: [], ownerId: '', overdue: false }
  }
}
const fmtDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '')

export default function TasksPage() {
  const { profile } = useSession()
  const toast = useToast()
  const [tasks, setTasks] = useState(null)
  const [tags, setTags] = useState([])
  const [people, setPeople] = useState([])
  const [error, setError] = useState('')
  const [filters, setFiltersState] = useState(readFilters)
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState(null) // задача или { status } для новой
  const [tagsOpen, setTagsOpen] = useState(false)
  const [drag, setDrag] = useState(null) // { id, x, y, w } — перетаскиваемая карточка и курсор
  const [over, setOver] = useState(null) // { status, beforeId }
  const press = useRef(null) // нажали на карточку: { id, x, y, w, dx, dy }
  const dragged = useRef(false) // после перетаскивания клик не открывает карточку

  const setFilters = (patch) =>
    setFiltersState((f) => {
      const next = { ...f, ...patch }
      try {
        localStorage.setItem(FILTER_KEY, JSON.stringify(next))
      } catch {
        /* без памяти */
      }
      return next
    })

  const load = useCallback(async () => {
    try {
      const [t, g, p] = await Promise.all([listTasks(), listTags(), listPeople()])
      setTasks(t)
      setTags(g)
      setPeople(p)
      setError('')
    } catch (e) {
      setError(e.message)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags])
  const personById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people])
  const day = today()
  const shown = useMemo(
    () => filterTasks(tasks ?? [], { ...filters, ownerId: filters.ownerId === 'me' ? profile?.id ?? '' : filters.ownerId, q, today: day }),
    [tasks, filters, q, day, profile]
  )
  const cols = useMemo(() => byColumn(shown), [shown])
  const all = useMemo(() => byColumn(tasks ?? []), [tasks])

  const toggleTag = (id) =>
    setFilters({ tagIds: filters.tagIds.includes(id) ? filters.tagIds.filter((x) => x !== id) : [...filters.tagIds, id] })

  // Перетаскивание мышью (события указателя — работают и на тачпаде). Колонка и место — по точке под
  // курсором: над верхней половиной карточки — перед ней, над нижней — после неё.
  const targetAt = (x, y) => {
    const el = document.elementFromPoint(x, y)
    const col = el?.closest('[data-col]')
    if (!col) return null
    const status = col.dataset.col
    const card = el.closest('[data-card]')
    if (!card) return { status, beforeId: null }
    const r = card.getBoundingClientRect()
    if (y < r.top + r.height / 2) return { status, beforeId: card.dataset.card }
    const next = card.nextElementSibling?.closest('[data-card]')
    return { status, beforeId: next ? next.dataset.card : null }
  }
  useEffect(() => {
    const move = (e) => {
      const p = press.current
      if (!p) return
      if (!dragged.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return
      dragged.current = true
      setDrag({ id: p.id, x: e.clientX - p.dx, y: e.clientY - p.dy, w: p.w })
      const t = targetAt(e.clientX, e.clientY)
      setOver((o) => (o?.status === t?.status && o?.beforeId === t?.beforeId ? o : t))
    }
    const up = (e) => {
      const p = press.current
      press.current = null
      if (!p) return
      if (dragged.current) {
        const t = targetAt(e.clientX, e.clientY)
        if (t && t.beforeId !== p.id) drop(p.id, t.status, t.beforeId)
        else (setDrag(null), setOver(null))
        setTimeout(() => (dragged.current = false), 0)
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  })
  const startPress = (e, id) => {
    if (e.button !== 0 || e.pointerType === 'touch') return // на телефоне колонка меняется в карточке
    const r = e.currentTarget.getBoundingClientRect()
    press.current = { id, x: e.clientX, y: e.clientY, w: r.width, dx: e.clientX - r.left, dy: e.clientY - r.top }
  }

  // Позиция считается по всей колонке (не только по видимым после фильтра).
  const drop = async (id, status, beforeId) => {
    setDrag(null)
    setOver(null)
    if (!id) return
    const task = tasks.find((t) => t.id === id)
    const position = dropPosition(all[status], id, beforeId)
    if (task.status === status && task.position === position) return
    const prev = tasks
    setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, status, position } : t)))
    try {
      await updateTask(id, { status, position }, profile?.id)
    } catch (e) {
      setTasks(prev)
      toast.show({ message: `Не удалось переместить: ${e.message}` })
    }
  }

  const onSaved = (saved, removed) => {
    setTasks((ts) => {
      if (removed) return ts.filter((t) => t.id !== removed)
      return ts.some((t) => t.id === saved.id) ? ts.map((t) => (t.id === saved.id ? saved : t)) : [...ts, saved]
    })
  }

  const overdueCount = (tasks ?? []).filter((t) => isOverdue(t, day)).length

  return (
    <div className="tasks">
      <div className="tasks__bar">
        <div className="tasks__tags">
          {tags.map((t) => (
            <button
              key={t.id}
              className={`tasks__tag ${filters.tagIds.includes(t.id) ? 'is-active' : ''}`}
              style={{ '--tag': t.color }}
              onClick={() => toggleTag(t.id)}
              title="Показать только задачи с этим тегом"
            >
              <i />
              {t.name}
            </button>
          ))}
          <button className="tasks__tag tasks__tag--edit" onClick={() => setTagsOpen(true)}>
            Теги…
          </button>
        </div>
        <div className="tasks__filters">
          <input className="input tasks__search" placeholder="Поиск" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="select" value={filters.ownerId} onChange={(e) => setFilters({ ownerId: e.target.value })}>
            <option value="">Все ответственные</option>
            <option value="me">Мои задачи</option>
            <option value="none">Без ответственного</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
          <button className={`tasks__tag ${filters.overdue ? 'is-active' : ''}`} style={{ '--tag': '#b3261e' }} onClick={() => setFilters({ overdue: !filters.overdue })}>
            <i />
            Просроченные{overdueCount ? ` · ${overdueCount}` : ''}
          </button>
          {(filters.tagIds.length > 0 || filters.ownerId || filters.overdue || q) && (
            <button className="btn btn--ghost" onClick={() => (setFilters({ tagIds: [], ownerId: '', overdue: false }), setQ(''))}>
              Сбросить
            </button>
          )}
        </div>
      </div>

      {error && <p className="tasks__err">Не удалось загрузить: {error}</p>}
      {!tasks && !error && <p className="tasks__wait">Загрузка…</p>}

      {tasks && (
        <div className="tasks__board">
          {COLUMNS.map((c) => (
            <section
              key={c.key}
              className={`tasks__col ${drag && over?.status === c.key && !over.beforeId ? 'is-over' : ''}`}
              data-col={c.key}
            >
              <header className="tasks__colhead">
                <h3>{c.label}</h3>
                <span>{cols[c.key].length}</span>
              </header>
              <div className="tasks__list">
                {cols[c.key].map((t) => {
                  const cl = checklistProgress(t)
                  const owner = personById.get(t.owner_id)
                  const late = isOverdue(t, day)
                  const tTags = (t.tag_ids ?? []).map((id) => tagById.get(id)).filter(Boolean)
                  return (
                    <article
                      key={t.id}
                      className={`tasks__card ${drag?.id === t.id ? 'is-drag' : ''} ${drag && over?.beforeId === t.id ? 'is-before' : ''}`}
                      data-card={t.id}
                      onPointerDown={(e) => startPress(e, t.id)}
                      onClick={() => !dragged.current && setEditing(t)}
                    >
                      {tTags.length > 0 && (
                        <div className="tasks__stripes">
                          {tTags.map((g) => (
                            <span key={g.id} style={{ background: g.color }} />
                          ))}
                        </div>
                      )}
                      <p className="tasks__title">{t.title}</p>
                      {tTags.length > 0 && (
                        <div className="tasks__chips">
                          {tTags.map((g) => (
                            <span key={g.id} className="tasks__chip" style={{ '--tag': g.color }}>
                              {g.name}
                            </span>
                          ))}
                        </div>
                      )}
                      <footer className="tasks__meta">
                        {t.due_date && <span className={late ? 'is-late' : ''}>{late ? 'просрочено · ' : ''}{fmtDate(t.due_date)}</span>}
                        {cl.total > 0 && (
                          <span className={cl.done === cl.total ? 'is-ok' : ''}>
                            ✓ {cl.done}/{cl.total}
                          </span>
                        )}
                        {owner && (
                          <span className="tasks__ava" title={owner.full_name}>
                            {initials(owner.full_name)}
                          </span>
                        )}
                      </footer>
                    </article>
                  )
                })}
              </div>
              <button className="tasks__add" onClick={() => setEditing({ status: c.key })}>
                + Добавить задачу
              </button>
            </section>
          ))}
        </div>
      )}

      {drag && (
        <div className="tasks__ghost" style={{ left: drag.x, top: drag.y, width: drag.w }}>
          {tasks.find((t) => t.id === drag.id)?.title}
        </div>
      )}

      {editing && (
        <TaskModal
          task={editing}
          tags={tags}
          people={people}
          nextPosition={dropPosition(all[editing.status ?? 'todo'] ?? [], null, null)}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
        />
      )}
      {tagsOpen && <TagsDialog tags={tags} onClose={() => setTagsOpen(false)} onChanged={load} />}
    </div>
  )
}
