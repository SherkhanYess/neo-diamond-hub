import { describe, it, expect } from 'vitest'
import { lineFact, budgetTotals, elapsedDays, daysInMonth, copyLines, prevMonth } from './adBudget.js'

const WA = 'wa'
const ALA = 'ala'
const AST = 'ast'
const spendRows = [
  { converter_id: WA, ad_entity_id: 'e1', spend: 100000 },
  { converter_id: WA, ad_entity_id: 'e2', spend: 50000 },
  { converter_id: 'prof', ad_entity_id: 'e3', spend: 70000 },
]
const cityOfEntity = (id) => ({ e1: ALA, e2: AST, e3: ALA })[id] ?? null
const sales = [
  { id: 1, converter_id: WA, revenue: 300000, branch: ALA, client_task_id: 'proposal' },
  { id: 2, converter_id: WA, revenue: 200000, branch: AST, client_task_id: 'gift' },
  { id: 3, converter_id: WA, revenue: 999999, branch: ALA, is_repeat: true }, // повторная — не считаем
  { id: 4, converter_id: WA, revenue: 999999, branch: ALA, is_unique: false }, // не первое обращение
]
const cityOfDeal = (d) => d.branch
const ctx = { spendRows, sales, cityOfEntity, cityOfDeal, month: '2026-12-01', today: '2026-12-15' }

describe('дни месяца', () => {
  it('прошло дней', () => {
    expect(daysInMonth('2026-12-01')).toBe(31)
    expect(elapsedDays('2026-12-01', '2026-12-15')).toBe(15)
    expect(elapsedDays('2026-11-01', '2026-12-15')).toBe(30)
    expect(elapsedDays('2027-01-01', '2026-12-15')).toBe(0)
    expect(prevMonth('2026-01-01')).toBe('2025-12-01')
    expect(prevMonth('2026-12-01')).toBe('2026-11-01')
  })
})

describe('факт строки', () => {
  it('город строки и все города', () => {
    const ala = lineFact({ converter_id: WA, city_id: ALA, budget: 310000, roas_min: 2.2 }, ctx)
    expect(ala).toMatchObject({ spend: 100000, revenue: 300000, salesN: 1, roas: 3 })
    expect(ala.planToDate).toBeCloseTo(150000)
    expect(ala.status).toMatchObject({ spend: 'under', roas: 'ok' })
    const all = lineFact({ converter_id: WA, city_id: null, budget: 0 }, ctx)
    expect(all).toMatchObject({ spend: 150000, revenue: 500000, salesN: 2 })
    expect(all.byTask).toEqual({ proposal: 300000, gift: 200000 })
    expect(all.status.spend).toBe(null)
  })
  it('в минус, условие по продажам, потолок, первая неделя', () => {
    const minus = lineFact({ converter_id: WA, city_id: AST, budget: 100000, roas_min: 5, sales_min: 1000000, cap: 50000 }, ctx)
    expect(minus.roas).toBe(4)
    expect(minus.status).toMatchObject({ roas: 'minus', sales: 'behind', cap: true })
    expect(minus.forecastSales).toBeCloseTo((200000 * 31) / 15)
    const early = lineFact({ converter_id: WA, city_id: ALA, budget: 100000, roas_min: 2.2 }, { ...ctx, today: '2026-12-03' })
    expect(early.status.roas).toBe('early')
  })
  it('итог и копия прошлого месяца', () => {
    const lines = [
      { converter_id: WA, city_id: ALA, budget: 310000 },
      { converter_id: 'prof', city_id: null, budget: 200000 },
    ]
    const t = budgetTotals(lines, lines.map((l) => lineFact(l, ctx)))
    expect(t).toMatchObject({ budget: 510000, spend: 170000, revenue: 300000 })
    expect(copyLines([{ id: 'x', brand_id: 'b', month: '2026-11-01', converter_id: WA, city_id: ALA, budget: 1, updated_at: 'z' }], '2026-12-01')[0]).toEqual({
      brand_id: 'b', month: '2026-12-01', converter_id: WA, city_id: ALA, budget: 1,
      roas_min: undefined, sales_min: undefined, cap: undefined, segment_split: undefined, note: undefined, sort: undefined,
    })
  })
})
