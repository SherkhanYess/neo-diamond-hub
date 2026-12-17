// Звонок из Polygram — тому, кто нажал кнопку (владелец 17.12.2026).
// Workflow «Звонки» в Polygram: позвонить через Dialogs → передать людям линии → этот шаг.
// Polygram присылает номер звонка Dialogs и имя/почту нажавшего ($me.name, $me.email);
// хаб находит сотрудника Dialogs с тем же именем и просит Dialogs звонить ему первым (route).
// Сотрудник Dialogs ищется по имени без пробелов и регистра; почта — по части до @.
// Не нашли — звонок идёт всем людям линии, как раньше.
const GW = 'https://dialogs.tehprof.kz/api/v1/gw'

export const norm = (s: unknown) =>
  String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '')

export function pickOperator(ops: { id: number; name: string }[], name: string, email: string) {
  // Неподставленная переменная Polygram ($me.name) — не имя.
  const keys = [name, String(email ?? '').split('@')[0]].filter((v) => v && !v.startsWith('$')).map(norm).filter(Boolean)
  for (const k of keys) {
    const hit = ops.filter((o) => norm(o.name) === k)
    if (hit.length === 1) return hit[0]
  }
  return null
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })

async function gw(path: string, init: RequestInit = {}) {
  const r = await fetch(GW + path, {
    ...init,
    headers: { Authorization: 'Bearer ' + Deno.env.get('DIALOGS_GW_KEY'), 'Content-Type': 'application/json' },
  })
  const t = await r.text()
  let b: any = t
  try { b = JSON.parse(t) } catch { /* текст */ }
  return { ok: r.ok, status: r.status, body: b }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  if (req.headers.get('x-route-key') !== Deno.env.get('DIALOGS_ROUTE_KEY')) return json({ error: 'forbidden' }, 403)
  let b: any = {}
  try { b = await req.json() } catch { b = {} }
  const callId = String(b.call_id ?? '').trim()
  const name = String(b.user_name ?? '')
  const email = String(b.user_email ?? '')
  if (!/^\d+$/.test(callId)) return json({ routed: false, reason: 'no_call_id' })
  if (name.startsWith('$') && email.startsWith('$')) return json({ routed: false, reason: 'no_user' })

  const call = await gw(`/calls/${callId}/`)
  const channel = call.body?.channel_id ?? 293
  const ops = await gw(`/operators/?channel_id=${channel}`)
  const op = pickOperator(ops.body?.operators ?? [], name, email)
  if (!op) {
    console.log('dialogs-route: no operator', { callId, name, email })
    return json({ routed: false, reason: 'no_operator', user: name })
  }
  const r = await gw(`/calls/${callId}/route/`, { method: 'POST', body: JSON.stringify({ operator_id: op.id }) })
  console.log('dialogs-route', { callId, operator: op.id, status: r.status })
  return json({ routed: r.ok, operator: op.name, status: r.status, detail: r.ok ? undefined : r.body })
})
