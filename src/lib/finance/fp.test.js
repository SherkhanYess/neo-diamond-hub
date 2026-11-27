import { describe, it, expect } from 'vitest'
import { prepareRules } from './classify.js'
import { buildEntries, explode, weeksOf, factsOf, revenueOf } from './layer.js'
import { levelAverages, computeLevel, okladOf, versionFor, draftFrom } from './level.js'
import { fullWeeks, buildFp, buildSeries, ownerFunds, indicators, openOrders, cashNow } from './fp.js'
import { buildDds } from './dds.js'
import { parseSheetEtalon, etalonFor, okladsFromEtalon, withSheetSources } from './sheetEtalon.js'
import data from './fixtures/fp-2026.json'
import sheet from './fixtures/sheet-etalon-2026-11.json'

// Снимок Adesk 01.08–20.11.2026 и справочники после миграции 0035; эталоны — ТЗ «ФП план/факт»
// (посчитано владельцем вручную, 20.11.2026).
const R = prepareRules(data)
const REV = [1469454, 1469455]
const ok = okladOf(data.level)
const E = buildEntries(data.txs, R, { okladFor: (p) => ok.get(R.itemById.get(p.item_id)?.key) })
const avg = levelAverages(E, '2026-08-01', '2026-10-31', REV)
const L = computeLevel(data.level, avg, R)
const row = (lv, k) => lv.rows.find((r) => r.key === k)
// Эталон из Google-таблицы (лист «фп планфакт мес», снимок 23.11.2026) — источник правды для плана ФП.
const ET = parseSheetEtalon(sheet)
const RK = withSheetSources(prepareRules(data), ET)
const EK = buildEntries(data.txs, RK, { okladFor: (p) => okladsFromEtalon(ET).get(RK.itemById.get(p.item_id)?.key) })
const near = (a, b, d = 2) => expect(Math.abs(a - b)).toBeLessThanOrEqual(d)

describe('Уровень необходимости: эталон август–октябрь 2026', () => {
  it('выручка — средние поступления от клиентов за вычетом эквайринга (без статуэтки, бартера, коррекции, «Султана»)', () => {
    near(avg.revenueByMonth['2026-08'], 55432960)
    near(avg.revenueByMonth['2026-09'], 50034293)
    near(avg.revenueByMonth['2026-10'], 57775617)
    near(L.revenue, 54414290)
  })
  it('прямые переменные — % от выручки за 3 месяца по источнику строки; сумма = выручка × % (до сотых)', () => {
    // факт в месяц (подсказка) — как в эталоне ТЗ
    near(row(L, 'taxes').hint, 801126) // по начислению
    near(row(L, 'purchases').hint, 24897692) // фонд производства — по оплатам, без статуэтки
    // ЗП % и сдельная в сумме = эталону (доли — в сдельной; 408 100 разложены по частям)
    near(row(L, 'pct_sales').hint + row(L, 'piece').hint, 2385267 + 1162360)
    expect(row(L, 'kaspi')).toBeUndefined() // эквайринг — не фонд, вычтен из выручки
    // % до сотых, и «выручка × %» бьётся с суммой
    expect(row(L, 'taxes').pctRevenue * 100).toBeCloseTo(1.47, 9)
    expect(row(L, 'purchases').pctRevenue * 100).toBeCloseTo(45.76, 9)
    for (const k of ['taxes', 'pct_sales', 'piece', 'purchases', 'transport']) {
      const x = row(L, k)
      expect(Math.round(x.pctRevenue * 10000)).toBeCloseTo(x.pctRevenue * 10000, 6)
      near(x.sum, (L.revenue * Math.round(x.pctRevenue * 10000)) / 10000, 0.01)
    }
  })
  it('обязательства — вводом; дивиденды — остаток; остаток 0 и 100% маржи', () => {
    near(row(L, 'rent').sum, 1900000, 0)
    near(row(L, 'salaries').sum, 3050000, 0)
    near(row(L, 'ads').sum, 4979806, 0)
    expect(row(L, 'development').pctMargin).toBeCloseTo(0.0945, 6)
    expect(row(L, 'reserve').pctMargin).toBeCloseTo(0.02, 6)
    near(row(L, 'charity').sum, (row(L, 'charity').sum + row(L, 'dividends').sum) * 0.025, 0.01)
    near(L.remainder, 0, 0.01)
    expect(L.pctSum).toBeCloseTo(1, 9)
    expect(L.errors).toEqual([])
    near(L.profit, row(L, 'dividends').sum + row(L, 'charity').sum + row(L, 'development').sum + row(L, 'reserve').sum, 0.01)
  })
  it('дивидендный остаток в минусе — ошибка, версию не утвердить', () => {
    const bad = computeLevel({ inputs: { ...data.level.inputs, funds: { ...data.level.inputs.funds, ads: { mode: 'amount', value: 40000000 } } } }, avg, R)
    expect(bad.dividends).toBeLessThan(0)
    expect(bad.errors.join(' ')).toMatch(/минусе/)
  })
})

