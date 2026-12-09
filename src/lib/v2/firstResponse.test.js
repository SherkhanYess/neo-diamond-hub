import { describe, it, expect } from 'vitest'
import { workStart, responseStats, responseBy, sourceOf, workKey } from './firstResponse'

describe('workStart', () => {
  it('keeps a message inside 10:00–21:00 Almaty', () => {
    // 14:00 Алматы = 09:00 UTC
    expect(workStart('2026-12-09T09:00:00Z')).toBe(Date.parse('2026-12-09T09:00:00Z'))
  })
  it('moves a night message to 10:00 of the same morning', () => {
    // 00:13 Алматы → 10:00 Алматы = 05:00 UTC
    expect(workStart('2026-12-08T19:13:00Z')).toBe(Date.parse('2026-12-09T05:00:00Z'))
  })
  it('moves an evening message to 10:00 of the next morning', () => {
    // 22:30 Алматы 09.12 → 10:00 Алматы 10.12
    expect(workStart('2026-12-09T17:30:00Z')).toBe(Date.parse('2026-12-10T05:00:00Z'))
  })
})

describe('responseStats', () => {
  const now = Date.parse('2026-12-09T12:00:00Z')
  const deals = [
    { first_in_at: '2026-12-09T05:00:00Z', first_response_sec: 30 },
    { first_in_at: '2026-12-09T05:00:00Z', first_response_sec: 600, bot_reply_at: '2026-12-09T05:00:01Z' },
    { first_in_at: '2026-12-09T05:00:00Z', first_response_sec: 7200 },
    { first_in_at: '2026-12-09T06:00:00Z', first_response_sec: null }, // 6 ч без ответа
    { first_in_at: '2026-12-09T11:30:00Z', first_response_sec: null }, // ещё ждёт — не «без ответа»
    { first_in_at: '2026-12-09T05:00:00Z', first_response_sec: 0, is_reload: true },
    { first_in_at: null },
  ]
  it('counts only real dialogs and splits the shares', () => {
    const s = responseStats(deals, now)
    expect(s.dialogs).toBe(5)
    expect(s.answered).toBe(3)
    expect(s.median).toBe(10)
    expect(s.avg).toBeCloseTo((0.5 + 10 + 120) / 3)
    expect(s.le5).toBeCloseTo(1 / 3)
    expect(s.gt60).toBeCloseTo(1 / 3)
    expect(s.no_reply).toBe(1)
    expect(s.bot).toBe(1)
  })
  it('groups rows by key in the given order', () => {
    const rows = responseBy(deals, workKey, { order: ['work', 'off'], now })
    expect(rows.map((r) => r.key)).toEqual(['work'])
    expect(rows[0].dialogs).toBe(5)
  })
})

describe('sourceOf', () => {
  const conv = { a: { name: 'Реклама → WhatsApp' }, p: { name: 'Профиль (bio, сторис)' }, g: { name: 'Карточка 2ГИС' }, w: { name: 'WhatsApp' }, s: { name: 'Сайт-каталог' } }
  it('maps converters to the five sources', () => {
    expect(['a', 'p', 'g', 'w', 's', 'x'].map((id) => sourceOf({ converter_id: id }, conv))).toEqual([
      'Реклама', 'Профиль', '2ГИС', 'WhatsApp без источника', 'Сайт', 'Прочее',
    ])
  })
})
