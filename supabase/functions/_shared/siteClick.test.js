import { describe, it, expect } from 'vitest'
import { validateClick, matchClicks, showroomOf } from './siteClick.js'

const T = (min, sec = 0) => new Date(Date.parse('2026-11-27T10:00:00Z') + (min * 60 + sec) * 1000).toISOString()
const KEL = 'kz.api.kelesu'
const WZ = 'com.wazzup24.wz'
const click = (id, min, extra = {}) => ({ id, at: T(min), showroom: 'almaty', code: '[T·ib-ОБ·m]', utm: { utm_source: 'instagram', utm_medium: 'site', utm_campaign: 'model', utm_content: 'ib' }, visitor_id: `v-${id}`, ...extra })

describe('приём клика', () => {
  it('шоурум по городу, метки — из кода сайта', () => {
    const r = validateClick({ id: 'events/x/1', at: T(0), city: 'Астана', code: '[T·ia:51l97-ПР·f]', type: 'fitting', visitorId: 'abc' })
    expect(r.ok).toBe(true)
    expect(r.row).toMatchObject({ showroom: 'astana', visitor_id: 'abc', utm: { utm_medium: 'site', utm_campaign: 'feed', utm_content: 'ia', utm_term: '51l97' } })
  })
  it('без id или времени — отказ; не код сайта — без меток', () => {
    expect(validateClick({ at: T(0) }).ok).toBe(false)
    expect(validateClick({ id: 'a', at: 'вчера' }).ok).toBe(false)
    expect(validateClick({ id: 'a', at: T(0), code: 'привет' }).row.utm).toBeNull()
  })
  it('канал: Kelesu — Алматы, Wazzup — Астана, Директ — нет', () => {
    expect(showroomOf(KEL)).toBe('almaty')
    expect(showroomOf(WZ)).toBe('astana')
    expect(showroomOf('instagram_business')).toBeNull()
  })
})

describe('склейка по времени', () => {
  it('один посетитель за 5 минут до сообщения на тот же номер — его клик', () => {
    const r = matchClicks([{ crm_id: '1', first_in: T(3), origin: KEL }], [click('a', 0)])
    expect(r.deals).toEqual([{ crm_id: '1', site_click_id: 'a', site_match: 'time', utm: click('a', 0).utm }])
    expect(r.links).toEqual([{ id: 'a', lead_id: 1, crm_id: '1', match: 'time', gap_sec: 180 }])
  })
  it('другой номер, раньше окна или сильно после — не склеиваем', () => {
    const r = matchClicks(
      [{ crm_id: '1', first_in: T(3), origin: WZ }, { crm_id: '2', first_in: T(30), origin: KEL }, { crm_id: '3', first_in: T(-5), origin: KEL }],
      [click('a', 0)],
    )
    expect(r.deals).toEqual([])
    expect(r.links).toEqual([])
  })
  it('два разных посетителя рядом — «возможно», метки не трогаем', () => {
    const r = matchClicks([{ crm_id: '1', first_in: T(5), origin: KEL }], [click('a', 0), click('b', 2)])
    expect(r.deals).toEqual([{ crm_id: '1', site_click_id: null, site_match: 'maybe', utm: null }])
    expect(r.links).toEqual([])
  })
  it('один посетитель нажал дважды — оба клика одной сделке, главный — последний', () => {
    const r = matchClicks([{ crm_id: '1', first_in: T(5), origin: KEL }], [click('a', 0, { visitor_id: 'v' }), click('b', 4, { visitor_id: 'v' })])
    expect(r.deals[0].site_click_id).toBe('b')
    expect(r.links.map((l) => l.id).sort()).toEqual(['a', 'b'])
  })
  it('сделка с кодом забирает свой клик — он не достаётся сделке без кода', () => {
    const r = matchClicks(
      [{ crm_id: '1', first_in: T(2), origin: KEL, code: '[T·ib-ОБ·m]' }, { crm_id: '2', first_in: T(4), origin: KEL }],
      [click('a', 0)],
    )
    expect(r.links).toEqual([{ id: 'a', lead_id: 1, crm_id: '1', match: 'code', gap_sec: 120 }])
    expect(r.deals).toEqual([])
  })
  it('один клик и две сделки без кода — достаётся первой по времени', () => {
    const r = matchClicks([{ crm_id: '2', first_in: T(6), origin: KEL }, { crm_id: '1', first_in: T(2), origin: KEL }], [click('a', 0)])
    expect(r.deals.map((d) => d.crm_id)).toEqual(['1'])
  })
  it('клик без разборного кода — всё равно сайт', () => {
    const r = matchClicks([{ crm_id: '1', first_in: T(1), origin: KEL }], [click('a', 0, { code: null, utm: null })])
    expect(r.deals[0].utm).toMatchObject({ utm_medium: 'site', utm_content: 'nk' })
  })
  it('обращение Polygram без сделки amo склеивается по времени, без номера сделки', () => {
    const r = matchClicks([{ crm_id: 'pg:cmx1', first_in: T(3), origin: 'polygram.wa.77766708505' }], [click('a', 0)])
    expect(r.links).toEqual([expect.objectContaining({ id: 'a', lead_id: null, crm_id: 'pg:cmx1', match: 'time' })])
    expect(r.deals[0]).toMatchObject({ crm_id: 'pg:cmx1', site_match: 'time' })
  })
})