describe('эталон из таблицы', () => {
  it('фонды, источник факта (столбец B), база процента, оклады по людям', () => {
    expect(ET.funds.taxes).toMatchObject({ pct: 0.0143, source: 'date', base: 'revenue', owner: false })
    expect(ET.funds.salaries).toMatchObject({ source: 'accrual', base: 'margin', sum: 3050000 })
    expect(ET.funds.dividends).toMatchObject({ owner: true, base: 'margin' })
    expect(ET.funds.charity.pct).toBeNull()
    expect(ET.funds.charity.ofDividends).toBeCloseTo(0.025, 9)
    expect(okladsFromEtalon(ET).get('salaries.danelya')).toBe(300000)
    expect(ET.items['rent.almaty']).toBe(1500000)
    expect(ET.profitability).toBeCloseTo(0.2538, 4)
  })
  it('месяц — проценты ЦЕЛИ своего блока; месяца нет в таблице — текущие', () => {
    const x = { ...sheet, months: { '2026-10': { 5: 0.02 } } }
    const e = parseSheetEtalon(x)
    expect(etalonFor(e, '2026-10').funds.taxes.pct).toBe(0.02)
    expect(etalonFor(e, '2026-12').funds.taxes.pct).toBe(0.0143)
    expect(parseSheetEtalon({ rows: [] })).toBeNull()
  })
})

describe('ФП план/факт: октябрь 2026 по правилам таблицы', () => {
  const et = etalonFor(ET, '2026-10')
  const fp = buildFp({ entries: EK, et, R: RK, period: { from: '2026-10-01', to: '2026-10-31' }, revenueCats: REV })
  const r = (k) => fp.rows.find((x) => x.key === k)
  const rev = 57775617
  const varPct = ['taxes', 'pct_sales', 'piece', 'purchases', 'transport'].reduce((a, k) => a + et.funds[k].pct, 0)
  const marginPlan = rev * (1 - varPct)
  it('план выручки = факт; прямые — % × выручка, остальное — % × маржа плана', () => {
    near(fp.revenue.fact, rev)
    near(fp.revenue.plan, fp.revenue.fact, 0.01)
    near(fp.revenue.acquiring, 136268)
    near(r('taxes').plan, rev * 0.0143)
    near(r('purchases').plan, rev * 0.4803)
    near(fp.margin.plan, marginPlan)
    near(r('ads').plan, marginPlan * 0.2029)
    near(r('rent').plan, marginPlan * et.funds.rent.pct)
    near(r('salaries').plan, marginPlan * et.funds.salaries.pct)
  })
  it('факт — абсолютные суммы по источнику строки', () => {
    near(r('taxes').fact, 838475) // столбец B: ДДС — оплачено в октябре
    near(r('pct_sales').fact, 2365230)
    near(r('purchases').fact, 25474922)
    near(r('ads').fact, 3691662)
    near(r('rent').fact, 400000) // столбец B: ДДС — оплачено в октябре (как в листе)
    near(r('salaries').fact, 2830000) // начислено за октябрь, оклады — из таблицы
    near(r('piece').fact, 1393757)
  })
  it('отклонение по смыслу: расходы план − факт, владелец факт − план; % — ЦЕЛЬ % − % факта (как в листе)', () => {
    near(r('purchases').dev, rev * 0.4803 - 25474922)
    expect(r('purchases').devPct).toBeCloseTo(r('purchases').pct - r('purchases').fact / fp.revenue.fact, 9)
    expect(r('ads').devPct).toBeCloseTo(r('ads').pct - r('ads').fact / fp.margin.fact, 9)
    expect(r('dividends').devPct).toBe(0) // у фондов владельца % факта = ЦЕЛЬ
    expect(fp.margin.devPct).toBeCloseTo((fp.margin.plan - fp.margin.fact) / fp.revenue.fact, 9)
    expect(fp.margin.goodPct).toBe(true)
    near(r('dividends').plan, marginPlan * et.funds.dividends.pct)
    near(r('dividends').fact, fp.margin.fact * et.funds.dividends.pct)
    near(r('dividends').dev, r('dividends').fact - r('dividends').plan, 0.01)
    near(r('charity').plan, r('dividends').plan * 0.025)
    expect(r('charity').pct).toBeNull()
  })
  it('чистая прибыль = выручка − расходы без фондов владельца; остаток без благотворительности', () => {
    const costs = fp.rows.filter((x) => !x.owner).reduce((a, x) => a + x.fact, 0)
    near(fp.netProfit.fact, fp.revenue.fact - costs, 0.01)
    const own = fp.rows.filter((x) => x.owner && x.key !== 'charity').reduce((a, x) => a + x.fact, 0)
    near(fp.remainder.fact, fp.netProfit.fact - own, 0.01)
    expect(fp.holes.every((h) => !h.owner && h.dev < 0)).toBe(true)
  })
  it('недели: сумма недель месяца = месяц', () => {
    const weeks = weeksOf('2026-10').map((w) => buildFp({ entries: EK, et, R: RK, period: { from: w.from, to: w.to, prorate: true }, revenueCats: REV }))
    const sum = (f) => weeks.reduce((a, w) => a + f(w), 0)
    near(sum((w) => w.revenue.fact), fp.revenue.fact, 0.01)
    near(sum((w) => w.netProfit.fact), fp.netProfit.fact, 0.01)
    for (const x of fp.rows.filter((y) => !y.owner)) near(sum((w) => w.rows.find((y) => y.key === x.key).fact), x.fact, 0.01)
  })
})

