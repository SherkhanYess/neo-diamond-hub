import { describe, it, expect } from 'vitest'
import { sumVisits, siteVisitsOf } from './siteVisits.js'

const days = {
  '2026-11-01': { instagram: { sessions: 10, guide: 2 }, none: { sessions: 4, guide: 0 } },
  '2026-11-02': { instagram: { sessions: 5, guide: 1 } },
}

describe('site visits', () => {
  it('sums days per source', () => {
    expect(sumVisits(days)).toEqual({ instagram: { sessions: 15, guide: 3 }, none: { sessions: 4, guide: 0 } })
  })
  it('splits catalog and guide visits by the converter rule', () => {
    const t = sumVisits(days)
    const rules = [
      { converter_id: 'cat', match_source: 'instagram', match_medium: 'site', match_campaign: null },
      { converter_id: 'guide', match_source: 'instagram', match_medium: 'site', match_campaign: 'guide' },
      { converter_id: 'gis', match_source: '2gis', match_medium: 'site', match_campaign: null },
    ]
    expect(siteVisitsOf({ id: 'cat' }, rules, t)).toBe(12)
    expect(siteVisitsOf({ id: 'guide' }, rules, t)).toBe(3)
    expect(siteVisitsOf({ id: 'gis' }, rules, t)).toBe(0)
    expect(siteVisitsOf({ id: 'other' }, rules, t)).toBeUndefined()
  })
})
