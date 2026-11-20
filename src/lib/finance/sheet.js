// ДДС по фондам → строки листа «Движение денег» Google-таблицы владельца («Рабочая таблица Шерхан
// Neo Diamond», просьба 20.11.2026). Лист: столбец A — названия строк, по месяцам блоки
// «итог месяца + дни». Строки фондов и итоги там — формулы; мы пишем только в строки статей.
//
// Строку листа ищем по началу названия (match, без регистра); exact — точное совпадение.
// Нет такой строки — скрипт таблицы вставит её в конец статей фонда (fund — начало названия фонда),
// чтобы сумма фонда в листе сходилась с хабом.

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
