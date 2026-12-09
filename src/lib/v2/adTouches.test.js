import { describe, it, expect } from 'vitest'
import { countedTouches, touchesByAd } from './adTouches'

const period = { from: '2026-12-01T00:00:00Z', to: '2026-12-10T00:00:00Z' }
const t = (o) => ({ deal_id: 'd1', ad_id: 'A', kind: 'return', prev_msg_at: null, ...o })

describe('countedTouches', () => {
  it('клиент молчал 7+ дней — касание засчитано, с ответом и диалогом после него', () => {
    const r = countedTouches([t({ at: '2026-12-08T09:00:00Z', reply_at: '2026-12-08T09:30:00Z', dialog_at: '2026-12-08T10:00:00Z' })], period)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ ad_id: 'A', replied: true, dialog: true, qual: false })
  })
  it('писал меньше 7 дней назад — не засчитываем', () => {
    expect(countedTouches([t({ at: '2026-12-05T03:00:00Z', prev_msg_at: '2026-12-04T11:00:00Z' })], period)).toEqual([])
  })
  it('сообщение 8 дней назад — засчитываем', () => {
    expect(countedTouches([t({ at: '2026-12-08T11:00:00Z', prev_msg_at: '2026-11-30T05:00:00Z' })], period)).toHaveLength(1)
  })
  it('пачка обращений с двух объявлений — одно касание', () => {
    const r = countedTouches([t({ at: '2026-12-08T09:00:00Z' }), t({ ad_id: 'B', at: '2026-12-08T09:02:00Z' })], period)
    expect(r.map((x) => x.ad_id)).toEqual(['A'])
  })
  it('касание до периода не считается, но держит окно 7 дней', () => {
    const r = countedTouches([t({ at: '2026-11-28T09:00:00Z' }), t({ at: '2026-12-02T09:00:00Z' }), t({ at: '2026-12-08T09:00:00Z' })], period)
    expect(r.map((x) => x.at)).toEqual(['2026-12-08T09:00:00Z'])
  })
  it('шаг после следующего касания той же сделки — не этого касания', () => {
    const rows = [
      t({ at: '2026-12-01T09:00:00Z', reply_at: '2026-12-09T10:00:00Z' }),
      t({ ad_id: 'B', at: '2026-12-09T09:00:00Z', reply_at: '2026-12-09T10:00:00Z' }),
    ]
    const r = countedTouches(rows, period)
    expect(r.map((x) => [x.ad_id, x.replied])).toEqual([['A', false], ['B', true]])
  })
  it('формат времени Postgres', () => {
    expect(countedTouches([t({ at: '2026-12-08 09:00:00+00' })], period)).toHaveLength(1)
  })
})

describe('touchesByAd', () => {
  it('складывает по объявлению', () => {
    const m = touchesByAd([
      { ad_id: 'A', replied: true, dialog: true, qual: true, qual_class: 'B', set: false, held: false },
      { ad_id: 'A', replied: false, dialog: false, qual: false, set: false, held: false },
    ])
    expect(m.get('A')).toEqual({ returned: 2, replied: 1, dialogs: 1, quals: 1, quals_a: 0, quals_b: 1, set: 0, held: 0 })
  })
})
