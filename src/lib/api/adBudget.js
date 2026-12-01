import { supabase } from '../supabaseClient'
import { logChange } from './audit'

// Планирование → «Рекламный бюджет»: строки направление × город на месяц (0047).

export async function listBudgetLines(brandId, month) {
  const { data, error } = await supabase
    .from('ad_budget_lines')
    .select('*')
    .eq('brand_id', brandId)
    .eq('month', month)
    .order('sort')
    .order('created_at')
  if (error) throw error
  return data ?? []
}

export async function saveBudgetLine(row, actorId) {
  const { id, ...rest } = row
  const patch = { ...rest, updated_by: actorId ?? null, updated_at: new Date().toISOString() }
  const q = id ? supabase.from('ad_budget_lines').update(patch).eq('id', id) : supabase.from('ad_budget_lines').insert(patch)
  const { data, error } = await q.select().single()
  if (error) throw error
  await logChange(actorId, 'ad_budget_lines', data.id, id ? 'update' : 'create', rest)
  return data
}

export async function insertBudgetLines(rows, actorId) {
  const { data, error } = await supabase
    .from('ad_budget_lines')
    .insert(rows.map((r) => ({ ...r, updated_by: actorId ?? null })))
    .select()
  if (error) throw error
  await logChange(actorId, 'ad_budget_lines', null, 'copy', { n: rows.length, month: rows[0]?.month })
  return data ?? []
}

export async function deleteBudgetLine(id, actorId) {
  const { error } = await supabase.from('ad_budget_lines').delete().eq('id', id)
  if (error) throw error
  await logChange(actorId, 'ad_budget_lines', id, 'delete', {})
}
