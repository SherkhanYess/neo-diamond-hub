import { describe, it, expect } from 'vitest'
import { prepareRules } from './classify.js'
import { buildDds } from './dds.js'
import { sheetMonth, fpMonth, fpWeeks } from './sheet.js'
import { buildEntries, revenueOf } from './layer.js'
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


describe('факт для листа «фп планфакт мес»', () => {
  const E = buildEntries(data.txs, R)
  it('октябрь: выручка без эквайринга, расходы по источнику строки', () => {
    const m = fpMonth(E, '2026-10', { today: '2026-11-23', revenueCats: [1469454, 1469455] })
    expect(m).toMatchObject({ title: 'ОКТЯБРЬ', to: '2026-10-31', partial: false })
    expect(m.revenue).toBeCloseTo(57775617, -1)
    const v = (k) => m.rows.find((r) => r.key === k)
    expect(v('purchases').date).toBeCloseTo(25474922, -1) // по оплате
    expect(v('taxes').accrual).toBeCloseTo(508475, -1) // начислено за октябрь
    expect(v('taxes').date).toBeCloseTo(838475, -1) // оплачено в октябре (налог за сентябрь)
    const it = (k) => m.items.find((x) => x.key === k)
    expect(it('salaries.danelya')).toMatchObject({ match: 'Денеля', fund: 'Фонд оплаты труда', accrual: 300000 })
    expect(it('rent.almaty').accrual).toBe(1500000)
    const salaries = m.items.filter((x) => x.key.startsWith('salaries.')).reduce((a, x) => a + x.accrual, 0)
    expect(salaries).toBeCloseTo(v('salaries').accrual, 0) // оклады по людям = фонд
    expect(m.rows.some((r) => ['dividends', 'charity', 'development', 'reserve'].includes(r.key))).toBe(false) // фонды владельца — % в листе
  })
  it('идущий месяц — по сегодня', () => {
    expect(fpMonth(E, '2026-11', { today: '2026-11-20', revenueCats: [] })).toMatchObject({ to: '2026-11-20', partial: true })
  })
  it('недели: полные пн–вс через границу месяца, месяц — по четвергу; будущих нет', () => {
    const opt = { today: '2026-11-18', revenueCats: [1469454, 1469455] }
    const w = fpWeeks(E, '2026-10', opt)
    expect(w.map((x) => x.title)).toEqual(['28.09-04.10', '05.10-11.10', '12.10-18.10', '19.10-25.10', '26.10-01.11', '02.11-08.11', '09.11-15.11', '16.11-22.11'])
    expect(w.map((x) => x.month)).toEqual(['2026-10', '2026-10', '2026-10', '2026-10', '2026-10', '2026-11', '2026-11', '2026-11'])
    expect(w[0]).toMatchObject({ from: '2026-09-28', to: '2026-10-04', partial: false })
    expect(w.at(-1)).toMatchObject({ from: '2026-11-16', to: '2026-11-18', partial: true })
    // Недели подряд без дыр: сумма = тот же отрезок целиком.
    const whole = revenueOf(E, '2026-09-28', '2026-11-18', opt.revenueCats).sum
    expect(w.reduce((a, x) => a + x.revenue, 0)).toBeCloseTo(whole, 0)
  })
})
