import { describe, it, expect } from 'vitest'
import { viewRows, monthList } from './view.js'

const r = (section, match, total, byDay, kind = 'count') => ({ section, parent: null, match, kind, total, byDay })

describe('viewRows', () => {
  it('adds Итого sales count and revenue from new + repeat clients', () => {
    const month = {
      rows: [
        r('новые клиенты', 'кол-во продаж - новые клиенты', 3, { '2026-11-01': 1, '2026-11-02': 2, '2026-11-03': null }),
        r('новые клиенты', 'сумма продаж', 300, { '2026-11-01': 100, '2026-11-02': 200, '2026-11-03': null }, 'money'),
        r('постоянные клиенты', 'кол-во продаж - постоянные клиенты', 1, { '2026-11-01': 0, '2026-11-02': 1, '2026-11-03': null }),
        r('постоянные клиенты', 'сумма продаж', 50, { '2026-11-01': 0, '2026-11-02': 50, '2026-11-03': null }, 'money'),
      ],
    }
    const out = viewRows(month)
    expect(out).toHaveLength(6)
    expect(out[0]).toMatchObject({ section: 'итого', match: 'кол-во продаж', total: 4 })
    expect(out[0].byDay).toEqual({ '2026-11-01': 1, '2026-11-02': 3, '2026-11-03': null })
    expect(out[1]).toMatchObject({ match: 'сумма продаж', kind: 'money', total: 350 })
  })
  it('ignore % = 1 − dialogs / leads, like the sheet formula', () => {
    const month = {
      rows: [
        r('новые клиенты', 'кол-во заявок', 10, { a: 4, b: 6, c: 0, d: null }),
        r('новые клиенты', 'процент игнора', 0.3, { a: 0.1, b: 0.2, c: null, d: null }, 'pct'),
        r('новые клиенты', 'кол-во состоявшихся диалогов', 3, { a: 1, b: 2, c: 0, d: null }),
      ],
    }
    const ig = viewRows(month).find((x) => x.match === 'процент игнора')
    expect(ig.total).toBeCloseTo(0.7)
    expect(ig.byDay).toEqual({ a: 0.75, b: 1 - 2 / 6, c: null, d: null })
  })
  it('cost per lead = budget / leads, like the sheet formula', () => {
    const month = {
      rows: [
        r('новые клиенты', 'кол-во бюджета', 1000, { a: 400, b: 600 }, 'money'),
        r('новые клиенты', 'стоимость заявки', 999, { a: 1, b: 1 }, 'money'),
        r('новые клиенты', 'кол-во заявок', 10, { a: 4, b: 0 }),
      ],
    }
    const c = viewRows(month).find((x) => x.match === 'стоимость заявки')
    expect(c.total).toBe(100)
    expect(c.byDay).toEqual({ a: 100, b: null })
  })
  it('handles an empty month', () => {
    expect(viewRows(null)).toEqual([])
  })
})

describe('monthList', () => {
  it('lists months newest first across a year end', () => {
    expect(monthList('2026-11', '2027-01')).toEqual(['2027-01', '2026-12', '2026-11'])
  })
})
