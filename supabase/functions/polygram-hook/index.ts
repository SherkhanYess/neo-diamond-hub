// Edge Function: вебхук Polygram (0061) — владелец 12.12.2026, вместо Kelesu.
//
// Polygram шлёт POST с JSON и заголовками X-Polygram-Event, X-Polygram-Event-Id, X-Polygram-Timestamp,
// X-Polygram-Signature = hex(HMAC-SHA256(секрет, сырое тело)). Секрет — POLYGRAM_WEBHOOK_SECRET.
// Пишем только время, направление, сотрудника/бота и рекламу; текст сообщений не храним
// (первый текст диалога — до записи «Кода обращения», см. analytics/polygram.js).
// Отвечаем 2xx быстро; дубли гасит первичный ключ; порядок не важен. Сделку ищет amocrm-sync (syncPolygram).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { hookRows } from '../_shared/analytics/polygram.js'

const enc = new TextEncoder()
async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method', { status: 405 })
  const body = await req.text()
  const secret = Deno.env.get('POLYGRAM_WEBHOOK_SECRET') ?? ''
  const sig = (req.headers.get('x-polygram-signature') ?? '').replace(/^sha256=/, '').toLowerCase()
  // Документация не уточняет, входит ли префикс «whsec_» в ключ HMAC, — принимаем оба варианта.
  const keys = [secret, secret.replace(/^whsec_/, '')].filter((k, i, a) => k && a.indexOf(k) === i)
  let ok = false
  for (const k of keys) if (sig && safeEqual(sig, await hmacHex(k, body))) ok = true
  if (!ok) return new Response('unauthorized', { status: 401 })
  let payload: any = null
  try {
    payload = JSON.parse(body)
  } catch {
    return new Response('ok')
  }
  const type = req.headers.get('x-polygram-event') ?? payload?.type ?? ''
  const rows = hookRows(type, payload?.data ?? payload)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  if (!rows) {
    // Теги (этапы Polygram), звонки и прочее — сырым событием в pg_events (0063), без имени и телефона.
    const p = payload?.data ?? payload
    const id = req.headers.get('x-polygram-event-id') ?? p?.id
    if (!id || !type) return new Response('ok')
    const { contact: _c, ...rest } = p ?? {}
    const { error } = await db.from('pg_events').upsert(
      { id, type, occurred_at: p?.occurred_at ?? null, conversation_id: p?.conversation_id ?? null, contact_id: p?.contact_id ?? p?.contact?.id ?? null, payload: rest },
      { onConflict: 'id', ignoreDuplicates: true },
    )
    if (error) return new Response(`db: ${error.message}`, { status: 500 })
    return new Response('ok')
  }
  if (rows.conversation) {
    const c = rows.conversation
    // Диалог мог прийти раньше сообщением (строка без рекламы) — дописываем рекламу и первый текст.
    const { error } = await db.from('pg_conversations').upsert(
      {
        conversation_id: c.conversation_id,
        channel_id: c.channel_id,
        channel_type: c.channel_type,
        contact_id: c.contact_id,
        phone: c.phone,
        first_message_at: c.first_message_at,
        first_inbound_at: c.first_inbound_at,
        started_by: c.started_by,
        ad_id: c.ad_id,
        click_id: c.click_id,
        utm: c.utm,
        first_text: c.first_text,
        started: true,
      },
      { onConflict: 'conversation_id' },
    )
    if (error) return new Response(`db: ${error.message}`, { status: 500 }) // Polygram повторит
  }
  if (rows.message) {
    const m = rows.message
    const { error } = await db.from('pg_messages').upsert(m, { onConflict: 'message_id', ignoreDuplicates: true })
    if (error) return new Response(`db: ${error.message}`, { status: 500 })
    await db
      .from('pg_conversations')
      .upsert(
        { conversation_id: m.conversation_id, channel_id: m.channel_id, channel_type: m.channel_type, contact_id: m.contact_id, phone: m.phone },
        { onConflict: 'conversation_id', ignoreDuplicates: true },
      )
  }
  return new Response('ok')
})
