// Edge Function: вебхук WhatsApp Cloud API для номера Астаны (coexistence, 0055) — владелец 09.12.2026.
//
// Meta шлёт копию входящих (поле messages подписки WABA). Номер остаётся в приложении у менеджеров и в Wazzup:
// мы ничего не отправляем и не отмечаем прочитанным. Пишем в wa_inbound время, номер клиента и данные рекламы
// (referral: source_id = ad_id, ctwa_clid) — без текста сообщения. Сделку в amoCRM ищет amocrm-sync (matchWaInbound).
//
// GET  — проверка подписки: hub.verify_token = WA_VERIFY_TOKEN → hub.challenge.
// POST — подпись X-Hub-Signature-256 (HMAC-SHA256 тела секретом приложения WA_APP_SECRET); без верной подписи — 401.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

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
const CODE = /\[(ad|ig|ib|is|ia|dd|site|gis)[·.:]/i

export function rowsOf(payload: any) {
  const out: any[] = []
  for (const entry of payload?.entry ?? []) {
    for (const ch of entry?.changes ?? []) {
      if (ch?.field !== 'messages') continue
      const v = ch.value ?? {}
      const pid = v.metadata?.phone_number_id ?? null
      for (const m of v.messages ?? []) {
        const ref = m.referral ?? null
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? ''
        out.push({
          wamid: m.id,
          at: new Date(Number(m.timestamp) * 1000).toISOString(),
          phone_number_id: pid,
          wa_from: m.from ?? null,
          type: m.type ?? null,
          has_code: CODE.test(String(text)),
          ad_id: ref?.source_type === 'ad' ? String(ref.source_id ?? '') || null : null,
          source_type: ref?.source_type ?? null,
          ctwa_clid: ref?.ctwa_clid ?? null,
          headline: ref?.headline ? String(ref.headline).slice(0, 200) : null,
          error_code: m.errors?.[0]?.code ?? null,
        })
      }
    }
  }
  return out
}

Deno.serve(async (req) => {
  const url = new URL(req.url)
  if (req.method === 'GET') {
    const token = Deno.env.get('WA_VERIFY_TOKEN') ?? ''
    if (token && url.searchParams.get('hub.mode') === 'subscribe' && safeEqual(url.searchParams.get('hub.verify_token') ?? '', token)) {
      return new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 })
    }
    return new Response('forbidden', { status: 403 })
  }
  if (req.method !== 'POST') return new Response('method', { status: 405 })
  const body = await req.text()
  const secret = Deno.env.get('WA_APP_SECRET') ?? ''
  const sig = (req.headers.get('x-hub-signature-256') ?? '').replace(/^sha256=/, '')
  if (!secret || !sig || !safeEqual(sig, await hmacHex(secret, body))) return new Response('unauthorized', { status: 401 })
  let payload: any = null
  try {
    payload = JSON.parse(body)
  } catch {
    return new Response('ok')
  }
  const rows = rowsOf(payload)
  if (rows.length) {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { error } = await db.from('wa_inbound').upsert(rows, { onConflict: 'wamid', ignoreDuplicates: true })
    if (error) return new Response(`db: ${error.message}`, { status: 500 }) // Meta повторит доставку
  }
  return new Response('ok')
})