describe('слой данных', () => {
  it('разбитая операция — по частям, сумма частей = операции', () => {
    const t = { id: 1, date: '2026-10-07', amount: 408100, amount_kzt: 408100, parts: [
      { amount: 273600, category_id: 1973048, related_date: '2026-09-30' },
      { amount: 134500, category_id: 2073256, related_date: '2026-10-07' },
    ] }
    const p = explode(t)
    expect(p.map((x) => x.amount_kzt)).toEqual([273600, 134500])
    expect(p[0]).toMatchObject({ category_id: 1973048, related_date: '2026-09-30', tx_id: 1 })
    const usd = explode({ id: 2, amount: 3, amount_kzt: 1000, parts: [{ amount: 1 }, { amount: 1 }, { amount: 1 }] })
    expect(usd.reduce((a, x) => a + x.amount_kzt, 0)).toBeCloseTo(1000, 6)
  })
  it('плановая операция — в факте только с подтверждённым начислением; ДДС её не видит', () => {
    const base = { type: 2, amount: 100000, amount_kzt: 100000, category_id: 1469520, date: '2026-11-25', related_date: '2026-10-20', is_planned: true }
    const ent = buildEntries([{ ...base, id: 1, confirm_accrual: false }, { ...base, id: 2, confirm_accrual: true }], R)
    const f = factsOf(ent, '2026-10-01', '2026-10-31')
    expect(f.funds.get('purchases')?.total ?? 0).toBe(0) // закупки — по оплате, а оплаты ещё нет
    const taxEnt = buildEntries([{ ...base, id: 3, category_id: 576828, confirm_accrual: true }, { ...base, id: 4, category_id: 576828, confirm_accrual: false }], R)
    expect(factsOf(taxEnt, '2026-10-01', '2026-10-31').funds.get('taxes').total).toBe(100000) // налоги — по начислению
    const dds = buildDds({ month: '2026-11', txs: [{ ...base, id: 5, confirm_accrual: true }], R })
    expect(dds.totals.payments).toBe(0)
  })
  it('эквайринг вычитается из поступлений ДДС, строки фонда нет', () => {
    const d = buildDds({ month: '2026-10', txs: data.txs, R })
    expect(d.rows.find((x) => x.key === 'fund:kaspi')).toBeUndefined()
    near(d.totals.acquiring, 136268)
    near(d.totals.incomeNet, d.totals.incomeGross - d.totals.acquiring - d.totals.refunds, 0.01)
  })
  it('выручка — только статьи клиентов, за вычетом эквайринга', () => {
    const v = revenueOf(E, '2026-10-01', '2026-10-31', REV)
    near(v.gross, 57911885)
    near(v.sum, 57775617)
    expect(revenueOf(E, '2026-10-01', '2026-10-31', []).gross).toBeGreaterThan(57911885) // все поступления
  })
  it('недели — пн–вс, обрезаны границей месяца', () => {
    const w = weeksOf('2026-11')
    expect(w[0]).toMatchObject({ from: '2026-11-01', to: '2026-11-01', label: '1 ноя' })
    expect(w[1]).toMatchObject({ from: '2026-11-02', to: '2026-11-08' })
    expect(w[w.length - 1].to).toBe('2026-11-30')
  })
})

