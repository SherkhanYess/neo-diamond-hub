// Edge Function: карточка клиента из Polygram (0072, владелец 22.12.2026 — «город, срок, повод, менеджера бери из Polygram»).
// Сценарии Polygram «Хаб: карточка …» на теги этапов шлют POST с X-Hub-Key = PG_CARD_KEY:
//   { contact_id, conversation_id, tag, actor: $me.name, city, qual_when, povod } ($contact.custom.*).
// Пишем pg_cards (только заполненные поля — пустое не стирает), кто поставил тег (pg_tag_actors),
// ответственного за диалог (API Polygram) и перечитываем сделки контакта — триггер deals_pg_card.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cardPayload } from '../_shared/analytics/polygramHub.js'

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let x = 0
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return x === 0
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const key = Deno.env.get('PG_CARD_KEY') ?? ''
  if (!key || !safeEqual(req.headers.get('x-hub-key') ?? '', key)) return json({ error: 'forbidden' }, 403)
  let body: any = {}
  try { body = await req.json() } catch { /* пусто */ }
  const p = cardPayload(body)
  if (!p) return json({ error: 'contact_id' }, 400)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const filled = Object.fromEntries(Object.entries(p.card).filter(([, v]) => v != null))
  if (Object.keys(filled).length) {
    const { error } = await db.from('pg_cards').upsert({ contact_id: p.contact_id, ...filled, updated_at: new Date().toISOString() }, { onConflict: 'contact_id' })
    if (error) return json({ error: error.message }, 500)
  }
  if (p.tag && p.actor) await db.from('pg_tag_actors').upsert({ contact_id: p.contact_id, tag: p.tag, actor: p.actor, at: new Date().toISOString() }, { onConflict: 'contact_id,tag' })
  // Ответственный за диалог — из API; диалог из запроса или последний диалог контакта.
  let conv = p.conversation_id
  if (!conv) {
    const { data } = await db.from('pg_conversations').select('conversation_id').eq('contact_id', p.contact_id).order('first_message_at', { ascending: false }).limit(1)
    conv = data?.[0]?.conversation_id ?? null
  }
  if (conv) {
    const r = await fetch(`https://api.polygram.chat/api/public/conversations/${conv}`, { headers: { 'X-Api-Key': Deno.env.get('POLYGRAM_API_KEY')! } })
    if (r.ok) {
      const c = await r.json()
      await db.from('pg_conversations').update({ assignee: c?.assignee?.name ?? null, assignee_at: new Date().toISOString() }).eq('conversation_id', conv)
    }
  }
  const { data: touched } = await db.rpc('touch_pg_contact', { p_contact: p.contact_id })
  return json({ ok: true, fields: Object.keys(filled), deals: touched ?? 0 })
})
