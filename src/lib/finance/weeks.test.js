import { describe, it, expect } from 'vitest'
import { weekStartOf, weekMonth, weeksCovering, isWeekEnd } from './weeks.js'
import { weeksOf } from './layer.js'
import { fullWeeks } from './fp.js'

// 2026-12-01 — вторник, 2026-11-27 — пятница.
describe('weeks', () => {
  it('начало недели с любого дня', () => {
    expect(weekStartOf('2026-12-01', 1)).toBe('2026-11-30') // пн
    expect(weekStartOf('2026-12-01', 5)).toBe('2026-11-27') // пт
    expect(weekStartOf('2026-11-27', 5)).toBe('2026-11-27')
    expect(weekStartOf('2026-12-01', 0)).toBe('2026-11-29') // вс
  })
  it('месяц недели — средний день', () => {
    expect(weekMonth('2026-11-30')).toBe('2026-12') // пн–вс: четверг 3.12
    expect(weekMonth('2026-11-27')).toBe('2026-11') // пт–чт: пн 30.11
  })
  it('конец недели', () => {
    expect(isWeekEnd('2026-11-29', 1)).toBe(true) // вс
    expect(isWeekEnd('2026-12-03', 5)).toBe(true) // чт
    expect(isWeekEnd('2026-12-04', 5)).toBe(false)
  })
  it('полные недели', () => {
    expect(weeksCovering('2026-11-01', '2026-11-10', 5)).toEqual([
      { from: '2026-10-30', to: '2026-11-05', month: '2026-11' },
      { from: '2026-11-06', to: '2026-11-12', month: '2026-11' },
    ])
    expect(fullWeeks('2026-11-01', '2026-11-03', 5)[0].label).toBe('30 окт – 5 ноя')
  })
  it('недели месяца, обрезанные границей', () => {
    expect(weeksOf('2026-11', 5).map((w) => [w.from, w.to])).toEqual([
      ['2026-11-01', '2026-11-05'],
      ['2026-11-06', '2026-11-12'],
      ['2026-11-13', '2026-11-19'],
      ['2026-11-20', '2026-11-26'],
      ['2026-11-27', '2026-11-30'],
    ])
    expect(weeksOf('2026-11').length).toBe(6) // пн–вс по умолчанию, как было
  })
})
