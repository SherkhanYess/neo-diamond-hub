import { describe, it, expect } from 'vitest'
import { messageGaps, dialogDue, triggerBody, GAP_GRACE_MS } from './polygramHub.js'

const NOW = Date.parse('2026-12-13T14:00:00Z')
const ago = (min) => new Date(NOW - min * 60e3).toISOString()

describe('контроль вебхука Polygram', () => {
  it('диалог без сообщений дольше 3 минут — пропуск', () => {
    const r = messageGaps(
      [
        { conversation_id: 'a', started: true, received_at: ago(10) },
        { conversation_id: 'b', started: true, received_at: ago(30) },
      ],
      new Set(['a']),
      NOW,
    )
    expect(r).toEqual({ gaps: ['b'], since: ago(30) })
  })
  it('свежий диалог (первое сообщение ещё в пути) и старше 6 часов — не пропуск', () => {
    const r = messageGaps(
      [
        { conversation_id: 'fresh', started: true, received_at: new Date(NOW - GAP_GRACE_MS + 1000).toISOString() },
        { conversation_id: 'old', started: true, received_at: ago(7 * 60) },
        { conversation_id: 'msgonly', started: false, received_at: ago(20) },
      ],
      new Set(),
      NOW,
    )
    expect(r).toEqual({ gaps: [], since: null })
  })
})

describe('«Диалог состоялся» в Polygram', () => {
  const m = (min, dir) => ({ at: ago(min), dir })
  it('3 ответа клиента после наших сообщений — пора', () => {
    const r = dialogDue([m(60, 'in'), m(59, 'out'), m(58, 'in'), m(57, 'out'), m(56, 'in'), m(55, 'out'), m(54, 'in')], ago(24 * 60))
    expect(r).toEqual({ due: true, replies: 3, dialog_at: ago(54) })
  })
  it('пять сообщений клиента подряд до нашего ответа — это не 3 ответа', () => {
    const r = dialogDue([m(10, 'in'), m(10, 'in'), m(10, 'in'), m(10, 'in'), m(10, 'in'), m(9, 'out'), m(8, 'in'), m(7, 'out'), m(6, 'in')], null)
    expect(r).toEqual({ due: false, why: 'replies' })
  })
  it('клиент последний раз писал до since — старый диалог не трогаем', () => {
    const r = dialogDue([m(600, 'out'), m(599, 'in'), m(598, 'out'), m(597, 'in'), m(596, 'out'), m(595, 'in')], ago(60))
    expect(r).toEqual({ due: false, why: 'old' })
  })
})

describe('запуск сценария', () => {
  it('контакт по id Polygram, ключ повтора — диалог', () => {
    expect(triggerBody({ conversation_id: 'c1', contact_id: 'k1', phone: '7701' }, 'dialog')).toEqual({
      contact: { id: 'k1' },
      request_id: 'dialog:c1',
      data: { conversation_id: 'c1', source: 'infocenter' },
    })
  })
  it('без id — по номеру; без номера — не запускаем', () => {
    expect(triggerBody({ conversation_id: 'c2', phone: '77011234567' }, 'dialog').contact).toEqual({ external_id: '77011234567' })
    expect(triggerBody({ conversation_id: 'c3' }, 'dialog')).toBeNull()
  })
})

import { chatStats, inquiryDeal } from './polygramHub.js'
import { parseInquiry } from '../../../supabase/functions/_shared/inquiry.js'

describe('скорость ответа по переписке Polygram', () => {
  it('днём: от первого входящего до первого ответа человека, бот — отдельно', () => {
    const r = chatStats([
      { at: '2026-12-13T07:00:00Z', dir: 'in' }, // 12:00 Алматы
      { at: '2026-12-13T07:00:02Z', dir: 'out', bot: true },
      { at: '2026-12-13T07:05:00Z', dir: 'out', bot: false },
    ])
    expect(r).toMatchObject({ first_in_at: '2026-12-13T07:00:00Z', bot_reply_at: '2026-12-13T07:00:02Z', first_reply_at: '2026-12-13T07:05:00Z', first_response_sec: 300, first_response_minutes: 5, first_response_offhours: false })
  })
  it('ночью: отсчёт с 10:00 утра, ответ до 10:00 — 0', () => {
    const r = chatStats([
      { at: '2026-12-13T17:00:00Z', dir: 'in' }, // 22:00 Алматы
      { at: '2026-12-14T03:30:00Z', dir: 'out', bot: false }, // 08:30 — до 10:00
    ])
    expect(r).toMatchObject({ first_response_sec: 0, first_response_offhours: true })
    const r2 = chatStats([
      { at: '2026-12-13T02:00:00Z', dir: 'in' }, // 07:00 Алматы
      { at: '2026-12-13T05:10:00Z', dir: 'out', bot: false }, // 10:10
    ])
    expect(r2).toMatchObject({ first_response_sec: 600, first_response_offhours: true })
  })
})

