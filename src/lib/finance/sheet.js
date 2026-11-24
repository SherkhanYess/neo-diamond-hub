// ДДС по фондам → строки листа «Движение денег» Google-таблицы владельца («Рабочая таблица Шерхан
// Neo Diamond», просьба 20.11.2026). Лист: столбец A — названия строк, по месяцам блоки
// «итог месяца + дни». Строки фондов и итоги там — формулы; мы пишем только в строки статей.
//
// Строку листа ищем по началу названия (match, без регистра); exact — точное совпадение.
// Нет такой строки — скрипт таблицы вставит её в конец статей фонда (fund — начало названия фонда),
// чтобы сумма фонда в листе сходилась с хабом.

import { factsOf, revenueOf, monthEnd } from './layer.js'

/** Строка фонда в листе (начало названия). */
export const SHEET_FUNDS = {
  taxes: 'Фонд налогов',
  pct_sales: 'Фонд ЗП процент',
  piece: 'Фонд сдельной',
  purchases: 'Фонд закупок',
  transport: 'Фонд транспортных',
  dividends: 'Фонд дивидендов',
  charity: 'Фонд благотворительности',
  development: 'Фонд развития',
  reserve: 'Резервный фонд',
  ads: 'Фонд рекламы',
  debts: 'Фонд оплаты долгов',
  rent: 'Фонд аренды',
  utilities: 'Фонд коммунальных',
  salaries: 'Фонд оплаты труда',
  other: 'Фонд прочих',
}
/** В листе у этих фондов нет статей — пишем прямо в строку фонда. */
const FUND_ONLY = new Set(['reserve', 'debts'])

/** Строка хаба (ключ fin_items) → начало названия строки листа. */
export const SHEET_ITEMS = {
  'taxes.profit': 'Налог 3%',
  'taxes.payroll': 'Налог на ФОТ',
  'pct_sales.bonus_almas': 'Бонусы Алмас',
  'pct_sales.bonus_danelya': 'Бонусы Данеля',
  'pct_sales.bonus_ablay': 'Бонусы Аблай',
  'piece.kpi_nargiza': 'KPI Наргиза',
  'piece.tiktok': 'ТикТок-стрим',
  'pct_sales.share': 'Доля Наргизы',
  'purchases.diamonds': 'Бриллианты',
  'purchases.gold': 'Золото',
  'purchases.workshop': 'Работа цеха',
  'purchases.dubai': 'Украшения Дубай',
  'purchases.stock': 'Товар в наличие',
  'purchases.packaging': 'Упаковка',
  'purchases.service': 'Сертификаты',
  'transport.courier': 'Курьер',
  'transport.cargo': 'Карго',
  'dividends.dividends': 'Дивиденды',
  'dividends.profit': 'Вывод прибыли',
  'dividends.charity': 'Благотворительность',
  'development.consulting': 'Консалтинг',
  'development.repair': 'Ремонт',
  'ads.ads': 'Реклама',
  'ads.model': 'Модель',
  'ads.video': 'Видеограф',
  'ads.studio': 'Аренда студии',
  'rent.almaty': 'Аренда Алматы',
  'rent.astana': 'Аренда Астана',
  'utilities.office': 'ТМЦ / мебель',
  'salaries.danelya': 'Данеля —',
  'salaries.almas': 'Алмас —',
  'salaries.ablay': 'Аблай —',
  'salaries.gaukhar': 'Гаухар',
  'salaries.aruzhan': 'Аружан —',
  'salaries.mukhamed': 'Мухамед',
  'salaries.nargiza': 'Наргиза —',
  'salaries.accountant': 'Бухгалтер',
  'salaries.aisultan': 'Айсултан —',
  'salaries.designer': 'Дизайнер',
  'other.internet': 'Интернет',
  'other.amocrm': 'Amo CRM',
  'other.adesk': 'Adesk',
  'other.kelesu': 'Kelesu',
  'other.bitrix': 'Битрикс',
  'other.meta': 'Meta',
  'other.claude': 'Claude',
  'other.wazzup': 'Wazzup',
  'other.trustme': 'Trust me',
  'other.bank': 'Банковское обслуживание',
  'other.change': 'Сдача клиентам', // в листе — строка поступлений (вычитается)
}
/** KPI маркетологов в листе — по людям. */
const BY_PERSON = { 'piece.kpi_marketing': { Айсултан: 'KPI Айсултан', Аружан: 'KPI Аружан' } }

