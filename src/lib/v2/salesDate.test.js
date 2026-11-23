import { describe, it, expect } from 'vitest'
import { departmentReport } from './sales'
import { dealSums, reachedStages } from './metrics'
import { funnelOf } from './marketing'
import { funnelSeries } from '../reports/timeseries'

// Владелец 23.11.2026: продажи и выручка периода — по дате продажи (как в Adesk), заявки и
// воронка — по заявкам периода. Флаги ставит loadCohort.
const stages = { qual: 'q', set: 's', held: 'h', sale: 'w' }
const deals = [
  // заявка в ноябре, продана в ноябре
  { id: 1, created_at: '2026-11-03', sale_at: '2026-11-10', revenue: 1000, in_cohort: true, sold_in_period: true },
  // заявка в октябре, продана в ноябре — продажа ноября, но не заявка ноября
  { id: 2, created_at: '2026-10-20', sale_at: '2026-11-05', revenue: 500, in_cohort: false, sold_in_period: true },
  // заявка в ноябре, продажи нет
  { id: 3, created_at: '2026-11-04', sale_at: null, revenue: 0, in_cohort: true, sold_in_period: false },
]
const events = [
  { deal_id: 1, stage_id: 'q', entered_at: '2026-11-04', in_period: true },
  { deal_id: 1, stage_id: 'h', entered_at: '2026-11-06', in_period: true },
  { deal_id: 1, stage_id: 'w', entered_at: '2026-11-10', in_period: true },
  { deal_id: 2, stage_id: 'q', entered_at: '2026-10-21', in_period: false },
  { deal_id: 2, stage_id: 'h', entered_at: '2026-10-25', in_period: false },
  { deal_id: 2, stage_id: 'w', entered_at: '2026-11-05', in_period: true },
  { deal_id: 3, stage_id: 'q', entered_at: '2026-11-05', in_period: true },
]

describe('продажи — по дате продажи, заявки — по дате заявки', () => {
  it('Отдел продаж: 2 продажи и вся выручка ноября, но 2 заявки', () => {
    const r = departmentReport({ units: [], members: [], deals, events, stages })
    expect(r.general).toMatchObject({ leads: 2, quals: 2, held: 1, sales: 2, revenue: 1500 })
  })
  it('Коммерция и Маркетинг: то же', () => {
    const reached = reachedStages(events)
    const sum = deals.map((d) => dealSums(d, reached, stages)).reduce((a, s) => ({ leads: a.leads + s.leads, sales: a.sales + s.sales, revenue: a.revenue + s.revenue, repeats: a.repeats + s.repeats }), { leads: 0, sales: 0, revenue: 0, repeats: 0 })
    expect(sum).toEqual({ leads: 2, sales: 2, revenue: 1500, repeats: 0 })
    expect(funnelOf(deals, reached, stages)).toMatchObject({ leads: 2, quals: 2, sales: 2, revenue: 1500 })
  })
  it('таблица по дням: по дате этапа — сделанное в периоде, по дате заявки — заявки периода', () => {
    const st = funnelSeries(deals, events, { saleStageId: 'w', basis: 'stage' })
    const total = (m) => [...(m?.values() ?? [])].reduce((a, v) => a + (v.revenue ?? v), 0)
    expect(total(st.byStageDay.get('q'))).toBe(2) // октябрьский квал сделки 2 — не в ноябре
    expect(total(st.byStageDay.get('w'))).toBe(2)
    expect(total(st.salesByDay)).toBe(1500)
    const ld = funnelSeries(deals, events, { saleStageId: 'w', basis: 'lead' })
    expect(total(ld.salesByDay)).toBe(1000) // по заявкам ноября
    expect(total(ld.byStageDay.get('w'))).toBe(1)
  })
  it('без флагов — как раньше (продана = есть дата продажи)', () => {
    const plain = deals.map(({ in_cohort, sold_in_period, ...d }) => d)
    const r = departmentReport({ units: [], members: [], deals: plain, events: [], stages })
    expect(r.general).toMatchObject({ leads: 3, sales: 2, revenue: 1500 })
  })
})
