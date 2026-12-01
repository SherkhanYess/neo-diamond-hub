import { supabase } from '../supabaseClient'
import { logChange } from './audit'

// Маркетинг → «Эталоны»: реестр эталонов креативов (0048). Смена — функцией promote_etalon:
// прежний действующий эталон связки помечается «заменён», новый становится действующим.

export async function listEtalons(brandId) {
  const { data, error } = await supabase
    .from('creative_etalons')
    .select('*, author:profiles!creative_etalons_created_by_fkey(full_name)')
    .eq('brand_id', brandId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

export async function promoteEtalon(payload, actorId) {
  const { data, error } = await supabase.rpc('promote_etalon', { p: payload })
  if (error) throw error
  await logChange(actorId, 'creative_etalons', data?.id ?? null, 'promote', { title: payload.title, reason: payload.reason })
  return data
}

export async function updateEtalon(id, patch, actorId) {
  const { data, error } = await supabase.from('creative_etalons').update(patch).eq('id', id).select().single()
  if (error) throw error
  await logChange(actorId, 'creative_etalons', id, 'update', patch)
  return data
}
