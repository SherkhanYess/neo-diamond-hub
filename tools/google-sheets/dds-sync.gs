/**
 * ДДС из хаба Neo Diamond → лист «Движение денег» (Google Apps Script, привязан к таблице).
 *
 * Как работает: раз в час забирает ДДС по фондам из хаба (функция dds-sheet, данные Adesk) и
 * раскладывает по месяцам и дням. Пишет ТОЛЬКО в строки статей; формулы (итоги месяца, строки
 * фондов, ПОСТУПЛЕНИЯ, ПЛАТЕЖИ) не трогает. Блок месяца — «итог + дни», как сентябрь; если блока
 * нет или он сломан — собирает его по образцу сентября (те же формулы). Статьи, которой нет в листе
 * (например «Тимбилдинг»), вставляет строкой в конец своего фонда — сумма фонда растёт сама.
 * Что не входит ни в одну строку (не распределено, исключено, курсовые) — в заметке к ячейке A1.
 *
 * Установка: Расширения → Apps Script → вставить этот файл → выбрать setup → Выполнить → разрешить.
 * Ключ хаба хранится в свойствах скрипта (setup кладёт его туда один раз).
 */
const HUB_URL = 'https://kpsvtmryzzjwtkmlnruy.supabase.co/functions/v1/dds-sheet'
const HUB_KEY = '__DDS_SHEET_KEY__'
const SHEET = 'Движение денег'
const FIRST_MONTH = '2026-09' // первый блок листа — сентябрь (столбец B — итог, C… — дни)
const FIRST_COL = 2
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']

/** Один раз: ключ, ежечасный запуск и первая выгрузка. */
function setup() {
  if (HUB_KEY.indexOf('__') !== 0) PropertiesService.getScriptProperties().setProperty('DDS_KEY', HUB_KEY)
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncDds')
    .forEach((t) => ScriptApp.deleteTrigger(t))
  ScriptApp.newTrigger('syncDds').timeBased().everyHours(1).create()
  syncDds()
  linkMonthStats() // «Статистики мес» — ссылки на итоги «Аналитики дохода»
}

function syncDds() {
  const key = PropertiesService.getScriptProperties().getProperty('DDS_KEY')
  const res = UrlFetchApp.fetch(`${HUB_URL}?key=${encodeURIComponent(key)}&from=${FIRST_MONTH}`, { muteHttpExceptions: true })
  const body = JSON.parse(res.getContentText())
  if (!body.ok) throw new Error(`Хаб ответил: ${body.error || res.getResponseCode()}`)
  const ss = SpreadsheetApp.getActive()
  const sh = ss.getSheetByName(SHEET)
  const lock = LockService.getDocumentLock()
  lock.waitLock(30000)
  try {
    let col = FIRST_COL
    const notes = []
    for (const m of body.months) {
      ensureBlock(sh, col, m, ss.getSpreadsheetTimeZone())
      const missing = writeMonth(sh, col, m)
      const extra = m.unmapped.map((u) => `${u.label}: ${fmt(u.total)}`).concat(missing)
      if (extra.length) notes.push(`${m.title}: ${extra.join('; ')}`)
      col += 1 + m.days.length
    }
    const when = Utilities.formatDate(new Date(), 'Asia/Almaty', 'dd.MM HH:mm') // время Алматы
    sh.getRange(1, 1).setValue(`ДДС из Adesk (хаб) · обновлено ${when}`)
    sh.getRange(1, 1).setNote(notes.length ? `Не входит в строки листа:\n${notes.join('\n')}` : '')
  } finally {
    lock.releaseLock()
  }
  syncFp() // лист «фп планфакт мес» — тем же запуском
  syncFpWeek() // и «фп план/факт неделя»
  syncAnalytics() // и «Аналитика дохода»
}

function fmt(v) {
  return Math.round(v).toLocaleString('ru-RU')
}
function lastRowOf(sh) {
  const a = sh.getRange(1, 1, sh.getMaxRows(), 1).getValues()
  for (let r = a.length; r > 0; r--) if (String(a[r - 1][0]).trim()) return r
  return 1
}
function ymd(v, tz) {
  return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : ''
}

/** Блок месяца на месте и цел? Нет — собрать по образцу сентября (столбцы B и C). */
function ensureBlock(sh, col, m, tz) {
  const n = m.days.length
  if (sh.getMaxColumns() < col + n) sh.insertColumnsAfter(sh.getMaxColumns(), col + n - sh.getMaxColumns())
  const last = lastRowOf(sh)
  const head = sh.getRange(1, col, 1, n + 1).getValues()[0]
  const ok = String(head[0]).trim().toUpperCase() === m.title && ymd(head[1], tz) === m.days[0] && ymd(head[n], tz) === m.days[n - 1]
  if (!ok) {
    const tplTotal = sh.getRange(1, FIRST_COL, last, 1).getFormulasR1C1()
    const tplDay = sh.getRange(1, FIRST_COL + 1, last, 1).getFormulasR1C1()
    const block = sh.getRange(1, col, last, n + 1)
    block.clearContent()
    sh.getRange(1, FIRST_COL, last, 31).copyFormatToRange(sh, col, col + n, 1, last)
    const grid = []
    for (let r = 0; r < last; r++) {
      const line = []
      line.push(r === 0 ? m.title : tplTotal[r][0] ? `=SUM(RC[1]:RC[${n}])` : '')
      for (let d = 0; d < n; d++) line.push(r === 0 ? '' : tplDay[r][0] || '')
      grid.push(line)
    }
    block.setFormulasR1C1(grid.map((line) => line.map((v) => (String(v).indexOf('=') === 0 ? v : ''))))
    sh.getRange(1, col).setValue(m.title)
    sh.getRange(1, col + 1, 1, n).setValues([m.days.map((d) => new Date(`${d}T12:00:00`))])
  }
  // Дни недели — всегда по дате (в сентябре стояли со сдвигом).
  sh.getRange(2, col + 1, 1, n).setValues([m.days.map((d) => WD[new Date(`${d}T12:00:00Z`).getUTCDay()])])
}

