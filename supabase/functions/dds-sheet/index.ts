// Edge Function: ДДС по фондам для листа «Движение денег» Google-таблицы владельца,
// а с ?kind=fp — факт расходов для листа «фп планфакт мес» (план там — проценты эталона листа);
// с ?kind=analytics — лист «Аналитика дохода» (воронка по дням, src/lib/analytics/daily.js);
// с ?kind=fp&grain=week — то же по полным неделям с дня из настроек хаба (лист «фп план/факт неделя»), ЦЕЛЬ % — месяца среднего дня недели.
// Только чтение. Забирает скрипт таблицы (Apps Script, раз в час): GET ?key=…&from=YYYY-MM[&kind=fp].
// Ключ — секрет DDS_SHEET_KEY; отдаёт только ДДС (то же, что видно в листе).
// Разнесение — тем же движком, что вкладка «Финансы» (src/lib/finance, деплоится в _shared/finance).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { prepareRules } from '../_shared/finance/classify.js'
import { buildDds } from '../_shared/finance/dds.js'
import { versionFor, okladOf } from '../_shared/finance/level.js'
import { sheetMonth, fpMonth, fpWeeks } from '../_shared/finance/sheet.js'
import { buildEntries, revenueOf } from '../_shared/finance/layer.js'
import { okladsFromEtalon, etalonFor } from '../_shared/finance/sheetEtalon.js'
import { computeEtalon, monthSnapshot, sheetCells } from '../_shared/finance/etalon.js'
import { buildDaily, dialogOf, monthDays } from '../_shared/analytics/daily.js'
import { cohortDeals } from '../_shared/analytics/cohort.js'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } })

/** Пользователь хаба с правом смотреть отчёты (раздел «Коммерция → Аналитика дохода»). */
async function hubUser(req: Request) {
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return false
  const caller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: me } = await caller.auth.getUser()
  if (!me?.user) return false
  const { data: caps } = await caller.rpc('current_caps')
  return Array.isArray(caps) && caps.includes('view_reports')
}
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

const ND = '20000000-0000-0000-0000-000000000001'
const DEAL = 'id, crm_id, contact_id, is_repeat, is_ignored, is_unique, created_at, sale_at, revenue, prepay, demand_source_id, converter_id'
const shift = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3600000).toISOString()

function byLead(chats: any[]) {
  const msgs = new Map<string, any[]>()
  for (const c of chats) {
    const k = String(c.lead_id)
    if (!msgs.has(k)) msgs.set(k, [])
    msgs.get(k)!.push(c)
  }
  return msgs
}

/**
 * Переписка обращений из Polygram без сделки amo: crm_id = 'pg:<диалог>', в crm_chat_events её нет — лежит
 * в pg_messages (владелец 21.12.2026: без неё их диалоги считались нулём).
 */
async function pgChats(db: any, deals: any[]) {
  const ids = [...new Set(deals.map((d: any) => String(d.crm_id ?? '')).filter((id) => id.startsWith('pg:')).map((id) => id.slice(3)))]
  const out: any[] = []
  for (let i = 0; i < ids.length; i += 100)
    out.push(...(await all(db, 'pg_messages', 'conversation_id, at, dir', (q) => q.in('conversation_id', ids.slice(i, i + 100)).order('at').order('message_id'))))
  return out.map((m: any) => ({ lead_id: `pg:${m.conversation_id}`, at: m.at, dir: m.dir }))
}

/** Диалоги сделок. Пара Wazzup: переписка часто лежит во второй сделке пары (двойник, is_ignored) — отдаём её считаемой. */
function dialogsOf(deals: any[], msgs: Map<string, any[]>) {
  const keptOf = new Map<string, string>()
  const live = deals.filter((d: any) => !d.is_ignored && d.contact_id)
  for (const t of deals) {
    if (!t.is_ignored || !t.contact_id) continue
    const k = live.find((d: any) => d.contact_id === t.contact_id && Math.abs(Date.parse(d.created_at) - Date.parse(t.created_at)) <= 60000)
    if (k) keptOf.set(String(t.crm_id), String(k.crm_id))
  }
  const merged = new Map<string, any[]>()
  for (const [id, ms] of msgs) {
    const k = keptOf.get(id) ?? id
    if (!merged.has(k)) merged.set(k, [])
    merged.get(k)!.push(...ms)
  }
  return [...merged].map(([lead_id, ms]) => ({ lead_id, ...dialogOf(ms) }))
}

/**
 * «По неделе заявки» (владелец 01.12.2026): сделки, созданные в месяце, с задержками шагов в днях
 * (cohort.js) — окно атрибуции применяет хаб. Этапы и переписка — этих сделок за всё время.
 */
