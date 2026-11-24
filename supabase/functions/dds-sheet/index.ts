// Edge Function: ДДС по фондам для листа «Движение денег» Google-таблицы владельца,
// а с ?kind=fp — факт расходов для листа «фп планфакт мес» (план там — проценты эталона листа);
// с ?kind=fp&grain=week — то же по полным неделям пн–вс (лист «фп план/факт неделя»), ЦЕЛЬ % — месяца четверга.
// Только чтение. Забирает скрипт таблицы (Apps Script, раз в час): GET ?key=…&from=YYYY-MM[&kind=fp].
// Ключ — секрет DDS_SHEET_KEY; отдаёт только ДДС (то же, что видно в листе).
// Разнесение — тем же движком, что вкладка «Финансы» (src/lib/finance, деплоится в _shared/finance).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { prepareRules } from '../_shared/finance/classify.js'
import { buildDds } from '../_shared/finance/dds.js'
import { versionFor, okladOf } from '../_shared/finance/level.js'
import { sheetMonth, fpMonth, fpWeeks } from '../_shared/finance/sheet.js'
import { buildEntries } from '../_shared/finance/layer.js'
import { okladsFromEtalon, etalonFor } from '../_shared/finance/sheetEtalon.js'
import { computeEtalon, monthSnapshot, sheetCells } from '../_shared/finance/etalon.js'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
function safeEqual(a: string, b: string) {
  if (!a || a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

async function all(db: any, table: string, cols: string, filter?: (q: any) => any) {
  const out: any[] = []
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(cols).range(from, from + 999)
    if (filter) q = filter(q)
    const { data, error } = await q
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

/** Начало месяца перед from: выплаты за месяц часто проходят в следующем, а начисление — нужно. */
function prevMonthStart(from: string) {
  let [y, m] = from.split('-').map(Number)
  m -= 1
  if (m < 1) {
    m = 12
    y -= 1
  }
  return `${y}-${String(m).padStart(2, '0')}-01`
}

function months(from: string, to: string) {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  return out
}

Deno.serve(async (req) => {
  const url = new URL(req.url)
  if (!safeEqual(url.searchParams.get('key') ?? '', Deno.env.get('DDS_SHEET_KEY') ?? '')) return json({ ok: false, error: 'unauthorized' }, 401)
  const from = /^\d{4}-\d{2}$/.test(url.searchParams.get('from') ?? '') ? url.searchParams.get('from')! : '2026-09'
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  // Эталон теперь ведётся в хабе (0038, владелец 23.11.2026) — старый скрипт таблицы ещё может прислать
  // свой эталон: принимаем и игнорируем, чтобы лист не перезаписал хаб.
  if (req.method === 'POST') return json({ ok: true, ignored: 'эталон ведётся в хабе' })
  try {
    const [funds, items, rules, people, accounts, categories, levels, integ, etRow] = await Promise.all([
      all(db, 'fin_funds', '*'),
      all(db, 'fin_items', '*'),
      all(db, 'fin_rules', '*'),
      all(db, 'fin_people', '*'),
      all(db, 'adesk_accounts', 'id, name, kind'),
      all(db, 'adesk_categories', 'id, name'),
      all(db, 'fin_levels', 'id, status, valid_from, created_at, inputs'),
      db.from('integrations').select('config, last_ok_at').eq('key', 'adesk').single(),
      db.from('fin_etalon').select('inputs, months').eq('id', 1).maybeSingle(),
    ])
    // Эталон хаба (мастер): оклады по людям — из него; нет его — из расчёта по средним (подсказка).
    const et = etRow.data ? computeEtalon(etRow.data.inputs, etRow.data.months) : null
    const sheetOkl = okladsFromEtalon(et)
    const okladFor = (m: string) => (sheetOkl.size ? sheetOkl : okladOf(versionFor(levels, m)))
    const special = integ.data?.config?.special
    const R = prepareRules({ funds, items, rules, people, accounts, categories, ...(special ? { special } : {}) })
    const txs = await all(
      db,
      'adesk_transactions',
      'id, date, related_date, type, amount, amount_kzt, account_id, category_id, project_id, is_transfer, description, contractor, is_planned, confirm_accrual, parts',
      // ДДС — только проведённые; ФП — и плановые с подтверждённым начислением (по дате начисления).
      (q) => q.gte('date', `${prevMonthStart(from)}`).order('date').order('id'),
    )
    const pids = [...new Set(txs.map((t) => t.project_id).filter(Boolean))]
    const projects = new Map<number, any>()
    for (let i = 0; i < pids.length; i += 300) {
      const { data } = await db.from('adesk_projects').select('id, type, name').in('id', pids.slice(i, i + 300))
      for (const p of data ?? []) projects.set(Number(p.id), p)
    }
    for (const t of txs) {
      const p = projects.get(Number(t.project_id))
      t.project_type = p?.type ?? null
      t.project_name = p?.name ?? null
    }
    const now = new Date(Date.now() + 5 * 3600000) // Алматы
    const list = months(from, now.toISOString().slice(0, 7))
    if (url.searchParams.get('kind') === 'fp') {
      const { data: fs } = await db.from('fin_settings').select('config').eq('id', 1).maybeSingle()
      const revenueCats = fs?.config?.revenue_categories ?? [1469454, 1469455]
      const entries = buildEntries(txs, R, { okladFor: (p: any, m: string) => okladFor(m)?.get(R.itemById.get(p.item_id)?.key) })
      const opt = { today: now.toISOString().slice(0, 10), revenueCats }
      const out = url.searchParams.get('grain') === 'week'
        ? fpWeeks(entries, from, opt)
        : list.map((month) => fpMonth(entries, month, opt))
      // Неделя относится к месяцу своего четверга — он может быть уже следующим месяцем.
      for (const m of new Set(out.map((x: any) => x.month))) if (!list.includes(m)) list.push(m)
      if (!et) return json({ ok: true, generated: new Date().toISOString(), adesk: integ.data?.last_ok_at ?? null, months: out })
      // ЦЕЛЬ % месяца фиксируется, когда месяц впервые попадает в выгрузку.
      const missing = list.filter((m) => !et.months[m])
      if (missing.length) {
        const snap = monthSnapshot(et)
        for (const m of missing) et.months[m] = snap
        await db.from('fin_etalon').update({ months: et.months }).eq('id', 1)
      }
      const LBL: Record<string, string> = Object.fromEntries(Object.entries(et.funds).map(([k, f]: [string, any]) => [k, f.label]))
      const goal = (m: string) => {
        const e = etalonFor(et, m)
        const variable = ['taxes', 'pct_sales', 'piece', 'purchases', 'transport'].reduce((a, k) => a + (e.funds[k]?.pct ?? 0), 0)
        return [
          { match: 'Прямые переменные', value: variable },
          { match: 'МАРЖА', value: 1 - variable },
          ...Object.entries(e.funds).filter(([, f]: [string, any]) => f.pct != null).map(([k, f]: [string, any]) => ({ match: LBL[k], value: f.pct })),
        ]
      }
      const etalon = { cells: sheetCells(etRow.data.inputs, et), months: Object.fromEntries(list.map((m) => [m, goal(m)])) }
      return json({ ok: true, generated: new Date().toISOString(), adesk: integ.data?.last_ok_at ?? null, months: out, etalon })
    }
    const live = txs.filter((t) => !t.is_planned)
    const out = list.map((month) =>
      sheetMonth(buildDds({ month, txs: live, R, opening: 0, okladByItem: okladFor(month) })),
    )
    return json({ ok: true, generated: new Date().toISOString(), adesk: integ.data?.last_ok_at ?? null, months: out })
  } catch (e) {
    return json({ ok: false, error: (e as Error).message.slice(0, 300) }, 500)
  }
})