/** Значения месяца в строки статей. Возвращает, что не удалось разложить. */
function writeMonth(sh, col, m) {
  const n = m.days.length
  const missing = []
  let labels = sh.getRange(1, 1, lastRowOf(sh), 1).getValues().map((x) => norm(x[0]))
  const find = (spec) => {
    const want = norm(spec.match)
    for (let r = 2; r < labels.length; r++) {
      if (spec.exact ? labels[r] === want : labels[r].indexOf(want) === 0) return r + 1
    }
    return 0
  }
  let target = new Map()
  for (const spec of m.rows) {
    let row = find(spec)
    if (!row && spec.fund) {
      row = insertIntoFund(sh, col, spec)
      if (row) {
        // строки ниже вставленной сдвинулись на одну
        target = new Map([...target].map(([r, v]) => [r >= row ? r + 1 : r, v]))
        labels = sh.getRange(1, 1, lastRowOf(sh), 1).getValues().map((x) => norm(x[0]))
      }
    }
    if (!row) {
      missing.push(`${spec.label}: ${fmt(spec.values.reduce((a, v) => a + v, 0))} (нет строки)`)
      continue
    }
    const prev = target.get(row) || new Array(n).fill(0)
    target.set(row, prev.map((v, i) => v + spec.values[i]))
  }
  const last = lastRowOf(sh)
  // Столбец итога + дни: формулы листа не трогаем, остальное — значения хаба или пусто
  // (пустая ячейка итога в строке-разделителе тоже чистится — иначе в ней остаётся #ERROR!).
  const range = sh.getRange(3, col, last - 2, n + 1)
  const formulas = range.getFormulas()
  const out = formulas.map((line, i) =>
    line.map((f, d) => {
      if (f && f.trim() !== '=') return f // пустая «формула» — это и есть #ERROR!
      if (d === 0) return ''
      const vals = target.get(i + 3)
      return vals && Math.abs(vals[d - 1]) >= 0.005 ? vals[d - 1] : ''
    }),
  )
  range.setValues(out)
  sh.getRange(2, col).clearContent()
  return missing
}

/** Строки статьи нет — вставить в конец статей фонда (внутрь SUM фонда). */
function insertIntoFund(sh, col, spec) {
  const labels = sh.getRange(1, 1, lastRowOf(sh), 1).getValues().map((x) => norm(x[0]))
  const want = norm(spec.fund)
  const fr = labels.findIndex((l, i) => i >= 2 && l.indexOf(want) === 0) + 1
  if (!fr) return 0
  const f = sh.getRange(fr, FIRST_COL + 1).getFormula() // формула фонда в первом дне сентября: =SUM(C49:C50)
  const mm = f.match(/:\$?[A-Z]+\$?(\d+)\)/)
  if (!mm) return 0
  const lastItem = Number(mm[1])
  sh.insertRowBefore(lastItem) // новая строка внутри диапазона SUM — сумма фонда её включит
  sh.getRange(lastItem, 1).setValue(spec.label)
  return lastItem
}

function norm(s) {
  return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ')
}

// ================================================================== лист «фп планфакт мес»
// Правила — из самой таблицы (владелец 23.11.2026):
//   • план выручки = факт выручки (таблица контролирует расходы);
//   • план расходов = проценты эталона (столбец D «ЦЕЛЬ») × выручка или маржа — формулы листа;
//   • факт расходов — абсолютные суммы из Adesk; откуда брать — столбец B («ДДС» / «По начислению»);
//     процент факта — формулой;
//   • фонды владельца (дивиденды, благотворительность, развитие, резерв) — процент × маржа
//     и в плане, и в факте.
// Блок месяца — 7 столбцов: название · План · ЦЕЛЬ % · Факт · % факта · Отклонения сумма · Отклонения
// процент. Первый — «ОКТЯБРЬ» (E:K). Отклонение по смыслу: у расходов план − факт, у выручки, маржи,
// остатка, прибыли и фондов владельца — факт − план; процент — всегда ЦЕЛЬ % − % факта (=G4-I4).
// Цвет по смыслу: хуже плана — красный, лучше — зелёный (у % выручки, маржи, остатка, прибыли и фондов
// владельца — наоборот: доля выше цели — хорошо).
// Нового месяца нет — блок копируется с октября, проценты ЦЕЛИ берутся из столбца D на этот момент
// (смена эталона старые месяцы не переписывает).
const FP_SHEET_PREFIX = 'фп план'
const FP_FIRST_MONTH = '2026-10'
const FP_FIRST_COL = 5 // E
const FP_W = 7 // ширина блока месяца
const FP_DEV = ['Отклонения сумма', 'Отклонения процент']
const FP_OWNER = ['фонд дивидендов', 'фонд благотворительности', 'фонд развития', 'резервный фонд']

function syncFp() {
  fpSync('month')
}
/** Лист «фп план/факт неделя»: те же правила, блок — полная неделя пн–вс (ЦЕЛЬ — месяц её четверга). */
function syncFpWeek() {
  fpSync('week')
}
/** Все недели заново (после смены формул). Обычный запуск старше FP_WEEK_KEEP_DAYS недели не трогает. */
function syncFpWeekAll() {
  fpSync('week', true)
}
const FP_WEEK_KEEP_DAYS = 21

