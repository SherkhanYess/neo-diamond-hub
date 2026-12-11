import { describe, it, expect } from 'vitest'
import {
  channelNumber, phoneTag, originOf, convIdOfNote, hookRows, apiMessageRow, pickConvLead, convPlan, ignoredPolygramLead, FIELDS,
} from './polygram.js'
import { parseInquiry, attributable, channelOf } from '../../../supabase/functions/_shared/inquiry.js'
import { showroomOf } from '../../../supabase/functions/_shared/siteClick.js'

describe('номер и origin', () => {
  it('номер канала из названия', () => {
    expect(channelNumber('WhatsApp: +7 776 670 8505')).toBe('77766708505')
    expect(phoneTag('WhatsApp: +7 776 670 8505')).toBe('+77766708505')
    expect(channelNumber('Neo Diamond')).toBe(null)
  })
  it('origin WhatsApp с номером → Алматы, канал WhatsApp', () => {
    const o = originOf('WHATSAPP', 'WhatsApp: +7 776 670 8505')
    expect(o).toBe('polygram.wa.77766708505')
    expect(showroomOf(o)).toBe('almaty')
    expect(channelOf(o)).toBe('whatsapp')
    expect(originOf('INSTAGRAM', 'Instagram: @neodiamond.kz')).toBe('polygram.instagram')
  })
  it('id диалога из примечания', () => {
    expect(convIdOfNote('Диалог в Polygram: https://polygram.chat/inbox?conversation=cmxjbbvvj01iqhy32wgqzfw02')).toBe('cmxjbbvvj01iqhy32wgqzfw02')
    expect(convIdOfNote('просто текст')).toBe(null)
  })
})

describe('вебхук → строки', () => {
  it('conversation.started с рекламой', () => {
    const r = hookRows('conversation.started', {
      conversation_id: 'c1', channel_type: 'WHATSAPP', contact_id: 'k1', first_inbound_at: '2026-12-12T05:00:00Z',
      contact: { phone: '+7 705 711 5418' }, first_inbound_text: 'Здравствуйте',
      source: { ad_id: '120248260151130292', click_id: 'ARAk', utm: { source: 'ig' } },
    })
    expect(r.conversation).toMatchObject({ conversation_id: 'c1', phone: '77057115418', ad_id: '120248260151130292', click_id: 'ARAk' })
  })
  it('message.sent без сотрудника — бот, с сотрудником — человек', () => {
    const base = { message_id: 'm1', conversation_id: 'c1', sent_at: '2026-12-12T05:00:00Z' }
    expect(hookRows('message.sent', base).message).toMatchObject({ dir: 'out', bot: true })
    expect(hookRows('message.sent', { ...base, sender_user_id: 'u1' }).message).toMatchObject({ dir: 'out', bot: false })
    expect(hookRows('message.received', base).message).toMatchObject({ dir: 'in', bot: false })
    expect(hookRows('tag.added', base)).toBe(null)
  })
  it('сообщение из API', () => {
    const conv = { id: 'c1', channel_type: 'WHATSAPP', contact: { id: 'k1', external_id: '77057115418' } }
    expect(apiMessageRow({ id: 'm1', direction: 'outbound', sent_at: 'x', sender: { user_id: 'u' } }, conv)).toMatchObject({
      message_id: 'm1', conversation_id: 'c1', dir: 'out', bot: false, phone: '77057115418',
    })
  })
})

describe('диалог → сделка', () => {
  const t = Date.parse('2026-12-12T05:00:00Z') / 1000
  const leads = [
    { id: 1, created_at: t - 86400 * 30, status_id: 142 },
    { id: 2, created_at: t - 86400 * 2, status_id: 100 },
    { id: 3, created_at: t + 5, status_id: 100 },
  ]
  it('по примечанию', () => {
    expect(pickConvLead({ convId: 'c9', firstAt: null, leads, noteConv: new Map([[1, ['c9']]]) })).toEqual({ lead_id: 1, how: 'note' })
  })
  it('по времени создания', () => {
    expect(pickConvLead({ convId: 'c9', firstAt: '2026-12-12T05:00:00Z', leads })).toEqual({ lead_id: 3, how: 'created' })
  })
  it('иначе последняя открытая', () => {
    expect(pickConvLead({ convId: 'c9', firstAt: '2026-12-20T05:00:00Z', leads })).toEqual({ lead_id: 3, how: 'open' })
    expect(pickConvLead({ convId: 'c9', firstAt: null, leads: [leads[0]] })).toEqual({ lead_id: 1, how: 'last' })
    expect(pickConvLead({ convId: 'c9', leads: [] })).toBe(null)
  })
})

describe('что записать в сделку', () => {
  const conv = { ad_id: '120248260151130292', click_id: 'ARAk', channel_name: 'WhatsApp: +7 776 670 8505' }
  it('реклама: поля, код текстом для amocrm-hook, тег номера', () => {
    const p = convPlan({ custom_fields_values: [], _embedded: { tags: [] } }, conv, parseInquiry, attributable)
    expect(p.set[FIELDS.ad]).toBe('120248260151130292')
    expect(p.set[FIELDS.ctwa]).toBe('ARAk')
    expect(parseInquiry(p.set[FIELDS.code], 'whatsapp')).toMatchObject({ kind: 'ctwa', adId: '120248260151130292' })
    expect(p.tag).toBe('+77766708505')
  })
  it('заполненные поля и тег не трогаем', () => {
    const lead = {
      custom_fields_values: [{ field_id: FIELDS.ad, values: [{ value: '1' }] }, { field_id: FIELDS.ctwa, values: [{ value: 'x' }] }],
      _embedded: { tags: [{ name: '+77766708505' }] },
    }
    const p = convPlan(lead, conv, parseInquiry, attributable)
    expect(p.set[FIELDS.ad]).toBeUndefined()
    expect(p.set[FIELDS.ctwa]).toBeUndefined()
    expect(p.tag).toBe(null)
  })
  it('код сайта в первом сообщении — пишем; обычный текст — нет', () => {
    const c = { channel_name: conv.channel_name }
    expect(convPlan({}, { ...c, first_text: 'Понравилось кольцо [T·ib-ОБ·g]' }, parseInquiry, attributable).set[FIELDS.code]).toContain('[T·ib-ОБ·g]')
    expect(convPlan({}, { ...c, first_text: 'Здравствуйте, сколько стоит?' }, parseInquiry, attributable).set[FIELDS.code]).toBeUndefined()
  })
})

describe('сделки Polygram по Директу и Telegram не считаем', () => {
  it('по названию', () => {
    expect(ignoredPolygramLead('Обращение: Raikhan (Instagram)')).toBe(true)
    expect(ignoredPolygramLead('Обращение: Danelya Sales (Telegram)')).toBe(true)
    expect(ignoredPolygramLead('Обращение: Таке (WhatsApp)')).toBe(false)
    expect(ignoredPolygramLead('Сделка #1')).toBe(false)
  })
})
