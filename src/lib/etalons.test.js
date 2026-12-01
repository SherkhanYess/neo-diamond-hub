import { describe, it, expect } from 'vitest'
import { permalinkKey, taskOfText, creativesOf, suggest, lastTwoWeeks, combine, isEtalonCreative } from './etalons.js'

const tasks = [
  { id: 'tp', name: 'Сделать предложение руки и сердца' },
  { id: 'tg', name: 'Сделать подарок, показать своё отношение' },
  { id: 'ts', name: 'Покупка для себя, подчеркнуть статус, порадовать себя' },
]
const WA = { id: 'wa', name: 'Реклама → WhatsApp' }
const PR = { id: 'pr', name: 'Профиль (bio, сторис)' }
const stages = { qual: 'Q', set: 'S', held: 'H' }

// Кампании: Алматы (c1), Астана (c2); группы g1/g2; объявления.
const ent = (id, level, parent, name, extra = {}) => ({ id, level, parent_id: parent, name, ...extra })
const entities = [
  ent('c1', 'campaign', null, 'Neo · Помолвка · WhatsApp · Алматы'),
  ent('c2', 'campaign', null, 'Neo · Помолвка · WhatsApp · Астана'),
  ent('g1', 'group', 'c1', 'группа'),
  ent('g2', 'group', 'c2', 'группа'),
  ent('a1', 'ad', 'g1', 'ЭТАЛОН · Помолвка · изготовление', { external_id: '1', converter_id: 'wa', permalink: 'https://www.instagram.com/p/ETAL/' }),
  ent('a2', 'ad', 'g1', 'ТЕСТ · Помолвка · примерка', { external_id: '2', converter_id: 'wa', permalink: 'https://www.instagram.com/reel/CAND/' }),
  ent('a3', 'ad', 'g2', 'ТЕСТ · Помолвка · примерка', { external_id: '3', converter_id: 'wa', permalink: 'https://www.instagram.com/reel/CAND/' }),
  ent('a4', 'ad', 'g1', 'ТЕСТ · Подарок · комплект', { external_id: '4', converter_id: 'wa', permalink: 'https://www.instagram.com/p/CHEAP/' }),
]
const cityOf = (id) => ({ a1: 'ala', a2: 'ala', a3: 'ast', a4: 'ala' })[id]
const excluded = (c) => c === 'ast'
const day = (n) => `2026-11-${String(n).padStart(2, '0')}`
const stats = [
  ...Array.from({ length: 14 }, (_, i) => ({ ad_entity_id: 'a1', day: day(i + 10), spend: 20000 })), // 280k
  ...Array.from({ length: 14 }, (_, i) => ({ ad_entity_id: 'a2', day: day(i + 10), spend: 15000 })), // 210k
  { ad_entity_id: 'a3', day: day(12), spend: 999999 }, // Астана — не считаем
  ...Array.from({ length: 7 }, (_, i) => ({ ad_entity_id: 'a4', day: day(i + 15), spend: 10000 })), // 70k
]
let id = 0
const deal = (ad, qual = false, extra = {}) => ({ id: `d${++id}`, ad_id: ad, created_at: '2026-11-15T10:00:00Z', is_unique: true, ...extra, _q: qual })
const deals = [
  ...Array.from({ length: 50 }, (_, i) => deal('1', i < 6)), // эталон: 50 заявок, 6 квалов → К 46 667, 12%
  ...Array.from({ length: 30 }, (_, i) => deal('2', i < 6, { client_task_id: 'tp' })), // кандидат: 30 заявок, 6 квалов → К 35 000, 20%
  ...Array.from({ length: 24 }, (_, i) => deal('4', i < 1)), // дешёвые без квалов: 24 → 1
]
const events = deals.filter((d) => d._q).map((d) => ({ deal_id: d.id, stage_id: 'Q' }))
const window = { from: '2026-11-03', to: '2026-11-30' }

describe('креатив и связка', () => {
  it('ключ публикации и задача из текста', () => {
    expect(permalinkKey('https://www.instagram.com/p/DZCk5OjjMWl/')).toBe('p/DZCk5OjjMWl')
    expect(permalinkKey('https://www.instagram.com/neo/reel/ABC/?x=1')).toBe('reel/ABC')
    expect(permalinkKey('')).toBe(null)
    expect(taskOfText('ТЕСТ · Подарок · изготовление · кулон · 05.12', tasks)).toBe('tg')
    expect(taskOfText('Neo · ВИТРИНА · WhatsApp', tasks)).toBe(null)
  })
  it('складывает объявления одной публикации, без Астаны', () => {
    const cr = creativesOf({ entities, stats, deals, events, stages, tasks, cityOf, excluded })
    const cand = cr.get('reel/CAND')
    expect(cand).toMatchObject({ spend: 210000, leads: 30, quals: 6, task_id: 'tp', converter_id: 'wa', days: 14 })
    expect(cand.cpq).toBe(35000)
    expect(cr.get('p/CHEAP').task_id).toBe('tg')
  })
})

