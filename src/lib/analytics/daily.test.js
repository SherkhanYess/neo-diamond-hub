import { describe, it, expect } from 'vitest'
import { buildDaily, monthDays, dialogOf, paidSplit } from './daily.js'

const IG = 'src-ig'
const GIS = 'src-gis'
const NONE = 'src-none'
const groups = { instagram: IG, gis: GIS, none: NONE, site: ['c-site', 'c-guide'], wa: ['c-wa'], profile: ['c-prof'] }
const stages = { qual: 'q', set: 's', held: 'h' }
// Время Алматы: 2026-11-03 01:00 по Алматы = 2026-11-02T20:00Z
const T = (d, h = 12) => new Date(Date.parse(`${d}T${String(h).padStart(2, '0')}:00:00+05:00`)).toISOString()

const deals = [
  { id: 1, crm_id: '101', is_repeat: false, is_unique: true, created_at: T('2026-11-02'), demand_source_id: IG, converter_id: 'c-wa', sale_at: T('2026-11-05'), revenue: 500000 },
  { id: 2, crm_id: '102', is_repeat: false, is_unique: true, created_at: T('2026-11-03', 1), demand_source_id: IG, converter_id: 'c-site' },
  { id: 3, crm_id: '103', is_repeat: false, is_unique: true, created_at: T('2026-11-02'), demand_source_id: GIS, converter_id: 'c-gis' },
  { id: 4, crm_id: '104', is_repeat: false, is_unique: true, is_ignored: true, created_at: T('2026-11-02'), demand_source_id: IG }, // двойник
  { id: 5, crm_id: '105', is_repeat: false, is_unique: false, created_at: T('2026-11-02'), demand_source_id: IG }, // повторное обращение
  { id: 6, crm_id: '106', is_repeat: true, created_at: T('2026-11-02'), sale_at: T('2026-11-04'), revenue: 300000 },
  { id: 7, crm_id: '107', is_repeat: true, created_at: T('2026-11-02') },
]
const events = [
  { deal_id: 1, stage_id: 'q', entered_at: T('2026-11-02') },
  { deal_id: 1, stage_id: 's', entered_at: T('2026-11-03') },
  { deal_id: 1, stage_id: 'h', entered_at: T('2026-11-05') },
  { deal_id: 4, stage_id: 'q', entered_at: T('2026-11-02') }, // двойник — не считаем
  { deal_id: 6, stage_id: 'q', entered_at: T('2026-11-03') },
]
const spend = [
  { day: '2026-11-02', amount: 10000, demand_source_id: IG, converter_id: 'c-wa', ad_id: 'a1' },
  { day: '2026-11-02', amount: 5000, demand_source_id: IG, converter_id: 'c-site', ad_id: 'a2' },
  { day: '2026-11-02', amount: 0, demand_source_id: IG, converter_id: 'c-site', ad_id: 'a3' },
  { day: '2026-11-03', amount: 3000, demand_source_id: IG, converter_id: 'c-prof', ad_id: 'a1' },
]
const dialogs = [
  { lead_id: 101, first_in: T('2026-11-02', 10), first_out: T('2026-11-02', 11), reply_at: T('2026-11-02', 13), replies: 3 },
  { lead_id: 102, first_in: T('2026-11-03', 1), first_out: T('2026-11-03', 2), reply_at: T('2026-11-03', 3), replies: 2 }, // «ок, подумаю» — не диалог
  { lead_id: 106, first_in: T('2026-11-03', 9), first_out: T('2026-11-02', 15), reply_at: T('2026-11-03', 9), replies: 4 }, // исходящий
  { lead_id: 107, first_in: T('2026-11-02', 9), first_out: T('2026-11-02', 10), reply_at: T('2026-11-02', 11), replies: 3 }, // клиент первым
]

const R = buildDaily({ month: '2026-11', today: '2026-11-04', deals, events, stages, spend, dialogs, groups })
const at = (section, match, parent = null) => R.rows.find((r) => r.section === section && r.match === match && r.parent === parent)
const NEW = 'новые клиенты'
const OLD = 'постоянные клиенты'

