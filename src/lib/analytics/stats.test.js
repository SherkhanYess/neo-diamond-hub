import { describe, it, expect } from 'vitest'
import { statPeriods, monthsFor, buildStats, trendOf, linkOf } from './stats.js'

const day = (from, n, v) => Object.fromEntries(Array.from({ length: n }, (_, i) => [new Date(Date.parse(`${from}T00:00:00Z`) + i * 864e5).toISOString().slice(0, 10), v]))

describe('statPeriods', () => {
  it('12 законченных недель с пятницы', () => {
    const w = statPeriods('week', '2026-12-01', { weekStart: 5 }) // вт; текущая неделя с пт 27.11
    expect(w).toHaveLength(12)
    expect(w[11]).toMatchObject({ from: '2026-11-20', to: '2026-11-26', label: '20.11–26.11' })
    expect(w[0].from).toBe('2026-09-04')
  })
  it('законченные месяцы', () => {
    expect(statPeriods('month', '2026-12-01').map((p) => p.key)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11'])
  })
  it('месяцы для загрузки', () => {
    expect(monthsFor(statPeriods('week', '2026-12-01', { weekStart: 5 }))).toEqual(['2026-09', '2026-10', '2026-11'])
  })
})

describe('buildStats', () => {
  const months = [
    {
      month: '2026-11',
      rows: [
        { section: 'новые клиенты', parent: null, match: 'кол-во заявок', byDay: day('2026-11-01', 30, 10) },
        { section: 'новые клиенты', parent: 'кол-во заявок', match: 'Инстаграм', byDay: day('2026-11-01', 30, 999) },
        { section: 'новые клиенты', parent: null, match: 'кол-во состоявшихся диалогов', byDay: day('2026-11-01', 30, 4) },
        { section: 'новые клиенты', parent: null, match: 'кол-во бюджета', byDay: day('2026-11-01', 30, 1000) },
        { section: 'новые клиенты', parent: null, match: 'сумма факт оплат', byDay: day('2026-11-01', 30, 5) },
        { section: 'производство', parent: null, match: 'сумма доплат', byDay: { ...day('2026-11-01', 29, 1), '2026-11-30': null } },
      ],
    },
  ]
  const periods = [{ from: '2026-11-01', to: '2026-11-07' }, { from: '2026-11-08', to: '2026-11-14' }, { from: '2026-12-01', to: '2026-12-07' }]
  const s = buildStats(months, periods)
  const card = (sec, label) => s.find((x) => x.key === sec).cards.find((c) => c.label === label)
  it('сумма дней периода, подстроки не в счёт, нет данных — null', () => {
    expect(card('new', 'Заявки').values).toEqual([70, 70, null])
    expect(card('new', 'Бюджет').values).toEqual([7000, 7000, null])
  })
  it('итого складывает строки разделов', () => {
    expect(card('total', 'Деньги от клиентов').values).toEqual([42, 42, null])
  })
  it('связи карточек', () => {
    expect(card('new', 'Заявки').link).toEqual({ kind: 'money', value: 100, hint: 'цена' })
    expect(card('new', 'Состоявшиеся диалоги').link.value).toBeCloseTo(0.4)
  })
})

describe('trendOf / linkOf', () => {
  it('направление', () => {
    expect(trendOf([1, 2, 3, 4]).dir).toBe('up')
    expect(trendOf([4, 3, 2, 1]).dir).toBe('down')
    expect(trendOf([100, 101, 100, 100]).dir).toBe('flat')
    expect(trendOf([null, 5]).dir).toBe(null)
  })
  it('средний чек', () => {
    expect(linkOf({ kind: 'count', values: [2, 2] }, { kind: 'money', values: [100, 300] })).toEqual({ kind: 'money', value: 100, hint: 'ср. чек' })
  })
})
