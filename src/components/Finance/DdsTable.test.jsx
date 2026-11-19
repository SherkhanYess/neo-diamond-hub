import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import DdsTable from './DdsTable'
import { buildDds } from '../../lib/finance/dds'
import { prepareRules } from '../../lib/finance/classify'
import raw from '../../lib/finance/fixtures/rules.json'
import sep from '../../lib/finance/fixtures/sep2026.json'

const R = prepareRules(raw)
const dds = buildDds({ month: '2026-09', txs: sep, R, opening: 19872188.03 })
const refs = { raw, R }

describe('DdsTable', () => {
  it('рисует сентябрь: фонды, дни, остатки; фонд раскрывается; клик открывает операции', () => {
    render(<MemoryRouter><DdsTable dds={dds} refs={refs} /></MemoryRouter>)
    expect(screen.getByText('Фонд закупок')).toBeTruthy()
    expect(screen.getAllByRole('columnheader')).toHaveLength(3 + 30)
    expect(screen.queryByText('Бриллианты')).toBeNull()
    fireEvent.click(screen.getByText('Фонд закупок'))
    expect(screen.getByText('Бриллианты')).toBeTruthy()
    fireEvent.click(screen.getByText('Фонд аренды помещения'))
    const cell = screen.getByText('Аренда Алматы').closest('tr').querySelector('.dds__num')
    expect(cell.textContent.replace(/\s/g, ' ')).toBe('1 500 000')
    fireEvent.click(cell)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText('весь месяц')).toBeTruthy()
  })
})

describe('DdsTable: статья на весь фонд', () => {
  it('статья становится строкой фонда со своим названием и раскрывается', () => {
    const reserve = raw.funds.find((f) => f.key === 'reserve')
    const R2 = prepareRules({ ...raw, categories: [{ id: 999001, name: 'Подушка' }], rules: [...raw.rules, { kind: 'category', priority: 50, category_id: 999001, item_id: null, fund_id: reserve.id }] })
    const tx = { id: 'x1', date: '2026-09-10', type: 2, amount: 500000, amount_kzt: 500000, account_id: null, category_id: 999001, is_transfer: false, description: 'резерв' }
    const d2 = buildDds({ month: '2026-09', txs: [tx], R: R2, opening: 0 })
    render(<MemoryRouter><DdsTable dds={d2} refs={{ raw, R: R2 }} /></MemoryRouter>)
    fireEvent.click(screen.getByText('Резервный фонд'))
    const cell = screen.getByText('Подушка').closest('tr').querySelector('.dds__num')
    fireEvent.click(cell)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getAllByText(/резерв/).length).toBeGreaterThan(0)
  })
})
