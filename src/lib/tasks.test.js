import { describe, it, expect } from 'vitest'
import { positionBetween, dropPosition, byColumn, isOverdue, filterTasks, checklistProgress, initials } from './tasks.js'

const T = (id, status, position, extra = {}) => ({ id, status, position, title: id, tag_ids: [], ...extra })

describe('порядок при перетаскивании', () => {
  it('между соседями, в начало и в конец', () => {
    expect(positionBetween(null, null)).toBe(1)
    expect(positionBetween(null, 5)).toBe(4)
    expect(positionBetween(5, null)).toBe(6)
    expect(positionBetween(2, 3)).toBe(2.5)
  })
  it('бросили перед карточкой и в конец колонки', () => {
    const col = [T('a', 'todo', 1), T('b', 'todo', 2), T('c', 'todo', 3)]
    expect(dropPosition(col, 'x', 'b')).toBe(1.5)
    expect(dropPosition(col, 'x', 'a')).toBe(0)
    expect(dropPosition(col, 'x', null)).toBe(4)
    expect(dropPosition(col, 'c', 'a')).toBe(0) // сама карточка не считается соседом
    expect(dropPosition([], 'x', null)).toBe(1)
  })
})

describe('доска', () => {
  it('раскладывает по колонкам и сортирует', () => {
    const b = byColumn([T('b', 'todo', 2), T('a', 'todo', 1), T('c', 'done', 1), T('z', 'unknown', 9)])
    expect(b.todo.map((t) => t.id)).toEqual(['a', 'b', 'z'])
    expect(b.done.map((t) => t.id)).toEqual(['c'])
    expect(b.doing).toEqual([])
  })
  it('просрочка — только у неготовых', () => {
    expect(isOverdue({ due_date: '2026-11-30', status: 'todo' }, '2026-12-01')).toBe(true)
    expect(isOverdue({ due_date: '2026-11-30', status: 'done' }, '2026-12-01')).toBe(false)
    expect(isOverdue({ due_date: '2026-12-01', status: 'todo' }, '2026-12-01')).toBe(false)
    expect(isOverdue({ due_date: null, status: 'todo' }, '2026-12-01')).toBe(false)
  })
  it('фильтры', () => {
    const ts = [
      T('a', 'todo', 1, { tag_ids: ['m'], owner_id: 'u1', due_date: '2026-11-01', description: 'креативы подарок' }),
      T('b', 'todo', 2, { tag_ids: ['s'], owner_id: null }),
      T('c', 'done', 3, { tag_ids: ['m', 's'], owner_id: 'u2', due_date: '2026-11-01' }),
    ]
    const ids = (f) => filterTasks(ts, { today: '2026-12-01', ...f }).map((t) => t.id)
    expect(ids({ tagIds: ['m'] })).toEqual(['a', 'c'])
    expect(ids({ tagIds: ['s'] })).toEqual(['b', 'c'])
    expect(ids({ ownerId: 'u1' })).toEqual(['a'])
    expect(ids({ ownerId: 'none' })).toEqual(['b'])
    expect(ids({ overdue: true })).toEqual(['a'])
    expect(ids({ q: 'ПОДАРОК' })).toEqual(['a'])
  })
  it('чек-лист и инициалы', () => {
    expect(checklistProgress({ checklist: [{ done: true }, { done: false }] })).toEqual({ done: 1, total: 2 })
    expect(checklistProgress({})).toEqual({ done: 0, total: 0 })
    expect(initials('Мухаммед Алиев')).toBe('МА')
    expect(initials('')).toBe('?')
  })
})
