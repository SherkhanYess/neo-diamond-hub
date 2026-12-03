import { describe, it, expect } from 'vitest'
import { dialogMove, stillEarly } from './dialogStage.js'

const NEW = 86428934
const ASSIGNED = 83826154
const DIALOG = 90449234
const CATALOG = 78987818
const QUAL = 83826158
const rule = { to: DIALOG, from: [NEW, ASSIGNED] }
const at = (min) => new Date(Date.UTC(2026, 11, 3, 10, min)).toISOString()
// 'i' — клиент, 'o' — мы; по сообщению в минуту
const chat = (s, from = 0) => [...s].map((c, i) => ({ at: at(from + i), dir: c === 'i' ? 'in' : 'out' }))
const run = (o = {}) =>
  dialogMove({
    deal: { crm_status_id: NEW, created_at: at(0), is_reload: false, ...o.deal },
    messages: o.messages ?? chat('ioioioi'),
    moves: o.moves ?? [],
    rule: 'rule' in o ? o.rule : rule,
    since: o.since ?? at(0),
  })

describe('dialogMove', () => {
  it('три ответа клиента — переносим с «Новой заявки» и с «Ответственный назначен»', () => {
    expect(run()).toEqual({ move: true, dialog_at: at(6), replies: 3 })
    expect(run({ deal: { crm_status_id: ASSIGNED } }).move).toBe(true)
  })
  it('два ответа — рано; несколько сообщений подряд — один ответ', () => {
    expect(run({ messages: chat('ioioi') })).toEqual({ move: false, why: 'replies' })
    expect(run({ messages: chat('iiiiioiiiiioiiii') })).toEqual({ move: false, why: 'replies' })
  })
  it('сделка на самом этапе, дальше по воронке или закрыта — не трогаем', () => {
    for (const s of [DIALOG, CATALOG, QUAL, 142, 143]) expect(run({ deal: { crm_status_id: s } })).toEqual({ move: false, why: 'stage' })
  })
  it('воронка без правила — не трогаем', () => {
    expect(run({ rule: undefined })).toEqual({ move: false, why: 'stage' })
  })
  it('менеджер вернул сделку назад после диалога — не переносим снова', () => {
    const moves = [
      { at: at(7), status_id: QUAL, prev_id: NEW },
      { at: at(9), status_id: NEW, prev_id: QUAL },
    ]
    expect(run({ messages: chat('ioioioioioi'), moves })).toEqual({ move: false, why: 'manual' })
    expect(run({ moves: [{ at: at(8), status_id: NEW, prev_id: 143 }] }).why).toBe('manual')
  })
  it('обычные шаги до диалога и смена «Новая → Ответственный» не мешают', () => {
    expect(run({ deal: { crm_status_id: ASSIGNED }, moves: [{ at: at(7), status_id: ASSIGNED, prev_id: NEW }] }).move).toBe(true)
    // случайно поставили дальше и вернули ещё до диалога
    expect(run({ moves: [{ at: at(1), status_id: CATALOG, prev_id: NEW }, { at: at(2), status_id: NEW, prev_id: CATALOG }] }).move).toBe(true)
  })
  it('старая переписка без новых сообщений не переносится, новый ответ — переносит', () => {
    expect(run({ since: at(30) })).toEqual({ move: false, why: 'old' })
    expect(run({ since: at(30), messages: [...chat('ioioioio'), ...chat('i', 40)] }).move).toBe(true)
    // наше сообщение клиенту — не повод
    expect(run({ since: at(30), messages: [...chat('ioioioi'), ...chat('o', 40)] }).why).toBe('old')
  })
  it('перезагрузка WhatsApp: залитая история не в счёт, живые ответы после неё — в счёт', () => {
    const deal = { is_reload: true }
    expect(run({ deal })).toEqual({ move: false, why: 'replies' })
    expect(run({ deal, messages: [...chat('ioioioi'), ...chat('oioioi', 20)] }).move).toBe(true)
  })
  it('даты базы (+00:00) и ISO (Z) сравниваются как время', () => {
    const messages = chat('ioioioi').map((m) => ({ ...m, at: m.at.replace('.000Z', '+00:00') }))
    expect(run({ messages, since: at(6) }).move).toBe(true)
  })
})

describe('stillEarly', () => {
  const lead = { pipeline_id: 1, status_id: NEW }
  it('перед записью этап перечитан: сдвинули или удалили — отменяем', () => {
    expect(stillEarly(lead, 1, rule)).toBe(true)
    expect(stillEarly({ ...lead, status_id: QUAL }, 1, rule)).toBe(false)
    expect(stillEarly({ ...lead, status_id: 143 }, 1, rule)).toBe(false)
    expect(stillEarly({ ...lead, pipeline_id: 2 }, 1, rule)).toBe(false)
    expect(stillEarly({ ...lead, is_deleted: true }, 1, rule)).toBe(false)
    expect(stillEarly(null, 1, rule)).toBe(false)
  })
})