const round = (v) => Math.round(v * 100) / 100
const MONTHS = ['ЯНВАРЬ', 'ФЕВРАЛЬ', 'МАРТ', 'АПРЕЛЬ', 'МАЙ', 'ИЮНЬ', 'ИЮЛЬ', 'АВГУСТ', 'СЕНТЯБРЬ', 'ОКТЯБРЬ', 'НОЯБРЬ', 'ДЕКАБРЬ']

/**
 * @param dds buildDds(...) месяца
 * @returns { month, title, days, rows: [{ match, exact?, fund?, label, values: [по дням] }], unmapped: [{ label, total }] }
 */
export function sheetMonth(dds) {
  const { days } = dds
  const rows = new Map()
  const put = (spec, day, v) => {
    if (!v) return
    const k = `${spec.exact ? '=' : ''}${spec.match.toLowerCase()}`
    if (!rows.has(k)) rows.set(k, { ...spec, values: Object.fromEntries(days.map((d) => [d, 0])) })
    rows.get(k).values[day] += v
  }
  const putRow = (spec, byDay) => {
    for (const [d, v] of Object.entries(byDay ?? {})) put(spec, d, v)
  }
  const row = (key) => dds.rows.find((r) => r.key === key)

  // Поступления: в листе нал / безнал (безнал — всё, что не нал), эквайринг и возвраты вычитаются.
  const cash = row('in:cash')?.byDay ?? {}
  putRow({ match: 'нал', exact: true, label: 'нал' }, cash)
  for (const d of days) {
    const all = ['in:orders', 'in:stock', 'in:other'].reduce((a, k) => a + (row(k)?.byDay[d] ?? 0), 0)
    put({ match: 'безнал', exact: true, label: 'безнал' }, d, all - (cash[d] ?? 0))
  }
  putRow({ match: 'эквайринг', label: 'эквайринг (вычитаем с безнала)' }, row('acquiring')?.byDay)
  putRow({ match: 'возвраты клиентам', label: 'возвраты клиентам' }, row('refunds')?.byDay)

  for (const fr of dds.rows.filter((r) => r.fund)) {
    const fkey = fr.fund.key
    const fund = SHEET_FUNDS[fkey]
    for (const it of fr.items.filter((i) => i.total)) {
      if (FUND_ONLY.has(fkey)) {
        putRow({ match: fund, label: fr.label }, it.byDay)
        continue
      }
      const persons = BY_PERSON[it.key]
      if (persons) {
        for (const t of it.txs) {
          const name = Object.keys(persons).find((p) => String(t.person ?? '').startsWith(p))
          const day = String(t.date).slice(0, 10)
          put(name ? { match: persons[name], label: persons[name] } : { match: it.label, label: it.label, fund }, day, t.part)
        }
        continue
      }
      const match = it.direct ? null : SHEET_ITEMS[it.key]
      putRow(match ? { match, label: it.label } : { match: it.label, label: it.label, fund }, it.byDay)
    }
  }

  const unmapped = ['unassigned', 'advance', 'excluded', 'paired', 'fx']
    .map((k) => row(k))
    .filter((r) => r && Math.abs(r.total) >= 0.5)
    .map((r) => ({ label: r.label, total: round(r.total) }))

  return {
    month: dds.month,
    title: MONTHS[Number(dds.month.slice(5, 7)) - 1],
    days,
    rows: [...rows.values()].map((r) => ({ ...r, values: days.map((d) => round(r.values[d])) })),
    unmapped,
  }
}

// ------------------------------------------------------------------ лист «фп планфакт мес»
// ФП план/факт в Google-таблице (владелец 23.11.2026): правила задаёт ТАБЛИЦА, а не хаб.
// План там — проценты эталона листа (столбец D) × выручка или маржа, план выручки = факт выручки,
// фонды владельца — процент от маржи и в плане, и в факте. Откуда брать факт — столбец B листа
// («ДДС» / «По начислению»). Поэтому мы отдаём только сырьё: по каждому фонду сумму месяца
// по дате оплаты и по дате начисления; скрипт листа сам выбирает по столбцу B.
// Из хаба берётся только разнесение операций Adesk по фондам.