function fpSync(grain, all) {
  const key = PropertiesService.getScriptProperties().getProperty('DDS_KEY')
  const res = UrlFetchApp.fetch(`${HUB_URL}?key=${encodeURIComponent(key)}&from=${FP_FIRST_MONTH}&kind=fp${grain === 'week' ? '&grain=week' : ''}`, { muteHttpExceptions: true })
  const body = JSON.parse(res.getContentText())
  if (!body.ok) throw new Error(`Хаб ответил: ${body.error || res.getResponseCode()}`)
  const ss = SpreadsheetApp.getActive()
  const isWeek = (n) => n.indexOf('недел') >= 0
  const sh = ss.getSheets().find((s) => norm(s.getName()).indexOf(FP_SHEET_PREFIX) === 0 && isWeek(norm(s.getName())) === (grain === 'week'))
  if (!sh) throw new Error(grain === 'week' ? 'Нет листа «фп план/факт неделя»' : 'Нет листа «фп планфакт мес»')
  const lock = LockService.getDocumentLock()
  lock.waitLock(30000)
  try {
    const last = lastRowOf(sh)
    // Эталон ведётся в хабе (мастер): ввод (C/D без формул) и «откуда факт» (B) — из хаба.
    if (body.etalon) fpEtalon(sh, last, body.etalon.cells)
    const labels = sh.getRange(1, 1, last, 1).getValues().map((x) => norm(x[0]))
    const src = sh.getRange(1, 2, last, 1).getValues().map((x) => norm(x[0]))
    const rowOf = (prefix) => labels.findIndex((l, i) => i >= 2 && l.indexOf(norm(prefix)) === 0) + 1
    const R = {
      revenue: rowOf('выручка'),
      variable: rowOf('прямые переменные'),
      margin: rowOf('маржа'),
      rest: rowOf('остаток'),
      profit: rowOf('прибыль'),
    }
    const variableRows = ['фонд налогов', 'фонд зп процент', 'фонд сдельной', 'фонд закупок', 'фонд транспортных'].map(rowOf).filter(Boolean)
    const ownerRows = FP_OWNER.map(rowOf).filter(Boolean)
    const marginRows = labels.map((l, i) => i + 1).filter((r) => r > R.margin && r < R.rest && /^фонд |^резервный фонд/.test(labels[r - 1]))
    if (grain === 'month') fpWiden(sh, last)
    let col = FP_FIRST_COL
    const when = Utilities.formatDate(new Date(), 'Asia/Almaty', 'dd.MM HH:mm')
    const goodRows = [R.revenue, R.margin, R.rest, R.profit].concat(ownerRows).filter(Boolean)
    const costRows = variableRows.concat([R.variable], marginRows.filter((r) => ownerRows.indexOf(r) < 0)).filter(Boolean)
    const cF = sh.getRange(1, 3, last, 1).getFormulasR1C1()
    const cV = sh.getRange(1, 3, last, 1).getValues()
    const isFundLabel = (l) => /^фонд |^резервный фонд|^остаток|^прибыль/.test(l)
    // Итоговые строки эталона между маржой и остатком (не фонды): своя формула в C.
    const aggRows = labels.map((l, i) => i + 1).filter((r) => r > R.margin && r < R.rest && cF[r - 1][0] && !isFundLabel(labels[r - 1]))
    // Строки внутри фонда: под фондом с формулой SUM, до следующего фонда, с числом в C.
    const subRows = []
    for (const fr of marginRows) {
      if (ownerRows.indexOf(fr) >= 0 || !/^=SUM\(/i.test(cF[fr - 1][0])) continue
      for (let r = fr + 1; r <= last && !isFundLabel(labels[r - 1]) && aggRows.indexOf(r) < 0; r++) {
        if (typeof cV[r - 1][0] === 'number' && labels[r - 1]) subRows.push([r, fr])
      }
    }
    // Итоги, куда входят фонды владельца (Суммы расчетов, Расходы управления), — без отклонений:
    // растут вместе с маржой, «хорошо/плохо» у них не определить.
    const cA = sh.getRange(1, 3, last, 1).getFormulas()
    const withOwner = (r) => ownerRows.some((o) => new RegExp(`[A-Z]+\\$?${o}(?!\\d)`).test(cA[r - 1][0]))
    const devRows = costRows.concat(aggRows.filter((r) => !withOwner(r)), subRows.map((x) => x[0]), goodRows)
    const noDev = aggRows.filter(withOwner)
    const keep = Utilities.formatDate(new Date(Date.now() - FP_WEEK_KEEP_DAYS * 86400000), 'Asia/Almaty', 'yyyy-MM-dd')
    for (const m of body.months) {
      // Недели старше 3 недель уже собраны — не переписываем (иначе запуск не уложится в 6 минут).
      if (grain === 'week' && !all && m.to < keep && norm(sh.getRange(1, col).getValue()) === norm(m.title)) {
        col += FP_W
        continue
      }
      fpBlock(sh, col, m, R, last)
      // ЦЕЛЬ % месяца — снимок эталона хаба на начало месяца (только ячейки-числа, формулы не трогаем).
      for (const g of (body.etalon && body.etalon.months[m.month]) || []) {
        const r = rowOf(g.match)
        if (!r) continue
        const cell = sh.getRange(r, col + 2)
        if (!cell.getFormula() && typeof g.value === 'number') cell.setValue(g.value)
      }
      // Формулы листа по правилам (только наши ячейки: план выручки, факт владельца, % факта, итоги).
      const F = col + 1
      const H = col + 3
      const I = col + 4
      sh.getRange(R.revenue, F).setFormulaR1C1('=RC[2]') // план выручки = факт
      // Владелец: % × маржа факта. Нет % в эталоне (D), а в C формула (благотворительность = 2,5% от
      // дивидендов) — план и факт по той же формуле, ЦЕЛЬ пустая.
      for (const r of ownerRows) {
        const pct = sh.getRange(r, 4).getValue()
        const cf = sh.getRange(r, 3).getFormulaR1C1()
        if (typeof pct !== 'number' && cf) {
          sh.getRange(r, F).setFormulaR1C1(cf)
          sh.getRange(r, H).setFormulaR1C1(cf)
          sh.getRange(r, col + 2).clearContent()
        }
      }
      for (const r of variableRows.concat([R.revenue, R.variable])) sh.getRange(r, I).setFormulaR1C1(`=RC[-1]/R${R.revenue}C[-1]`)
      for (const r of marginRows) sh.getRange(r, I).setFormulaR1C1(`=RC[-1]/R${R.margin}C[-1]`)
      // Владелец с % (дивиденды, развитие, резерв): % факта = ЦЕЛЬ, сумма факта = % факта × маржа факта
      // (порядок как в плане: сумма строится от своего столбца процента, не от плана).
      for (const r of ownerRows) {
        if (!sh.getRange(r, col + 2).getFormula() && typeof sh.getRange(r, col + 2).getValue() !== 'number') continue
        sh.getRange(r, I).setFormulaR1C1('=RC[-2]')
        sh.getRange(r, H).setFormulaR1C1(`=RC[1]*R${R.margin}C`)
      }
      if (R.margin) sh.getRange(R.margin, I).setFormulaR1C1(`=RC[-1]/R${R.revenue}C[-1]`)
      // Остаток и прибыль — те же формулы, что в эталоне (столбец C), для плана и факта.
      for (const r of [R.rest, R.profit]) {
        const f = r && sh.getRange(r, 3).getFormulaR1C1()
        if (f) {
          sh.getRange(r, F).setFormulaR1C1(f)
          sh.getRange(r, H).setFormulaR1C1(f)
        }
      }
      if (R.profit) sh.getRange(R.profit, I).setFormulaR1C1(`=RC[-1]/R${R.revenue}C[-1]`)
      // Факт: выручка и расходы — значения, источник по столбцу B.
      sh.getRange(R.revenue, H).setValue(m.revenue)
      for (const x of m.rows) {
        const r = rowOf(x.match)
        if (!r) continue
        sh.getRange(r, H).setValue(/начисл/.test(src[r - 1]) ? x.accrual : x.date)
      }
      // Расшифровки фонда (оклады по людям, аренда по городам, подписки) — под своим фондом,
      // источник — как у фонда (столбец B строки фонда).
      for (const x of m.items || []) {
        const fr = rowOf(x.fund)
        if (!fr) continue
        let r = 0
        for (let i = fr; i < labels.length; i++) {
          if (/^фонд |^резервный фонд|^остаток|^прибыль/.test(labels[i])) break
          if (labels[i].indexOf(norm(x.match)) === 0) {
            r = i + 1
            break
          }
        }
        if (r) sh.getRange(r, H).setValue(/начисл/.test(src[fr - 1]) ? x.accrual : x.date)
      }
      // Итоги из эталона (Суммы расчетов, Расходы управления, Условно-постоянные) — та же формула, что в C.
      for (const r of aggRows) {
        sh.getRange(r, F).setFormulaR1C1(cF[r - 1][0])
        sh.getRange(r, H).setFormulaR1C1(cF[r - 1][0])
        sh.getRange(r, I).setFormulaR1C1(`=RC[-1]/R${R.margin}C[-1]`)
      }
      // Строки внутри фонда (люди, города, подписки): план = план фонда × доля строки в эталоне (C).
      for (const [r, fr] of subRows) {
        sh.getRange(r, F).setFormulaR1C1(`=R${fr}C*RC3/R${fr}C3`)
        sh.getRange(r, I).setFormulaR1C1(`=RC[-1]/R${R.margin}C[-1]`)
      }
      // Отклонение суммой по смыслу: у расходов план − факт, у выручки, маржи, остатка, прибыли и
      // фондов владельца — факт − план. Процент (владелец 27.11, «просто =G4-I4») — во всех строках
      // ячейка ЦЕЛЬ % минус ячейка % факта, без исключений.
      sh.getRange(1, col + 5, 1, 2).setValues([FP_DEV])
      for (const r of devRows) {
        const good = goodRows.indexOf(r) >= 0
        sh.getRange(r, col + 5).setFormulaR1C1(good ? '=RC[-2]-RC[-4]' : '=RC[-4]-RC[-2]')
        sh.getRange(r, col + 6).setFormulaR1C1('=RC[-4]-RC[-2]')
      }
      for (const r of noDev) sh.getRange(r, col + 5, 1, 2).clearContent()
      sh.getRange(1, col).setNote(`Факт из Adesk (хаб) · обновлено ${when}${m.partial ? ` · ${grain === 'week' ? 'неделя' : 'месяц'} идёт, по ${m.to.slice(8, 10)}.${m.to.slice(5, 7)}` : ''}`)
      col += FP_W
    }
    // Лишние блоки недель справа (после смены разбиения) — убрать.
    while (grain === 'week' && col <= sh.getLastColumn() && /^\d\d\.\d\d(-\d\d\.\d\d)?$/.test(String(sh.getRange(1, col).getValue()).trim())) sh.deleteColumns(col, FP_W)
    // Формат: суммы — тенге, доли — проценты (эталон C/D и каждый блок: План · ЦЕЛЬ · Факт · %).
    const MONEY = '#,##0" ₸"'
    const PCT = '0.00%'
    sh.getRange(3, 3, last - 2, 1).setNumberFormat(MONEY)
    sh.getRange(3, 4, last - 2, 1).setNumberFormat(PCT)
    const red = []
    const inv = [] // % отклонения выручки, маржи, остатка, прибыли, фондов владельца — цвет наоборот
    for (let c = FP_FIRST_COL; c < col; c += FP_W) {
      sh.getRange(3, c + 1, last - 2, 1).setNumberFormat(MONEY)
      sh.getRange(3, c + 2, last - 2, 1).setNumberFormat(PCT)
      sh.getRange(3, c + 3, last - 2, 1).setNumberFormat(MONEY)
      sh.getRange(3, c + 4, last - 2, 1).setNumberFormat(PCT)
      sh.getRange(3, c + 5, last - 2, 1).setNumberFormat(MONEY)
      sh.getRange(3, c + 6, last - 2, 1).setNumberFormat(PCT)
      red.push(sh.getRange(3, c + 5, last - 2, 2))
      for (const r of goodRows) inv.push(sh.getRange(r, c + 6))
    }
    // Красный — отрицательное отклонение (правило пересобирается каждый раз, чужие правила не трогаем).
    const mine = (rule) => rule.getRanges().some((rg) => FP_DEV.indexOf(String(sh.getRange(1, rg.getColumn()).getValue())) >= 0)
    const rules = sh.getConditionalFormatRules().filter((rule) => !mine(rule))
    // Сумма — знак уже по смыслу: минус — хуже плана (красный), плюс — лучше (зелёный). Процент — всегда
    // ЦЕЛЬ % − % факта (владелец 27.11): у расходов плюс — хорошо, а у выручки, маржи, остатка, прибыли и
    // фондов владельца доля выше цели — хорошо, поэтому их % красится наоборот (эти правила — первыми).
    if (inv.length) {
      rules.push(SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThan(0.005).setBackground('#E06666').setRanges(inv).build())
      rules.push(SpreadsheetApp.newConditionalFormatRule().whenNumberLessThan(-0.005).setBackground('#B6D7A8').setRanges(inv).build())
    }
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenNumberLessThan(-0.005).setBackground('#E06666').setRanges(red).build())
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThan(0.005).setBackground('#B6D7A8').setRanges(red).build())
    sh.setConditionalFormatRules(rules)
  } finally {
    lock.releaseLock()
  }
}

