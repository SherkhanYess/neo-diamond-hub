// Edge Function: amoCRM → hub sync. Read-only on the CRM side, with one exception:
// moveDialogs — «диалог состоялся» after 3+ client replies (0050, dialogStage.js).
//
// Auth: header `x-sync-key` = SYNC_KEY secret (pg_cron sends it every 10 min).
// Body: { mode: 'incremental' }                      — default, cron
//       { mode: 'events', from, to, page, pages }    — backfill lead history
//       { mode: 'leads',  from, to, page, pages }    — backfill leads
//
// Mapping lives in integrations.config (key 'amocrm'): pipelines, amo status →
// hub stage, custom field ids, lead source → UTM, occasion → client task,
// city → branch. UTM → demand source / converter is resolved by the deals
// trigger (resolve_utm), the same rule the whole hub uses.
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { adShort } from '../_shared/inquiry.js'
import { findPair, ignoredOf } from '../_shared/wazzupPair.js'
import { matchClicks, WINDOW_SEC } from '../_shared/siteClick.js'
import { dialogMove, stillEarly } from '../_shared/analytics/dialogStage.js'
import { capiEvent, waPhoneOf, dialogStageRow, CAPI_DEFAULT_EVENTS, CAPI_MAX_AGE_MS } from '../_shared/analytics/metaCapi.js'
import { pickLead, planFor } from '../_shared/analytics/waMatch.js'
import { parseInquiry, attributable } from '../_shared/inquiry.js'
import {
  originOf, convIdOfNote, pickConvLead, convPlan, ignoredPolygramLead,
  hubLeadDue, pickPhoneContact, hubContactPayload, hubLeadPayload, hubLeadNote,
} from '../_shared/analytics/polygram.js'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase()
const iso = (unix: number) => new Date(unix * 1000).toISOString()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const EVENT_TYPES = ['lead_status_changed', 'entity_responsible_changed', 'incoming_chat_message', 'outgoing_chat_message']

type Cfg = Record<string, any>
type Lead = Record<string, any>