describe('Аналитика дохода по дням', () => {
  it('дни месяца; после сегодня — пусто', () => {
    expect(monthDays('2026-11')).toHaveLength(30)
    expect(R.title).toBe('НОЯБРЬ')
    expect(at(NEW, 'кол-во заявок').byDay['2026-11-05']).toBeNull()
  })
  it('заявки: только первые обращения, без двойников, по дню Алматы; по источникам и конвертерам', () => {
    const l = at(NEW, 'кол-во заявок')
    expect(l.byDay['2026-11-02']).toBe(2) // 1 и 3
    expect(l.byDay['2026-11-03']).toBe(1) // 2 — в 01:00 по Алматы
    expect(at(NEW, 'Инстаграм', 'кол-во заявок').total).toBe(2)
    expect(at(NEW, 'Таргет вотсап', 'кол-во заявок').total).toBe(1)
    expect(at(NEW, 'Таргет сайт', 'кол-во заявок').total).toBe(1)
    expect(at(NEW, '2гис', 'кол-во заявок').total).toBe(1)
    const R3 = buildDaily({ month: '2026-11', today: '2026-11-04', events: [], stages, spend: [], groups,
      dialogs: [{ lead_id: 109, n_in: 2 }, { lead_id: 110, n_in: 3 }, { lead_id: 111, n_in: 1 }],
      deals: [
        { id: 9, crm_id: '109', created_at: T('2026-11-02'), demand_source_id: null },
        { id: 10, crm_id: '110', created_at: T('2026-11-02'), demand_source_id: NONE },
        { id: 11, crm_id: '111', created_at: T('2026-11-02'), demand_source_id: NONE }, // одно сообщение — холодное
        { id: 12, crm_id: '112', created_at: T('2026-11-02'), demand_source_id: NONE }, // без переписки
        { id: 13, crm_id: '113', created_at: T('2026-11-02'), demand_source_id: GIS }, // 2ГИС — заявка без условий
      ] })
    expect(R3.rows.find((r) => r.match === 'Без источника').total).toBe(2) // пустой источник — тоже «Без источника»; 2+ сообщения
    expect(R3.rows.find((r) => r.match === 'кол-во заявок').total).toBe(3)
  })
  it('бюджет, объявления с расходом, стоимость заявки (Инстаграм)', () => {
    expect(at(NEW, 'кол-во бюджета').byDay['2026-11-02']).toBe(15000)
    expect(at(NEW, 'Таргет на профиль', 'кол-во бюджета').total).toBe(3000)
    expect(at(NEW, 'кол-во рекламных объявлений').byDay['2026-11-02']).toBe(2)
    expect(at(NEW, 'кол-во рекламных объявлений').total).toBe(2) // a1 в оба дня — одно объявление
    expect(at(NEW, 'стоимость заявки').total).toBe(18000 / 2)
  })
  it('воронка новых: диалог (3+ ответа клиента, в день заявки), квал, примерки, продажи — продажа 5.11 ещё не наступила', () => {
    expect(at(NEW, 'кол-во состоявшихся диалогов').total).toBe(1)
    expect(at(NEW, 'кол-во состоявшихся диалогов').byDay['2026-11-02']).toBe(1) // день заявки 101
    expect(at(NEW, 'кол-во квалифицированных лидов').total).toBe(1)
    expect(at(NEW, 'конверсия из диалога в квал.лид').total).toBe(1)
    expect(at(NEW, 'кол-во назначенных примерок').byDay['2026-11-03']).toBe(1)
    expect(at(NEW, 'кол-во продаж - новые клиенты').total).toBe(0)
  })
  it('процент игнора: из заявок дня, где мы написали, — клиент не ответил вообще', () => {
    const R2 = buildDaily({
      month: '2026-11', today: '2026-11-04', deals, events, stages, spend, groups,
      dialogs: [
        { lead_id: 101, any_out: T('2026-11-02', 11), any_reply: true }, // ответил хотя бы боту — не игнор
        { lead_id: 102, any_out: T('2026-11-03', 2), any_reply: false }, // молчит
      ],
    })
    const ig = R2.rows.find((r) => r.match === 'процент игнора')
    expect(ig.byDay['2026-11-02']).toBe(0)
    expect(ig.byDay['2026-11-03']).toBe(1)
    expect(ig.total).toBe(0.5)
  })
  it('факт оплат: деньги по дню оплаты — в новых, у постоянных 0; после сегодня пусто', () => {
    const R4 = buildDaily({ month: '2026-11', today: '2026-11-04', deals: [], events: [], stages, spend: [], dialogs: [], groups,
      paid: new Map([['2026-11-02', 500000], ['2026-11-03', 120000]]) })
    const f = (sec) => R4.rows.find((r) => r.section === sec && r.match === 'сумма факт оплат')
    expect(f(NEW).total).toBe(620000)
    expect(f(NEW).byDay['2026-11-02']).toBe(500000)
    expect(f(NEW).byDay['2026-11-05']).toBeNull()
    expect(f(OLD).total).toBe(0)
  })
  it('факт оплат и доплаты: первый платёж по заказу, наличие и без заказа — факт; следующие по заказу — доплата', () => {
    const first = new Map([[10, 1]])
    const s = paidSplit([
      { id: 1, project_id: 10, project_type: 'deal', part: 300000 }, // первый по заказу 10
      { id: 2, project_id: 10, project_type: 'deal', part: 200000 }, // доплата
      { id: 3, project_id: 20, project_type: 'product_deal', part: 150000 }, // наличие
      { id: 4, project_id: null, part: 50000 }, // без заказа
      { id: 5, project_id: null, part: -1500 }, // эквайринг
    ], first)
    expect(s).toEqual({ paid: 498500, extra: 200000 })
    const R5 = buildDaily({ month: '2026-11', today: '2026-11-04', deals: [], events: [], stages, spend: [], dialogs: [], groups, extra: new Map([['2026-11-03', 200000]]) })
    expect(R5.rows.find((r) => r.section === 'производство' && r.match === 'сумма доплат').total).toBe(200000)
  })
  it('постоянные: исходящий — первыми написали мы; ответ — состоявшийся; продажи и чек', () => {
    expect(at(OLD, 'кол-во исходящих диалогов').total).toBe(1)
    expect(at(OLD, 'кол-во состоявшихся диалогов').total).toBe(2)
    expect(at(OLD, 'кол-во квалифицированных лидов').total).toBe(1)
    expect(at(OLD, 'кол-во продаж - постоянные клиенты').byDay['2026-11-04']).toBe(1)
    expect(at(OLD, 'средний чек').total).toBe(300000)
  })
})

