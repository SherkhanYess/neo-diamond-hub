import { describe, it, expect } from 'vitest'
import { parseSheetEtalon, etalonFor } from './sheetEtalon.js'
import { inputsFromSheet, computeEtalon, monthSnapshot, sheetCells } from './etalon.js'
import sheet from './fixtures/sheet-etalon-2026-11.json'

const S = parseSheetEtalon(sheet)
const I = inputsFromSheet(S)
const E = computeEtalon(I, S.months)

describe('эталон хаба = формулы листа', () => {
  it('стартовая версия из таблицы даёт те же суммы и проценты, что лист', () => {
    expect(E.revenue).toBe(56068676)
    expect(E.margin).toBeCloseTo(S.margin, 4)
    expect(E.profit).toBeCloseTo(S.profit, 4)
    expect(E.profitability).toBeCloseTo(S.profitability, 9)
    expect(Math.abs(E.remainder)).toBeLessThan(0.01)
    for (const [k, f] of Object.entries(S.funds)) {
      expect(E.funds[k].sum, k).toBeCloseTo(f.sum, 4)
      if (f.pct != null) expect(E.funds[k].pct, k).toBeCloseTo(f.pct, 9)
      expect(E.funds[k]).toMatchObject({ source: f.source, base: f.base, owner: f.owner })
    }
    expect(E.funds.charity.ofDividends).toBeCloseTo(0.025, 9)
    expect(E.items['salaries.danelya']).toBe(300000)
  })
  it('правка ввода пересчитывает как лист: % от выручки, сумма → % от маржи, остаток', () => {
    const x = computeEtalon({ ...I, revenue: 60000000, sums: { ...I.sums, dividends: I.sums.dividends + 1000000 } })
    expect(x.funds.purchases.sum).toBeCloseTo(60000000 * 0.4803, 4)
    expect(x.margin).toBeCloseTo(60000000 * (1 - 0.5622), 4)
    expect(x.funds.ads.sum).toBeCloseTo(x.margin * 0.2029, 4)
    expect(x.funds.rent.pct).toBeCloseTo(1900000 / x.margin, 9)
    expect(x.funds.charity.sum).toBeCloseTo(x.funds.dividends.sum * 0.025, 6)
    const spent = Object.values(x.funds).filter((f) => f.key !== 'charity').reduce((a, f) => a + f.sum, 0)
    expect(x.remainder).toBeCloseTo(60000000 - spent, 4)
  })
  it('ЦЕЛЬ месяца — снимок процентов; etalonFor берёт его', () => {
    const snap = monthSnapshot(E)
    expect(snap.taxes).toBe(0.0143)
    expect(snap.charity).toBeUndefined()
    const later = computeEtalon({ ...I, pct: { ...I.pct, taxes: 0.02 } }, { '2026-10': snap })
    expect(etalonFor(later, '2026-10').funds.taxes.pct).toBe(0.0143)
    expect(etalonFor(later, '2026-12').funds.taxes.pct).toBe(0.02)
  })
  it('в лист — только ячейки ввода', () => {
    const c = sheetCells(I, E)
    const at = (match, col) => c.find((x) => x.match === match && x.col === col)
    expect(at('ВЫРУЧКА', 'C').value).toBe(56068676)
    expect(at('Фонд налогов', 'D').value).toBe(0.0143)
    expect(at('Фонд дивидендов', 'C').value).toBe(12379099)
    expect(at('Фонд налогов', 'C')).toBeUndefined() // C5 — формула листа
    expect(c.find((x) => x.match === 'Денеля')).toMatchObject({ under: 'Фонд оплаты труда', col: 'C', value: 300000 })
    expect(at('Фонд оплаты труда', 'B').value).toBe('По начислению')
    expect(at('Фонд дивидендов', 'B')).toBeUndefined()
  })
})