// ------------------------------------------------------------------ amoCRM
function amoClient(domain: string, token: string) {
  return async function get(path: string, params: Record<string, string | number | (string | number)[]> = {}) {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) v.forEach((x) => q.append(`${k}[]`, String(x)))
      else q.append(k, String(v))
    }
    const url = `https://${domain}.amocrm.ru/api/v4/${path}?${q}`
    for (let attempt = 0; attempt < 6; attempt++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      if (res.status === 429) {
        await sleep(1200 * (attempt + 1))
        continue
      }
      if (res.status === 204) return null
      if (!res.ok) throw new Error(`amoCRM ${path} ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return await res.json()
    }
    throw new Error(`amoCRM ${path}: rate limited`)
  }
}

// ------------------------------------------------------------------ helpers
function field(lead: Lead, id: number | number[]) {
  const ids = Array.isArray(id) ? id : [id]
  for (const fid of ids) {
    const f = (lead.custom_fields_values || []).find((x: any) => x.field_id === fid)
    if (f?.values?.length) return f.values[0]
  }
  return null
}
const fieldText = (lead: Lead, id: number | number[]) => {
  const v = field(lead, id)?.value
  return v == null || v === '' ? null : String(v).trim()
}
const fieldEnum = (lead: Lead, id: number) => {
  const e = field(lead, id)?.enum_id
  return e == null ? null : String(e)
}
const tagsOf = (lead: Lead) => (lead._embedded?.tags || []).map((t: any) => norm(t.name))

function eventRow(e: any) {
  const after = e.value_after?.[0] ?? {}
  const before = e.value_before?.[0] ?? {}
  return {
    id: e.id,
    lead_id: e.entity_id,
    type: e.type,
    at: iso(e.created_at),
    created_by: e.created_by || null,
    pipeline_id: after.lead_status?.pipeline_id ?? null,
    status_id: after.lead_status?.id ?? null,
    responsible_id: after.responsible_user?.id ?? null,
    prev_id: before.responsible_user?.id ?? before.lead_status?.id ?? null,
    origin: after.message?.origin ?? null,
  }
}

// Chat messages: only the first incoming one per lead is kept (its channel is all
// the hub needs), so a lead's history stays small and loads in one page.
async function firstChatOnly(db: SupabaseClient, rows: any[]) {
  const chat = rows.filter((r) => r.type === 'incoming_chat_message')
  if (!chat.length) return rows
  const earliest = new Map<number, any>()
  for (const r of chat) if (!earliest.has(r.lead_id) || r.at < earliest.get(r.lead_id).at) earliest.set(r.lead_id, r)
  const ids = [...earliest.keys()]
  const have = new Map<number, string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db
      .from('crm_lead_events')
      .select('lead_id, at')
      .eq('type', 'incoming_chat_message')
      .in('lead_id', ids.slice(i, i + 200))
    for (const d of data ?? []) have.set(d.lead_id, d.at)
  }
  const keep = [...earliest.values()].filter((r) => !have.has(r.lead_id) || r.at < have.get(r.lead_id)!)
  // A newer «first» row replaced by an earlier one: drop the old one.
  const replace = keep.filter((r) => have.has(r.lead_id)).map((r) => r.lead_id)
  if (replace.length) await db.from('crm_lead_events').delete().eq('type', 'incoming_chat_message').in('lead_id', replace)
  return [...rows.filter((r) => r.type !== 'incoming_chat_message'), ...keep]
}

// Все сообщения чатов (входящие и исходящие) — в crm_chat_events: время и канал, без текста.
// По ним «Аналитика дохода» считает диалоги (crm_lead_dialogs).
async function storeChats(db: SupabaseClient, events: any[]) {
  const rows = events
    .filter((e) => e.entity_type === 'lead' && (e.type === 'incoming_chat_message' || e.type === 'outgoing_chat_message'))
    .map((e) => ({
      id: String(e.id),
      lead_id: e.entity_id,
      at: iso(e.created_at),
      dir: e.type === 'incoming_chat_message' ? 'in' : 'out',
      origin: e.value_after?.[0]?.message?.origin ?? null,
    }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('crm_chat_events').upsert(rows.slice(i, i + 500), { onConflict: 'id' })
    if (error) throw new Error(`chats: ${error.message}`)
  }
}

async function storeEvents(db: SupabaseClient, events: any[]) {
  await storeChats(db, events)
  const lead = events.filter((e) => e.entity_type === 'lead' && e.type !== 'outgoing_chat_message')
  const rows = await firstChatOnly(db, lead.map(eventRow))
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('crm_lead_events').upsert(rows.slice(i, i + 500), { onConflict: 'id' })
    if (error) throw new Error(`events: ${error.message}`)
  }
  return rows
}

// ------------------------------------------------------------------ context
async function loadContext(db: SupabaseClient, get: ReturnType<typeof amoClient>, cfg: Cfg) {
  const [brands, branches, stages, tasks, sources, authUsers, amoUsers, profiles, amoFields, ads] = await Promise.all([
    db.from('brands').select('id, slug').then((r) => r.data ?? []),
    db.from('branches').select('id, name').then((r) => r.data ?? []),
    db.from('funnel_stages').select('id, name, sort_order, is_sale').then((r) => r.data ?? []),
    db.from('client_tasks').select('id, name, brand_id').then((r) => r.data ?? []),
    db.from('demand_sources').select('id, name, brand_id').then((r) => r.data ?? []),
    db.auth.admin.listUsers({ perPage: 1000 }).then((r) => r.data?.users ?? []),
    get('users', { limit: 250 }).then((r) => r?._embedded?.users ?? []),
    db.from('profiles').select('id, full_name, email_aliases').then((r) => r.data ?? []),
    (async () => {
      const out: any[] = []
      for (let page = 1; page < 10; page++) {
        const r = await get('leads/custom_fields', { limit: 250, page })
        out.push(...(r?._embedded?.custom_fields ?? []))
        if (!r?._links?.next) break
      }
      return out
    })(),
    // Meta ads: brand by ad account; the site code carries a 5-char short id.
    (async () => {
      const out: any[] = []
      for (let from = 0; from < 50000; from += 1000) {
        const { data } = await db.from('ad_entities').select('external_id, brand_id').eq('level', 'ad').range(from, from + 999)
        out.push(...(data ?? []))
        if (!data || data.length < 1000) break
      }
      return out
    })(),
  ])
  // Сделки, склеенные с кликом сайта по времени (0043): их метки — из кода клика.
  const siteUtm = new Map<number, Record<string, string>>()
  for (let from = 0; from < 50000; from += 1000) {
    const { data } = await db.from('site_clicks').select('lead_id, utm, at').eq('match', 'time').order('at').range(from, from + 999)
    for (const c of data ?? []) if (c.utm) siteUtm.set(Number(c.lead_id), c.utm)
    if (!data || data.length < 1000) break
  }
  const adBrand = new Map(ads.map((a: any) => [a.external_id, a.brand_id]))
  const adByShort = new Map<string, string>()
  for (const a of ads) {
    const k = adShort(a.external_id)
    if (k) adByShort.set(k, adByShort.has(k) && adByShort.get(k) !== a.external_id ? '' : a.external_id)
  }
  // Optional explicit fields, found by name: «Лид-менеджер», «Консультант», «Бренд».
  const fieldNamed = (...names: string[]) => amoFields.find((f: any) => names.includes(norm(f.name)))?.id ?? null
  const named = {
    lead_manager: fieldNamed('лид-менеджер', 'лид менеджер'),
    consultant: fieldNamed('консультант'),
    brand: fieldNamed('бренд'),
  }
  // A person picked in a list field: hub name, amoCRM user name or email.
  const profileByName = new Map<string, string>()
  for (const p of profiles) if (p.full_name) profileByName.set(norm(p.full_name), p.id)
  const profileByEmail = new Map(authUsers.map((u: any) => [norm(u.email), u.id]))
  // Прежние email (сменили в хабе или удалили пользователя) — чтобы сделки не теряли менеджера.
  for (const p of profiles) for (const e of p.email_aliases ?? []) if (!profileByEmail.has(norm(e))) profileByEmail.set(norm(e), p.id)
  const profileOfAmo = new Map<number, string>()
  for (const u of amoUsers) {
    const id = profileByEmail.get(norm(u.email))
    if (id) profileOfAmo.set(u.id, id)
  }
  for (const [amoId, email] of Object.entries(cfg.user_alias || {})) {
    const id = profileByEmail.get(norm(email))
    if (id) profileOfAmo.set(Number(amoId), id)
  }
  for (const u of amoUsers) {
    const id = profileOfAmo.get(u.id)
    if (id) {
      profileByName.set(norm(u.name), id)
      profileByName.set(norm(u.email), id)
    }
  }
  const stageByName = new Map(stages.map((s: any) => [s.name, s]))
  const defaultBrand = brands.find((b: any) => b.slug === 'neodiamond') ?? brands[0]
  return { brands, branches, stages, tasks, sources, profileOfAmo, profileByName, named, stageByName, defaultBrand, adBrand, adByShort, siteUtm, get }
}
type Ctx = Awaited<ReturnType<typeof loadContext>>

// ------------------------------------------------------------------ mapping
// Stage timeline from the lead's status history: every hub stage up to the
// furthest one reached, with the time it was first reached and who moved it.
export function timeline(lead: Lead, evs: any[], cfg: Cfg, ctx: Ctx) {
  const stageOf = (p: unknown, s: unknown) => {
    const name = cfg.status_stage?.[String(p)]?.[String(s)]
    return name ? ctx.stageByName.get(name) ?? null : null
  }
  const core = [...ctx.stages]
    .filter((s: any) => Object.values(cfg.status_stage || {}).some((m: any) => Object.values(m).includes(s.name)))
    .sort((a: any, b: any) => a.sort_order - b.sort_order)
  const first = new Map<string, { at: string; by: number | null }>()
  const reach = (st: any, at: string, by: number | null) => {
    for (const s of core) {
      if (s.sort_order > st.sort_order) break
      if (!first.has(s.id)) first.set(s.id, { at, by: s.id === st.id ? by : null })
    }
  }
  const created = iso(lead.created_at)
  if (core[0]) reach(core[0], created, null)
  const moves = evs.filter((e) => e.type === 'lead_status_changed').sort((a, b) => a.at.localeCompare(b.at))
  for (const e of moves) {
    // _stage — отметка этапа тегом Polygram (pg_stage_marks): менеджеры ставят этапы там, в amo они не доходят.
    const st = e._stage ? ctx.stageByName.get(e._stage) ?? null : stageOf(e.pipeline_id, e.status_id)
    if (st) reach(st, e.at, e.created_by)
  }
  const amoMoves = moves.filter((e) => !e._stage)
  const cur = stageOf(lead.pipeline_id, lead.status_id)
  if (cur) reach(cur, amoMoves.length ? amoMoves[amoMoves.length - 1].at : created, null)

  const sale = core.find((s: any) => s.is_sale)
  const won = lead.status_id === 142 || (cur && sale && cur.id === sale.id)
  if (!won && sale) first.delete(sale.id)

  // Responsible at a moment: last change before it, else the one before the first change.
  const resp = evs.filter((e) => e.type === 'entity_responsible_changed').sort((a, b) => a.at.localeCompare(b.at))
  const responsibleAt = (at: string) => {
    let who = resp.length ? resp[0].prev_id : lead.responsible_user_id
    for (const e of resp) if (e.at <= at) who = e.responsible_id
    return who ?? lead.responsible_user_id
  }
  const furthest = core.filter((s: any) => first.has(s.id)).pop()
  return { first, core, sale, won, furthest, responsibleAt }
}

export function mapLead(lead: Lead, evs: any[], cfg: Cfg, ctx: Ctx) {
  const F = cfg.fields
  const tags = tagsOf(lead)
  const brandText = ctx.named.brand ? norm(fieldText(lead, ctx.named.brand)) : ''
  const brandSlug = Object.entries(cfg.brand_tags || {}).find(([t]) => tags.includes(norm(t)))?.[1]
  // Ad id: Meta field, else utm_term (full id or the site code's 5-char short id).
  const metaAd = fieldText(lead, F.meta_ad_id)
  const term = fieldText(lead, F.utm_term)
  let adId =
    (metaAd && /^\d{6,}$/.test(metaAd) ? metaAd : null) ??
    (term && /^\d{6,}$/.test(term) ? term : null) ??
    (term && /^[0-9a-z]{5}$/.test(term) ? ctx.adByShort.get(term) || null : null)
  const adBrandId = adId ? ctx.adBrand.get(adId) : null
  const brand =
    (brandText && ctx.brands.find((b: any) => norm(b.slug) === brandText || norm(b.name) === brandText)) ||
    (brandSlug && ctx.brands.find((b: any) => b.slug === brandSlug)) ||
    (adBrandId && ctx.brands.find((b: any) => b.id === adBrandId)) ||
    ctx.defaultBrand
  const pipe = cfg.pipelines[String(lead.pipeline_id)]
  const isRepeat = !!pipe?.repeat || tags.some((t: string) => (cfg.repeat_tags || []).includes(t))

  // UTM: real tracking fields first, else the manager-chosen lead source, else Meta ad id.
  const utm: Record<string, string | null> = {
    utm_source: fieldText(lead, F.utm_source),
    utm_medium: fieldText(lead, F.utm_medium),
    utm_campaign: fieldText(lead, F.utm_campaign),
    utm_content: fieldText(lead, F.utm_content),
    utm_term: fieldText(lead, F.utm_term),
  }
  const srcEnum = fieldEnum(lead, F.lead_source)
  if (!utm.utm_source && !utm.utm_medium) {
    const m = srcEnum ? cfg.lead_source_utm?.[srcEnum] : null
    if (m) Object.assign(utm, m)
    else if (adId) Object.assign(utm, { utm_source: 'instagram', utm_medium: 'ctwa' })
    else if (ctx.siteUtm?.has(lead.id)) {
      // Код стёрли, но перед первым сообщением этот человек нажал WhatsApp на сайте (0043, siteClick.js).
      Object.assign(utm, ctx.siteUtm.get(lead.id))
      if (utm.utm_term && /^[0-9a-z]{5}$/.test(utm.utm_term)) adId = ctx.adByShort.get(utm.utm_term) || null
    } else {
      // Ни кода, ни источника: канал первого входящего сообщения сделки.
      // Директ → «Профиль», WhatsApp → «Без источника / WhatsApp». В amoCRM не пишем.
      const first = evs
        .filter((e: any) => e.type === 'incoming_chat_message' && e.origin)
        .sort((a: any, b: any) => (a.at < b.at ? -1 : 1))[0]
      if (first) Object.assign(utm, String(first.origin).startsWith('instagram')
        ? { utm_source: 'instagram', utm_medium: 'direct' }
        : { utm_source: 'none', utm_medium: 'whatsapp' })
    }
  }
  // Источник, который выбирает менеджер (рефералка / сарафанное радио → «Рекомендации»):
  // конвертер при этом считается по коду, а источник им не перебивается.
  const referral = tags.some((t: string) => (cfg.referral_tags || []).some((r: string) => t.includes(norm(r))))
  const directName = (srcEnum ? cfg.lead_source_direct?.[srcEnum] : null) ?? (referral ? 'Рекомендации' : null)
  const direct = directName
    ? ctx.sources.find((s: any) => s.brand_id === brand.id && norm(s.name) === norm(directName))
    : null

  // Задача клиента ставится, только когда менеджер заполнил «Повод покупки»:
  // заполненная задача = квал-лид (metrics.js), поэтому без повода задачи нет.
  // У бренда с одной задачей (taena — только предложение) любой повод даёт её:
  // cfg.brand_task = { taena: 'Сделать предложение' }.
  const occasion = fieldEnum(lead, F.occasion)
  const taskName = occasion ? cfg.brand_task?.[brand.slug] ?? cfg.occasion_task?.[occasion] : null
  const task = taskName ? ctx.tasks.find((t: any) => t.brand_id === brand.id && norm(t.name) === norm(taskName)) : null
  const branchName = cfg.city_branch?.[fieldEnum(lead, F.city) ?? '']
  const branch = branchName ? ctx.branches.find((b: any) => norm(b.name) === norm(branchName)) : null

  const tl = timeline(lead, evs, cfg, ctx)
  const person = (amoId: number | null | undefined) => (amoId ? ctx.profileOfAmo.get(Number(amoId)) ?? null : null)
  const stage = (name: string) => ctx.stageByName.get(name)
  const step = (name: string) => {
    const s = stage(name)
    return s ? tl.first.get(s.id) : undefined
  }
  const set = step('Встреча назначена')
  const held = step('Встреча состоялась')
  const sold = tl.sale ? tl.first.get(tl.sale.id) : undefined

  // Explicit «Лид-менеджер» / «Консультант» fields win. Otherwise: lead centre =
  // whoever set the meeting; consultant = whoever held it / closed the sale.
  const picked = (fid: number | null) => {
    const v = fid ? fieldText(lead, fid) : null
    return v ? ctx.profileByName.get(norm(v)) ?? null : null
  }
  const leadManager =
    picked(ctx.named.lead_manager) ??
    (set ? person(set.by) ?? person(tl.responsibleAt(set.at)) : person(lead.responsible_user_id))
  const consultant =
    picked(ctx.named.consultant) ??
    (held || sold
      ? person(sold?.by) ?? person(held?.by) ?? person(tl.responsibleAt((held ?? sold)!.at)) ?? person(lead.responsible_user_id)
      : null)

  // Поле «CTWA» писал Kelesu (до 11.12.2026), теперь — хаб по вебхуку Polygram (syncPolygram); тег номера ставят
  // оба. Без тега (Kelesu до 02.12) — номер из настроек.
  const ctwa_clid = fieldText(lead, F.ctwa ?? 422091)
  const deal = {
    crm_id: String(lead.id),
    brand_id: brand.id,
    branch_id: branch?.id ?? null,
    client_task_id: task?.id ?? null,
    demand_source_id: direct?.id ?? null,
    demand_source_fixed: !!direct,
    converter_id: null,
    ...utm,
    ad_id: adId,
    created_at: iso(lead.created_at),
    current_stage_id: tl.furthest?.id ?? null,
    revenue: tl.won ? Number(lead.price) || 0 : null,
    sale_at: tl.won && sold ? sold.at : null,
    lost_reason: lead.status_id === 143 ? lead._embedded?.loss_reason?.[0]?.name ?? 'Закрыто и не реализовано' : null,
    // Сделки Polygram по Директу / Telegram не считаем: Директ уже приходит своей сделкой amoCRM (0061).
    is_ignored: tags.some((t: string) => (cfg.ignore_tags || []).includes(t)) || (cfg.polygram?.enabled && ignoredPolygramLead(lead.name)),
    is_repeat: isRepeat,
    lead_manager_id: isRepeat ? null : leadManager,
    consultant_id: consultant,
    manager_id: consultant ?? leadManager,
    account_manager_id: isRepeat ? person(lead.responsible_user_id) : null,
    crm_pipeline_id: lead.pipeline_id,
    crm_status_id: lead.status_id,
    crm_responsible_id: lead.responsible_user_id,
    crm_updated_at: iso(lead.updated_at),
    // Клик по рекламе WhatsApp (Kelesu / Polygram) и номер, на который написали, — для Meta CAPI (0051).
    ctwa_clid,
    // «Когда нужно» (обязательно на этапе «Квалифицирован») — класс квала А/Б в хабе (qualClass.js).
    qual_when: fieldText(lead, F.qual_when ?? 420035),
    // «Сумма предоплаты» (428783) — «сумма факт оплат» новых клиентов в «Аналитике дохода» (владелец 10.12).
    prepay: (() => { const v = Number(String(fieldText(lead, F.prepay ?? 428783) ?? '').replace(/[^\d.,-]/g, '').replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : null })(),
    wa_phone: waPhoneOf(lead._embedded?.tags ?? []) ?? (ctwa_clid ? cfg.capi?.ctwa_default_phone ?? null : null),
  }
  const events = [...tl.first.entries()].map(([stage_id, v]) => ({ stage_id, entered_at: v.at }))
  return { deal, events }
}

// ------------------------------------------------------------------ site clicks
// Клики «Открыть WhatsApp» на сайте (0043) → сделки без кода за последние дни (_shared/siteClick.js).
// Время первого сообщения клиента — из crm_chat_events; у пары Wazzup переписка часто лежит на
// двойнике (is_ignored, тот же контакт, ±60 с) — берём её оттуда.
// 30 дней: клики прошлых дней сайт досылает, когда открывают аналитику в админке.
const SITE_DAYS = 30
async function pages(q: (from: number, to: number) => any) {
  const out: any[] = []
  for (let from = 0; from < 100000; from += 1000) {
    const { data, error } = await q(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}
async function matchSiteClicks(db: SupabaseClient) {
  const since = new Date(Date.now() - SITE_DAYS * 86400e3).toISOString()
  const clicks = await pages((a, b) =>
    db
      .from('site_clicks')
      .select('id, at, showroom, code, utm, visitor_id, session_id')
      .is('lead_id', null)
      .is('pg_conversation_id', null)
      .gte('at', new Date(Date.parse(since) - WINDOW_SEC * 1000).toISOString())
      .order('at')
      .range(a, b),
  )
  if (!clicks.length) return { clicks: 0 }
  const all = await pages((a, b) =>
    db
      .from('deals')
      .select('crm_id, contact_id, created_at, is_ignored, utm_source, utm_medium, site_click_id, pg_conversation_id, first_in_at')
      .gte('created_at', since)
      .or('and(utm_source.eq.none,utm_medium.eq.whatsapp),utm_medium.eq.site')
      .order('crm_id')
      .range(a, b),
  )
  const live = all.filter((d: any) => !d.is_ignored && !d.site_click_id)
  if (!live.length) return { clicks: clicks.length, deals: 0 }
  // Двойники Wazzup считаемых сделок — тоже с метками «без кода», ищем среди всех за период.
  const twins = new Map<string, string>()
  for (const t of all) {
    if (!t.is_ignored || !t.contact_id) continue
    const k = live.find((d: any) => d.contact_id === t.contact_id && Math.abs(Date.parse(d.created_at) - Date.parse(t.created_at)) <= 60000)
    if (k) twins.set(String(t.crm_id), String(k.crm_id))
  }
  // Обращения Polygram без сделки amo ('pg:<диалог>', 0076): первое сообщение — first_in_at, шоурум — по каналу.
  const pgLive = live.filter((d: any) => d.pg_conversation_id && d.first_in_at)
  const pgConv = new Map<string, string>(pgLive.map((d: any) => [String(d.crm_id), d.pg_conversation_id]))
  const ids = [...live.filter((d: any) => /^\d+$/.test(String(d.crm_id))).map((d: any) => Number(d.crm_id)), ...[...twins.keys()].map(Number)]
  const first = new Map<string, { at: string; origin: string }>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('crm_lead_first_in').select('lead_id, at, origin').in('lead_id', ids.slice(i, i + 200))
    for (const e of data ?? []) {
      const k = twins.get(String(e.lead_id)) ?? String(e.lead_id)
      const f = first.get(k)
      if (!f || e.at < f.at) first.set(k, { at: e.at, origin: e.origin })
    }
  }
  for (let i = 0; i < pgLive.length; i += 200) {
    const part = pgLive.slice(i, i + 200)
    const { data } = await db.from('pg_conversations').select('conversation_id, channel_type, channel_name, channel_id').in('conversation_id', part.map((d: any) => d.pg_conversation_id))
    const ch = new Map((data ?? []).map((c: any) => [c.conversation_id, c]))
    for (const d of part) {
      const c: any = ch.get(d.pg_conversation_id)
      if (c) first.set(String(d.crm_id), { at: d.first_in_at, origin: originOf(c.channel_type, c.channel_name, c.channel_id) })
    }
  }
  const codes = new Map<string, string>()
  const coded = live.filter((d: any) => d.utm_medium === 'site' && /^\d+$/.test(String(d.crm_id))).map((d: any) => Number(d.crm_id))
  if (coded.length) {
    const { data } = await db.from('crm_inquiries').select('lead_id, code').in('lead_id', coded).eq('kind', 'site')
    for (const q of data ?? []) codes.set(String(q.lead_id), q.code)
  }
  const pgCoded = pgLive.filter((d: any) => d.utm_medium === 'site').map((d: any) => d.pg_conversation_id)
  if (pgCoded.length) {
    const { data } = await db.from('crm_inquiries').select('pg_conversation_id, code').in('pg_conversation_id', pgCoded).eq('kind', 'site')
    const back = new Map([...pgConv].map(([k, v]) => [v, k]))
    for (const q of data ?? []) if (back.has(q.pg_conversation_id)) codes.set(back.get(q.pg_conversation_id)!, q.code)
  }
  // Сделка сайта без записи кода (намёк, ручная правка) в склейке не участвует.
  const input = live
    .filter((d: any) => first.has(String(d.crm_id)) && (d.utm_medium === 'whatsapp' || codes.has(String(d.crm_id))))
    .map((d: any) => ({
      crm_id: String(d.crm_id),
      first_in: first.get(String(d.crm_id))!.at,
      origin: first.get(String(d.crm_id))!.origin,
      code: d.utm_medium === 'site' ? codes.get(String(d.crm_id))! : null,
    }))
  const r = matchClicks(input, clicks)
  for (const l of r.links) {
    const link = l.lead_id ? { lead_id: l.lead_id } : { pg_conversation_id: pgConv.get(l.crm_id) ?? null }
    const { error } = await db.from('site_clicks').update({ ...link, match: l.match, gap_sec: l.gap_sec }).eq('id', l.id).is('lead_id', null).is('pg_conversation_id', null)
    if (error) throw new Error(`site_clicks link: ${error.message}`)
  }
  let time = 0
  let maybe = 0
  for (const d of r.deals) {
    if (d.site_match === 'time') {
      const u = d.utm ?? {}
      const { error } = await db
        .from('deals')
        .update({
          site_click_id: d.site_click_id,
          site_match: 'time',
          converter_id: null,
          utm_source: u.utm_source ?? null,
          utm_medium: u.utm_medium ?? null,
          utm_campaign: u.utm_campaign ?? null,
          utm_content: u.utm_content ?? null,
          utm_term: u.utm_term ?? null,
        })
        .eq('crm_id', d.crm_id)
      if (error) throw new Error(`deals site: ${error.message}`)
      time++
    } else {
      await db.from('deals').update({ site_match: 'maybe' }).eq('crm_id', d.crm_id).is('site_click_id', null)
      maybe++
    }
  }
  return { clicks: clicks.length, deals: input.length, code: r.links.filter((l) => l.match === 'code').length, time, maybe }
}

// ------------------------------------------------------------------ dialog stage
// Клиент ответил 3+ раза → сделка на этап «диалог состоялся» (0050, владелец 03.12.2026).
// cfg.dialog_stage = { enabled, since, rules: { [воронка]: { to, from: [этапы до него] } } }.
// Только вперёд и один раз на сделку: crm_dialog_moves занимается до записи, этап перечитывается перед ней.
const MOVES_PER_RUN = 20
// ------------------------------------------------------------------ Meta CAPI
// Первые входы в этапы (deal_stage_events) у сделок с ctwa_clid → события Meta Conversions API
// for Business Messaging (0051, metaCapi.js). Одна отправка на сделку × событие; журнал — meta_capi_events.
// Шлём только номера из cfg.capi.lines (сейчас — Алматы); токен — секрет META_CAPI_TOKEN.
const CAPI_PER_RUN = 200
async function sendCapi(db: SupabaseClient, cfg: Cfg) {
  const cc = cfg.capi
  if (!cc?.enabled) return null
  const token = Deno.env.get('META_CAPI_TOKEN') ?? ''
  if (!token && !cc.dry_run) return { error: 'no_token' }
  const events = cc.events ?? CAPI_DEFAULT_EVENTS
  const now = Date.now()
  const since = new Date(Math.max(now - CAPI_MAX_AGE_MS, cc.since ? Date.parse(cc.since) : 0)).toISOString()
  const { data: stageRows, error } = await db.rpc('capi_candidates', { p_since: since, p_stages: Object.keys(events) })
  if (error) throw new Error(`capi candidates: ${error.message}`)
  const rows: any[] = [...(stageRows ?? [])]
  // «Диалог 3+» → LeadSubmitted (0052): переписка всех кандидатов — одной выборкой.
  if (events['Диалог 3+']) {
    const { data: dc, error: dErr } = await db.rpc('capi_dialog_candidates', { p_since: since })
    if (dErr) throw new Error(`capi dialog candidates: ${dErr.message}`)
    const ids = [...new Set((dc ?? []).flatMap((c: any) => c.chat_ids))]
    const msgs: any[] = []
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      msgs.push(...(await pages((a, b) => db.from('crm_chat_events').select('lead_id, at, dir').in('lead_id', part).order('at').order('id').range(a, b))))
    }
    for (const c of dc ?? []) {
      const own = new Set(c.chat_ids.map(Number))
      const r = dialogStageRow(c, msgs.filter((m) => own.has(Number(m.lead_id))))
      if (r) rows.push(r)
    }
    // Строки Polygram без сделки amo (0077): переписка — pg_messages, линия — по каналу.
    const { data: pc, error: pErr } = await db.rpc('capi_pg_dialog_candidates', { p_since: since })
    if (pErr) throw new Error(`capi pg dialog candidates: ${pErr.message}`)
    for (const c of pc ?? []) {
      const { data: pm } = await db.from('pg_messages').select('at, dir').eq('conversation_id', c.conversation_id).order('at').order('message_id').limit(2000)
      const r = dialogStageRow({ ...c, is_reload: false }, pm ?? [])
      if (r) rows.push(r)
    }
  }
  const skip: Record<string, number> = {}
  const batches = new Map<string, { row: any; event: any }[]>()
  let n = 0
  for (const row of rows) {
    if (n >= CAPI_PER_RUN) break
    const r = capiEvent(row, { ...cc, events }, now)
    if (!r.send) {
      skip[r.why] = (skip[r.why] ?? 0) + 1
      continue
    }
    if (!cc.dry_run) {
      const { data: ok, error: cErr } = await db.rpc('claim_capi_event', {
        p_crm: row.crm_id, p_event: r.event.event_name, p_stage: row.stage, p_time: row.entered_at,
        p_value: r.event.custom_data?.value ?? null, p_phone: row.wa_phone, p_dataset: String(r.line.dataset),
      })
      if (cErr) throw new Error(`capi claim: ${cErr.message}`)
      if (!ok) continue
    }
    const ds = String(r.line.dataset)
    if (!batches.has(ds)) batches.set(ds, [])
    batches.get(ds)!.push({ row, event: r.event })
    n++
  }
  const sent: Record<string, number> = {}
  const errors: string[] = []
  for (const [ds, items] of batches) {
    const count = (name: string) => (sent[name] = (sent[name] ?? 0) + 1)
    if (cc.dry_run) {
      for (const it of items) count(it.event.event_name)
      continue
    }
    for (let i = 0; i < items.length; i += 100) {
      const part = items.slice(i, i + 100)
      let res: any = null
      let err: string | null = null
      try {
        const r = await fetch(`https://graph.facebook.com/${cc.api_version ?? 'v27.0'}/${ds}/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: part.map((x) => x.event), access_token: token }),
        })
        res = await r.json().catch(() => null)
        if (!r.ok || res?.error) err = `${r.status}: ${JSON.stringify(res?.error ?? res).slice(0, 300)}`
      } catch (e) {
        err = (e as Error).message.slice(0, 300)
      }
      const at = new Date().toISOString()
      for (const it of part) {
        await db
          .from('meta_capi_events')
          .update(err ? { error: err, response: res } : { sent_at: at, error: null, response: res })
          .eq('crm_id', it.row.crm_id)
          .eq('event_name', it.event.event_name)
        if (!err) count(it.event.event_name)
      }
      if (err) errors.push(err)
    }
  }
  return { dry_run: !!cc.dry_run, candidates: rows.length, sent, skip, ...(errors.length ? { errors: errors.slice(0, 3) } : {}) }
}

