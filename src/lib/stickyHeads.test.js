import { describe, it, expect } from 'vitest'
import { headOffset } from './stickyHeads'

describe('headOffset', () => {
  const t = { top: 70, headHeight: 40, tableHeight: 1000 }
  it('stays put while the table top is below the bar', () => {
    expect(headOffset({ ...t, tableTop: 200 })).toBe(0)
    expect(headOffset({ ...t, tableTop: 70 })).toBe(0)
  })
  it('follows the bar once the table top scrolls under it', () => {
    expect(headOffset({ ...t, tableTop: -130 })).toBe(200)
  })
  it('stops at the last row', () => {
    expect(headOffset({ ...t, tableTop: -5000 })).toBe(960)
  })
  it('does nothing for a table that is only a header', () => {
    expect(headOffset({ ...t, tableHeight: 40, tableTop: -100 })).toBe(0)
  })
})
