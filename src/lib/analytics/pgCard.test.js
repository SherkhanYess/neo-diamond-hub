import { describe, it, expect } from 'vitest'
import { konverterOf, cityOfChannel, iceBreakerOf, sourceLabel, cardFill, fillResponse, meetingPayload, MEETING_SLOTS, KONVERTER } from './pgCard.js'
import { ENTRIES } from '../../../supabase/functions/_shared/inquiry.js'

const ALM = { channelType: 'WHATSAPP', channelName: 'WhatsApp: +7 776 670 8505', channelId: 'cmxjbb6yi026rh232ojprrnk0' }
const AST = { channelType: 'WHATSAPP', channelName: 'WA Astana', channelId: 'cmxrom3wy04eitf326bfyf112' }

describe('pgCard: источник в карточку Polygram', () => {
  it('конвертер хаба → вариант поля Polygram', () => {
    expect(konverterOf('Реклама → WhatsApp')).toBe('Таргет. реклама (WhatsApp)')
    expect(konverterOf('Профиль (bio, сторис)')).toBe('Профиль (WhatsApp Bio/Direct)')
    expect(konverterOf('Гайд-каталог')).toBe('Сайт (Гайд -> WhatsApp)')
    expect(konverterOf('WhatsApp')).toBe(null)
    expect(konverterOf(null)).toBe(null)
  })
  it('город — по номеру, на который написали; Instagram — без города', () => {
    expect(cityOfChannel(ALM.channelType, ALM.channelName, ALM.channelId)).toBe('Алматы')
    expect(cityOfChannel(AST.channelType, AST.channelName)).toBe('Астана')
    expect(cityOfChannel('INSTAGRAM', 'Instagram: @neodiamond.kz')).toBe(null)
  })
  it('кнопки-вопросы WhatsApp Manager', () => {
    expect(iceBreakerOf('Хочу получить каталог! (простой вариант)')).toBe('каталог')
    expect(iceBreakerOf('Хочу получить ссылку на конструктор и создать украшение на базе готовых дизайнов')).toBe('конструктор')
    expect(iceBreakerOf('Здравствуйте')).toBe(null)
  })
  it('подпись источника', () => {
    expect(sourceLabel({ ...ALM, adId: '1202', adName: 'Видео помолвка' })).toBe('Реклама Meta: Видео помолвка')
    expect(sourceLabel({ channelType: 'INSTAGRAM', adId: '52' })).toBe('Реклама Meta → Директ: 52')
    expect(sourceLabel({ ...ALM, utmSource: 'instagram', utmMedium: 'bio', entries: ENTRIES, converterName: 'Профиль (bio, сторис)' })).toBe('Instagram · bio')
    expect(sourceLabel({ ...ALM, utmSource: 'instagram', utmMedium: 'site', utmCampaign: 'model', utmContent: 'is', entries: ENTRIES })).toBe('Сайт neodiamond.kz (модель) ← Instagram · сторис')
    expect(sourceLabel({ ...ALM, utmSource: 'none', utmMedium: 'site', utmCampaign: 'other', utmContent: 'nk', entries: ENTRIES })).toBe('Сайт neodiamond.kz (сайт)')
    expect(sourceLabel({ channelType: 'INSTAGRAM', entries: ENTRIES })).toBe('Instagram Директ')
    expect(sourceLabel({ ...ALM, firstText: 'Хочу получить каталог! (простой вариант)', entries: ENTRIES })).toBe('Кнопка-вопрос WhatsApp: «каталог»')
    expect(sourceLabel({ ...ALM, firstText: 'Добрый день', entries: ENTRIES })).toBe('Без источника: написал сам')
  })
  it('cardFill: реклама → конвертер «Таргет», город по номеру', () => {
    expect(cardFill({ ...AST, adId: '1', adName: 'X', converterName: 'Реклама → WhatsApp' })).toEqual({ konverter: KONVERTER.ads, istochnik: 'Реклама Meta: X', gorod: 'Астана' })
    expect(cardFill({ ...ALM, firstText: 'Привет', entries: ENTRIES })).toEqual({ istochnik: 'Без источника: написал сам', gorod: 'Алматы' })
  })
  it('fillResponse пишет только в пустые поля и только допустимые варианты', () => {
    expect(fillResponse({ konverter: KONVERTER.ads, istochnik: 'Реклама Meta: X', gorod: 'Астана', cur_konverter: null, cur_istochnik: '', cur_gorod: '$contact.custom.gorod_zakaza' }))
      .toEqual({ set: { konverter: KONVERTER.ads, istochnik: 'Реклама Meta: X', gorod_zakaza: 'Астана' } })
    expect(fillResponse({ konverter: KONVERTER.ads, istochnik: 'A', gorod: 'Астана', cur_konverter: '2GIS', cur_istochnik: 'B', cur_gorod: 'Шымкент' })).toEqual({ set: {} })
    expect(fillResponse({ konverter: 'что-то', gorod: 'Париж' })).toEqual({ set: {} })
  })
  it('встреча из формы: дата и время Алматы', () => {
    expect(meetingPayload({ meeting_date: '2026-12-25', meeting_time: '15:30' })).toEqual({ at: '2026-12-25T10:30:00.000Z', date: '2026-12-25', time: '15:30', label: '25.12.2026 в 15:30' })
    expect(meetingPayload({ meeting_date: '', meeting_time: '15:30' })).toBe(null)
    expect(MEETING_SLOTS[0]).toBe('10:00')
    expect(MEETING_SLOTS.at(-1)).toBe('20:30')
  })
})
