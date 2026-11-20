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
