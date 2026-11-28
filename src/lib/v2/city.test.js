import { describe, it, expect } from 'vitest'
import { cityOfName, adCityIndex, dealCity, sliceByCity, NO_CITY, BOTH } from './city.js'

const cities = [
  { id: 'alm', name: 'Алматы' },
  { id: 'ast', name: 'Астана' },
]

describe('cityOfName', () => {
  it('по названию кампании', () => {
    expect(cityOfName('Neo · РИЛСЫ · Алматы · 16.09', cities)).toBe('alm')
    expect(cityOfName('РК История на профиль Астана_Таргет', cities)).toBe('ast')
    expect(cityOfName('монтаж кольца 08.04 · neo almaty', cities)).toBe('alm')
    expect(cityOfName('Neo · ИСТОРИЯ · ПРОФИЛЬ · Алматы и Астана · 03.11', cities)).toBe(BOTH)
    expect(cityOfName('Neo · КОНТРАСТАНА тест', cities)).toBe(null) // не начало слова
    expect(cityOfName('Taena · каталог', cities)).toBe(null)
  })
})

const entities = [
  { id: 1, level: 'campaign', name: 'Neo · Алматы · 20.08' },
  { id: 2, level: 'group', parent_id: 1, name: 'группа 1' },
  { id: 3, level: 'ad', parent_id: 2, name: 'Астана ролик', external_id: '900' }, // имя объявления не в счёт
  { id: 4, level: 'campaign', name: 'Neo · Алматы и Астана' },
  { id: 5, level: 'group', parent_id: 4, name: 'Астана · 25+' }, // группа уточняет кампанию
  { id: 6, level: 'ad', parent_id: 5, external_id: '901' },
  { id: 7, level: 'group', parent_id: 4, name: 'широкая' },
  { id: 8, level: 'ad', parent_id: 7, external_id: '902' },
]

describe('adCityIndex', () => {
  const ix = adCityIndex(entities, cities)
  it('город от группы, иначе от кампании', () => {
    expect(ix.byAd.get('900')).toBe('alm')
    expect(ix.byAd.get('901')).toBe('ast')
    expect(ix.byAd.get('902')).toBe(BOTH)
    expect(ix.byEntity.get(8)).toBe(BOTH)
  })
})

describe('dealCity / sliceByCity', () => {
  const ads = adCityIndex(entities, cities)
  const branchCity = new Map([['esentai', 'alm'], ['atlant', 'ast']])
  const deals = [
    { id: 'a', branch_id: 'atlant', ad_id: '900' }, // поле amo важнее рекламы
    { id: 'b', branch_id: null, ad_id: '900' },
    { id: 'c', branch_id: null, ad_id: '902' }, // кампания на оба города
    { id: 'd', branch_id: null, ad_id: null },
  ]
  it('поле amo, затем реклама', () => {
    expect(deals.map((d) => dealCity(d, branchCity, ads))).toEqual(['ast', 'alm', null, null])
  })
  const data = {
    deals,
    events: deals.map((d) => ({ deal_id: d.id })),
    adStats: [{ ad_entity_id: 3 }, { ad_entity_id: 6 }, { ad_entity_id: 8 }],
    manual: [{ id: 'm' }],
    plans: [{ branch_id: 'esentai' }, { branch_id: 'atlant' }],
  }
  it('Алматы', () => {
    const s = sliceByCity(data, 'alm', { branchCity, ads })
    expect(s.deals.map((d) => d.id)).toEqual(['b'])
    expect(s.events).toEqual([{ deal_id: 'b' }])
    expect(s.adStats).toEqual([{ ad_entity_id: 3 }])
    expect(s.manual).toEqual([])
    expect(s.plans).toEqual([{ branch_id: 'esentai' }])
  })
  it('не определён', () => {
    const s = sliceByCity(data, NO_CITY, { branchCity, ads })
    expect(s.deals.map((d) => d.id)).toEqual(['c', 'd'])
    expect(s.adStats).toEqual([{ ad_entity_id: 8 }])
    expect(s.manual).toEqual([{ id: 'm' }])
    expect(s.plans).toEqual([])
  })
  it('все — без изменений', () => {
    expect(sliceByCity(data, '', { branchCity, ads })).toEqual(data)
  })
})
