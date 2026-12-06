import { describe, it, expect } from 'vitest'
import { capiEvent, waPhoneOf, dialogStageRow, CAPI_MAX_AGE_MS } from './metaCapi.js'

const now = Date.parse('2026-12-07T12:00:00Z')
const cfg = {
  lines: {
    '+77766708505': { waba: '1512754266998807', dataset: '1178635461175015' },
    '+77776908505': { waba: '2790488587980795', dataset: '4795213700761745', enabled: false },
  },
}
const row = (o = {}) => ({
  crm_id: '12945245',
  ctwa_clid: 'Afgxkg',
  wa_phone: '+77766708505',
  revenue: null,
  stage: 'Квалифицирован',
  entered_at: '2026-12-06T10:00:00Z',
  ...o,
})

describe('capiEvent', () => {
  it('квал → QualifiedLead с ctwa_clid и WABA Алматы', () => {
    const r = capiEvent(row(), cfg, now)
    expect(r.send).toBe(true)
    expect(r.line.dataset).toBe('1178635461175015')
    expect(r.event).toEqual({
      event_name: 'QualifiedLead',
      event_time: Date.parse('2026-12-06T10:00:00Z') / 1000,
      event_id: '12945245:QualifiedLead',
      action_source: 'business_messaging',
      messaging_channel: 'whatsapp',
      user_data: { whatsapp_business_account_id: '1512754266998807', ctwa_clid: 'Afgxkg' },
    })
  })
  it('встречи → AddToCart / InitiateCheckout', () => {
    expect(capiEvent(row({ stage: 'Встреча назначена' }), cfg, now).event.event_name).toBe('AddToCart')
    expect(capiEvent(row({ stage: 'Встреча состоялась' }), cfg, now).event.event_name).toBe('InitiateCheckout')
  })
  it('продажа → Purchase с суммой в тенге; без суммы не шлём', () => {
    const r = capiEvent(row({ stage: 'Продажа', revenue: '450000' }), cfg, now)
    expect(r.event.event_name).toBe('Purchase')
    expect(r.event.custom_data).toEqual({ currency: 'KZT', value: 450000 })
    expect(capiEvent(row({ stage: 'Продажа', revenue: 0 }), cfg, now)).toEqual({ send: false, why: 'no_value' })
  })
  it('прочие этапы не шлём', () => {
    expect(capiEvent(row({ stage: 'Заявка' }), cfg, now).why).toBe('stage')
    expect(capiEvent(row({ stage: 'Выдача' }), cfg, now).why).toBe('stage')
  })
  it('без ctwa_clid не шлём', () => {
    expect(capiEvent(row({ ctwa_clid: null }), cfg, now).why).toBe('no_clid')
  })
  it('Астана выключена, неизвестный номер и без номера — не шлём', () => {
    expect(capiEvent(row({ wa_phone: '+77776908505' }), cfg, now).why).toBe('line')
    expect(capiEvent(row({ wa_phone: '+70000000000' }), cfg, now).why).toBe('line')
    expect(capiEvent(row({ wa_phone: null }), cfg, now).why).toBe('line')
  })
  it('старше 7 дней (с запасом в час) не шлём', () => {
    const edge = new Date(now - CAPI_MAX_AGE_MS + 60000).toISOString()
    expect(capiEvent(row({ entered_at: edge }), cfg, now).send).toBe(true)
    const old = new Date(now - CAPI_MAX_AGE_MS - 60000).toISOString()
    expect(capiEvent(row({ entered_at: old }), cfg, now).why).toBe('old')
  })
  it('время из будущего прижимается к сейчас; формат Postgres читается', () => {
    expect(capiEvent(row({ entered_at: '2026-12-07T13:00:00Z' }), cfg, now).event.event_time).toBe(now / 1000)
    expect(capiEvent(row({ entered_at: '2026-12-06 10:00:00+00' }), cfg, now).send).toBe(true)
  })
  it('свой список событий из настроек', () => {
    const r = capiEvent(row({ stage: 'Заявка' }), { ...cfg, events: { 'Заявка': 'LeadSubmitted' } }, now)
    expect(r.event.event_name).toBe('LeadSubmitted')
  })
})

describe('waPhoneOf', () => {
  it('находит номер по тегу Kelesu', () => {
    expect(waPhoneOf(['kelesu', '+77766708505'])).toBe('+77766708505')
    expect(waPhoneOf([{ name: 'kelesu' }, { name: '+7 776 670 8505' }])).toBe('+77766708505')
    expect(waPhoneOf(['kelesu', 'WZ (Алматы)'])).toBe(null)
    expect(waPhoneOf([])).toBe(null)
  })
})

describe('dialogStageRow → LeadSubmitted', () => {
  const deal = { crm_id: 12944401, ctwa_clid: 'Afg', wa_phone: '+77766708505', created_at: '2026-12-05T10:00:00Z', is_reload: false }
  const m = (at, dir) => ({ at: `2026-12-05T${at}:00Z`, dir })
  const chat = [
    m('10:00', 'in'), m('10:01', 'out'), // первое сообщение клиента не считается
    m('10:05', 'in'), m('10:06', 'in'), // подряд — один ответ
    m('10:10', 'out'), m('10:15', 'in'),
    m('10:20', 'out'), m('10:25', 'in'), // третий ответ
    m('10:30', 'out'), m('10:35', 'in'),
  ]
  it('время события — третий ответ клиента', () => {
    const r = dialogStageRow(deal, chat)
    expect(r).toMatchObject({ crm_id: '12944401', stage: 'Диалог 3+', entered_at: '2026-12-05T10:25:00Z' })
    const e = capiEvent(r, cfg, Date.parse('2026-12-07T12:00:00Z'))
    expect(e.event.event_name).toBe('LeadSubmitted')
    expect(e.event.event_id).toBe('12944401:LeadSubmitted')
  })
  it('два ответа — не диалог', () => {
    expect(dialogStageRow(deal, chat.slice(0, 7))).toBe(null)
  })
  it('перезагрузка: первые 15 минут не считаются', () => {
    expect(dialogStageRow({ ...deal, is_reload: true }, chat)).toBe(null)
  })
})
