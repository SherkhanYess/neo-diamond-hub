// Edge Function: нажатие «Открыть WhatsApp» на сайте taena → site_clicks (миграция 0043).
//
// Сайт (Netlify-функция track) шлёт POST с заголовком x-site-key — тот же секрет SITE_LEAD_KEY,
// что у намёков (site-lead). Тело: { id, at, city, code, type, path, visitorId, sessionId, geoCity }.
// Повтор с тем же id ничего не меняет. Склейку со сделками делает amocrm-sync (_shared/siteClick.js).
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

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405)
  const expected = Deno.env.get('SITE_LEAD_KEY') ?? ''
  if (!expected || !safeEqual(req.headers.get('x-site-key') ?? '', expected)) return json({ ok: false, error: 'unauthorized' }, 401)
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad json' }, 400)
  }
  const v = validateClick(body)
  if (!v.ok) return json(v, 400)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { error } = await db.from('site_clicks').upsert(v.row, { onConflict: 'id', ignoreDuplicates: true })
  if (error) return json({ ok: false, error: `db: ${error.message}` }, 500)
  return json({ ok: true })
})
