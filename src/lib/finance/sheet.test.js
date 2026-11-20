import { describe, it, expect } from 'vitest'
import { prepareRules } from './classify.js'
import { buildDds } from './dds.js'
import { sheetMonth } from './sheet.js'
import data from './fixtures/fp-2026.json'

const R = prepareRules(data)
const sum = (a) => a.reduce((x, y) => x + y, 0)

describe('ДДС → лист «Движение денег»', () => {
  for (const month of ['2026-09', '2026-10']) {
    const d = buildDds({ month, txs: data.txs, R })
    const s = sheetMonth(d)
    const total = (match) => sum(s.rows.find((r) => r.match === match)?.values ?? [])
    it(`${month}: поступления и платежи сходятся с ДДС хаба`, () => {
      expect(s.title).toBe(month === '2026-09' ? 'СЕНТЯБРЬ' : 'ОКТЯБРЬ')
      expect(s.days).toHaveLength(month === '2026-09' ? 30 : 31)
      expect(total('нал') + total('безнал')).toBeCloseTo(d.totals.incomeGross, 0)
      expect(total('эквайринг')).toBeCloseTo(d.totals.acquiring, 0)
      // платежи по фондам = все строки, кроме поступлений (сдача клиентам — в листе среди поступлений)
      const receipts = new Set(['нал', 'безнал', 'эквайринг', 'возвраты клиентам'])
      const paid = sum(s.rows.filter((r) => !receipts.has(r.match)).map((r) => sum(r.values)))
      const notInFunds = sum(s.unmapped.filter((u) => /Не распределено|Выдано/.test(u.label)).map((u) => u.total))
      expect(paid).toBeCloseTo(d.totals.payments - notInFunds, 0)
    })
  }
  it('KPI маркетологов — по людям; статья без строки в листе — новой строкой в своём фонде', () => {
    const s = sheetMonth(buildDds({ month: '2026-10', txs: data.txs, R }))
    expect(s.rows.some((r) => r.match === 'KPI Айсултан')).toBe(true)
    const team = s.rows.find((r) => r.match === 'Тимбилдинг')
    expect(team).toMatchObject({ fund: 'Фонд развития', label: 'Тимбилдинг' })
    expect(s.rows.find((r) => r.match === 'нал')).toMatchObject({ exact: true })
  })
})
