// Edge Function: нажатия «Открыть WhatsApp» на сайте taena ↔ хаб (миграции 0043–0044).
//
// Заголовок x-site-key — тот же секрет SITE_LEAD_KEY, что у намёков (site-lead).
//
// POST — нажатие (или массив до 500 — сайт досылает прошлые дни, когда открывают аналитику):
//   { id, at, city, code, type, path, visitorId, sessionId, geoCity }. Повтор с тем же id ничего не меняет.
//   Склейку со сделками делает amocrm-sync (_shared/siteClick.js).
// GET ?from=ISO&to=ISO — для аналитики админки сайта: какие нажатия хаб уже знает, какие привели к
//   сделке (по коду или по времени) и сколько сделок «Сайт-каталог» создано за период — настоящее
//   число написавших, а не нажатий.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { validateClick } from '../_shared/siteClick.js'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

const SITE_CONVERTER = 'Сайт-каталог'
const MAX_BATCH = 500

async function pages(q: (from: number, to: number) => any) {
  const out: any[] = []
  for (let from = 0; from < 100000; from += 1000) {
    const { data, error } = await q(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

async function summary(db: any, from: string, to: string) {
  const clicks = await pages((a: number, b: number) =>
    db.from('site_clicks').select('id, lead_id, match').gte('at', from).lt('at', to).order('at').range(a, b),
  )
  const { data: conv } = await db.from('converters').select('id').eq('name', SITE_CONVERTER)
  const ids = (conv ?? []).map((c: any) => c.id)
  const deals = ids.length
    ? await pages((a: number, b: number) =>
        db
          .from('deals')
          .select('crm_id, created_at, site_match, is_unique')
          .in('converter_id', ids)
          .eq('is_ignored', false)
          .eq('is_reload', false)
          .gte('created_at', from)
          .lt('created_at', to)
          .order('created_at')
          .range(a, b),
      )
    : []
  return {
    known: clicks.map((c: any) => c.id),
    links: clicks.filter((c: any) => c.lead_id).map((c: any) => ({ id: c.id, lead_id: c.lead_id, match: c.match })),
    deals: deals.map((d: any) => ({ crm_id: d.crm_id, created_at: d.created_at, by: d.site_match === 'time' ? 'time' : 'code', repeat: !d.is_unique })),
  }
}

Deno.serve(async (req) => {
  const expected = Deno.env.get('SITE_LEAD_KEY') ?? ''
  if (!expected || !safeEqual(req.headers.get('x-site-key') ?? '', expected)) return json({ ok: false, error: 'unauthorized' }, 401)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  if (req.method === 'GET') {
    const url = new URL(req.url)
    const from = Date.parse(url.searchParams.get('from') ?? '')
    const to = Date.parse(url.searchParams.get('to') ?? '')
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return json({ ok: false, error: 'range' }, 400)
    try {
      return json({ ok: true, ...(await summary(db, new Date(from).toISOString(), new Date(to).toISOString())) })
    } catch (e) {
      return json({ ok: false, error: `db: ${(e as Error).message}` }, 500)
    }
  }
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405)

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad json' }, 400)
  }
  const list = Array.isArray(body) ? body : [body]
  if (list.length > MAX_BATCH) return json({ ok: false, error: 'batch' }, 400)
  const rows = []
  for (const item of list) {
    const v = validateClick(item)
    if (!v.ok) return json(v, 400)
    rows.push(v.row)
  }
  if (!rows.length) return json({ ok: true, saved: 0 })
  const { error } = await db.from('site_clicks').upsert(rows, { onConflict: 'id', ignoreDuplicates: true })
  if (error) return json({ ok: false, error: `db: ${error.message}` }, 500)
  return json({ ok: true, saved: rows.length })
})