/**
 * Эталон из хаба → ячейки ввода листа. Пишет только туда, где в листе число/текст, не формула;
 * строки-расшифровки (люди, города, подписки) ищет под своим фондом. «Откуда факт» (B) меняет,
 * только если смысл другой (ДДС ↔ по начислению). Чего нет в листе — в заметку к C2.
 */
function fpEtalon(sh, last, cells) {
  const labels = sh.getRange(1, 1, last, 1).getValues().map((x) => norm(x[0]))
  const isFund = (l) => /^фонд |^резервный фонд|^остаток|^прибыль/.test(l)
  const find = (prefix, from) => {
    for (let i = from; i < last; i++) {
      if (from > 2 && i > from && isFund(labels[i])) return 0
      if (labels[i].indexOf(norm(prefix)) === 0) return i + 1
    }
    return 0
  }
  const COL = { B: 2, C: 3, D: 4 }
  const missing = []
  for (const c of cells) {
    let r = 0
    if (c.under) {
      const fr = find(c.under, 2)
      r = fr ? find(c.match, fr) : 0
    } else r = find(c.match, 2)
    if (!r) {
      missing.push(`${c.label || c.match}${c.under ? ` (${c.under})` : ''}`)
      continue
    }
    const cell = sh.getRange(r, COL[c.col])
    if (cell.getFormula()) continue
    if (c.col === 'B') {
      const was = /начисл/i.test(String(cell.getValue())) ? 'accrual' : 'date'
      const now = /начисл/i.test(c.value) ? 'accrual' : 'date'
      if (was !== now) cell.setValue(c.value)
    } else if (cell.getValue() !== c.value) cell.setValue(c.value)
  }
  sh.getRange(2, 3).setNote(missing.length ? `Эталон хаба: нет строки в листе — ${missing.join(', ')}` : '')
}

