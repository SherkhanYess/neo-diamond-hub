import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import FpView from './FpView'
import LevelView from './LevelView'
import EtalonView from './EtalonView'
import { inputsFromSheet, computeEtalon } from '../../lib/finance/etalon'
import { prepareRules } from '../../lib/finance/classify'
import { buildEntries } from '../../lib/finance/layer'
import { levelAverages, computeLevel } from '../../lib/finance/level'
import { parseSheetEtalon, etalonFor } from '../../lib/finance/sheetEtalon'
import sheet from '../../lib/finance/fixtures/sheet-etalon-2026-11.json'
import { buildSeries, ownerFunds } from '../../lib/finance/fp'
import data from '../../lib/finance/fixtures/fp-2026.json'

const R = prepareRules(data)
const REV = [1469454, 1469455]
const E = buildEntries(data.txs, R)
const avg = levelAverages(E, '2026-08-01', '2026-10-31', REV)
const L = computeLevel(data.level, avg, R)
const ET = parseSheetEtalon(sheet)
const series = buildSeries({ entries: E, etalonFor: (m) => etalonFor(ET, m), R, firstMonth: '2026-08', today: '2026-11-20', revenueCats: REV })
const refs = { raw: { accounts: data.accounts, categories: data.categories } }
const owner = ownerFunds(series.months, { start: '2026-08' })
const sp = (s) => s.replace(/\s/g, ' ')

const fp = (ownerOk) =>
  render(
    <MemoryRouter>
      <FpView series={series} sheet={{ inputs: {}, months: {}, updated_at: '2026-11-20T00:00:00Z' }} ownerOk={ownerOk} owner={owner} hints={{ month: [{ key: 'growth', tone: 'good', state: 'Прибыль сильно растёт', todo: 'Экономить' }], week: [] }} refs={refs} actRevenue={() => 50000000} orders={{ pct: 0.45, total: 3000000, count: 5, list: [], top: [] }} cash={20000000} />
    </MemoryRouter>
  )

describe('ФП план/факт', () => {
  it('октябрь: план, факт, отклонение, «Где дыра», подсказка; клик — операции', () => {
    fp(true)
    fireEvent.change(screen.getByLabelText('Период'), { target: { value: '2026-10' } })
    const text = sp(document.body.textContent)
    expect(text).toContain('Прибыль сильно растёт')
    expect(text).toContain('27 749 629') // план фонда закупок = 57 775 617 × 48,03%
    expect(text).toContain('25 474 922') // факт закупок
    expect(text).toContain('+2 274 707')
    expect(text).toContain('Обязательства по открытым заказам')
    expect(text).toContain('Где дыра')
    expect(text).toContain('Фонд сдельной ЗП')
    expect(text).toContain('Рекомендуемые дивиденды месяца')
    expect(text).toContain('% эталона × маржа факта')
    fireEvent.click(screen.getByText('25 474 922'))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
  it('без права «Фонды владельца» — фондов владельца и дивидендов не видно', () => {
    fp(false)
    const text = document.body.textContent
    expect(text).not.toContain('Фонд дивидендов')
    expect(text).not.toContain('Рекомендуемые дивиденды')
    expect(text).toContain('ЧИСТАЯ ПРИБЫЛЬ')
  })
  it('эталон: ввод владельца пересчитывает, без права — только просмотр', () => {
    const I = inputsFromSheet(ET)
    const onChange = vi.fn()
    const { unmount } = render(<EtalonView et={computeEtalon(I)} row={{ inputs: I, months: {} }} ownerOk onChange={onChange} onSource={() => {}} />)
    const t = sp(document.body.textContent)
    expect(t).toContain('24 546 866') // маржа = как в листе
    expect(t).toContain('всё распределено')
    const tax = screen.getByLabelText('Фонд налогов, %')
    fireEvent.focus(tax)
    fireEvent.change(tax, { target: { value: '2' } })
    fireEvent.blur(tax)
    expect(onChange.mock.calls[0][0].pct.taxes).toBeCloseTo(0.02, 9)
    unmount()
    render(<EtalonView et={computeEtalon(I)} row={{ inputs: I, months: {} }} ownerOk={false} onChange={onChange} onSource={() => {}} />)
    expect(screen.queryByLabelText('Фонд налогов, %')).toBeNull()
  })
  it('недели', () => {
    fp(true)
    fireEvent.click(screen.getByText('Отдельная неделя'))
    expect(sp(document.body.textContent)).toMatch(/неделя 16–22 ноя — идёт/)
    fireEvent.click(screen.getByText('С начала месяца'))
    expect(sp(document.body.textContent)).toMatch(/с начала месяца: 1–20 ноя — идёт/)
  })
})

describe('Уровень необходимости', () => {
  const version = { id: 'v1', status: 'draft', created_at: '2026-11-20', valid_from: '2026-08-01', period_from: '2026-08-01', period_to: '2026-10-31', inputs: data.level.inputs }
  it('черновик: вводы правятся, проверки зелёные, утвердить можно', () => {
    const onSave = vi.fn()
    const onApprove = vi.fn()
    render(<LevelView versions={[version]} selectedId="v1" onSelect={() => {}} calc={() => ({ level: L, avg })} ownerOk people={new Map()} onCreate={vi.fn()} onSave={onSave} onApprove={onApprove} onDelete={vi.fn()} busy={false} />)
    const text = sp(document.body.textContent)
    expect(text).toContain('54 414 290')
    expect(text).toContain('Остаток 0')
    expect(text).toContain('Фонд благотворительности')
    fireEvent.click(screen.getByText('Утвердить'))
    expect(onApprove).toHaveBeenCalled()
    const input = screen.getAllByRole('textbox')[0]
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '5000000' } })
    fireEvent.blur(input)
    expect(onSave).toHaveBeenCalled()
  })
  it('утверждённая — только чтение; без права — без фондов владельца', () => {
    render(<LevelView versions={[{ ...version, status: 'approved' }]} selectedId="v1" onSelect={() => {}} calc={() => ({ level: L, avg })} ownerOk={false} people={new Map()} onCreate={vi.fn()} onSave={vi.fn()} onApprove={vi.fn()} onDelete={vi.fn()} busy={false} />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('Фонд дивидендов')
    expect(screen.queryByText('Утвердить')).toBeNull()
  })
})
