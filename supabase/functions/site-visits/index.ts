// Edge Function: посещения сайта taena по дням и источникам — для «Маркетинг → Конвертеры» (столбец
// «Посещения» у «Сайт-каталога» и «Гайд-каталога»). Вошедший пользователь с правом отчётов →
// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD → запрос к сайту (/api/hub-visits, ключ SITE_LEAD_KEY = HUB_SITE_KEY
// сайта) → { ok, days: { day: { instagram|tiktok|2gis|none: { sessions, guide } } } }.
// Ключ сайта в браузер не попадает.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SITE = 'https://taena.neodiamond.kz/api/hub-visits'
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const isDay = (s: string | null) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const auth = req.headers.get('Authorization') ?? ''
  const caller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: me } = await caller.auth.getUser()
  if (!me?.user) return json({ ok: false, error: 'unauthorized' }, 401)
  const { data: caps } = await caller.rpc('current_caps')
  if (!Array.isArray(caps) || !caps.includes('view_reports')) return json({ ok: false, error: 'forbidden' }, 403)

  const url = new URL(req.url)
  const from = url.searchParams.get('from')
  const to = url.searchParams.get('to')
  if (!isDay(from) || !isDay(to) || from! > to!) return json({ ok: false, error: 'range' }, 400)
  try {
    const res = await fetch(`${SITE}?from=${from}&to=${to}`, {
      headers: { 'x-site-key': Deno.env.get('SITE_LEAD_KEY') ?? '' },
      signal: AbortSignal.timeout(55000),
    })
    if (!res.ok) return json({ ok: false, error: `сайт ответил ${res.status}` }, 502)
    return json(await res.json())
  } catch (e) {
    return json({ ok: false, error: (e as Error).message.slice(0, 200) }, 502)
  }
})