/** Блок месяца есть? Нет — копия блока октября, проценты ЦЕЛИ — из столбца D сейчас. */
function fpBlock(sh, col, m, R, last) {
  if (norm(sh.getRange(1, col).getValue()) === norm(m.title)) return
  if (sh.getMaxColumns() < col + FP_W - 1) sh.insertColumnsAfter(sh.getMaxColumns(), col + FP_W - 1 - sh.getMaxColumns())
  sh.getRange(1, FP_FIRST_COL, last, FP_W).copyTo(sh.getRange(1, col, last, FP_W))
  sh.getRange(1, col).setValue(m.title)
  // ЦЕЛЬ %: где в блоке-образце стоит число — подставить текущий процент эталона (D).
  const tpl = sh.getRange(1, FP_FIRST_COL + 2, last, 1).getValues()
  const d = sh.getRange(1, 4, last, 1).getValues()
  const g = tpl.map((x, i) => [i >= 2 && typeof x[0] === 'number' ? (typeof d[i][0] === 'number' ? d[i][0] : '') : x[0]])
  sh.getRange(1, col + 2, last, 1).setValues(g)
  // Факт нового месяца — пустой (формулы остаются).
  const h = sh.getRange(3, col + 3, last - 2, 1)
  const hf = h.getFormulas()
  h.setValues(hf.map((x) => [x[0] && x[0].trim() !== '=' ? x[0] : '']))
}

/** Блоки старой ширины (5 столбцов) — вставить по 2 столбца под отклонения (справа налево). */
function fpWiden(sh, last) {
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map((x) => String(x).trim().toUpperCase())
  const MONTHS = ['ЯНВАРЬ', 'ФЕВРАЛЬ', 'МАРТ', 'АПРЕЛЬ', 'МАЙ', 'ИЮНЬ', 'ИЮЛЬ', 'АВГУСТ', 'СЕНТЯБРЬ', 'ОКТЯБРЬ', 'НОЯБРЬ', 'ДЕКАБРЬ']
  const starts = head.map((x, i) => (i + 1 >= FP_FIRST_COL && MONTHS.indexOf(x) >= 0 ? i + 1 : 0)).filter(Boolean)
  for (const s of starts.reverse()) {
    // Лишняя копия «Факт · %» сразу за блоком (вставляли столбцы руками) — убрать.
    if (String(sh.getRange(1, s + 5).getValue()).trim() === 'Факт') sh.deleteColumns(s + 5, 2)
    if (String(sh.getRange(1, s + 5).getValue()).trim() === FP_DEV[0]) continue
    sh.insertColumnsAfter(s + 4, 2)
    sh.getRange(1, s + 5, 1, 2).setValues([FP_DEV])
  }
}

