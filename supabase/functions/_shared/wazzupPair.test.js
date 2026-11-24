import { describe, it, expect } from 'vitest'
import { findPair, shouldClose, ignoredOf, isWzLead, isBareLead } from './wazzupPair.js'

const SRC = { id: 24825, name: '[WA] 77776908505' }
const wz = (id, at, extra = {}) => ({ id, name: 'Заявка от (Сара Жакишева)', created_at: at, pipeline_id: 9907362, status_id: 78987818, _embedded: { tags: [{ name: 'WZ (77776908505)' }], source: SRC }, ...extra })
const bare = (id, at, extra = {}) => ({ id, name: `Сделка #${id}`, created_at: at, pipeline_id: 9907362, status_id: 78987818, _embedded: { tags: [], source: SRC }, ...extra })

describe('дубли Wazzup', () => {
  it('признаки сделок', () => {
    expect(isWzLead(wz(1, 0))).toBe(true)
    expect(isWzLead({ ...wz(1, 0), _embedded: { tags: [] } })).toBe(false) // без тега WZ — не Wazzup
    expect(isBareLead(bare(12694245, 0))).toBe(true)
    expect(isBareLead({ name: 'Сделка #12 Данэля' })).toBe(false)
  })
  it('пара #12694243 / #12694245: «Сделка #» на 2 с раньше — закрываем её, с какой бы стороны ни пришли', () => {
    const k = wz(12694243, 1795376542)
    const d = bare(12694245, 1795376540)
    for (const [lead, others] of [[k, [d]], [d, [k]]]) {
      const p = findPair(lead, others, 10)
      expect(p).toMatchObject({ keep: { id: 12694243 }, dup: { id: 12694245 }, gap: 2 })
      expect(shouldClose(p)).toBe(true)
    }
  })
  it('порог: 10 с — пара, 11 с — нет; повторное обращение через час — не пара', () => {
    expect(findPair(wz(2, 1010), [bare(1, 1000)], 10)).not.toBeNull()
    expect(findPair(wz(2, 1011), [bare(1, 1000)], 10)).toBeNull()
    expect(findPair(bare(3, 1000 + 3600), [wz(2, 1002), bare(1, 1000)], 10)).toBeNull()
  })
  it('не трогаем: другая воронка, другой источник, две «Сделки #» без «Заявки», уже закрытую пару', () => {
    expect(findPair(wz(2, 1002), [bare(1, 1000, { pipeline_id: 10699698 })], 10)).toBeNull()
    expect(findPair(wz(2, 1002), [bare(1, 1000, { _embedded: { tags: [], source: { id: 1 } } })], 10)).toBeNull()
    expect(findPair(bare(2, 1000), [bare(1, 1000)], 10)).toBeNull()
    expect(shouldClose(findPair(wz(2, 1002, { status_id: 143 }), [bare(1, 1000)], 10))).toBe(false)
    expect(shouldClose(findPair(wz(2, 1002), [bare(1, 1000, { status_id: 143 })], 10))).toBe(false)
  })
  it('хаб: не считаем закрытую/отставшую сделку пары, поровну — «Сделку #»', () => {
    const rank = (l) => ({ 78987818: 1, 83826170: 3 })[l.status_id] ?? 0
    const p = (k, d) => ({ keep: wz(2, 1002, k), dup: bare(1, 1000, d) })
    expect(ignoredOf(p({}, {}), rank).id).toBe(1)
    expect(ignoredOf(p({}, { status_id: 143 }), rank).id).toBe(1)
    expect(ignoredOf(p({ status_id: 143 }, {}), rank).id).toBe(2) // менеджер оставил «Сделку #» (#12694077)
    expect(ignoredOf(p({}, { status_id: 83826170 }), rank).id).toBe(2) // работали в «Сделке #»
    expect(ignoredOf(p({ status_id: 142 }, { status_id: 83826170 }), rank).id).toBe(1)
  })
})