/** Строка листа (начало названия в столбце A) ← ключ фонда хаба. */
export const FP_SHEET_ROWS = {
  taxes: 'Фонд налогов',
  pct_sales: 'Фонд ЗП процент',
  piece: 'Фонд сдельной',
  purchases: 'Фонд закупок',
  transport: 'Фонд транспортных',
  ads: 'Фонд рекламы',
  debts: 'Фонд оплаты долгов',
  rent: 'Фонд аренды',
  utilities: 'Фонд коммунальных',
  salaries: 'Фонд оплаты труда',
  other: 'Фонд прочих',
}

/** Строки-расшифровки фонда в листе (начало названия) ← ключ строки хаба; ищутся под своим фондом. */
export const FP_SHEET_ITEMS = {
  'rent.almaty': 'Алматы',
  'rent.astana': 'Астана',
  'salaries.danelya': 'Денеля',
  'salaries.almas': 'Алмас',
  'salaries.ablay': 'Аблай',
  'salaries.gaukhar': 'Гаухар',
  'salaries.aruzhan': 'Аружан',
  'salaries.mukhamed': 'Мухамед',
  'salaries.nargiza': 'Наргиза',
  'salaries.accountant': 'Бухгалтер',
  'salaries.aisultan': 'Айсултан',
  'salaries.designer': 'Дизайнер',
  'other.internet': 'Интернет',
  'other.amocrm': 'Amo CRM',
  'other.adesk': 'Adesk',
  'other.kelesu': 'Kelesu',
  'other.bitrix': 'Битрикс',
  'other.meta': 'Meta',
  'other.claude': 'Claude',
  'other.wazzup': 'Wazzup',
  'other.trustme': 'Trust me',
}

const withSource = (entries, source) => entries.map((e) => (e.parts.length ? { ...e, parts: e.parts.map((p) => ({ ...p, source })) } : e))

/**
 * Сырьё месяца для листа ФП. Идущий месяц — по сегодняшний день.
 * @returns { month, title, to, partial, revenue, rows: [{ key, match, date, accrual }], items: [{ key, match, fund, date, accrual }] }
 */
export function fpMonth(entries, month, { today, revenueCats }) {
  return fpPeriod(entries, { month, title: MONTHS[Number(month.slice(5, 7)) - 1], from: `${month}-01`, to: monthEnd(month) }, { today, revenueCats })
}

/**
 * Недели для листа «фп план/факт неделя» (владелец 24.11.2026: «неделя обязательно полная — 7 дней,
 * все недели ровно»): пн–вс подряд, через границу месяца не режутся. Первая — неделя с 1-м числом
 * fromMonth. Неделя относится к месяцу своего четверга (там большая часть её дней) — по нему ЦЕЛЬ %.
 * Будущие недели не отдаются; идущая — по сегодня. Заголовок блока — «28.09-04.10».
 */
export function fpWeeks(entries, fromMonth, { today, revenueCats }) {
  const t = String(today).slice(0, 10)
  const day = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
  const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`
  const first = `${fromMonth}-01`
  let mon = day(first, -((new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7))
  const out = []
  for (; mon <= t; mon = day(mon, 7)) {
    const sun = day(mon, 6)
    out.push(fpPeriod(entries, { month: day(mon, 3).slice(0, 7), title: `${dm(mon)}-${dm(sun)}`, from: mon, to: sun }, { today, revenueCats }))
  }
  return out
}

function fpPeriod(entries, { month, title, from, to: end }, { today, revenueCats }) {
  const to = String(today).slice(0, 10) < end ? String(today).slice(0, 10) : end
  const byDate = factsOf(withSource(entries, 'date'), from, to)
  const byAccrual = factsOf(withSource(entries, 'accrual'), from, to)
  const rev = revenueOf(entries, from, to, revenueCats)
  const round = (v) => Math.round(v * 100) / 100
  return {
    month,
    title,
    from,
    to,
    partial: to !== end,
    revenue: round(rev.sum),
    rows: Object.entries(FP_SHEET_ROWS).map(([key, match]) => ({
      key,
      match,
      date: round(byDate.funds.get(key)?.total ?? 0),
      accrual: round(byAccrual.funds.get(key)?.total ?? 0),
    })),
    items: Object.entries(FP_SHEET_ITEMS).map(([key, match]) => {
      const fund = key.split('.')[0]
      return {
        key,
        match,
        fund: FP_SHEET_ROWS[fund],
        date: round(byDate.funds.get(fund)?.items.get(key) ?? 0),
        accrual: round(byAccrual.funds.get(fund)?.items.get(key) ?? 0),
      }
    }),
  }
}
