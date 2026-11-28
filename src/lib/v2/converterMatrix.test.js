import { describe, it, expect } from 'vitest'
import { converterMatrix } from './marketing.js'

const stages = { qual: 'q', set: 's', held: 'h' }
const conv = (id, name, src, extra = {}) => ({ id, name, demand_source_id: src, brand_id: 'b', ...extra })
const deal = (id, converter_id, extra = {}) => ({ id, converter_id, brand_id: 'b', created_at: '2026-11-05T10:00:00Z', in_cohort: true, is_unique: true, ...extra })

describe('converterMatrix', () => {
  const converters = [conv('c1', 'Сайт-каталог', 'ig'), conv('c2', 'Сайт-каталог', 'none'), conv('c3', 'Профиль', 'ig'), conv('c4', 'Сайт-каталог', 'tt', { is_archived: true })]
  const sources = [{ id: 'ig', name: 'Instagram' }, { id: 'none', name: 'Без источника' }, { id: 'tt', name: 'TikTok' }]
  const base = { events: [], stages, converters, sources, spendByConverter: new Map([['b:c1', 1000]]), spendKnown: true, brandId: 'b' }

  it('groups one converter across sources and sums visits and leads', () => {
    const deals = [deal(1, 'c1'), deal(2, 'c1'), deal(3, 'c2'), deal(4, 'c3')]
    const m = converterMatrix({ ...base, deals, entries: new Map([['c1', 40], ['c2', 10], ['c3', 7]]) })
    const site = m.find((r) => r.name === 'Сайт-каталог')
    expect(site.entry).toBe(50)
    expect(site.children.map((c) => c.source)).toEqual(['Instagram', 'Без источника'])
    expect(site.budget).toBe(1000)
    expect(site.leads).toBe(3)
    expect(site.cr_entry_lead).toBeCloseTo(site.leads / 50)
  })

  it('filters by source and marks visits unknown when a part is unknown', () => {
    const m = converterMatrix({ ...base, deals: [], entries: new Map([['c1', 40]]), sourceSel: ['ig', 'none'] })
    const site = m.find((r) => r.name === 'Сайт-каталог')
    expect(site.entry).toBeNull()
    const only = converterMatrix({ ...base, deals: [], entries: new Map([['c1', 40]]), sourceSel: ['ig'] })
    expect(only.find((r) => r.name === 'Сайт-каталог').entry).toBe(40)
  })
})
