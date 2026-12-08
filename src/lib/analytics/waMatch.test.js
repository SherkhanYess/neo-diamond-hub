import { describe, it, expect } from 'vitest'
import { pickLead, planFor } from './waMatch.js'

const at = '2026-12-10T10:00:00Z'
const sec = (iso) => Date.parse(iso) / 1000

describe('pickLead', () => {
  it('сделка с входящим в пределах 3 минут — даже старая', () => {
    const r = pickLead({ at, leads: [{ id: 1, created_at: sec('2026-10-01T00:00:00Z') }, { id: 2, created_at: sec('2026-12-10T09:55:00Z') }], chatIns: [{ lead_id: 1, at: '2026-12-10 10:00:20+00' }] })
    expect(r).toEqual({ lead_id: 1, how: 'chat' })
  })
  it('без чата — созданная в пределах 10 минут, ближайшая', () => {
    const r = pickLead({ at, leads: [{ id: 2, created_at: sec('2026-12-10T09:55:00Z') }, { id: 3, created_at: sec('2026-12-10T10:01:00Z') }], chatIns: [] })
    expect(r).toEqual({ lead_id: 3, how: 'created' })
  })
  it('ничего рядом — null; удалённые не берём', () => {
    expect(pickLead({ at, leads: [{ id: 4, created_at: sec('2026-12-09T10:00:00Z') }], chatIns: [] })).toBe(null)
    expect(pickLead({ at, leads: [{ id: 5, created_at: sec(at), is_deleted: true }], chatIns: [] })).toBe(null)
  })
  it('чат чужой сделки не считается', () => {
    expect(pickLead({ at, leads: [{ id: 6, created_at: sec('2026-01-01T00:00:00Z') }], chatIns: [{ lead_id: 7, at }] })).toBe(null)
  })
})

describe('planFor', () => {
  const row = { ad_id: '120249', ctwa_clid: 'Afg' }
  it('пустые поля — пишем все и тег', () => {
    expect(planFor({ custom_fields_values: [], _embedded: { tags: [{ name: 'WZ (Астана)' }] } }, row, '+77776908505')).toEqual({
      set: { 421871: '120249', 422091: 'Afg', 424891: '[ad·120249]' },
      keep: {},
      tag: '+77776908505',
    })
  })
  it('заполненное не трогаем, тег уже есть', () => {
    const lead = { custom_fields_values: [{ field_id: 424891, values: [{ value: '[ib·x]' }] }], _embedded: { tags: [{ name: '+7 777 690 8505' }] } }
    expect(planFor(lead, row, '+77776908505')).toEqual({ set: { 421871: '120249', 422091: 'Afg' }, keep: { 424891: '[ib·x]' }, tag: null })
  })
})