async function cohort(db: any, from: string, to?: string) {
  const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)
  const { groups, stages } = await refs(db)
  const steps = [stages.qual, stages.set, stages.held].filter(Boolean)
  const out = []
  const last = to && to < today.slice(0, 7) ? to : today.slice(0, 7)
  for (const month of months(from, last)) {
    const [y, m] = month.split('-').map(Number)
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
    const deals = await all(db, 'deals', DEAL, (q) => q.gte('created_at', shift(`${month}-01T00:00:00Z`, -5)).lt('created_at', shift(`${next}-01T00:00:00Z`, -5)))
    const ids = deals.filter((d: any) => !d.is_ignored).map((d: any) => d.id)
    // У обращений из Polygram ('pg:<диалог>') переписка отдельно — pgChats.
    const crm = deals.map((d: any) => d.crm_id).filter((id: any) => /^\d+$/.test(String(id ?? '')))
    const events: any[] = []
    const chats: any[] = []
    for (let i = 0; i < ids.length; i += 200)
      events.push(...(await all(db, 'deal_stage_events', 'deal_id, stage_id, entered_at', (q) => q.in('deal_id', ids.slice(i, i + 200)).in('stage_id', steps))))
    for (let i = 0; i < crm.length; i += 200)
      chats.push(...(await all(db, 'crm_chat_events', 'lead_id, at, dir', (q) => q.in('lead_id', crm.slice(i, i + 200)).order('at'))))
    chats.push(...(await pgChats(db, deals)))
    const dialogs = dialogsOf(deals, byLead(chats))
    out.push({ month, days: monthDays(month).filter((d) => d <= today), deals: cohortDeals({ deals, events, stages, dialogs, groups }) })
  }
  return { ok: true, generated: new Date().toISOString(), months: out }
}

async function refs(db: any) {
  const [sources, converters, stagesAll] = await Promise.all([
    all(db, 'demand_sources', 'id, name, brand_id', (q) => q.eq('brand_id', ND)),
    all(db, 'converters', 'id, name, demand_source_id, brand_id', (q) => q.eq('brand_id', ND)),
    all(db, 'funnel_stages', 'id, name, is_qualification, sort_order'),
  ])
  const src = (n: string) => sources.find((s: any) => s.name === n)?.id ?? null
  const ig = src('Instagram')
  const convIds = (names: string[]) => converters.filter((c: any) => c.demand_source_id === ig && names.includes(c.name)).map((c: any) => c.id)
  const groups = {
    instagram: ig,
    gis: src('2ГИС'),
    none: src('Без источника'),
    site: convIds(['Сайт-каталог', 'Гайд-каталог']),
    wa: convIds(['Реклама → WhatsApp']),
    profile: convIds(['Профиль (bio, сторис)']),
  }
  const stages = {
    qual: stagesAll.find((s: any) => s.is_qualification)?.id,
    set: stagesAll.find((s: any) => /назнач/i.test(s.name))?.id,
    held: stagesAll.find((s: any) => /состоял/i.test(s.name))?.id,
  }
  return { groups, stages }
}

