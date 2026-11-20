// Edge Function: ДДС по фондам для листа «Движение денег» Google-таблицы владельца.
// Только чтение. Забирает скрипт таблицы (Apps Script, раз в час): GET ?key=…&from=YYYY-MM.
// Ключ — секрет DDS_SHEET_KEY; отдаёт только ДДС (то же, что видно в листе).
// Разнесение — тем же движком, что вкладка «Финансы» (src/lib/finance, деплоится в _shared/finance).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { prepareRules } from '../_shared/finance/classify.js'
import { buildDds } from '../_shared/finance/dds.js'
import { versionFor, okladOf } from '../_shared/finance/level.js'
import { sheetMonth } from '../_shared/finance/sheet.js'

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
  try {
    const [funds, items, rules, people, accounts, categories, levels, integ] = await Promise.all([
      all(db, 'fin_funds', '*'),
      all(db, 'fin_items', '*'),
      all(db, 'fin_rules', '*'),
      all(db, 'fin_people', '*'),
      all(db, 'adesk_accounts', 'id, name, kind'),
      all(db, 'adesk_categories', 'id, name'),
      all(db, 'fin_levels', 'id, status, valid_from, created_at, inputs'),
      db.from('integrations').select('config, last_ok_at').eq('key', 'adesk').single(),
    ])
    const special = integ.data?.config?.special
    const R = prepareRules({ funds, items, rules, people, accounts, categories, ...(special ? { special } : {}) })
    const txs = await all(
      db,
      'adesk_transactions',
      'id, date, related_date, type, amount, amount_kzt, account_id, category_id, project_id, is_transfer, description, contractor, is_planned, parts',
      (q) => q.gte('date', `${from}-01`).eq('is_planned', false).order('date').order('id'),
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
    const out = months(from, now.toISOString().slice(0, 7)).map((month) =>
      sheetMonth(buildDds({ month, txs, R, opening: 0, okladByItem: okladOf(versionFor(levels, month)) })),
    )
    return json({ ok: true, generated: new Date().toISOString(), adesk: integ.data?.last_ok_at ?? null, months: out })
  } catch (e) {
    return json({ ok: false, error: (e as Error).message.slice(0, 300) }, 500)
  }
})
