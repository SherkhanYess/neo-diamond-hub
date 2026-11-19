// Edge Function: изменить email / пароль пользователя или удалить его.
// Только для права `settings`; владельца меняет и удаляет только владелец; себя удалить нельзя.
//
// Удаление: нет истории — пользователь стирается полностью. Есть история (сделки, планы,
// подотделы, решения, журнал изменений) — запись остаётся ради отчётов: вход закрыт,
// email освобождён (заменён служебным), из списка пользователей скрыт.
// Прежние email сохраняются в profiles.email_aliases — по ним amoCRM узнаёт менеджера.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// Где пользователь оставил след: если хоть что-то есть — удаляем мягко.
const REFS: [string, string][] = [
  ['deals', 'manager_id'],
  ['deals', 'lead_manager_id'],
  ['deals', 'consultant_id'],
  ['deals', 'account_manager_id'],
  ['plans', 'created_by'],
  ['plans', 'approved_by'],
  ['plan_source_lines', 'owner_id'],
  ['plan_sales_targets', 'profile_id'],
  ['sales_units', 'head_profile_id'],
  ['sales_unit_members', 'profile_id'],
  ['decisions', 'owner_id'],
  ['decisions', 'created_by'],
  ['spend_entries', 'created_by'],
  ['demand_sources', 'default_owner_id'],
  ['audit_log', 'actor_id'],
]

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase()

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)

  const url = Deno.env.get('SUPABASE_URL')!
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader) return json({ error: 'Не авторизовано' }, 401)

  const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } } })
  const { data: me } = await caller.auth.getUser()
  if (!me?.user) return json({ error: 'Не авторизовано' }, 401)
  const { data: caps } = await caller.rpc('current_caps')
  if (!Array.isArray(caps) || !caps.includes('settings')) return json({ error: 'Недостаточно прав' }, 403)

  let p: { action?: string; id?: string; email?: string; password?: string }
  try {
    p = await req.json()
  } catch {
    return json({ error: 'Некорректный запрос' }, 400)
  }
  if (!p.id) return json({ error: 'Не указан пользователь' }, 400)

  const admin = createClient(url, service)
  const roleOf = async (id: string) => {
    const { data } = await admin.from('profiles').select('role:roles(is_system)').eq('id', id).maybeSingle()
    return (data?.role as any)?.is_system === true
  }
  const targetIsOwner = await roleOf(p.id)
  if (targetIsOwner && !(await roleOf(me.user.id))) return json({ error: 'Владельца может менять только владелец' }, 403)

  const { data: got, error: getErr } = await admin.auth.admin.getUserById(p.id)
  if (getErr || !got?.user) return json({ error: 'Пользователь не найден' }, 404)
  const oldEmail = got.user.email ?? ''
  const { data: prof } = await admin.from('profiles').select('email_aliases').eq('id', p.id).maybeSingle()
  const aliases: string[] = prof?.email_aliases ?? []
  const keepAlias = async () => {
    if (oldEmail && !aliases.map(norm).includes(norm(oldEmail))) {
      await admin.from('profiles').update({ email_aliases: [...aliases, oldEmail] }).eq('id', p.id)
    }
  }

  if (p.action === 'update') {
    const patch: Record<string, unknown> = {}
    const email = p.email?.trim()
    if (email && norm(email) !== norm(oldEmail)) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Некорректный email' }, 400)
      patch.email = email
      patch.email_confirm = true
    }
    if (p.password) {
      if (p.password.length < 8) return json({ error: 'Пароль не короче 8 символов' }, 400)
      patch.password = p.password
    }
    if (!Object.keys(patch).length) return json({ ok: true })
    const { error } = await admin.auth.admin.updateUserById(p.id, patch)
    if (error) {
      const msg = /already|registered|exists/i.test(error.message) ? 'Этот email уже занят другим пользователем' : error.message
      return json({ error: msg }, 400)
    }
    if (patch.email) await keepAlias()
    await admin.from('audit_log').insert({
      actor_id: me.user.id,
      entity: 'profiles',
      entity_id: p.id,
      action: 'update',
      diff: { ...(patch.email ? { email: [oldEmail, patch.email] } : {}), ...(patch.password ? { password: 'изменён' } : {}) },
    })
    return json({ ok: true })
  }

  if (p.action === 'delete') {
    if (p.id === me.user.id) return json({ error: 'Себя удалить нельзя' }, 400)
    let used = false
    for (const [table, col] of REFS) {
      const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).eq(col, p.id)
      if (error || (count ?? 0) > 0) {
        used = true // не смогли проверить — на всякий случай не стираем
        break
      }
    }
    if (!used) {
      const { error } = await admin.auth.admin.deleteUser(p.id) // профиль и филиалы — каскадом
      if (!error) {
        await admin.from('audit_log').insert({ actor_id: me.user.id, entity: 'profiles', entity_id: null, action: 'delete', diff: { email: oldEmail, full: true } })
        return json({ ok: true, mode: 'full' })
      }
    }
    // Есть история: закрываем вход и освобождаем email, запись остаётся для отчётов.
    await keepAlias()
    const pass = crypto.randomUUID() + crypto.randomUUID()
    const { error: banErr } = await admin.auth.admin.updateUserById(p.id, {
      email: `deleted-${p.id}@users.invalid`,
      email_confirm: true,
      password: pass,
      ban_duration: '876000h',
    })
    if (banErr) return json({ error: 'Не удалось удалить: ' + banErr.message }, 400)
    await admin.from('profiles').update({ is_active: false, deleted_at: new Date().toISOString() }).eq('id', p.id)
    await admin.from('profile_branches').delete().eq('profile_id', p.id)
    await admin.from('audit_log').insert({ actor_id: me.user.id, entity: 'profiles', entity_id: p.id, action: 'delete', diff: { email: oldEmail, full: false } })
    return json({ ok: true, mode: 'history' })
  }

  return json({ error: 'Неизвестное действие' }, 400)
})