describe('версии', () => {
  const v = (id, status, valid_from, created_at = '2026-11-20') => ({ id, status, valid_from, created_at })
  it('период — по версии, действовавшей в нём; до первой — первая; утверждённых нет — черновик', () => {
    const list = [v('a', 'approved', '2026-08-01'), v('b', 'approved', '2027-02-01'), v('c', 'draft', '2027-05-01', '2027-05-01')]
    expect(versionFor(list, '2026-07').id).toBe('a')
    expect(versionFor(list, '2026-12').id).toBe('a')
    expect(versionFor(list, '2027-03').id).toBe('b')
    expect(versionFor([v('d', 'draft', '2026-08-01')], '2026-10').id).toBe('d')
  })
  it('черновик пересчёта: последние 3 полных месяца, вводы — копией', () => {
    const d = draftFrom(data.level, { today: '2026-11-20' })
    expect(d).toMatchObject({ period_from: '2026-08-01', period_to: '2026-10-31', valid_from: '2026-11-01', status: 'draft' })
    d.inputs.items['rent.almaty'] = 1
    expect(data.level.inputs.items['rent.almaty']).toBe(1500000)
  })
})

describe('фонды владельца и подсказки', () => {
  const S = buildSeries({ entries: EK, etalonFor: (m) => etalonFor(ET, m), R: RK, firstMonth: '2026-08', today: '2026-11-20', revenueCats: REV })
  it('ряды по месяцам и неделям; текущий — частичный', () => {
    expect(S.months.map((p) => p.key)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11'])
    expect(S.months[3].partial).toBe(true)
    expect(S.weeks.length).toBeGreaterThan(14)
  })
  it('недели — только полные пн–вс через границу месяца; месяц и эталон — по четвергу', () => {
    expect(S.weeks.every((p) => (Date.parse(p.to) - Date.parse(p.from)) / 86400000 === 6 || p.partial)).toBe(true)
    const w = S.weeks.find((p) => p.key === '2026-09-28')
    expect(w).toMatchObject({ from: '2026-09-28', to: '2026-10-04', label: '28 сен – 4 окт', partial: false })
    expect(S.weeks.find((p) => p.key === '2026-10-26').label).toBe('26 окт – 1 ноя')
    expect(S.weeks.at(-1)).toMatchObject({ key: '2026-11-16', to: '2026-11-20', partial: true })
    expect(fullWeeks('2026-10-01', '2026-10-31').map((x) => x.month)).toEqual(['2026-10', '2026-10', '2026-10', '2026-10', '2026-10'])
    // Начисляемое помесячно на стыке: доля дней каждого месяца (3/30 сентября + 4/31 октября).
    const e = (accDay, amount) => ({ kind: 'expense', accrualOk: true, accDay, payDay: accDay, t: {}, c: {}, parts: [{ source: 'accrual', fundKey: 'rent', amount }] })
    const f = factsOf([e('2026-09-30', 300000), e('2026-10-31', 310000), e('2026-11-30', 999)], '2026-09-28', '2026-10-04', { prorate: true })
    near(f.funds.get('rent').total, 300000 * 3 / 30 + 310000 * 4 / 31, 0.01)
  })
  it('с начала месяца: последняя неделя месяца = месяц; план — от выручки с 1-го числа', () => {
    const oct = S.mtd.filter((p) => p.key.startsWith('2026-10'))
    expect(oct.map((p) => p.label)).toEqual(['1–4 окт', '1–11 окт', '1–18 окт', '1–25 окт', '1–31 окт'])
    near(oct[4].netFact, S.months.find((p) => p.key === '2026-10').netFact, 0.01)
    near(oct[1].fp.revenue.fact, revenueOf(EK, '2026-10-01', '2026-10-11', REV).sum, 0.01)
  })
  it('обязательства по открытым заказам: сделка × % производства − уже оплачено, не меньше 0', () => {
    const ent = buildEntries([
      { id: 1, date: '2026-11-02', type: 1, amount: 500000, amount_kzt: 500000, category_id: 1469455, project_id: 7, project_type: 'deal' },
      { id: 2, date: '2026-11-03', type: 2, amount: 200000, amount_kzt: 200000, category_id: 1469520, project_id: 7, project_type: 'deal' },
      { id: 3, date: '2026-11-03', type: 1, amount: 100000, amount_kzt: 100000, category_id: 1469455, project_id: 8, project_type: 'deal' },
      { id: 4, date: '2026-11-04', type: 2, amount: 900000, amount_kzt: 900000, category_id: 1469520, project_id: 8, project_type: 'deal' },
    ], R)
    const projects = [
      { id: 7, type: 'deal', name: '1001 ноябрь', deal_amount: 1000000, act_date: null },
      { id: 8, type: 'deal', name: '1002 ноябрь', deal_amount: 1000000, act_date: null },
      { id: 9, type: 'deal', name: '1003 без предоплаты', deal_amount: 1000000, act_date: null },
      { id: 10, type: 'deal', name: '1004 выдан', deal_amount: 1000000, act_date: '2026-11-05' },
    ]
    const o = openOrders({ entries: ent, projects, et: ET })
    const pct = ET.funds.purchases.pct
    expect(o.count).toBe(2)
    near(o.list.find((x) => x.id === 7).need, 1000000 * pct - 200000, 0.01)
    expect(o.list.find((x) => x.id === 8).need).toBe(0)
    near(o.total, 1000000 * pct - 200000, 0.01)
    expect(openOrders({ entries: EK, projects: data.openProjects, et: ET }).top.length).toBeLessThanOrEqual(10)
    expect(cashNow([{ amount: 100, currency: 'KZT' }, { amount: 2, currency: 'USD', rate: 450 }, { amount: 5, currency: 'KZT', status: 'closed' }])).toBe(1000)
  })
  it('остаток копится; рекомендуемые дивиденды = прибыль − развитие и резерв − перерасход − благотворительность', () => {
    const fake = (key, net, dev, res, devFact) => ({ key, partial: false, fp: { netProfit: { fact: net }, rows: [
      { key: 'development', fact: dev, actual: devFact }, { key: 'reserve', fact: res, actual: 0 }, { key: 'charity', fact: 10, actual: 0 }, { key: 'dividends', fact: 0, actual: 7 },
    ] } })
    const o = ownerFunds([fake('2026-11', 1000, 100, 20, 0), fake('2026-12', 1000, 100, 20, 350)], { start: '2026-11', charityPctFor: () => 2.5 })
    expect(o[0].funds.development.after).toBe(100)
    expect(o[0].recommended).toBeCloseTo(880 * 0.975, 6)
    expect(o[1].funds.development.over).toBe(150) // 350 при остатке 100 + план 100
    expect(o[1].pool).toBe(1000 - 100 - 20 - 150)
    expect(o[1].withdrawn).toBe(7)
  })
  it('положение графика', () => {
    const p = (net, rev, prof, plan = net, overspends = 0) => ({ partial: false, netFact: net, revenue: rev, profitabilityFact: prof, netPlan: plan, overspends })
    const key = (points, extra = {}) => indicators({ points, level: { profitability: 0.2, dividends: 1, revenue: 100 }, ...extra }).hints.map((h) => h.key)
    expect(key([p(100, 1000, 0.3), p(150, 1100, 0.31)])).toContain('growth')
    expect(key([p(100, 1000, 0.3), p(80, 900, 0.25, 90)])).toContain('fall')
    expect(key([p(100, 1000, 0.3), p(101, 1000, 0.3)])).toContain('flat')
    expect(key([p(100, 1000, 0.3), p(90, 1200, 0.25)])).toContain('diverge')
    expect(key([p(100, 1000, 0.3), p(101, 1000, 0.1)])).toContain('norm')
    expect(key([p(100, 1000, 0.3)], { avgRevenue: 120 })).toContain('recalc')
  })
})
