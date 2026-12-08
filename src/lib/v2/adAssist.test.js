import { describe, it, expect } from 'vitest'
import { adAssist, splitAssist, assistRule, dayOf, netAssistByDay } from './adAssist'

const stats = [
  { external_id: 'A', day: '2026-12-08', conversations: 5 },
  { external_id: 'A', day: '2026-12-09', conversations: 1 },
  { external_id: 'B', day: '2026-12-08', conversations: 3 },
  { external_id: 'AST', day: '2026-12-08', conversations: 9 },
]
const deals = [
  { ad_id: 'A', created_at: '2026-12-08T05:00:00Z' },
  { ad_id: 'A', created_at: '2026-12-08T06:00:00Z' },
  { ad_id: 'A', created_at: '2026-12-09T06:00:00Z' },
  { ad_id: 'A', created_at: '2026-12-09T07:00:00Z' }, // лидов больше, чем переписок — 0, не минус
  { ad_id: 'B', created_at: '2026-12-08T05:00:00Z', is_unique: false }, // повторная — не лид
  { ad_id: 'B', created_at: '2026-12-08T05:00:00Z', in_cohort: false },
]
const eligible = (id) => id !== 'AST'

describe('adAssist', () => {
  it('переписки − лиды − вернувшиеся по объявлению за день, не меньше нуля', () => {
    const r = adAssist({ stats, deals, touches: [{ ad_id: 'A', at: '2026-12-08T10:00:00Z' }], eligible })
    expect(r.byAd.get('A')).toEqual({ conversations: 6, assist: 2 })
    expect(r.byAd.get('B')).toEqual({ conversations: 3, assist: 3 })
    expect(r.byAd.has('AST')).toBe(false)
    expect(r.total).toBe(5)
    expect(r.byDay.get('2026-12-08')).toBe(5)
  })
  it('день — по времени Алматы', () => {
    expect(dayOf('2026-12-08T20:00:00Z')).toBe('2026-12-09')
    expect(dayOf('2026-12-08 18:59:00+00')).toBe('2026-12-08')
  })
})

describe('assistRule', () => {
  const ok = assistRule()
  it('WhatsApp Алматы — да; Астана и сайт — нет', () => {
    expect(ok({ destination: 'WHATSAPP' }, 'НАШ · WhatsApp · Алматы · эталоны')).toBe(true)
    expect(ok({ destination: 'WHATSAPP' }, 'РК Подарок · Астана · WhatsApp')).toBe(false)
    expect(ok({ destination: 'WEBSITE' }, 'Сайт · Алматы')).toBe(false)
    expect(ok({ destination: 'WHATSAPP' }, 'Сайт-каталог · Алматы и Астана')).toBe(false)
  })
})

describe('splitAssist', () => {
  const ds = [
    { converter_id: 'p', created_at: '2026-12-08T05:00:00Z' },
    { converter_id: 'p', created_at: '2026-12-08T06:00:00Z' },
    { converter_id: 'p', created_at: '2026-12-08T07:00:00Z' },
    { converter_id: 's', created_at: '2026-12-08T07:00:00Z' },
  ]
  it('сначала профиль, потом сайт', () => {
    const r = (n, day = '2026-12-08') => Object.fromEntries(splitAssist({ byDay: new Map([[day, n]]), deals: ds, ids: ['p', 's'] }))
    expect(r(2)).toEqual({ p: 2 })
    expect(r(4)).toEqual({ p: 3, s: 1 })
    expect(r(3)).toEqual({ p: 3 })
  })
  it('не больше их заявок', () => {
    const r = (n, day = '2026-12-08') => Object.fromEntries(splitAssist({ byDay: new Map([[day, n]]), deals: ds, ids: ['p', 's'] }))
    expect(r(9)).toEqual({ p: 3, s: 1 })
    expect(r(3, '2026-12-09')).toEqual({})
  })
})

describe('netAssistByDay', () => {
  it('минус рекламные заявки без кода объявления', () => {
    const deals = [
      { converter_id: 'ads', created_at: '2026-12-08T05:00:00Z' },
      { converter_id: 'ads', ad_id: 'A', created_at: '2026-12-08T05:00:00Z' },
      { converter_id: 'p', created_at: '2026-12-08T05:00:00Z' },
    ]
    const r = netAssistByDay({ byDay: new Map([['2026-12-08', 3], ['2026-12-09', 1]]), deals, adsIds: ['ads'] })
    expect(Object.fromEntries(r)).toEqual({ '2026-12-08': 2, '2026-12-09': 1 })
  })
})
