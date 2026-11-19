import { supabase } from '../supabaseClient'
import { logChange } from './audit'

// Edge function call: the server message comes back in error.context.
async function invoke(name, body, fallback) {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    let msg = fallback
    try {
      const b = await error.context?.json?.()
      if (b?.error) msg = b.error
    } catch {
      /* ignore */
    }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  return data
}

// Create a user via the create-user edge function (server-side admin).
export function createUser({ email, full_name, password, role_id, branch_ids }) {
  return invoke('create-user', { email, full_name, password, role_id, branch_ids }, 'Не удалось создать пользователя')
}

/** Сменить email и/или пароль (manage-user). */
export function updateUserLogin(id, { email, password }) {
  return invoke('manage-user', { action: 'update', id, email, password }, 'Не удалось сохранить email или пароль')
}

/** Удалить пользователя: { mode: 'full' } — стёрт, 'history' — вход закрыт, история осталась. */
export function deleteUser(id) {
  return invoke('manage-user', { action: 'delete', id }, 'Не удалось удалить пользователя')
}

/** id → { email, last_sign_in_at } (только для права «Настройки»). */
export async function listUserEmails() {
  const { data, error } = await supabase.rpc('admin_user_emails')
  if (error) return new Map()
  return new Map((data ?? []).map((r) => [r.id, r]))
}

export async function listProfiles() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, is_active, role:roles(id, name, is_system)')
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data ?? []
}

export async function updateProfile(id, patch, actorId) {
  const { data, error } = await supabase.from('profiles').update(patch).eq('id', id).select().single()
  if (error) throw error
  await logChange(actorId, 'profiles', id, 'update', patch)
  return data
}

export async function setActive(id, isActive, actorId) {
  return updateProfile(id, { is_active: isActive }, actorId)
}

export async function listProfileBranches(profileId) {
  const { data, error } = await supabase.from('profile_branches').select('branch_id').eq('profile_id', profileId)
  if (error) throw error
  return (data ?? []).map((r) => r.branch_id)
}

export async function setProfileBranches(profileId, branchIds, actorId) {
  await supabase.from('profile_branches').delete().eq('profile_id', profileId)
  if (branchIds.length) {
    const rows = branchIds.map((branch_id) => ({ profile_id: profileId, branch_id }))
    const { error } = await supabase.from('profile_branches').insert(rows)
    if (error) throw error
  }
  await logChange(actorId, 'profile_branches', profileId, 'update', { branchIds })
}