describe('строка обращения из Polygram', () => {
  const brands = { neodiamond: 'B1', taena: 'B2' }
  const base = { conversation_id: 'c1', contact_id: 'k1', phone: '77011234567', first_message_at: '2026-12-13T12:00:00Z', received_at: '2026-12-13T12:00:05Z' }
  it('индивидуальный код сайта → метки сайта', () => {
    const d = inquiryDeal({ ...base, first_text: 'Здравствуйте! Индивидуальный код: [N·dd-ПД·f]' }, [], parseInquiry, brands)
    expect(d).toMatchObject({ crm_id: 'pg:c1', brand_id: 'B1', utm_source: 'none', utm_medium: 'site', utm_campaign: 'feed', utm_content: 'dd', created_at: '2026-12-13T12:00:00Z', is_unique: true, is_ignored: false })
    expect(d.inquiry).toMatchObject({ kind: 'site', code: '[N·dd-ПД·f]' })
  })
  it('реклама → ctwa с объявлением и кликом', () => {
    const d = inquiryDeal({ ...base, ad_id: '120248300912260292', click_id: 'clid1' }, [], parseInquiry, brands)
    expect(d).toMatchObject({ utm_source: 'instagram', utm_medium: 'ctwa', ad_id: '120248300912260292', ctwa_clid: 'clid1' })
  })
  it('Директ без кода → instagram / direct', () => {
    const d = inquiryDeal({ ...base, channel_type: 'INSTAGRAM', first_text: 'Здравствуйте, сколько стоит?' }, [], parseInquiry, brands)
    expect(d).toMatchObject({ utm_source: 'instagram', utm_medium: 'direct', crm_id: 'pg:' + base.conversation_id })
  })
  it('реклама в Директ → профиль (instagram / direct), объявление сохраняется', () => {
    const d = inquiryDeal({ ...base, channel_type: 'INSTAGRAM', ad_id: '120248300912260292' }, [], parseInquiry, brands)
    expect(d).toMatchObject({ utm_source: 'instagram', utm_medium: 'direct', ad_id: '120248300912260292' })
  })
  it('без кода → «Без источника / WhatsApp»', () => {
    const d = inquiryDeal({ ...base, first_text: 'Здравствуйте! Хочу подобрать подарок' }, [], parseInquiry, brands)
    expect(d).toMatchObject({ utm_source: 'none', utm_medium: 'whatsapp', ad_id: null })
  })
})

import { directLead, markAt, stageMarks, ladderStages, TAG_STAGE } from './polygramHub.js'
describe('этапы из тегов Polygram', () => {
  const ev = (id, tag, at, extra = {}) => ({ id, tag, category: 'Первичная продажа', at, contact_id: 'c' + id, conversation_ids: ['v' + id], ...extra })
  it('ночные отметки считаются; после полуночи — прошедшим днём', () => {
    expect(markAt('2026-12-14T20:26:00Z')).toBe('2026-12-14T18:59:00.000Z') // 15.12 01:26 Алматы → 14.12 23:59
    expect(markAt('2026-12-13T18:40:00Z')).toBe('2026-12-13T18:40:00Z') // 23:40 — тот же день
    expect(markAt('2026-12-15T01:00:00Z')).toBe('2026-12-15T01:00:00Z') // 06:00 — уже новый день
    const night = ['20:26', '20:27', '20:28', '20:29'].map((t, i) => ev('n' + i, 'Встреча проведена', `2026-12-14T${t}:00Z`))
    const rows = stageMarks(night, [], new Map())
    expect(rows.map((r) => r.backfill)).toEqual([false, false, false, false])
    expect(rows.every((r) => r.at === '2026-12-14T18:59:00.000Z')).toBe(true)
  })
  it('сделка: из диалога события, иначе последний диалог контакта; обращение pg — если amo нет', () => {
    const convs = [
      { conversation_id: 'v1', contact_id: 'c1', lead_id: 13078655, first_message_at: '2026-12-13T10:00:00Z' },
      { conversation_id: 'old', contact_id: 'c2', lead_id: 111, first_message_at: '2026-12-01T10:00:00Z' },
      { conversation_id: 'new', contact_id: 'c2', lead_id: 222, first_message_at: '2026-12-10T10:00:00Z' },
      { conversation_id: 'v3', contact_id: 'c3', lead_id: null, first_message_at: '2026-12-14T10:00:00Z' },
    ]
    const pg = new Map([['v3', 'pg:v3']])
    const rows = stageMarks(
      [
        ev('1', 'Встреча назначена', '2026-12-16T07:29:00Z'),
        { ...ev('2', 'Квалификация пройдена', '2026-12-16T08:00:00Z'), contact_id: 'c2', conversation_ids: ['gone'] },
        ev('3', 'Встреча проведена', '2026-12-16T09:00:00Z'),
        ev('4', 'Ответственный назначен', '2026-12-16T09:00:00Z'),
      ],
      convs,
      pg,
    )
    expect(rows.map((r) => [r.event_id, r.stage_name, r.lead_id, r.pg_crm_id, r.backfill])).toEqual([
      ['1', 'Встреча назначена', 13078655, null, false],
      ['2', 'Квалифицирован', 222, null, false],
      ['3', 'Встреча состоялась', null, 'pg:v3', false],
    ])
  })
  it('Директ: сделка amo по времени первого сообщения, две подходящие — никакая', () => {
    const c = { first_message_at: '2026-12-20T16:17:11.048Z' }
    const f = (lead_id, at, origin = 'instagram_business') => ({ lead_id, at, origin })
    expect(directLead(c, [f(1, '2026-12-20T16:17:07Z'), f(2, '2026-12-20T16:20:00Z')])).toBe(1)
    expect(directLead(c, [f(1, '2026-12-20T16:17:07Z'), f(2, '2026-12-20T16:17:15Z')])).toBe(null)
    expect(directLead(c, [f(1, '2026-12-20T16:17:07Z', 'kz.api.kelesu')])).toBe(null)
    expect(directLead({}, [f(1, '2026-12-20T16:17:07Z')])).toBe(null)
  })
  it('ступени без amo: до этапа включительно, без заявки и продажи', () => {
    const st = ['Заявка', 'Квалифицирован', 'Встреча назначена', 'Встреча состоялась', 'Продажа'].map((name, i) => ({ name, sort_order: i + 1, is_sale: name === 'Продажа' }))
    expect(ladderStages('Встреча состоялась', st)).toEqual(['Квалифицирован', 'Встреча назначена', 'Встреча состоялась'])
    expect(ladderStages('Продажа', st)).toEqual(['Квалифицирован', 'Встреча назначена', 'Встреча состоялась'])
    expect(TAG_STAGE['Сделка успешна']).toBe('Продажа')
  })
})