// ================================================================== лист «Статистики мес»
// Итоги месяцев — ссылки на итог блока месяца в «Аналитике дохода» (владелец 28.11: «статистики неделя
// и мес берут данные из аналитики дохода»). Только из setup (вручную), не каждый час: ставит формулу
// ='Аналитика дохода'!<столбец месяца><строка> в ячейки строк ниже, где формулы ещё нет (пусто или число).
// Столбец месяца — по шапке строки 1 («август»), в «Аналитике» — по заголовку блока («АВГУСТ»).
// Вставка столбцов в «Аналитике» ссылки не ломает: таблица сама сдвигает адреса.
const MS_SHEET = 'статистики мес'
const MS_MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
// [раздел «Статистики мес», строка, раздел «Аналитики», строка]
const MS_LINKS = [
  ['итого', 'кол-во продаж', 'итого', 'кол-во продаж'],
  ['итого', 'сумма факт', 'итого', 'сумма факт'],
  ['новые клиенты', 'кол-во бюджета', 'новые клиенты', 'кол-во бюджета'],
  ['новые клиенты', 'кол-во рекламных объявлений', 'новые клиенты', 'кол-во рекламных объявлений'],
  ['новые клиенты', 'кол-во заявок', 'новые клиенты', 'кол-во заявок'],
  ['новые клиенты', 'кол-во состоявшихся диалогов', 'новые клиенты', 'кол-во состоявшихся диалогов'],
  ['новые клиенты', 'кол-во квалифицированных лидов', 'новые клиенты', 'кол-во квалифицированных лидов'],
  ['новые клиенты', 'кол-во назначенных примерок', 'новые клиенты', 'кол-во назначенных примерок'],
  ['новые клиенты', 'кол-во состоявшихся примерок', 'новые клиенты', 'кол-во состоявшихся примерок'],
  ['новые клиенты', 'кол-во продаж - новые', 'новые клиенты', 'кол-во продаж - новые'],
  ['новые клиенты', 'сумма продаж', 'новые клиенты', 'сумма продаж'],
  ['новые клиенты', 'сумма факт оплат', 'новые клиенты', 'сумма факт оплат'],
  ['постоянные клиенты', 'кол-во продаж', 'постоянные клиенты', 'кол-во продаж - постоянные'],
  ['постоянные клиенты', 'сумма', 'постоянные клиенты', 'сумма продаж'],
]

/** Строка по началу названия в A внутри раздела (заголовок раздела тоже ищется по началу). */
function msRowFinder(sh) {
  const last = lastRowOf(sh)
  const labels = sh.getRange(1, 1, last, 1).getValues().map((x) => norm(x[0]))
  const SECTIONS = ['итого', 'новые клиенты', 'постоянные клиенты', 'производство', 'оффлайн точка', 'онлайн точка']
  const sectionAt = (name) => labels.findIndex((l) => l.indexOf(name) === 0) + 1
  const starts = SECTIONS.map(sectionAt).filter(Boolean).sort((a, b) => a - b)
  return (section, label) => {
    const s = sectionAt(section)
    if (!s) return 0
    const end = (starts.find((x) => x > s) || last + 1) - 1
    for (let r = s + 1; r <= end; r++) if (labels[r - 1].indexOf(norm(label)) === 0) return r
    return 0
  }
}

