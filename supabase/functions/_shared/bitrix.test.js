import { describe, it, expect } from 'vitest'
import { normPhone, phonesOf, fieldText, buildCard, cardHash, parseBitrixEvent, money, needSync } from './bitrix.js'

describe('Битрикс → Polygram', () => {
  it('телефоны приводятся к +7…', () => {
    expect(normPhone('8 701 123 45 67')).toBe('+77011234567')
    expect(normPhone('+7 (701) 123-45-67')).toBe('+77011234567')
    expect(normPhone('7011234567')).toBe('+77011234567')
    expect(normPhone('77011234567')).toBe('+77011234567')
    expect(normPhone('+971 50 123 45 67')).toBe('+971501234567')
    expect(normPhone('930326300096')).toBe(null) // ИИН без «+» — не телефон
    expect(normPhone('+77766708505')).toBe(null) // наш номер
    expect(normPhone('')).toBe(null)
    expect(phonesOf({ PHONE: [{ VALUE: '87011234567' }, { VALUE: '+77011234567' }, { VALUE: 'x' }] })).toEqual(['+77011234567'])
  })

  it('поля: списки — названия, «-» пусто, даты по-русски', () => {
    const en = { type: 'enumeration', items: [{ ID: '44', VALUE: 'Кольцо' }, { ID: '320', VALUE: '-' }, { ID: '322', VALUE: '16' }] }
    expect(fieldText(['44'], en)).toBe('Кольцо')
    expect(fieldText(320, en)).toBe('')
    expect(fieldText(322, en)).toBe('16')
    expect(fieldText(false, en)).toBe('')
    expect(fieldText('2026-12-27T03:00:00+03:00', { type: 'date' })).toBe('27.12.2026')
    expect(fieldText('-', { type: 'string' })).toBe('')
    expect(fieldText(' Навсегда ', { type: 'string' })).toBe('Навсегда')
    expect(money('3850000.00')).toBe('3 850 000 ₸')
    expect(money(0)).toBe('')
  })

  it('карточка заказа и отпечаток', () => {
    const deal = { ID: '10564', TITLE: '4855 Платина Дубай', OPPORTUNITY: '3850000.00', UF_CRM_1759665859738: ['44'] }
    const fields = { UF_CRM_1759665859738: { type: 'enumeration', items: [{ ID: '44', VALUE: 'Кольцо' }] } }
    const c = buildCard(deal, 'Новый заказ', fields, 'neodiamond.bitrix24.kz')
    expect(c).toMatchObject({ id: '10564', title: '4855 Платина Дубай', stage: 'Новый заказ', sum: '3 850 000 ₸', type: 'Кольцо', model: '', url: 'https://neodiamond.bitrix24.kz/crm/deal/details/10564/' })
    expect(cardHash(c)).toBe(cardHash({ ...c }))
    expect(cardHash(c)).not.toBe(cardHash({ ...c, stage: 'Бриллианты подобраны' }))
  })

  it('событие исходящего вебхука', () => {
    const p = new URLSearchParams('event=ONCRMDEALUPDATE&data%5BFIELDS%5D%5BID%5D=10564&auth%5Bapplication_token%5D=abc')
    expect(parseBitrixEvent(p)).toEqual({ event: 'ONCRMDEALUPDATE', dealId: '10564', token: 'abc' })
  })

  it('сверка: догоняем новые и отставшие, не дёргаем остальное', () => {
    const now = Date.parse('2026-12-21T12:00:00Z')
    const d = { ID: '1', STAGE_ID: 'C2:WON' }
    const log = { stage_id: 'C2:WON', tag_stage_id: 'C2:WON', last_error: null, updated_at: '2026-12-21T00:00:00Z' }
    expect(needSync(d, undefined, now)).toBe(true)
    expect(needSync(d, log, now)).toBe(false)
    expect(needSync(d, { ...log, stage_id: 'C2:NEW' }, now)).toBe(true)
    expect(needSync(d, { ...log, tag_stage_id: null }, now)).toBe(true)
    expect(needSync(d, { ...log, tag_stage_id: null, updated_at: '2026-12-21T11:30:00Z' }, now)).toBe(false)
    expect(needSync(d, { ...log, last_error: 'карточка: 422' }, now)).toBe(true)
    expect(needSync(d, { ...log, last_error: 'карточка: 422', updated_at: '2026-12-21T08:00:00Z' }, now)).toBe(false)
  })
})