describe('диалог: только ответ на сообщение менеджера', () => {
  const at = (sec) => new Date(Date.parse('2026-11-20T10:00:00Z') + sec * 1000).toISOString()
  it('автоответ (сразу после клиента и цепочка следом) не считается; ответ на менеджера — диалог', () => {
    const d = dialogOf([
      { at: at(0), dir: 'in' },
      { at: at(7), dir: 'out' }, // автоприветствие
      { at: at(12), dir: 'out' }, // бот, следом
      { at: at(60), dir: 'in' }, // клиент ответил боту — ещё не диалог
      { at: at(600), dir: 'out' }, // менеджер
      { at: at(900), dir: 'in' }, // ответ менеджеру
    ])
    expect(d).toMatchObject({ first_in: at(0), first_out: at(600), reply_at: at(900), any_out: at(7), any_reply: true, n_in: 3, replies: 2 })
  })
  it('ответы — в шахматном порядке: первое сообщение клиента не ответ, несколько подряд — один ответ', () => {
    const seq = (s) => s.split('').map((c, i) => ({ at: at(i * 100), dir: c === 'к' ? 'in' : 'out' }))
    expect(dialogOf(seq('км')).replies).toBe(0)
    expect(dialogOf(seq('кмккк')).replies).toBe(1)
    expect(dialogOf(seq('кмкмкмк')).replies).toBe(3)
    expect(dialogOf(seq('ммк')).replies).toBe(1) // исходящий: написали первыми мы
  })
  it('клиент ответил только боту — диалога нет; исходящий первым (повторные) — менеджер', () => {
    expect(dialogOf([{ at: at(0), dir: 'in' }, { at: at(5), dir: 'out' }, { at: at(100), dir: 'in' }])).toMatchObject({ reply_at: null, any_reply: true })
    expect(dialogOf([{ at: at(0), dir: 'in' }, { at: at(5), dir: 'out' }]).any_reply).toBe(false) // игнор
    expect(dialogOf([{ at: at(0), dir: 'out' }, { at: at(3600), dir: 'in' }])).toMatchObject({ first_out: at(0), reply_at: at(3600) })
  })
})