import { cardPayload } from './polygramHub.js'
describe('карточка из сценария Polygram', () => {
  it('пустые переменные — не заполнено, остальное как есть', () => {
    const r = cardPayload({ contact_id: 'cmxk9upu602840f32hbatophm', conversation_id: '$conversation.id', tag: 'Квалификация пройдена', actor: '$me.name', city: 'Алматы', qual_when: '', povod: '$contact.custom.povod' })
    expect(r).toEqual({ contact_id: 'cmxk9upu602840f32hbatophm', conversation_id: null, tag: 'Квалификация пройдена', actor: null, card: { city: 'Алматы', qual_when: null, povod: null, otkuda: null } })
  })
  it('без контакта или с чужим id — отказ', () => {
    expect(cardPayload({})).toBe(null)
    expect(cardPayload({ contact_id: "x'; drop" })).toBe(null)
  })
})

import { repeatMarks } from './polygramHub.js'
describe('повторные продажи: заходы постоянного клиента', () => {
  const e = (id, tag, at) => ({ id, tag, at })
  it('квал → встреча → продажа — один заход; после продажи новый квал — второй заход', () => {
    const r = repeatMarks('c1', [
      e('1', 'Повторный клиент создан', '2026-12-18T10:00:00Z'),
      e('2', 'Квалификация пройдена', '2026-12-22T06:00:00Z'),
      e('3', 'Встреча проведена', '2026-12-23T08:00:00Z'),
      e('4', 'Сделка успешна', '2026-12-23T09:00:00Z'),
      e('5', 'Квалификация пройдена', '2027-01-15T07:00:00Z'),
    ], [])
    expect(r.created.map((c) => c.crm_id)).toEqual(['pgr:c1:2026-12-22', 'pgr:c1:2027-01-15'])
    expect(r.marks.map((m) => [m.event_id, m.stage_name, m.pg_crm_id])).toEqual([
      ['2', 'Квалифицирован', 'pgr:c1:2026-12-22'],
      ['3', 'Встреча состоялась', 'pgr:c1:2026-12-22'],
      ['4', 'Продажа', 'pgr:c1:2026-12-22'],
      ['5', 'Квалифицирован', 'pgr:c1:2027-01-15'],
    ])
  })
  it('открытый заход продолжается; «Закрыто» без захода ничего не создаёт', () => {
    const r = repeatMarks('c2', [e('9', 'Закрыто не реализовано', '2026-12-21T10:00:00Z'), e('10', 'Встреча назначена', '2026-12-24T10:00:00Z')], [{ crm_id: 'pgr:c2:2026-12-22', created_at: '2026-12-22T05:00:00Z', closed: false }])
    expect(r.created).toEqual([])
    expect(r.marks.map((m) => m.pg_crm_id)).toEqual(['pgr:c2:2026-12-22'])
  })
  it('повторный прогон тех же событий не заводит заход второй раз', () => {
    const ev = [e('2', 'Квалификация пройдена', '2026-12-22T06:00:00Z')]
    const first = repeatMarks('c3', ev, [])
    const again = repeatMarks('c3', ev, first.created.map((c) => ({ ...c, created_at: c.created_at })))
    expect(again.created).toEqual([])
    expect(again.marks[0].pg_crm_id).toBe(first.created[0].crm_id)
  })
})
