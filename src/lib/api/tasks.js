import { supabase } from '../supabaseClient'
import { logChange } from './audit'

// «Задачи»: доска как в Trello. Все вошедшие видят и правят задачи друг друга (RLS 0046).

export async function listTasks() {
  const { data, error } = await supabase.from('tasks').select('*').order('position')
  if (error) throw error
  return data ?? []
}

export async function listTags() {
  const { data, error } = await supabase.from('task_tags').select('*').order('sort').order('name')
  if (error) throw error
  return data ?? []
}

/** Сотрудники для поля «Ответственный»: активные, не удалённые. */
export async function listPeople() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name')
    .is('deleted_at', null)
    .eq('is_active', true)
    .order('full_name')
  if (error) throw error
  return data ?? []
}

const doneStamp = (patch) =>
  'status' in patch ? { ...patch, done_at: patch.status === 'done' ? new Date().toISOString() : null } : patch

export async function createTask(payload, actorId) {
  const { data, error } = await supabase
    .from('tasks')
    .insert(doneStamp({ ...payload, created_by: actorId ?? null }))
    .select()
    .single()
  if (error) throw error
  await logChange(actorId, 'tasks', data.id, 'create', { title: payload.title })
  return data
}

export async function updateTask(id, patch, actorId) {
  const { data, error } = await supabase
    .from('tasks')
    .update(doneStamp({ ...patch, updated_at: new Date().toISOString() }))
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  await logChange(actorId, 'tasks', id, 'update', patch)
  return data
}

export async function deleteTask(id, actorId) {
  const { error } = await supabase.from('tasks').delete().eq('id', id)
  if (error) throw error
  await logChange(actorId, 'tasks', id, 'delete', {})
}

export async function saveTag(tag) {
  const row = { name: tag.name.trim(), color: tag.color, sort: tag.sort ?? 0 }
  const q = tag.id ? supabase.from('task_tags').update(row).eq('id', tag.id) : supabase.from('task_tags').insert(row)
  const { data, error } = await q.select().single()
  if (error) throw error
  return data
}

export async function deleteTag(id) {
  const { error } = await supabase.from('task_tags').delete().eq('id', id)
  if (error) throw error
}
