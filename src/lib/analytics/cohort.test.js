import { describe, it, expect } from 'vitest'
import { cohortDeals } from './cohort.js'
import { dialogOf } from './daily.js'
import { buildCohortStats, CONVERTER_SECTIONS } from './stats.js'

const groups = { instagram: 'ig', gis: 'gis', none: 'none', site: [], wa: ['cw'], profile: ['cp'] }
const stages = { qual: 'q', set: 's', held: 'h' }
// Алматы = UTC+5: 2026-11-02T00:00+05 = 2026-11-01T19:00Z.
const deals = [
  { id: 1, crm_id: 11, is_unique: true, demand_source_id: 'ig', converter_id: 'cw', created_at: '2026-11-02T05:00:00Z', sale_at: '2026-11-12T05:00:00Z', revenue: 500 },
  { id: 2, crm_id: 22, is_unique: true, demand_source_id: 'ig', created_at: '2026-11-03T05:00:00Z', sale_at: '2026-11-30T05:00:00Z', revenue: 900 },
  { id: 3, crm_id: 33, is_unique: false, demand_source_id: 'ig', created_at: '2026-11-03T05:00:00Z' }, // не первое обращение
  { id: 4, crm_id: 44, is_ignored: true, demand_source_id: 'ig', created_at: '2026-11-03T05:00:00Z' }, // двойник
  { id: 5, crm_id: 55, is_repeat: true, created_at: '2026-11-04T05:00:00Z', sale_at: '2026-11-05T05:00:00Z', revenue: 100 },
]
const events = [
  { deal_id: 1, stage_id: 'q', entered_at: '2026-11-04T05:00:00Z' },
  { deal_id: 1, stage_id: 'q', entered_at: '2026-11-03T05:00:00Z' }, // первый вход
  { deal_id: 2, stage_id: 'h', entered_at: '2026-11-20T05:00:00Z' },
]
const chat = (h, dir) => ({ at: new Date(Date.parse('2026-11-02T05:00:00Z') + h * 36e5).toISOString(), dir })
const dialogs = [{ lead_id: '11', ...dialogOf([chat(0, 'in'), chat(1, 'out'), chat(2, 'in'), chat(3, 'out'), chat(4, 'in'), chat(5, 'out'), chat(26, 'in')]) }]

describe('cohortDeals', () => {
  const rows = cohortDeals({ deals, events, stages, dialogs, groups })
  it('заявки и повторные, без двойников и не первых обращений', () => {
    expect(rows.map((r) => r.seg)).toEqual(['new', 'new', 'old'])
  })
  it('задержки шагов в днях от заявки', () => {
    expect(rows[0]).toMatchObject({ day: '2026-11-02', qual: 1, sale: 10, revenue: 500, set: null })
    expect(rows[0].dialog).toBeCloseTo(26 / 24, 3) // третий ответ клиента
    expect(rows[1]).toMatchObject({ held: 17, sale: 27, dialog: null })
  })
})

describe('buildCohortStats', () => {
  const rows = cohortDeals({ deals, events, stages, dialogs, groups })
  const cohorts = [{ month: '2026-11', days: Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`), deals: rows }]
  const periods = [{ from: '2026-11-02', to: '2026-11-08' }, { from: '2026-11-23', to: '2026-11-29' }]
  const card = (s, sec, label) => s.find((x) => x.key === sec).cards.find((c) => c.label === label)
  it('шаг засчитан заявке, если случился в окне', () => {
    const s14 = buildCohortStats([], cohorts, periods, { window: 14, today: '2026-12-01' })
    expect(card(s14, 'new', 'Заявки').values[0]).toBe(2)
    expect(card(s14, 'new', 'Продажи').values[0]).toBe(1) // 27 дней — вне окна
    expect(card(s14, 'new', 'Сумма продаж').values[0]).toBe(500)
    const s30 = buildCohortStats([], cohorts, periods, { window: 30, today: '2026-12-20' })
    expect(card(s30, 'new', 'Продажи').values[0]).toBe(2)
  })
  it('свежий период дозревает: без значения в тренде, сколько дней ждать', () => {
    const s = buildCohortStats([], cohorts, periods, { window: 14, today: '2026-12-01' })
    const sales = card(s, 'new', 'Продажи')
    expect(sales.pending).toEqual([false, true])
    expect(sales.values[1]).toBe(null)
    expect(sales.raw[1]).toBe(0)
    expect(sales.left[1]).toBe(13) // 29.11 + 14 = 13.12
    expect(card(s, 'new', 'Заявки').pending).toEqual([false, false])
  })
  it('конверсия — только по дозревшим периодам', () => {
    const s = buildCohortStats([], cohorts, periods, { window: 14, today: '2026-12-01' })
    expect(card(s, 'new', 'Состоявшиеся диалоги').link.value).toBe(0.5) // 1 из 2 заявок первой недели
  })
})

describe('конвертеры по неделям', () => {
  const rows = cohortDeals({ deals, events, stages, dialogs, groups })
  it('конвертер Instagram у заявки', () => {
    expect(rows.map((r) => r.via)).toEqual(['wa', null, null])
  })
  it('расход — подстрока бюджета, цена квала — расход / квалы', () => {
    const cohorts = [{ month: '2026-11', days: Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`), deals: rows }]
    const byDay = Object.fromEntries(cohorts[0].days.map((d) => [d, 1000]))
    const months = [{ month: '2026-11', rows: [{ section: 'новые клиенты', parent: 'кол-во бюджета', match: 'Таргет вотсап', byDay }] }]
    const periods = [{ from: '2026-11-02', to: '2026-11-08' }, { from: '2026-11-23', to: '2026-11-29' }]
    const s = buildCohortStats(months, cohorts, periods, { window: 14, today: '2026-12-01', sections: CONVERTER_SECTIONS })
    const wa = s.find((x) => x.key === 'wa').cards
    const card = (l) => wa.find((c) => c.label === l)
    expect(card('Расход').values).toEqual([7000, 7000])
    expect(card('Заявки').values).toEqual([1, 0])
    expect(card('Квал-лиды').values[0]).toBe(1)
    expect(card('Цена квала').values).toEqual([7000, null]) // вторая неделя дозревает
    expect(card('Цена квала').pending).toEqual([false, true])
  })
})