function linkMonthStats() {
  const book = SpreadsheetApp.getActive()
  const ms = book.getSheets().find((s) => norm(s.getName()) === MS_SHEET)
  const an = book.getSheets().find((s) => norm(s.getName()) === AN_SHEET)
  if (!ms || !an) return
  const msRow = msRowFinder(ms)
  const anRow = msRowFinder(an)
  const msHead = ms.getRange(1, 1, 1, ms.getLastColumn()).getValues()[0].map(norm)
  const anHead = an.getRange(1, 1, 1, an.getLastColumn()).getValues()[0].map(norm)
  const anName = an.getName().replace(/'/g, "''")
  const missing = []
  let set = 0
  for (const title of MS_MONTHS) {
    const mc = msHead.indexOf(title) + 1
    const ac = anHead.indexOf(title) + 1
    if (!mc || !ac) continue
    const letter = an.getRange(1, ac).getA1Notation().replace(/\d+$/, '')
    for (const [ms1, ml, as1, al] of MS_LINKS) {
      const r = msRow(ms1, ml)
      const ar = anRow(as1, al)
      if (!r || !ar) {
        missing.push(`${ms1} / ${ml}`)
        continue
      }
      const cell = ms.getRange(r, mc)
      if (cell.getFormula()) continue
      cell.setFormula(`='${anName}'!${letter}${ar}`)
      set++
    }
  }
  // Метка «Из хаба · …» в A1 осталась от прежней записи числами — убираем.
  if (/^из хаба/.test(norm(ms.getRange(1, 1).getValue()))) ms.getRange(1, 1).setValue('').setNote('')
  console.log(`Статистики мес: ссылок поставлено ${set}${missing.length ? `; нет строки: ${[...new Set(missing)].join(', ')}` : ''}`)
}

// ================================================================== лист «Аналитика дохода»
// Воронка новых и постоянных клиентов по дням (владелец 25.11.2026). Считает хаб
// (dds-sheet?kind=analytics, src/lib/analytics/daily.js), здесь — только запись.
// Блок месяца: столбец месяца (итог) + столбцы дней «1.11»…; нет блока — создаётся по образцу первого.
// Строка ищется по началу названия в A внутри своего раздела («НОВЫЕ КЛИЕНТЫ», «ПОСТОЯННЫЕ КЛИЕНТЫ»),
// строки-источники — под своим заголовком («кол-во бюджета», «кол-во заявок»).
// Хаб пишет только исходные числа по дням (строки-источники, этапы, продажи); итог месяца у них —
// =SUM(дни). Всё расчётное — формулы листа (anCalc, владелец 26.11): суммы источников, стоимость
// заявки, конверсии, средний чек, процент игнора. Исключение — числом из хаба: итог «кол-во рекламных
// объявлений» (разные объявления за месяц, не сумма дней).
// Ручные строки (ТикТок эфиры, бюджеты 2ГИС/без источника, база, факт оплат, производство…) не трогает.
const AN_SHEET = 'аналитика дохода'
const AN_FROM = '2026-08' // задача куратора 27.11: август–октябрь тоже (из них берут «Статистики недели/мес»)
const AN_WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']

function syncAnalytics() {
  const key = PropertiesService.getScriptProperties().getProperty('DDS_KEY')
  const res = UrlFetchApp.fetch(`${HUB_URL}?key=${encodeURIComponent(key)}&from=${AN_FROM}&kind=analytics`, { muteHttpExceptions: true })
  const body = JSON.parse(res.getContentText())
  if (!body.ok) throw new Error(`Хаб ответил: ${body.error || res.getResponseCode()}`)
  const sh = SpreadsheetApp.getActive().getSheets().find((s) => norm(s.getName()) === AN_SHEET)
  if (!sh) throw new Error('Нет листа «Аналитика дохода»')
  const lock = LockService.getDocumentLock()
  lock.waitLock(30000)
  try {
    const last = lastRowOf(sh)
    const labels = sh.getRange(1, 1, last, 1).getValues().map((x) => norm(x[0]))
    const sectionAt = (name) => labels.findIndex((l) => l.indexOf(name) === 0) + 1
    const SECTIONS = ['итого', 'новые клиенты', 'постоянные клиенты', 'производство', 'оффлайн точка', 'онлайн точка']
    const starts = SECTIONS.map(sectionAt).filter(Boolean).sort((a, b) => a - b)
    const sectionEnd = (s) => (starts.find((x) => x > s) || last + 1) - 1
    const find = (from, to, prefix) => {
      for (let r = from; r <= to; r++) if (labels[r - 1].indexOf(norm(prefix)) === 0) return r
      return 0
    }
    const rowOf = (x) => {
      const s = sectionAt(x.section)
      if (!s) return 0
      const end = sectionEnd(s)
      if (!x.parent) return find(s + 1, end, x.match)
      const p = find(s + 1, end, x.parent)
      return p ? find(p + 1, Math.min(end, p + 12), x.match) : 0
    }
    const FMT = { money: '#,##0', count: '0', pct: '0%' }
    const R = (section, match, parent) => rowOf({ section, match, parent: parent || null })
    const calc = anCalc(R)
    const calcRows = new Set(calc.map((c) => c[0]).filter(Boolean))
    const HUB_TOTAL = ['кол-во рекламных объявлений'] // итог месяца — числом из хаба
    const missing = calc.filter((c) => !c[0] || !c[1]).map((c) => c[3])
    for (const [k, m] of body.months.entries()) {
      const b = anBlock(sh, m, body.months.slice(k + 1).map((x) => x.title))
      const n = m.days.length
      const width = 1 + n
      const formulas = sh.getRange(1, b.col, last, width).getFormulas()
      for (const x of m.rows) {
        const r = rowOf(x)
        if (!r) {
          missing.push(`${x.section} / ${x.parent ? x.parent + ' / ' : ''}${x.match}`)
          continue
        }
        if (calcRows.has(r)) continue // расчётная строка — формула листа, ниже
        const f = formulas[r - 1]
        const days = m.days.map((d, i) => (f[i + 1] ? f[i + 1] : x.byDay[d] == null ? '' : x.byDay[d]))
        const total = HUB_TOTAL.indexOf(x.match) >= 0 ? (x.total == null ? '' : x.total) : `=SUM(R${r}C${b.col + 1}:R${r}C${b.col + n})`
        sh.getRange(r, b.col + 1, 1, n).setValues([days])
        if (String(total)[0] === '=') sh.getRange(r, b.col).setFormulaR1C1(total)
        else sh.getRange(r, b.col).setValue(total)
        sh.getRange(r, b.col, 1, width).setNumberFormat(FMT[x.kind] || '0')
      }
      // Ручные строки (ТикТок эфиры, 2ГИС, маржа…): итог месяца =SUM своих дней. Блок, скопированный с
      // месяца другой длины, суммировал бы не все дни — растягиваем SUM на весь блок.
      for (let r = 3; r <= last; r++) {
        const f = String(formulas[r - 1][0] || '')
        const mm = f.match(/^=SUM\(\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)\)$/i)
        if (!mm || Number(mm[2]) !== r || Number(mm[4]) !== r || calcRows.has(r)) continue
        sh.getRange(r, b.col).setFormulaR1C1(`=SUM(R${r}C${b.col + 1}:R${r}C${b.col + n})`)
      }
      // Расчётные строки: одна формула на итог месяца и каждый день (A1: E9/E21).
      const letters = Array.from({ length: width }, (_, i) => sh.getRange(1, b.col + i).getA1Notation().replace(/\d+/g, ''))
      for (const [r, formula, kind] of calc) {
        if (!r || !formula) continue
        const rg = sh.getRange(r, b.col, 1, width)
        rg.setFormulas([letters.map((L) => formula.replace(/R(\d+)C/g, (_, row) => L + row))])
        rg.setNumberFormat(FMT[kind])
      }
    }
    const when = Utilities.formatDate(new Date(), 'Asia/Almaty', 'dd.MM HH:mm')
    sh.getRange(1, 1).setValue(`Из хаба · ${when}`)
    sh.getRange(1, 1).setNote(missing.length ? `Нет строки в листе:\n${missing.join('\n')}` : '')
  } finally {
    lock.releaseLock()
  }
}

/**
 * Расчётные строки листа: [строка, формула (RnC — строка n того же столбца), формат, название].
 * Деления — простые (владелец 26.11): стоимость заявки = кол-во бюджета / кол-во заявок,
 * конверсии и чек — строка / строка.
 */
