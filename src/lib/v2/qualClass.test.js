import { describe, it, expect } from 'vitest'
import { qualClass } from './qualClass'

describe('qualClass', () => {
  it('значения поля «Когда нужно» → А / Б', () => {
    expect(qualClass('Срочно (до 10 дней)')).toBe('A')
    expect(qualClass('В течений 14 дней (A)')).toBe('A')
    expect(qualClass('В течений месяца (A)')).toBe('A')
    expect(qualClass('В течений 3-х месяцев (B)')).toBe('B')
    expect(qualClass(null)).toBe(null)
  })
})