// ------------------------------------------------------------------ WhatsApp Астаны (Cloud API, 0055)
// Входящие с рекламой из wa-hook → сделка amoCRM (телефон + время, waMatch.js) → что записать (только пустые
// поля, как Kelesu в Алматы). Пока cfg.wa_inbound.write не true — только журнал (plan), в amoCRM не пишем.
const WA_PER_RUN = 20
const WA_RETRY_MS = 15 * 60e3
async function matchWaInbound(db: SupabaseClient, get: ReturnType<typeof amoClient>, cfg: Cfg) {
  const wc = cfg.wa_inbound
  if (!wc?.enabled) return null
  // Хранение 30 дней.
  await db.from('wa_inbound').delete().lt('at', new Date(Date.now() - 30 * 86400e3).toISOString())
  // Без рекламы сверять нечего.
  await db.from('wa_inbound').update({ match_status: 'skipped' }).is('match_status', null).is('ad_id', null)
  const { data: rows, error } = await db
    .from('wa_inbound')
    .select('*')
    .is('match_status', null)
    .lt('at', new Date(Date.now() - 60e3).toISOString())
    .order('at')
    .limit(WA_PER_RUN)
  if (error) throw new Error(`wa_inbound: ${error.message}`)
  const out = { checked: 0, found: 0, not_found: 0, written: 0, errors: [] as string[] }
  for (const r of rows ?? []) {
    out.checked++
    try {
      const phone = String(r.wa_from ?? '').replace(/\D/g, '')
      const cs = phone ? (await get('contacts', { query: phone, with: 'leads', limit: 50 }))?._embedded?.contacts ?? [] : []
      const ids = [...new Set(cs.flatMap((c: any) => (c._embedded?.leads ?? []).map((l: any) => Number(l.id))))] as number[]
      const leads: any[] = []
      for (let i = 0; i < ids.length; i += 50) {
        const lr = await get('leads', { 'filter[id]': ids.slice(i, i + 50), limit: 250 })
        leads.push(...(lr?._embedded?.leads ?? []))
      }
      const t = Date.parse(r.at)
      const { data: chatIns } = ids.length
        ? await db
            .from('crm_chat_events')
            .select('lead_id, at')
            .eq('dir', 'in')
            .in('lead_id', ids)
            .gte('at', new Date(t - 10 * 60e3).toISOString())
            .lte('at', new Date(t + 10 * 60e3).toISOString())
        : { data: [] }
      const hit = pickLead({ at: r.at, leads, chatIns: chatIns ?? [] })
      if (!hit) {
        const late = Date.now() - t > WA_RETRY_MS
        await db.from('wa_inbound').update({ match_attempts: r.match_attempts + 1, ...(late ? { match_status: 'not_found' } : {}) }).eq('wamid', r.wamid)
        if (late) out.not_found++
        continue
      }
      const lead = leads.find((l) => Number(l.id) === hit.lead_id)
      const plan = { how: hit.how, ...planFor(lead, r, wc.tag ?? '+77776908505') }
      let written_at: string | null = null
      if (wc.write === true && (Object.keys(plan.set).length || plan.tag)) {
        const body: any = {
          custom_fields_values: Object.entries(plan.set).map(([id, v]) => ({ field_id: Number(id), values: [{ value: v }] })),
        }
        if (plan.tag) body._embedded = { tags: [...(lead._embedded?.tags ?? []).map((x: any) => ({ id: x.id })), { name: plan.tag }] }
        const res = await fetch(`https://${cfg.domain}.amocrm.ru/api/v4/leads/${hit.lead_id}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${Deno.env.get('AMO_TOKEN')!}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`amoCRM ${res.status}: ${(await res.text()).slice(0, 200)}`)
        written_at = new Date().toISOString()
        out.written++
      }
      await db
        .from('wa_inbound')
        .update({ match_status: 'found', match_attempts: r.match_attempts + 1, lead_id: hit.lead_id, plan, written_at, error: null })
        .eq('wamid', r.wamid)
      out.found++
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300)
      out.errors.push(`${r.wamid}: ${msg}`)
      await db.from('wa_inbound').update({ match_attempts: r.match_attempts + 1, error: msg }).eq('wamid', r.wamid)
    }
  }
  return { ...out, errors: out.errors.slice(0, 3), ...(wc.write === true ? {} : { dry_run: true }) }
}

// ------------------------------------------------------------------ Polygram (0061) вместо Kelesu
// Вебхук polygram-hook копит диалоги и сообщения; здесь: диалог → сделка amoCRM (примечание Polygram со ссылкой,
// иначе по времени создания, иначе последняя открытая), сообщения WhatsApp → crm_chat_events, реклама и код
// обращения → поля сделки, как делал Kelesu (только при cfg.polygram.write = true; иначе — план в журнале).
const PG_PER_RUN = 30
const PG_GIVE_UP_MS = 60 * 60e3
function polygramApi(key: string) {
  return async function pg(path: string) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(`https://api.polygram.chat/api${path}`, { headers: { 'X-Api-Key': key } })
      if (res.status === 429) {
        await sleep(15000)
        continue
      }
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`Polygram ${path} ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return await res.json()
    }
    throw new Error(`Polygram ${path}: rate limited`)
  }
}
async function amoWrite(cfg: Cfg, method: string, path: string, body: unknown) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://${cfg.domain}.amocrm.ru/api/v4/${path}`, {
      method,
      headers: { Authorization: `Bearer ${Deno.env.get('AMO_TOKEN')!}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)))
      continue
    }
    if (!res.ok) throw new Error(`amoCRM ${method} ${path} ${res.status}: ${(await res.text()).slice(0, 200)}`)
    return res.status === 204 ? null : await res.json()
  }
  throw new Error(`amoCRM ${path}: rate limited`)
}

/** Сделка от хаба: контакт по телефону (нет — создаём), сделка «Обращение: Имя (WhatsApp)», примечание со ссылкой. */
async function createHubLead(
  cfg: Cfg,
  o: { contacts: any[]; phone: string | null; name?: string; convId: string; channelName?: string; adId?: string | null; status?: number },
) {
  if (!o.phone) throw new Error('no phone')
  let contactId = pickPhoneContact(o.contacts, o.phone)
  if (!contactId) {
    const r = await amoWrite(cfg, 'POST', 'contacts', [hubContactPayload(o.name, o.phone)])
    contactId = r?._embedded?.contacts?.[0]?.id
    if (!contactId) throw new Error('contact not created')
  }
  const l = await amoWrite(cfg, 'POST', 'leads', [
    hubLeadPayload({ name: o.name, phone: o.phone, contactId, channelName: o.channelName, ...(o.status ? { status: o.status } : {}) }),
  ])
  const leadId = Number(l?._embedded?.leads?.[0]?.id)
  if (!leadId) throw new Error('lead not created')
  try {
    await amoWrite(cfg, 'POST', `leads/${leadId}/notes`, [{ note_type: 'common', params: { text: hubLeadNote(o.convId, o.adId) } }])
  } catch (e) {
    console.error(`hub lead note ${leadId}: ${(e as Error).message}`)
  }
  return leadId
}

async function syncPolygram(db: SupabaseClient, get: ReturnType<typeof amoClient>, cfg: Cfg) {
  const pc = cfg.polygram
  if (!pc?.enabled) return null
  const key = Deno.env.get('POLYGRAM_API_KEY')
  if (!key) return { error: 'no POLYGRAM_API_KEY' }
  const pg = polygramApi(key)
  const out: any = { linked: 0, not_found: 0, skipped: 0, created: 0, hub_dry: 0, planned: 0, written: 0, messages: 0, errors: [] as string[] }
  const old = new Date(Date.now() - 60 * 86400e3).toISOString()
  // Переписку обращений без сделки amo не удаляем — по ней считаются диалоги (0070).
  const { error: cleanErr } = await db.rpc('clean_pg_messages')
  if (cleanErr) out.errors.push(`clean_pg_messages: ${cleanErr.message}`)
  await db.from('pg_conversations').delete().lt('received_at', old)
  // Первый текст диалога держим не дольше 2 дней.
  await db.from('pg_conversations').update({ first_text: null }).not('first_text', 'is', null).lt('received_at', new Date(Date.now() - 2 * 86400e3).toISOString())

  // 1. Диалог → сделка.
  const { data: convs, error } = await db
    .from('pg_conversations')
    .select('*')
    .is('lead_id', null)
    .is('match_how', null)
    .order('received_at')
    .limit(PG_PER_RUN)
  if (error) throw new Error(`pg_conversations: ${error.message}`)
  // Название канала («WhatsApp: +7 776 …») вебхук не присылает — берём у других диалогов того же канала.
  // API Polygram спрашиваем только если чего-то не хватает, и один раз на диалог (не опрос в цикле).
  const chIds = [...new Set((convs ?? []).filter((c: any) => !c.channel_name && c.channel_id).map((c: any) => c.channel_id))]
  const chName = new Map<string, string>()
  if (chIds.length) {
    const { data: named } = await db.from('pg_conversations').select('channel_id, channel_name').in('channel_id', chIds).not('channel_name', 'is', null).limit(500)
    for (const n of named ?? []) chName.set(n.channel_id, n.channel_name)
  }
  for (const c of convs ?? []) {
    try {
      const known = { ...c, channel_name: c.channel_name ?? chName.get(c.channel_id) ?? null }
      const needApi = !known.channel_type || !known.channel_name || !known.phone || (!known.contact_id && c.match_attempts === 0)
      const info = needApi && c.match_attempts < 2 ? await pg(`/public/conversations/${c.conversation_id}`) : null
      const ch = info?.channel_type ?? c.channel_type
      const upd: any = {
        channel_type: ch,
        channel_name: info?.channel_name ?? known.channel_name,
        channel_id: info?.channel_id ?? c.channel_id,
        contact_id: info?.contact?.id ?? c.contact_id,
        phone: c.phone || String(info?.contact?.external_id ?? '').replace(/\D/g, '') || null,
        first_message_at: c.first_message_at ?? info?.first_message_at ?? null,
        match_attempts: c.match_attempts + 1,
      }
      // 0077 (владелец 23.12.2026: «2×2»): после cutover диалог к amo не привязываем и сделку amo не создаём —
      // обращение заводит polygram-sync строкой 'pg:<диалог>'.
      const cut = pc.cutover ? Date.parse(pc.cutover) : NaN
      const firstAt = Date.parse(upd.first_message_at ?? c.received_at ?? '')
      if (String(ch).toUpperCase() === 'WHATSAPP' && Number.isFinite(cut) && firstAt >= cut) {
        await db.from('pg_conversations').update({ ...upd, match_how: 'polygram' }).eq('conversation_id', c.conversation_id)
        out.polygram = (out.polygram ?? 0) + 1
        continue
      }
      if (String(ch).toUpperCase() !== 'WHATSAPP') {
        // Директ и Telegram: переписку amoCRM ведёт своя интеграция — сообщения отсюда не берём.
        await db.from('pg_conversations').update({ ...upd, match_how: 'skip_channel', first_text: null }).eq('conversation_id', c.conversation_id)
        out.skipped++
        continue
      }
      const phone = upd.phone
      const cs = phone ? (await get('contacts', { query: phone, with: 'leads', limit: 50 }))?._embedded?.contacts ?? [] : []
      const ids = [...new Set(cs.flatMap((x: any) => (x._embedded?.leads ?? []).map((l: any) => Number(l.id))))] as number[]
      const leads: any[] = []
      for (let i = 0; i < ids.length; i += 50) {
        const lr = await get('leads', { 'filter[id]': ids.slice(i, i + 50), limit: 250 })
        leads.push(...(lr?._embedded?.leads ?? []))
      }
      // Примечания Polygram — только у сделок «Обращение: …».
      const noteConv = new Map<number, string[]>()
      const pgLeads = leads.filter((l) => String(l.name ?? '').startsWith('Обращение:')).map((l) => Number(l.id))
      if (pgLeads.length) {
        const nr = await get('leads/notes', { 'filter[entity_id]': pgLeads.slice(0, 50), 'filter[note_type]': 'common', limit: 250 })
        for (const n of nr?._embedded?.notes ?? []) {
          const cid = convIdOfNote(n.params?.text)
          if (cid) noteConv.set(Number(n.entity_id), [...(noteConv.get(Number(n.entity_id)) ?? []), cid])
        }
      }
      const hit = pickConvLead({ convId: c.conversation_id, firstAt: upd.first_message_at, leads, noteConv })
      // Своей открытой сделки нет (сбой связки Polygram → amo или повторный клиент) — создаёт хаб.
      const due = hubLeadDue({ conv: { ...c, ...upd, channel_type: ch }, hit, now: Date.now(), mode: pc.create_leads })
      if (due === 'wait') {
        await db.from('pg_conversations').update(upd).eq('conversation_id', c.conversation_id)
        continue
      }
      if (due === 'create') {
        if (pc.write !== true) {
          await db.from('pg_conversations').update({ ...upd, match_how: 'hub_dry' }).eq('conversation_id', c.conversation_id)
          out.hub_dry++
          continue
        }
        // Бронь: два запуска одновременно не создадут две сделки. Упадёт — останется 'hub_creating' с error.
        const { data: claimed } = await db
          .from('pg_conversations')
          .update({ ...upd, match_how: 'hub_creating' })
          .eq('conversation_id', c.conversation_id)
          .is('lead_id', null)
          .is('match_how', null)
          .select('conversation_id')
        if (!claimed?.length) continue
        let leadId: number
        try {
          leadId = await createHubLead(cfg, {
            contacts: cs, phone, name: (info ?? (await pg(`/public/conversations/${c.conversation_id}`).catch(() => null)))?.contact?.name, convId: c.conversation_id,
            channelName: upd.channel_name, adId: c.ad_id, status: pc.lead_status,
          })
        } catch (e) {
          // Сделка не создана (сеть, 5xx) — снимаем бронь, следующий запуск попробует снова; контакт,
          // если успел создаться, найдётся по телефону. После 20 попыток оставляем 'hub_creating' с ошибкой.
          const msg = (e as Error).message.slice(0, 300)
          out.errors.push(`${c.conversation_id}: ${msg}`)
          await db
            .from('pg_conversations')
            .update({ match_how: upd.match_attempts >= 20 ? 'hub_creating' : null, error: msg })
            .eq('conversation_id', c.conversation_id)
          continue
        }
        await db.from('pg_conversations').update({ lead_id: leadId, match_how: 'hub', error: null }).eq('conversation_id', c.conversation_id)
        out.created++
        continue
      }
      if (!hit) {
        const late = Date.now() - Date.parse(c.received_at) > PG_GIVE_UP_MS
        await db.from('pg_conversations').update({ ...upd, ...(late ? { match_how: 'not_found' } : {}) }).eq('conversation_id', c.conversation_id)
        if (late) out.not_found++
        continue
      }
      await db.from('pg_conversations').update({ ...upd, lead_id: hit.lead_id, match_how: hit.how, error: null }).eq('conversation_id', c.conversation_id)
      out.linked++
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300)
      out.errors.push(`${c.conversation_id}: ${msg}`)
      await db.from('pg_conversations').update({ match_attempts: c.match_attempts + 1, error: msg }).eq('conversation_id', c.conversation_id)
    }
  }

  // 2. Реклама и код обращения → сделка (только диалоги с conversation.started).
  const { data: todo } = await db
    .from('pg_conversations')
    .select('*')
    .eq('started', true)
    .not('lead_id', 'is', null)
    .is('plan', null)
    .limit(PG_PER_RUN)
  for (const c of todo ?? []) {
    try {
      const lead = await get(`leads/${c.lead_id}`)
      const plan: any = { how: c.match_how, ...convPlan(lead, c, parseInquiry, attributable) }
      let written_at: string | null = null
      if (pc.write === true && (Object.keys(plan.set).length || plan.tag)) {
        const body: any = {
          custom_fields_values: Object.entries(plan.set).map(([id, v]) => ({ field_id: Number(id), values: [{ value: v }] })),
        }
        if (plan.tag) body._embedded = { tags: [...(lead?._embedded?.tags ?? []).map((x: any) => ({ id: x.id })), { name: plan.tag }] }
        const res = await fetch(`https://${cfg.domain}.amocrm.ru/api/v4/leads/${c.lead_id}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${Deno.env.get('AMO_TOKEN')!}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`amoCRM ${res.status}: ${(await res.text()).slice(0, 200)}`)
        written_at = new Date().toISOString()
        out.written++
      }
      // Текст в плане не храним — только то, что код есть.
      const code = plan.set?.[424891]
      if (code) plan.set[424891] = parseInquiry(code, 'whatsapp').code ?? '(текст)'
      await db
        .from('pg_conversations')
        .update({ plan, written_at, error: null, ...(written_at ? { first_text: null } : {}) })
        .eq('conversation_id', c.conversation_id)
      out.planned++
    } catch (e) {
      out.errors.push(`${c.conversation_id}: ${(e as Error).message.slice(0, 300)}`)
    }
  }

  // 3. Сообщения → crm_chat_events (диалоги, скорость ответа, «Диалог состоялся»).
  for (let round = 0; round < 10; round++) {
    const { data: msgs } = await db.from('pg_messages').select('*').is('stored_at', null).order('received_at').limit(500)
    if (!msgs?.length) break
    const cids = [...new Set(msgs.map((m: any) => m.conversation_id))]
    const { data: cv } = await db.from('pg_conversations').select('conversation_id, lead_id, match_how, channel_type, channel_name, channel_id').in('conversation_id', cids)
    const byId = new Map((cv ?? []).map((x: any) => [x.conversation_id, x]))
    const rows: any[] = []
    const done: string[] = []
    for (const m of msgs) {
      const c: any = byId.get(m.conversation_id)
      if (!c || (!c.lead_id && !['skip_channel', 'not_found', 'polygram'].includes(c.match_how))) continue // ещё ищем сделку
      done.push(m.message_id)
      if (!c.lead_id) continue
      rows.push({ id: `pg:${m.message_id}`, lead_id: c.lead_id, at: m.at, dir: m.dir, origin: originOf(c.channel_type, c.channel_name, c.channel_id), bot: m.dir === 'out' ? !!m.bot : null })
    }
    if (rows.length) {
      const { error: e1 } = await db.from('crm_chat_events').upsert(rows, { onConflict: 'id' })
      if (e1) throw new Error(`crm_chat_events: ${e1.message}`)
      out.messages += rows.length
    }
    if (!done.length) break
    for (let i = 0; i < done.length; i += 200) {
      await db.from('pg_messages').update({ stored_at: new Date().toISOString() }).in('message_id', done.slice(i, i + 200))
    }
    if (msgs.length < 500) break
  }
  return { ...out, errors: out.errors.slice(0, 3), ...(pc.write === true ? {} : { dry_run: true }) }
}

async function moveDialogs(db: SupabaseClient, get: ReturnType<typeof amoClient>, cfg: Cfg) {
  const ds = cfg.dialog_stage
  if (!ds?.enabled || !ds.since) return null
  const rules: Record<string, { to: number; from: number[] }> = ds.rules ?? {}
  const { data: cands, error } = await db.rpc('dialog_stage_candidates', {
    p_since: ds.since,
    p_statuses: Object.values(rules).flatMap((r) => r.from),
  })
  if (error) throw new Error(`candidates: ${error.message}`)
  let moved = 0
  const errors: string[] = []
  for (const c of cands ?? []) {
    if (moved + errors.length >= MOVES_PER_RUN) break
    const rule = rules[String(c.crm_pipeline_id)]
    if (!rule) continue
    const messages = await pages((a, b) =>
      db.from('crm_chat_events').select('at, dir').in('lead_id', c.chat_ids).order('at').order('id').range(a, b),
    )
    const { data: moves, error: mErr } = await db
      .from('crm_lead_events')
      .select('at, status_id, prev_id')
      .eq('lead_id', c.crm_id)
      .eq('type', 'lead_status_changed')
    if (mErr) throw new Error(`moves: ${mErr.message}`)
    const d = dialogMove({ deal: c, messages, moves: moves ?? [], rule, since: ds.since })
    if (!d.move) continue
    if (ds.dry_run) {
      moved++
      console.log(JSON.stringify({ dialog_dry: c.crm_id, ...d }))
      continue
    }
    const { data: mine, error: cErr } = await db.rpc('claim_dialog_move', {
      p_lead: c.crm_id,
      p_pipeline: c.crm_pipeline_id,
      p_from: c.crm_status_id,
      p_to: rule.to,
      p_replies: d.replies,
      p_dialog_at: d.dialog_at,
    })
    if (cErr) throw new Error(`claim: ${cErr.message}`)
    if (!mine) continue
    try {
      const lead = await get(`leads/${c.crm_id}`)
      if (!stillEarly(lead, c.crm_pipeline_id, rule)) {
        // Менеджер успел сдвинуть сам — дальше сделка его.
        await db.from('crm_dialog_moves').update({ moved_at: new Date().toISOString(), error: 'менеджер перенёс раньше' }).eq('lead_id', c.crm_id)
        continue
      }
      const res = await fetch(`https://${cfg.domain}.amocrm.ru/api/v4/leads/${c.crm_id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${Deno.env.get('AMO_TOKEN')!}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pipeline_id: c.crm_pipeline_id, status_id: rule.to }),
      })
      if (!res.ok) throw new Error(`amoCRM ${res.status}: ${(await res.text()).slice(0, 200)}`)
      await db.from('crm_dialog_moves').update({ moved_at: new Date().toISOString(), from_status: lead.status_id, error: null }).eq('lead_id', c.crm_id)
      moved++
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300)
      errors.push(`${c.crm_id}: ${msg}`)
      await db.from('crm_dialog_moves').update({ error: msg }).eq('lead_id', c.crm_id)
    }
  }
  return { candidates: (cands ?? []).length, moved, ...(errors.length ? { errors: errors.slice(0, 5) } : {}), ...(ds.dry_run ? { dry_run: true } : {}) }
}

// Дубли Wazzup (_shared/wazzupPair.js): «Заявка от (…)» с тегом WZ и «Сделка #ID» одного контакта,
// созданные в пределах TWIN_SECONDS (номера рядом: соседей ищем в пределах TWIN_GAP номеров).
const TWIN_GAP = 1000
const TWIN_SECONDS = 120

// ------------------------------------------------------------------ write
async function processLeads(db: SupabaseClient, leads: Lead[], cfg: Cfg, ctx: Ctx) {
  const since = cfg.since ? Date.parse(cfg.since) / 1000 : 0
  const tracked = leads.filter((l) => cfg.pipelines[String(l.pipeline_id)] && l.created_at >= since && !l.is_deleted)
  if (!tracked.length) return { processed: 0, skipped: leads.length }

  // Уникальность: сделка — первое обращение клиента, если у её основного
  // контакта нет более ранней сделки (номера сделок растут по времени создания).
  const mainContact = (l: Lead) => {
    const cs = l._embedded?.contacts ?? []
    return (cs.find((c: any) => c.is_main) ?? cs[0])?.id ?? null
  }
  const contactIds = [...new Set(tracked.map(mainContact).filter(Boolean))] as number[]
  const leadsOf = new Map<number, number[]>()
  for (let i = 0; i < contactIds.length; i += 50) {
    const r = await ctx.get('contacts', { 'filter[id]': contactIds.slice(i, i + 50), with: 'leads', limit: 250 })
    for (const c of r?._embedded?.contacts ?? []) leadsOf.set(c.id, (c._embedded?.leads ?? []).map((x: any) => Number(x.id)))
  }

  // Дубли Wazzup (11.11–…, баг Wazzup № 2308985): на один новый WhatsApp-чат — «Заявка от (Имя)»
  // с тегом «WZ (…)» (в ней работают) и «Сделка #ID» (к ней amoCRM привязывает код обращения и UTM;
  // с 24.11 вебхук закрывает её как «Дубль»). Считаем одну — ушедшую дальше по воронке, поровну —
  // «Заявку от»; вторую не считаем (is_ignored). Код и UTM «Сделки #» переходят к считаемой, если у неё
  // своих нет. Соседей пары догружаем и пересчитываем вместе (номера в загруженный момент расходятся).
  const info = new Map<number, Lead>(tracked.map((l) => [l.id, l]))
  const near = (c: number | null, id: number) => (c ? (leadsOf.get(c) ?? []).filter((x) => x !== id && Math.abs(x - id) <= TWIN_GAP) : [])
  const unknown = [...new Set(tracked.flatMap((l) => near(mainContact(l), l.id)).filter((id) => !info.has(id)))]
  for (let i = 0; i < unknown.length; i += 50) {
    const r = await ctx.get('leads', { 'filter[id]': unknown.slice(i, i + 50), with: 'loss_reason,contacts', limit: 250 })
    for (const l of r?._embedded?.leads ?? []) info.set(l.id, l)
  }
  const rankStage = (l: Lead) => {
    const name = cfg.status_stage?.[String(l.pipeline_id)]?.[String(l.status_id)]
    return name ? ctx.stageByName.get(name)?.sort_order ?? 0 : 0
  }
  const twinIds = new Set<number>()
  const inheritFrom = new Map<number, number>() // считаемая → не считаемая
  for (const [, ls] of leadsOf) {
    const mine = ls.map((id) => info.get(id)).filter(Boolean) as Lead[]
    for (const l of mine) {
      const pair = findPair(l, mine, TWIN_SECONDS)
      if (!pair) continue
      const ign = ignoredOf(pair, rankStage)
      const kept = ign.id === pair.dup.id ? pair.keep : pair.dup
      twinIds.add(ign.id)
      inheritFrom.set(kept.id, ign.id)
    }
  }
  // Обе сделки пары — в одном пересчёте (атрибуция переходит от одной к другой).
  const seen = new Set(tracked.map((l) => l.id))
  for (const [a, b] of inheritFrom) {
    for (const id of [a, b]) {
      const l = info.get(id)
      if (l && !seen.has(id) && cfg.pipelines[String(l.pipeline_id)] && l.created_at >= since && !l.is_deleted) {
        tracked.push(l)
        seen.add(id)
      }
    }
  }
  const firstLead = new Map<number, number>()
  for (const [c, ls] of leadsOf) {
    const real = ls.filter((id) => !twinIds.has(id))
    if (real.length) firstLead.set(c, Math.min(...real))
  }

  const ids = tracked.map((l) => l.id)
  const evs: any[] = []
  // Paged: PostgREST returns at most 1000 rows per request.
  for (let i = 0; i < ids.length; i += 100) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db
        .from('crm_lead_events')
        .select('*')
        .in('lead_id', ids.slice(i, i + 100))
        .order('id')
        .range(from, from + 999)
      if (error) throw new Error(`load events: ${error.message}`)
      evs.push(...(data ?? []))
      if (!data || data.length < 1000) break
    }
  }
  const byLead = new Map<number, any[]>()
  for (const e of evs) {
    if (!byLead.has(e.lead_id)) byLead.set(e.lead_id, [])
    byLead.get(e.lead_id)!.push(e)
  }
  // Этапы тегами Polygram (0065): как переходы amo, но без автора. backfill=true — отметка исключена вручную.
  for (let i = 0; i < ids.length; i += 200) {
    const { data: marks, error: mErr } = await db
      .from('pg_stage_marks')
      .select('lead_id, stage_name, at')
      .in('lead_id', ids.slice(i, i + 200))
      .eq('backfill', false)
    if (mErr) throw new Error(`pg_stage_marks: ${mErr.message}`)
    for (const m of marks ?? []) {
      if (!byLead.has(m.lead_id)) byLead.set(m.lead_id, [])
      byLead.get(m.lead_id)!.push({ type: 'lead_status_changed', at: m.at, created_by: null, _stage: m.stage_name })
    }
  }

  const mapped = tracked.map((l) => {
    const m = mapLead(l, byLead.get(l.id) ?? [], cfg, ctx)
    const contact = mainContact(l)
    const first = contact ? firstLead.get(contact) : undefined
    const twin = twinIds.has(l.id)
    Object.assign(m.deal, { contact_id: contact, is_unique: !twin && (first == null || first >= l.id), ...(twin ? { is_ignored: true } : {}) })
    return m
  })
  // Код обращения / UTM / источник — от не считаемой сделки пары, если у считаемой своих нет
  // (своё = поля amoCRM: UTM, «Источник лида», ID объявления; канал чата — только если нет ничего).
  const F = cfg.fields
  const ownAttr = (l: Lead) => !!(fieldText(l, F.utm_source) || fieldText(l, F.utm_medium) || fieldEnum(l, F.lead_source) || fieldText(l, F.meta_ad_id))
  const byCrm = new Map(mapped.map((m) => [m.deal.crm_id, m]))
  for (const [keptId, ignId] of inheritFrom) {
    const k = byCrm.get(String(keptId))
    const g = byCrm.get(String(ignId))
    const kl = info.get(keptId)
    const gl = info.get(ignId)
    if (!k || !g || !kl || !gl || ownAttr(kl)) continue
    // У не считаемой только канал чата (без кода) — берём, лишь если у считаемой нет и его.
    if (!g.deal.utm_source && !g.deal.utm_medium) continue
    if (!ownAttr(gl) && (k.deal.utm_source || k.deal.utm_medium)) continue
    for (const f of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ad_id', 'demand_source_id', 'demand_source_fixed'] as const) {
      ;(k.deal as any)[f] = (g.deal as any)[f]
    }
  }
  // Клик CTWA — тоже к считаемой, если своего нет (независимо от UTM).
  for (const [keptId, ignId] of inheritFrom) {
    const k = byCrm.get(String(keptId))
    const g = byCrm.get(String(ignId))
    if (k && g && !k.deal.ctwa_clid && g.deal.ctwa_clid) Object.assign(k.deal, { ctwa_clid: g.deal.ctwa_clid, wa_phone: g.deal.wa_phone ?? k.deal.wa_phone })
  }
  const { data: saved, error } = await db
    .from('deals')
    .upsert(mapped.map((m) => m.deal), { onConflict: 'crm_id' })
    .select('id, crm_id')
  if (error) throw new Error(`deals: ${error.message}`)
  const idOf = new Map((saved ?? []).map((d: any) => [d.crm_id, d.id]))

  const dealIds = [...idOf.values()]
  for (let i = 0; i < dealIds.length; i += 200) {
    const { error: delErr } = await db.from('deal_stage_events').delete().in('deal_id', dealIds.slice(i, i + 200))
    if (delErr) throw new Error(`stage events delete: ${delErr.message}`)
  }
  const rows = mapped.flatMap((m) => m.events.map((e) => ({ deal_id: idOf.get(m.deal.crm_id), ...e })))
  for (let i = 0; i < rows.length; i += 1000) {
    const { error: insErr } = await db.from('deal_stage_events').insert(rows.slice(i, i + 1000))
    if (insErr) throw new Error(`stage events: ${insErr.message}`)
  }
  return { processed: tracked.length, skipped: leads.length - tracked.length }
}

async function fetchLeadsByIds(get: ReturnType<typeof amoClient>, ids: number[]) {
  const out: Lead[] = []
  for (let i = 0; i < ids.length; i += 50) {
    const r = await get('leads', { 'filter[id]': ids.slice(i, i + 50), with: 'loss_reason,contacts', limit: 250 })
    out.push(...(r?._embedded?.leads ?? []))
  }
  return out
}

// ------------------------------------------------------------------ handler
Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const expected = Deno.env.get('SYNC_KEY') ?? ''
  if (!expected || !safeEqual(req.headers.get('x-sync-key') ?? '', expected)) return json({ error: 'unauthorized' }, 401)
  const body = await req.json().catch(() => ({}))
  const mode = body.mode ?? 'incremental'

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: integ } = await db.from('integrations').select('*').eq('key', 'amocrm').single()
  if (!integ) return json({ error: 'amocrm integration row missing' }, 500)
  const cfg: Cfg = integ.config
  const get = amoClient(cfg.domain, Deno.env.get('AMO_TOKEN')!)
  const started = Math.floor(Date.now() / 1000)
  const stats: Record<string, unknown> = { mode }

  try {
    if (mode === 'events' || mode === 'leads') {
      const from = Math.floor(Date.parse(body.from ?? cfg.since) / 1000)
      const to = body.to ? Math.floor(Date.parse(body.to) / 1000) : started
      const page0 = Number(body.page ?? 1)
      const pages = Number(body.pages ?? 5)
      let page = page0
      let done = false
      let count = 0
      const ctx = mode === 'leads' ? await loadContext(db, get, cfg) : null
      for (; page < page0 + pages; page++) {
        const r =
          mode === 'events'
            ? await get('events', {
                'filter[type]': Array.isArray(body.types) && body.types.length ? body.types : EVENT_TYPES,
                'filter[created_at][from]': from,
                'filter[created_at][to]': to,
                limit: 100,
                page,
              })
            : await get('leads', {
                'filter[created_at][from]': from,
                'filter[created_at][to]': to,
                'order[id]': 'asc',
                with: 'loss_reason,contacts',
                limit: 250,
                page,
              })
        const items = r?._embedded?.[mode] ?? []
        count += items.length
        if (mode === 'events') await storeEvents(db, items)
        else await processLeads(db, items, cfg, ctx!)
        if (!r?._links?.next) {
          done = true
          break
        }
      }
      return json({ ok: true, mode, count, next_page: done ? null : page })
    }

    // Incremental: history and leads changed since the cursor (with overlap).
    const cursor = Number(integ.state?.cursor ?? started - 86400) - 600
    const changed = new Set<number>()
    let evCount = 0
    for (let page = 1; page < 200; page++) {
      const r = await get('events', {
        'filter[type]': EVENT_TYPES,
        'filter[created_at][from]': cursor,
        limit: 100,
        page,
      })
      const items = r?._embedded?.events ?? []
      evCount += items.length
      for (const row of await storeEvents(db, items)) changed.add(row.lead_id)
      if (!r?._links?.next) break
    }
    const leads = new Map<number, Lead>()
    for (let page = 1; page < 200; page++) {
      const r = await get('leads', { 'filter[updated_at][from]': cursor, with: 'loss_reason,contacts', limit: 250, page })
      for (const l of r?._embedded?.leads ?? []) leads.set(l.id, l)
      if (!r?._links?.next) break
    }
    // Новые отметки этапов тегами Polygram — пересчитать эти сделки.
    const { data: fresh } = await db.from('pg_stage_marks').select('lead_id').is('applied_at', null).not('lead_id', 'is', null).limit(500)
    const marked = [...new Set((fresh ?? []).map((m: any) => Number(m.lead_id)))]
    for (const id of marked) changed.add(id)
    const missing = [...changed].filter((id) => !leads.has(id))
    for (const l of await fetchLeadsByIds(get, missing)) leads.set(l.id, l)

    const ctx = await loadContext(db, get, cfg)
    const res = await processLeads(db, [...leads.values()], cfg, ctx)
    if (marked.length) await db.from('pg_stage_marks').update({ applied_at: new Date().toISOString() }).in('lead_id', marked).is('applied_at', null)
    Object.assign(stats, { events: evCount, leads: leads.size, pg_marks: marked.length, ...res })
    // Пачки перезагрузки WhatsApp (0042): 15+ сделок за ±5 мин — не новые заявки.
    const { data: reload } = await db.rpc('mark_reload_bursts', { days: 7 })
    if (reload) Object.assign(stats, { reload })
    // Клики сайта без кода → сделки по времени (0043). Ошибка здесь не должна ронять синхронизацию.
    try {
      Object.assign(stats, { site: await matchSiteClicks(db) })
    } catch (e) {
      Object.assign(stats, { site_error: (e as Error).message.slice(0, 200) })
    }
    // Polygram (0061) вместо Kelesu: сообщения WhatsApp Алматы и реклама → сделки. До диалогов и скорости ответа.
    try {
      const pgr = await syncPolygram(db, get, cfg)
      if (pgr) Object.assign(stats, { polygram: pgr })
    } catch (e) {
      Object.assign(stats, { polygram_error: (e as Error).message.slice(0, 200) })
    }
    // «Диалог состоялся» в amoCRM (0050). Ошибка здесь тоже не роняет синхронизацию.
    try {
      const dialog = await moveDialogs(db, get, cfg)
      if (dialog) Object.assign(stats, { dialog })
    } catch (e) {
      Object.assign(stats, { dialog_error: (e as Error).message.slice(0, 200) })
    }
    // Ответ клиента и диалог 3+ по сделкам (0052) — для игнора в Performance.
    try {
      const { data: dlg, error: dErr } = await db.rpc('refresh_deal_dialogs', { p_since: new Date(Date.now() - 86400e3).toISOString() })
      if (dErr) throw new Error(dErr.message)
      Object.assign(stats, { dialogs: dlg })
    } catch (e) {
      Object.assign(stats, { dialogs_error: (e as Error).message.slice(0, 200) })
    }
    // Скорость первого ответа (0059): рабочее окно 10–21 Алматы, автоответ Wazzup — отдельно.
    try {
      const { data: fr, error: fErr } = await db.rpc('refresh_first_response', { p_since: new Date(Date.now() - 86400e3).toISOString() })
      if (fErr) throw new Error(fErr.message)
      Object.assign(stats, { first_response: fr })
    } catch (e) {
      Object.assign(stats, { first_response_error: (e as Error).message.slice(0, 200) })
    }
    // WhatsApp Астаны из Cloud API → сделки (0055). Ошибка здесь не роняет синхронизацию.
    try {
      const wa = await matchWaInbound(db, get, cfg)
      if (wa) Object.assign(stats, { wa })
    } catch (e) {
      Object.assign(stats, { wa_error: (e as Error).message.slice(0, 200) })
    }
    // Meta CAPI (0051). Ошибка здесь не роняет синхронизацию.
    try {
      const capi = await sendCapi(db, cfg)
      if (capi) Object.assign(stats, { capi })
    } catch (e) {
      Object.assign(stats, { capi_error: (e as Error).message.slice(0, 200) })
    }
    await db
      .from('integrations')
      .update({
        state: { ...integ.state, cursor: started },
        last_run_at: new Date().toISOString(),
        last_ok_at: new Date().toISOString(),
        last_error: null,
        last_stats: stats,
      })
      .eq('key', 'amocrm')
    return json({ ok: true, ...stats })
  } catch (e) {
    const msg = (e as Error).message
    await db.from('integrations').update({ last_run_at: new Date().toISOString(), last_error: msg }).eq('key', 'amocrm')
    return json({ ok: false, error: msg, ...stats }, 500)
  }
})