describe('подсказки', () => {
  const creatives = creativesOf({ entities, stats, deals, events, stages, tasks, cityOf, excluded })
  const etalon = { id: 'e1', converter_id: 'wa', client_task_id: 'tp', permalink: 'https://www.instagram.com/p/ETAL/', title: 'Изготовление', cpl: 5300, cpq: 46000, cpl_kind: 'lead' }
  it('кандидат: квал дешевле эталона за те же дни и доля квалов не ниже', () => {
    const { candidates } = suggest({ creatives, converters: [WA, PR], etalons: [etalon], window })
    const c = candidates.find((x) => x.creative.key === 'reel/CAND')
    expect(c).toBeTruthy()
    expect(c.reason).toMatch(/Квал 35\s000 ₸ против 46\s667 ₸ у эталона за 03\.11–30\.11 \(−25%\)/)
    expect(c.reason).toMatch(/заявка → квал 20% против 12%/)
  })
  it('мало расхода или квалов — не кандидат', () => {
    const strict = { ...etalon, cpq: 60000 } // порог 240 000 ₸, у кандидата 210 000 ₸
    expect(suggest({ creatives, converters: [WA, PR], etalons: [strict], window }).candidates.some((x) => x.creative.key === 'reel/CAND')).toBe(false)
  })
  it('без эталона — первый с 3+ квалами при расходе ≥ 4 × среднего К', () => {
    const { candidates } = suggest({ creatives, converters: [WA, PR], etalons: [], window })
    expect(candidates.find((x) => x.creative.key === 'reel/CAND')?.reason).toMatch(/Первый в связке/)
  })
  it('эталон без цифр — сравнение со средним по конвертеру', () => {
    const bare = { ...etalon, cpl: null, cpq: null, permalink: 'https://www.instagram.com/p/NONE/' }
    const c = suggest({ creatives, converters: [WA, PR], etalons: [bare], window }).candidates.find((x) => x.creative.key === 'reel/CAND')
    expect(c?.reason).toMatch(/У эталона связки ещё нет цены квала/)
  })
  it('предупреждение: дешёвые заявки без квалов', () => {
    const { warnings } = suggest({ creatives, converters: [WA, PR], etalons: [etalon], window })
    expect(warnings.find((w) => w.kind === 'no_quals')?.creative.key).toBe('p/CHEAP')
  })
  it('выгорание эталона: две недели подряд заявка дороже З на 30%+', () => {
    const weekly = () => [{ cpl: 7000 }, { cpl: 7200 }]
    const { warnings } = suggest({ creatives, converters: [WA, PR], etalons: [etalon], window, weekly })
    expect(warnings.some((w) => w.kind === 'burnout')).toBe(true)
    const ok = suggest({ creatives, converters: [WA, PR], etalons: [etalon], window, weekly: () => [{ cpl: 7000 }, { cpl: 6000 }] })
    expect(ok.warnings.some((w) => w.kind === 'burnout')).toBe(false)
  })
  it('эталон-идея: несколько публикаций складываются, и сами не кандидаты', () => {
    const idea = { ...etalon, permalinks: ['https://www.instagram.com/p/ETAL/', 'https://www.instagram.com/reel/CAND/'] }
    const { candidates, etalonNow } = suggest({ creatives, converters: [WA, PR], etalons: [idea], window })
    expect(candidates.some((x) => x.creative.key === 'reel/CAND')).toBe(false)
    expect(etalonNow.get('e1')).toMatchObject({ spend: 490000, leads: 80, quals: 12, publications: 2 })
    expect(isEtalonCreative(idea, creatives.get('reel/CAND'))).toBe(true)
    expect(combine([])).toBe(null)
  })
  it('недели креатива', () => {
    const c = creatives.get('p/ETAL')
    const w = lastTwoWeeks(c, { stats, deals, window })
    expect(w.map((x) => [x.from, x.to])).toEqual([['2026-11-17', '2026-11-23'], ['2026-11-24', '2026-11-30']])
    expect(w[0].spend).toBe(140000)
  })
})