/** «Аналитика дохода»: месяцы с from по текущий, по дням (Алматы). */
async function analytics(db: any, from: string, fin: any, to?: string) {
  const now = new Date(Date.now() + 5 * 3600000)
  const today = now.toISOString().slice(0, 10)
  // Деньги от клиентов по дням (владелец 10.12) = выручка ФП за день одной суммой (revenueOf: по дате оплаты,
  // минус эквайринг) → ИТОГО «сумма факт». Оплаты и доплаты не делим.
  const { data: fs } = await db.from('fin_settings').select('config').eq('id', 1).maybeSingle()
  const revenueCats = fs?.config?.revenue_categories ?? [1469454, 1469455]
  const entries = buildEntries(fin.txs, fin.R, { okladFor: (p: any, m: string) => fin.okladFor(m)?.get(fin.R.itemById.get(p.item_id)?.key) })
  const { groups, stages } = await refs(db)
  const out = []
  const last = to && to < today.slice(0, 7) ? to : today.slice(0, 7)
  for (const month of months(from, last)) {
    const [y, m] = month.split('-').map(Number)
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
    const start = shift(`${month}-01T00:00:00Z`, -5)
    const end = shift(`${next}-01T00:00:00Z`, -5)
    // Сообщения чатов — с запасом 14 дней до месяца: диалог начинается раньше, чем клиент ответил.
    const [events, chats, adRows, manual] = await Promise.all([
      all(db, 'deal_stage_events', 'deal_id, stage_id, entered_at', (q) => q.gte('entered_at', start).lt('entered_at', end)),
      // и 45 дней после — переписка по заявкам конца месяца (диалог = 3+ ответа клиента).
      all(db, 'crm_chat_events', 'lead_id, at, dir', (q) => q.gte('at', shift(start, -14 * 24)).lt('at', shift(end, 45 * 24)).order('at')),
      all(db, 'ad_daily_stats', 'day, spend, ad:ad_entities(demand_source_id, converter_id)', (q) => q.gte('day', `${month}-01`).lt('day', `${next}-01`)),
      all(db, 'spend_entries', 'spent_on, amount, demand_source_id, converter_id', (q) => q.eq('is_archived', false).gte('spent_on', `${month}-01`).lt('spent_on', `${next}-01`)),
    ])
    const msgs = byLead(chats)
    const byWindow = await all(db, 'deals', DEAL, (q) =>
      q.or(`and(created_at.gte.${start},created_at.lt.${end}),and(sale_at.gte.${start},sale_at.lt.${end})`),
    )
    const have = new Set(byWindow.map((d: any) => d.id))
    const haveCrm = new Set(byWindow.map((d: any) => String(d.crm_id)))
    const extraIds = [...new Set(events.map((e: any) => e.deal_id))].filter((id) => !have.has(id))
    const extraCrm = [...msgs.keys()].filter((id) => !haveCrm.has(id))
    const deals = [...byWindow]
    for (let i = 0; i < extraIds.length; i += 200) deals.push(...(await all(db, 'deals', DEAL, (q) => q.in('id', extraIds.slice(i, i + 200)))))
    for (let i = 0; i < extraCrm.length; i += 200) deals.push(...(await all(db, 'deals', DEAL, (q) => q.in('crm_id', extraCrm.slice(i, i + 200)))))
    for (const [id, ms] of byLead(await pgChats(db, deals))) msgs.set(id, ms)
    const dialogs = dialogsOf(deals, msgs)
    const spend = [
      ...adRows.map((r: any) => ({ day: r.day, amount: r.spend, demand_source_id: r.ad?.demand_source_id, converter_id: r.ad?.converter_id })),
      ...manual.map((r: any) => ({ day: r.spent_on, amount: r.amount, demand_source_id: r.demand_source_id, converter_id: r.converter_id })),
    ]
    const paid = new Map<string, number>()
    for (let d = 1; d <= 31; d++) {
      const date = `${month}-${String(d).padStart(2, '0')}`
      if (date.slice(0, 7) !== month || date > today || new Date(`${date}T00:00:00Z`).getUTCMonth() + 1 !== m) continue
      paid.set(date, Math.round(revenueOf(entries, date, date, revenueCats).sum * 100) / 100)
    }
    out.push(buildDaily({ month, today, deals, events, stages, spend, dialogs, groups, paid }))
  }
  return { ok: true, generated: new Date().toISOString(), months: out }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = new URL(req.url)
  const isMonth = (v: string | null) => /^\d{4}-\d{2}$/.test(v ?? '')
  const sheet = safeEqual(url.searchParams.get('key') ?? '', Deno.env.get('DDS_SHEET_KEY') ?? '')
  // Хаб (вошедший пользователь с правом отчётов) получает только «Аналитику дохода» — то же, что лист.
  const hubKind = ['analytics', 'cohort'].includes(url.searchParams.get('kind') ?? '')
  if (!sheet && !(hubKind && req.method === 'GET' && (await hubUser(req))))
    return json({ ok: false, error: 'unauthorized' }, 401)
  const from = isMonth(url.searchParams.get('from')) ? url.searchParams.get('from')! : '2026-09'
  const to = isMonth(url.searchParams.get('to')) ? url.searchParams.get('to')! : undefined
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  // Эталон теперь ведётся в хабе (0038, владелец 23.11.2026) — старый скрипт таблицы ещё может прислать
  // свой эталон: принимаем и игнорируем, чтобы лист не перезаписал хаб.
  if (req.method === 'POST') return json({ ok: true, ignored: 'эталон ведётся в хабе' })
  try {
    if (url.searchParams.get('kind') === 'analytics') return json(await analytics(db, from, await finance(db, from), to))
    if (url.searchParams.get('kind') === 'cohort') return json(await cohort(db, from, to))
    const { R, txs, levels, integ, etRow, et, okladFor } = await finance(db, from)
    const now = new Date(Date.now() + 5 * 3600000) // Алматы
    const list = months(from, now.toISOString().slice(0, 7))
    if (url.searchParams.get('kind') === 'fp') {
      const { data: fs } = await db.from('fin_settings').select('config').eq('id', 1).maybeSingle()
      const revenueCats = fs?.config?.revenue_categories ?? [1469454, 1469455]
      const entries = buildEntries(txs, R, { okladFor: (p: any, m: string) => okladFor(m)?.get(R.itemById.get(p.item_id)?.key) })
      // Начало недели — из настроек хаба (владелец 01.12: планёрка в пятницу).
      const { data: ds } = await db.from('display_settings').select('week_start').eq('id', 1).maybeSingle()
      const opt = { today: now.toISOString().slice(0, 10), revenueCats, weekStart: ds?.week_start ?? 1 }
      const out = url.searchParams.get('grain') === 'week'
        ? fpWeeks(entries, from, opt)
        : list.map((month) => fpMonth(entries, month, opt))
      // Неделя относится к месяцу своего среднего дня — он может быть уже следующим месяцем.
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

/** Данные Adesk и правила финансов — общие для ДДС, ФП и факта оплат в «Аналитике дохода». */
async function finance(db: any, from: string) {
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
    return { R, txs, levels, integ, etRow, et, okladFor }
}
