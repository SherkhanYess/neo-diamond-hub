import { describe, it, expect } from 'vitest'
import {
  channelNumber, phoneTag, originOf, convIdOfNote, hookRows, apiMessageRow, pickConvLead, convPlan, ignoredPolygramLead, FIELDS,
  hubLeadDue, pickPhoneContact, hubContactPayload, hubLeadPayload, hubLeadNote,
} from './polygram.js'
import { parseInquiry, attributable, channelOf } from '../../../supabase/functions/_shared/inquiry.js'
import { showroomOf } from '../../../supabase/functions/_shared/siteClick.js'

describe('номер и origin', () => {
  it('номер канала из названия', () => {
    expect(channelNumber('WhatsApp: +7 776 670 8505')).toBe('77766708505')
    expect(phoneTag('WhatsApp: +7 776 670 8505')).toBe('+77766708505')
    expect(channelNumber('Neo Diamond')).toBe(null)
    // Номер Астаны в Polygram назван «WA Astana» без цифр (с 17.12.2026): номер — по id или названию канала.
    expect(channelNumber('WA Astana')).toBe('77776908505')
    expect(phoneTag('WA Astana')).toBe('+77776908505')
    expect(channelNumber('Любое имя', 'cmxrom3wy04eitf326bfyf112')).toBe('77776908505')
    expect(channelNumber('WhatsApp: Almaty', 'cmxjbb6yi026rh232ojprrnk0')).toBe('77766708505')
    expect(originOf('WHATSAPP', 'WA Astana')).toBe('polygram.wa.77776908505')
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

describe('hubLeadDue', () => {
  const now = Date.parse('2026-12-13T10:00:00Z')
  const base = { channel_type: 'WHATSAPP', started_by: 'customer', ad_id: '1202', first_message_at: '2026-12-13T09:30:00Z' }
  it('рекламное обращение без сделки через 15 мин → create', () => {
    expect(hubLeadDue({ conv: base, hit: null, now, mode: 'ads' })).toBe('create')
  })
  it('раньше 15 мин → wait', () => {
    expect(hubLeadDue({ conv: { ...base, first_message_at: '2026-12-13T09:50:00Z' }, hit: null, now, mode: 'ads' })).toBe('wait')
  })
  it('повторный клиент: только закрытые сделки → create', () => {
    expect(hubLeadDue({ conv: base, hit: { lead_id: 1, how: 'last' }, now, mode: 'ads' })).toBe('create')
  })
  it('есть открытая или своя сделка → no', () => {
    for (const how of ['note', 'created', 'open']) expect(hubLeadDue({ conv: base, hit: { lead_id: 1, how }, now, mode: 'ads' })).toBe('no')
  })
  it('без рекламы в режиме ads → no; в режиме all — только если сделок нет совсем', () => {
    const c = { ...base, ad_id: null }
    expect(hubLeadDue({ conv: c, hit: null, now, mode: 'ads' })).toBe('no')
    expect(hubLeadDue({ conv: c, hit: null, now, mode: 'all' })).toBe('create')
    expect(hubLeadDue({ conv: c, hit: { lead_id: 1, how: 'last' }, now, mode: 'all' })).toBe('no')
  })
  it('только click_id тоже реклама', () => {
    expect(hubLeadDue({ conv: { ...base, ad_id: null, click_id: 'Af1' }, hit: null, now, mode: 'ads' })).toBe('create')
  })
  it('выключено, не WhatsApp, начали мы → no', () => {
    expect(hubLeadDue({ conv: base, hit: null, now, mode: undefined })).toBe('no')
    expect(hubLeadDue({ conv: { ...base, channel_type: 'INSTAGRAM' }, hit: null, now, mode: 'ads' })).toBe('no')
    expect(hubLeadDue({ conv: { ...base, started_by: 'business' }, hit: null, now, mode: 'ads' })).toBe('no')
  })
})

describe('сделка от хаба', () => {
  it('pickPhoneContact: по последним 10 цифрам поля PHONE', () => {
    const cs = [
      { id: 5, custom_fields_values: [{ field_code: 'PHONE', values: [{ value: '+7 701 111 22 33' }] }] },
      { id: 7, custom_fields_values: [{ field_code: 'PHONE', values: [{ value: '87012582928' }] }] },
    ]
    expect(pickPhoneContact(cs, '77012582928')).toBe(7)
    expect(pickPhoneContact(cs, '77000000000')).toBe(null)
  })
  it('payload: имя, этап, контакт, тег номера; без имени — номер', () => {
    const p = hubLeadPayload({ name: 'Айгерим', phone: '77012582928', contactId: '7', channelName: 'WhatsApp: +7 776 670 8505' })
    expect(p).toEqual({
      name: 'Обращение: Айгерим (WhatsApp)', pipeline_id: 9907362, status_id: 86428934,
      _embedded: { contacts: [{ id: 7 }], tags: [{ name: '+77766708505' }] },
    })
    expect(hubContactPayload('', '77012582928').name).toBe('+77012582928')
    expect(hubContactPayload('💍✨', '77012582928').name).toBe('+77012582928')
    expect(hubLeadPayload({ name: 'Дина 💎 Ким', phone: '7701', contactId: 1 }).name).toBe('Обращение: Дина Ким (WhatsApp)')
    expect(hubContactPayload(' Дина ', '77012582928').custom_fields_values[0].values[0].value).toBe('+77012582928')
  })
  it('примечание читается convIdOfNote и не попадает под ignoredPolygramLead', () => {
    expect(convIdOfNote(hubLeadNote('cmxla8f8k00p5b132r9vu4a8a', '1202'))).toBe('cmxla8f8k00p5b132r9vu4a8a')
    expect(ignoredPolygramLead('Обращение: Айгерим (WhatsApp)')).toBe(false)
  })
})