function anCalc(R) {
  const N = 'новые клиенты'
  const O = 'постоянные клиенты'
  const B = 'кол-во бюджета'
  const L = 'кол-во заявок'
  const add = (rs) => (rs.every(Boolean) ? '=' + rs.map((r) => `R${r}C`).join('+') : '')
  // Деление без #DIV/0! (владелец 27.11: «чтобы таблица была чистой»): IFERROR с одним аргументом — пусто.
  const div = (a, b) => (a && b ? `=IFERROR(R${a}C/R${b}C)` : '')
  const bud = R(N, B)
  const igL = R(N, 'Инстаграм', L)
  const ttL = R(N, 'ТикТок', L)
  const rows = [
    [R(N, 'Инстаграм', B), add([R(N, 'Таргет сайт', B), R(N, 'Таргет вотсап', B), R(N, 'Таргет на профиль', B)]), 'money', 'бюджет Инстаграм'],
    [bud, add([R(N, 'Инстаграм', B), R(N, 'ТикТок', B), R(N, '2гис', B), R(N, 'Без источника', B)]), 'money', 'кол-во бюджета'],
    [igL, add([R(N, 'Таргет сайт', L), R(N, 'Таргет вотсап', L), R(N, 'Таргет на профиль', L)]), 'count', 'заявки Инстаграм'],
    [R(N, L), add([igL, ttL, R(N, '2гис', L), R(N, 'Без источника', L)]), 'count', 'кол-во заявок'],
    [R(N, 'стоимость заявки'), div(bud, R(N, L)), 'money', 'стоимость заявки'],
  ]
  // Процент игнора (владелец 27.11) = доля заявок без состоявшегося диалога = 1 − диалоги / заявки.
  const dlg = R(N, 'кол-во состоявшихся диалогов')
  rows.push([R(N, 'процент игнора'), dlg && R(N, L) ? `=IFERROR(1-R${dlg}C/R${R(N, L)}C)` : '', 'pct', 'процент игнора'])
  const chain = (S, pairs) => {
    for (const [label, a, b, kind] of pairs) rows.push([R(S, label), div(R(S, a), R(S, b)), kind, `${S} / ${label}`])
  }
  chain(N, [
    ['конверсия из диалога в квал', 'кол-во квалифицированных', 'кол-во состоявшихся диалогов', 'pct'],
    ['конверсия из квал.лидов в назначенные', 'кол-во назначенных', 'кол-во квалифицированных', 'pct'],
    ['конверсия из назначенных в состоявшиеся', 'кол-во состоявшихся примерок', 'кол-во назначенных', 'pct'],
    ['конверсия из состоявшихся примерок в продажу', 'кол-во продаж', 'кол-во состоявшихся примерок', 'pct'],
    ['средний чек', 'сумма продаж', 'кол-во продаж', 'money'],
  ])
  chain(O, [
    ['конверсия из исходящего', 'кол-во состоявшихся диалогов', 'кол-во исходящих диалогов', 'pct'],
    ['конверсия из диалога в квал', 'кол-во квалифицированных', 'кол-во состоявшихся диалогов', 'pct'],
    ['конверсия из квал.лида в продажу', 'кол-во продаж', 'кол-во квалифицированных', 'pct'],
    ['средний чек', 'сумма продаж', 'кол-во продаж', 'money'],
  ])
  // ИТОГО «кол-во продаж» = продажи новых + постоянных.
  const total = R('итого', 'кол-во продаж')
  rows.push([total, add([R(N, 'кол-во продаж - новые'), R(O, 'кол-во продаж - постоянные')]), 'count', 'итого / кол-во продаж'])
  // ИТОГО «сумма факт» (владелец 27.11: «сумму продаж надо указывать, не факт») = продажи новых + постоянных.
  // Деньги по дате оплаты — строки «сумма факт оплат - деньги» в разделах (из хаба, = выручка ФП).
  rows.push([R('итого', 'сумма факт'), add([R(N, 'сумма продаж'), R(O, 'сумма продаж')]), 'money', 'итого / сумма факт'])
  return rows
}

/** Блок месяца { col } — столбец итога месяца, дальше дни. Нет — создаётся по образцу первого блока. */
function anBlock(sh, m, laterTitles = []) {
  const lastCol = sh.getLastColumn()
  const head = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map((x) => norm(x))
  const isMonth = (x) => /^(январь|февраль|март|апрель|май|июнь|июль|август|сентябрь|октябрь|ноябрь|декабрь)$/.test(x)
  const n = m.days.length
  const dayLabel = (d) => `${Number(d.slice(8, 10))}.${d.slice(5, 7)}`
  let col = head.indexOf(norm(m.title)) + 1
  const ready = col && head[col] === norm(dayLabel(m.days[0])) && head[col + n - 1] === norm(dayLabel(m.days[n - 1]))
  if (!ready) {
    let first = head.findIndex(isMonth) + 1 // образец — первый блок месяца
    if (!first || first === col) throw new Error(`Нет образца блока месяца для «${m.title}»`)
    // Месяц раньше уже существующих (август, когда есть ноябрь) — вставляем блок перед ближайшим более
    // поздним, чтобы месяцы шли по порядку; ссылки других листов на сдвинутые столбцы Таблицы поправят сами.
    const later = col ? 0 : head.findIndex((x) => laterTitles.map(norm).indexOf(x) >= 0) + 1
    if (later) {
      sh.insertColumnsBefore(later, n + 1)
      col = later
      if (first >= later) first += n + 1
    } else {
      if (!col) col = lastCol + 1
      // Столбцы под дни: справа от столбца месяца, не налезая на следующий блок.
      const nextMonth = head.findIndex((x, i) => i + 1 > col && isMonth(x)) + 1
      const free = (nextMonth || sh.getMaxColumns() + 1) - col - 1
      if (nextMonth && free < n) sh.insertColumnsAfter(col, n - free)
      else if (!nextMonth && sh.getMaxColumns() < col + n) sh.insertColumnsAfter(sh.getMaxColumns(), col + n - sh.getMaxColumns())
    }
    const last = lastRowOf(sh)
    sh.getRange(1, first, last, 1).copyTo(sh.getRange(1, col, last, 1))
    for (let i = 1; i <= n; i++) sh.getRange(1, first + 1, last, 1).copyTo(sh.getRange(1, col + i, last, 1))
    // Ручные числа образца не переносим — только оформление и формулы.
    const rg = sh.getRange(3, col, last - 2, n + 1)
    const f = rg.getFormulas()
    rg.setValues(f.map((line) => line.map((x) => x || '')))
    sh.getRange(1, col).setValue(m.title)
    sh.getRange(1, col + 1, 1, n).setNumberFormat('@').setValues([m.days.map(dayLabel)])
  }
  // Дни недели — по настоящему календарю.
  sh.getRange(2, col + 1, 1, n).setValues([m.days.map((d) => AN_WD[new Date(`${d}T00:00:00Z`).getUTCDay()])])
  return { col }
}
