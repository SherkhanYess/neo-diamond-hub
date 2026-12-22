// Edge Function: хаб на Polygram (0062, владелец 13.12.2026 — «забудь про amo»).
// Вебхук polygram-hook — главный источник событий; здесь то, что вебхук сам не сделает:
//   1. контроль вебхука: диалог начался, а его сообщений нет — вебхук теряет сообщения; тогда разово
//      догружаем переписку через API Polygram и пишем тревогу в integrations.last_error;
//   2. этап «Диалог состоялся» — в Polygram: клиент ответил 3+ раза → запуск сценария Polygram
//      (POST /public/workflows/{id}/trigger). Сценарий сам смотрит текущий этап-тег и не двигает назад.
// Auth: заголовок x-sync-key = SYNC_KEY (pg_cron каждые 2 минуты). Настройки — integrations.key = 'polygram'.
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { messageGaps, dialogDue, triggerBody, inquiryDeal, chatStats, stageMarks, ladderStages, directLead, repeatMarks, REPEAT_CATEGORY } from '../_shared/analytics/polygramHub.js'
import { parseInquiry, ENTRIES } from '../_shared/inquiry.js'
import { apiMessageRow } from '../_shared/analytics/polygram.js'
import { cardFill } from '../_shared/analytics/pgCard.js'

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let x = 0
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return x === 0
}

function polygram(key: string) {
  return async function call(method: string, path: string, body?: unknown) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(`https://api.polygram.chat/api${path}`, {
        method,
        headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (res.status === 429) {
        await sleep(5000 * (attempt + 1))
        continue
      }
      const text = await res.text()
      let data: any = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = { raw: text.slice(0, 300) }
      }
      return { status: res.status, ok: res.ok, data }
    }
    return { status: 429, ok: false, data: { error: 'rate limited' } }
  }
}
type Call = ReturnType<typeof polygram>

// ------------------------------------------------------------------ 1. контроль вебхука
const BACKFILL_CONVS = 60
async function watchWebhook(db: SupabaseClient, api: Call, cfg: any, state: any) {
  const now = Date.now()
  const { data: convs, error } = await db
    .from('pg_conversations')
    .select('conversation_id, received_at, started')
    .eq('started', true)
    .gte('received_at', new Date(now - 6 * 3600e3).toISOString())
  if (error) throw new Error(`pg_conversations: ${error.message}`)
  const ids = (convs ?? []).map((c: any) => c.conversation_id)
  const withMsg = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('pg_messages').select('conversation_id').in('conversation_id', ids.slice(i, i + 200))
    for (const m of data ?? []) withMsg.add(m.conversation_id)
  }
  const { gaps, since } = messageGaps(convs ?? [], withMsg, now)
  if (!gaps.length) return { gaps: 0 }
  if (!cfg.backfill) return { gaps: gaps.length, since, backfill: 'off' }
  // Догружали эти диалоги меньше 30 минут назад, а сообщений так и нет (у Polygram их тоже нет) — не долбим API.
  const recent: Record<string, string> = Object.fromEntries(
    Object.entries(state.backfilled ?? {}).filter(([, t]) => now - Date.parse(t as string) < 30 * 60e3),
  ) as Record<string, string>
  state.backfilled = recent
  if (gaps.every((g) => recent[g])) return { gaps: gaps.length, since, backfill: 'recent' }
  for (const g of gaps) recent[g] = new Date(now).toISOString()
  // Вебхук терял сообщения с since: догружаем диалоги без сообщений и все, где переписка шла с часа до since.
  const from = new Date(Date.parse(since!) - 3600e3).toISOString()
  const { data: active } = await db.from('pg_messages').select('conversation_id').gte('at', from).limit(2000)
  const todo = [...new Set([...gaps, ...(active ?? []).map((m: any) => m.conversation_id)])].slice(0, BACKFILL_CONVS)
  const after = new Date(Date.parse(since!) - 10 * 60e3).toISOString()
  let fetched = 0
  let inserted = 0
  const errors: string[] = []
  for (const cid of todo) {
    const info = await api('GET', `/public/conversations/${cid}`)
    if (!info.ok) {
      errors.push(`${cid}: ${info.status}`)
      continue
    }
    if ((info.data?.last_message_at ?? '') < after) continue
    let cursor: string | null = null
    const rows: any[] = []
    for (let page = 0; page < 20; page++) {
      const q = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      const r = await api('GET', `/public/conversations/${cid}/messages?${q}`)
      if (!r.ok) {
        errors.push(`${cid} messages: ${r.status}`)
        break
      }
      for (const m of r.data?.items ?? []) {
        const at = m.sent_at ?? m.created_at
        if (!at || at < after || m.deleted) continue
        rows.push(apiMessageRow(m, info.data))
      }
      if (!r.data?.has_more) break
      cursor = r.data.next_cursor
    }
    fetched += rows.length
    if (rows.length) {
      const { data: ins, error: e } = await db
        .from('pg_messages')
        .upsert(rows, { onConflict: 'message_id', ignoreDuplicates: true })
        .select('message_id')
      if (e) errors.push(`${cid} db: ${e.message}`)
      inserted += ins?.length ?? 0
    }
  }
  return { gaps: gaps.length, since, convs: todo.length, fetched, inserted, ...(errors.length ? { errors: errors.slice(0, 3) } : {}) }
}

// ------------------------------------------------------------------ 2. «Диалог состоялся» в Polygram
const DIALOG_PER_RUN = 30
async function dialogStage(db: SupabaseClient, api: Call, cfg: any, _state: any) {
  const dc = cfg.dialog
  if (!dc?.enabled || !dc.workflow_id || !dc.since) return null
  const since = new Date(Math.max(Date.parse(dc.since), Date.now() - 3 * 86400e3)).toISOString()
  // Диалоги, где клиент писал после since; уже запущенные (или 5 неудач) — пропускаем.
  const { data: recent, error } = await db.from('pg_messages').select('conversation_id').eq('dir', 'in').gte('at', since).limit(5000)
  if (error) throw new Error(`pg_messages: ${error.message}`)
  const cids = [...new Set((recent ?? []).map((m: any) => m.conversation_id))]
  if (!cids.length) return { candidates: 0 }
  const done = new Set<string>()
  for (let i = 0; i < cids.length; i += 200) {
    const { data } = await db
      .from('pg_stage_triggers')
      .select('conversation_id, triggered_at, attempts')
      .eq('rule', 'dialog')
      .in('conversation_id', cids.slice(i, i + 200))
    for (const t of data ?? []) if (t.triggered_at || t.attempts >= 5) done.add(t.conversation_id)
  }
  const todo = cids.filter((c) => !done.has(c))
  let triggered = 0
  let notYet = 0
  const errors: string[] = []
  for (const cid of todo) {
    if (triggered + errors.length >= DIALOG_PER_RUN) break
    const { data: msgs } = await db.from('pg_messages').select('at, dir').eq('conversation_id', cid).order('at').order('message_id').limit(2000)
    const d = dialogDue(msgs ?? [], since)
    if (!d.due) {
      notYet++
      continue
    }
    const { data: conv } = await db.from('pg_conversations').select('conversation_id, contact_id, phone').eq('conversation_id', cid).maybeSingle()
    const body = conv ? triggerBody(conv, 'dialog') : null
    if (!body) continue
    // Бронь: два запуска одновременно не запустят сценарий дважды (у Polygram ещё и request_id).
    const { data: row } = await db.from('pg_stage_triggers').select('attempts, claimed_at, triggered_at').eq('conversation_id', cid).eq('rule', 'dialog').maybeSingle()
    if (row?.triggered_at) continue
    if (row && Date.now() - Date.parse(row.claimed_at) < 3 * 60e3 && row.attempts > 0) continue
    const claim = { conversation_id: cid, rule: 'dialog', contact_id: conv!.contact_id, replies: d.replies, dialog_at: d.dialog_at, claimed_at: new Date().toISOString(), attempts: (row?.attempts ?? 0) + 1 }
    const { error: cErr } = await db.from('pg_stage_triggers').upsert(claim, { onConflict: 'conversation_id,rule' })
    if (cErr) throw new Error(`pg_stage_triggers: ${cErr.message}`)
    const r = await api('POST', `/public/workflows/${dc.workflow_id}/trigger`, body)
    if (r.ok) {
      await db.from('pg_stage_triggers').update({ triggered_at: new Date().toISOString(), response: r.data, error: null }).eq('conversation_id', cid).eq('rule', 'dialog')
      triggered++
    } else {
      const msg = `${r.status}: ${JSON.stringify(r.data).slice(0, 250)}`
      // 404 (нет контакта) и 422 (нет диалога) повторять бессмысленно.
      const final = r.status === 404 || r.status === 422
      await db.from('pg_stage_triggers').update({ error: msg, ...(final ? { attempts: 5 } : {}) }).eq('conversation_id', cid).eq('rule', 'dialog')
      errors.push(`${cid}: ${msg}`)
    }
  }
  return { candidates: todo.length, triggered, not_yet: notYet, ...(errors.length ? { errors: errors.slice(0, 3) } : {}) }
}


// ------------------------------------------------------------------ 3. обращения без сделки amo (0064)
// Диалог WhatsApp, начатый клиентом, у которого amocrm-sync не нашёл сделку (not_found), — своё обращение
// 'pg:<диалог>' с источником из Polygram. Появилась сделка amo у этого номера — строка Polygram не считается.
const BRANDS = { neodiamond: '20000000-0000-0000-0000-000000000001', taena: '20000000-0000-0000-0000-000000000002' }
async function inquiries(db: SupabaseClient, api: Call, cfg: any, _state: any) {
  const ic = cfg.inquiries
  if (!ic?.enabled || !ic.since) return null
  const out: any = { created: 0, codes: 0, stats: 0, twins: 0, errors: [] as string[] }
  // Новые: не найдена сделка amo, строки ещё нет.
  // WhatsApp: диалог без сделки amo. Директ (с ic.direct_since): каждый диалог Instagram — своя строка,
  // сделка Директа из amo, если есть, перестаёт считаться (deal_superseded, 0073).
  const q = (channel: string, how: string[], since: string) => db
    .from('pg_conversations')
    .select('*')
    .eq('started', true)
    .eq('started_by', 'customer')
    .in('match_how', how)
    .is('lead_id', null)
    .ilike('channel_type', channel)
    .gte('received_at', since)
    .limit(200)
  // 'polygram' — диалог после cutover (0077): к amo не привязывался, строка хаба — единственная.
  const [wa, ig] = await Promise.all([q('whatsapp', ['not_found', 'polygram'], ic.since), ic.direct_since ? q('instagram', ['skip_channel'], ic.direct_since) : Promise.resolve({ data: [], error: null })])
  const convs = [...(wa.data ?? []), ...(ig.data ?? [])]
  const error = wa.error ?? ig.error
  if (error) throw new Error(`pg_conversations: ${error.message}`)
  const ids = (convs ?? []).map((c: any) => c.conversation_id)
  const have = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('deals').select('pg_conversation_id').like('crm_id', 'pg:%').in('pg_conversation_id', ids.slice(i, i + 200))
    for (const d of data ?? []) have.add(d.pg_conversation_id)
  }
  for (const c of (convs ?? []).filter((x: any) => !have.has(x.conversation_id))) {
    try {
      if (/instagram/i.test(c.channel_type ?? '') && Date.parse(c.first_message_at ?? c.received_at) < Date.parse(ic.direct_since)) continue
      const { data: msgs } = await db.from('pg_messages').select('at, dir, bot').eq('conversation_id', c.conversation_id).order('at').limit(2000)
      const { inquiry, ...deal } = inquiryDeal(c, msgs ?? [], parseInquiry, BRANDS) as any
      // После cutover: новый ли клиент — по прошлым диалогам и сделкам человека (как «первая сделка контакта» в amo).
      if (c.match_how === 'polygram' || (cfg.cutover && Date.parse(c.first_message_at ?? '') >= Date.parse(cfg.cutover))) {
        const { data: isNew, error: uErr } = await db.rpc('pg_conv_is_new', { p_conv: c.conversation_id })
        if (uErr) throw new Error(`pg_conv_is_new: ${uErr.message}`)
        deal.is_unique = isNew !== false
      }
      const { error: e } = await db.from('deals').insert(deal)
      if (e) throw new Error(`deals: ${e.message}`)
      out.created++
      if (/instagram/i.test(c.channel_type ?? '')) out.direct = (out.direct ?? 0) + (await supersedeDirect(db, c, deal.crm_id))
      if (inquiry?.code && inquiry.kind !== 'none') {
        const { error: qe } = await db.from('crm_inquiries').upsert(
          { pg_conversation_id: c.conversation_id, lead_id: null, at: deal.created_at, channel: 'whatsapp', ...inquiry },
          { onConflict: 'pg_conversation_id', ignoreDuplicates: true },
        )
        if (qe) out.errors.push(`${c.conversation_id} inquiry: ${qe.message}`)
        else out.codes++
      }
    } catch (e) {
      out.errors.push(`${c.conversation_id}: ${(e as Error).message.slice(0, 200)}`)
    }
  }
  // Живые строки Polygram за 7 дней: переписка → скорость ответа; сделка amo у номера → не считаем.
  const { data: rows } = await db
    .from('deals')
    .select('id, pg_conversation_id, wa_phone, created_at, is_ignored, first_reply_at, reply_at, dialog_at, first_in_at, bot_reply_at')
    .not('pg_conversation_id', 'is', null)
    .like('crm_id', 'pg:%')
    .eq('is_ignored', false)
    .gte('created_at', new Date(Date.now() - 7 * 86400e3).toISOString())
  for (const r of rows ?? []) {
    if (r.wa_phone) {
      const until = new Date(Date.parse(r.created_at) + 3 * 86400e3).toISOString()
      const { data: amo } = await db
        .from('deals')
        .select('crm_id')
        .eq('wa_phone', r.wa_phone)
        .is('pg_conversation_id', null)
        .gte('created_at', new Date(Date.parse(r.created_at) - 3600e3).toISOString())
        .lte('created_at', until)
        .limit(1)
      if (amo?.length) {
        await db.from('deals').update({ is_ignored: true }).eq('id', r.id)
        out.twins++
        continue
      }
    }
    const { data: msgs } = await db.from('pg_messages').select('at, dir, bot').eq('conversation_id', r.pg_conversation_id).order('at').limit(2000)
    const st = chatStats(msgs ?? [])
    const changed = (Object.keys(st) as (keyof typeof st)[]).some((k) => (st[k] ?? null) !== (r as any)[k] && !(k.startsWith('first_response') && (r as any)[k] === undefined))
    if (changed) {
      await db.from('deals').update(st).eq('id', r.id)
      out.stats++
    }
  }
  out.site = await siteRows(db, api, cfg)
  return { ...out, errors: out.errors.slice(0, 3) }
}

// Заявка с сайта после cutover (0077): сделку amo не создаём. site_leads → строка хаба: 'pg:<диалог>', если сайт
// успел отправить клиенту шаблон через Polygram (тот же человек — этапы и карточка лягут на неё), иначе 'site:<id>'.
async function siteRows(db: SupabaseClient, api: Call, cfg: any) {
  if (!cfg.cutover) return null
  const { data: leads, error } = await db
    .from('site_leads')
    .select('id, source, type, code, phone, payload, created_at')
    .gte('created_at', cfg.cutover)
    .is('deal_crm_id', null)
    .is('lead_id', null)
    .not('phone', 'is', null)
    .order('created_at')
    .limit(50)
  if (error) throw new Error(`site_leads: ${error.message}`)
  const out = { created: 0, waiting: 0, errors: [] as string[] }
  for (const l of leads ?? []) {
    try {
      const digits = String(l.phone).replace(/\D/g, '')
      const t = Date.parse(l.created_at)
      const { data: cs } = await db
        .from('pg_conversations')
        .select('*')
        .eq('phone', digits)
        .eq('started_by', 'business')
        .gte('first_message_at', new Date(t - 10 * 60e3).toISOString())
        .lte('first_message_at', new Date(t + 2 * 3600e3).toISOString())
        .order('first_message_at')
        .limit(1)
      const conv = cs?.[0] ?? null
      if (!conv && Date.now() - t < 60 * 60e3) {
        out.waiting++
        continue
      }
      const u = l.payload?.utm ?? {}
      let isUnique = true
      if (conv) {
        const { data } = await db.rpc('pg_conv_is_new', { p_conv: conv.conversation_id })
        isUnique = data !== false
      } else {
        const { data } = await db.from('deals').select('crm_id').eq('wa_phone', digits).lt('created_at', l.created_at).limit(1)
        isUnique = !data?.length
      }
      const branch = l.payload?.city === 'astana' ? 'ЖК Атлант' : l.payload?.city === 'almaty' ? 'Есентай Сити' : null
      const { data: br } = branch ? await db.from('branches').select('id').eq('name', branch).limit(1) : { data: null }
      const deal: any = {
        crm_id: conv ? `pg:${conv.conversation_id}` : `site:${l.id}`,
        pg_conversation_id: conv?.conversation_id ?? null,
        pg_contact_id: conv?.contact_id ?? null,
        brand_id: l.payload?.brand === 'taena' ? BRANDS.taena : BRANDS.neodiamond,
        created_at: l.created_at,
        utm_source: u.utm_source ?? null, utm_medium: u.utm_medium ?? null, utm_campaign: u.utm_campaign ?? null,
        utm_content: u.utm_content ?? null, utm_term: u.utm_term ?? null,
        wa_phone: digits, is_repeat: false, is_unique: isUnique, is_ignored: false,
        ...(br?.[0]?.id ? { branch_id: br[0].id } : {}),
      }
      const { error: e } = await db.from('deals').upsert(deal, { onConflict: 'crm_id', ignoreDuplicates: true })
      if (e) throw new Error(`deals: ${e.message}`)
      await db.from('site_leads').update({ deal_crm_id: deal.crm_id }).eq('id', l.id)
      if (conv && l.code) {
        const q = parseInquiry(l.code, null)
        await db.from('crm_inquiries').upsert(
          { pg_conversation_id: conv.conversation_id, lead_id: null, at: l.created_at, channel: 'site', kind: q.kind, code: q.code, brand: q.brand, entry: q.entry, type: q.type, page: q.page, utm: q.utm ?? u },
          { onConflict: 'pg_conversation_id', ignoreDuplicates: true },
        )
      }
      // Карточка Polygram: источник заявки — тем же сценарием, что у обращений.
      if (conv?.contact_id && cfg.cards?.workflow_id) {
        const { data: row } = await db.from('deals').select('converter_id').eq('crm_id', deal.crm_id).maybeSingle()
        const { data: cv } = row?.converter_id ? await db.from('converters').select('name').eq('id', row.converter_id).maybeSingle() : { data: null }
        const base = cardFill({ channelType: 'WHATSAPP', channelName: conv.channel_name, channelId: conv.channel_id, converterName: cv?.name ?? null,
          utmSource: deal.utm_source, utmMedium: deal.utm_medium, utmCampaign: deal.utm_campaign, utmContent: deal.utm_content, entries: ENTRIES })
        const payload = { ...base, istochnik: `${l.type === 'hint' ? 'Заявка с сайта (намёк)' : 'Заявка с формы на сайте'}: ${base.istochnik}` }
        const key = `lead:site:${l.id}`
        await db.from('pg_card_fills').upsert({ conversation_id: key, contact_id: conv.contact_id, payload, claimed_at: new Date().toISOString(), attempts: 1 }, { onConflict: 'conversation_id' })
        const r = await api('POST', `/public/workflows/${cfg.cards.workflow_id}/trigger`, { contact: { id: String(conv.contact_id) }, request_id: `src:${key}`, data: payload })
        await db.from('pg_card_fills').update(r.ok ? { triggered_at: new Date().toISOString(), response: r.data } : { error: `${r.status}: ${JSON.stringify(r.data).slice(0, 200)}` }).eq('conversation_id', key)
      }
      out.created++
    } catch (e) {
      out.errors.push(`${l.id}: ${(e as Error).message.slice(0, 200)}`)
    }
  }
  return { ...out, errors: out.errors.slice(0, 3) }
}

// ------------------------------------------------------------------ 4. этапы из тегов Polygram (0065)
// tag.added «Первичная продажа» → pg_stage_marks. Сделкам amo этапы вливает amocrm-sync (applied_at),
// обращениям Polygram без amo — здесь: этап и ступени ниже (без «Продажи» — она в deals.sale_at, 0069).
async function marks(db: SupabaseClient, _api: Call, cfg: any, state: any) {
  const mc = cfg.marks
  if (!mc?.enabled) return null
  // Первый проход — с mc.since; дальше последние 3 дня.
  const from = state.marks_full ? new Date(Date.now() - 3 * 86400e3).toISOString() : mc.since
  const evs: any[] = []
  for (let off = 0; ; off += 1000) {
    const { data, error } = await db
      .from('pg_events')
      .select('id, occurred_at, contact_id, payload')
      .eq('type', 'tag.added')
      .gte('occurred_at', from)
      .order('occurred_at')
      .range(off, off + 999)
    if (error) throw new Error(`pg_events: ${error.message}`)
    evs.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  const events = evs.map((e: any) => ({
    id: e.id,
    at: e.occurred_at,
    tag: e.payload?.tag,
    category: e.payload?.category,
    contact_id: e.payload?.contact_id ?? e.contact_id,
    conversation_ids: e.payload?.conversation_ids ?? [],
  }))
  // Отметка без сделки ищет её каждый проход: тег нередко ставят раньше, чем появляется сделка.
  const ids = events.map((e) => e.id)
  const linked = new Map<string, boolean>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('pg_stage_marks').select('event_id, lead_id, pg_crm_id').in('event_id', ids.slice(i, i + 200))
    if (error) throw new Error(`pg_stage_marks: ${error.message}`)
    for (const r of data ?? []) linked.set(r.event_id, !!(r.lead_id || r.pg_crm_id))
  }
  const todo = events.filter((e) => !linked.get(e.id))
  const contacts = [...new Set(todo.map((e) => e.contact_id).filter(Boolean))]
  const convs: any[] = []
  for (let i = 0; i < contacts.length; i += 100) {
    const { data, error } = await db.from('pg_conversations').select('*').in('contact_id', contacts.slice(i, i + 100))
    if (error) throw new Error(`pg_conversations: ${error.message}`)
    convs.push(...(data ?? []))
  }
  // Директ: хаб не пишет сделку в диалог Instagram — находим её по времени первого сообщения.
  const igPg = new Set<string>()
  {
    const ids = convs.filter((c) => c.channel_type === 'INSTAGRAM').map((c) => 'pg:' + c.conversation_id)
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await db.from('deals').select('crm_id').in('crm_id', ids.slice(i, i + 200))
      for (const d of data ?? []) igPg.add(d.crm_id.slice(3))
    }
  }
  for (const c of convs) {
    if (c.lead_id || c.channel_type !== 'INSTAGRAM' || c.started_by !== 'customer' || igPg.has(c.conversation_id)) continue
    const t = Date.parse(c.first_inbound_at ?? c.first_message_at ?? '')
    if (!t) continue
    const { data } = await db.from('crm_lead_first_in').select('lead_id, at, origin')
      .gte('at', new Date(t - 60e3).toISOString()).lte('at', new Date(t + 60e3).toISOString())
    c.lead_id = directLead(c, data ?? [])
  }
  const pgDeals = new Map<string, string>()
  const convIds = convs.map((c) => c.conversation_id)
  for (let i = 0; i < convIds.length; i += 200) {
    const { data } = await db.from('deals').select('crm_id, pg_conversation_id').eq('is_ignored', false).like('crm_id', 'pg:%').in('pg_conversation_id', convIds.slice(i, i + 200))
    for (const d of data ?? []) pgDeals.set(d.pg_conversation_id, d.crm_id)
  }
  const out: any = { new: 0, relinked: 0, amo: 0, pg: 0, none: 0, created: 0, pg_events: 0, sales: null as any }
  // Встреча или продажа у клиента, с которым переписку начали мы (он позвонил или пришёл): заводим обращение.
  const isDeal = (r: any) => ['Встреча назначена', 'Встреча состоялась', 'Продажа'].includes(r.stage_name)
  for (const r of stageMarks(todo, convs, pgDeals).filter((x: any) => !x.lead_id && !x.pg_crm_id && isDeal(x))) {
    const c = convs.find((x) => x.contact_id === r.contact_id && x.channel_type === 'WHATSAPP' && x.started_by === 'business' && x.match_how === 'not_found')
    if (!c || pgDeals.has(c.conversation_id)) continue
    const { data: msgs } = await db.from('pg_messages').select('at, dir, bot').eq('conversation_id', c.conversation_id).order('at').limit(2000)
    const { inquiry: _q, ...deal } = inquiryDeal(c, msgs ?? [], parseInquiry, BRANDS) as any
    const { error } = await db.from('deals').upsert(deal, { onConflict: 'crm_id', ignoreDuplicates: true })
    if (error) throw new Error(`deals: ${error.message}`)
    pgDeals.set(c.conversation_id, deal.crm_id)
    out.created++
  }
  // Повторные продажи: заходы постоянного клиента — свои строки 'pgr:…' (0074).
  const repeat = await repeatRows(db, events.filter((e) => e.category === REPEAT_CATEGORY), linked, convs)
  out.repeat = repeat.created
  const rows = [...repeat.marks, ...stageMarks(todo, convs, pgDeals)].filter((r: any) => !linked.has(r.event_id) || r.lead_id || r.pg_crm_id)
  if (rows.length) {
    const { error } = await db.from('pg_stage_marks').upsert(rows, { onConflict: 'event_id' })
    if (error) throw new Error(`pg_stage_marks: ${error.message}`)
  }
  for (const r of rows) {
    if (linked.has(r.event_id)) out.relinked++
    else out.new++
    if (r.lead_id) out.amo++
    else if (r.pg_crm_id) out.pg++
    else out.none++
  }
  state.marks_full = true
  // Обращения Polygram без amo: этапы пишем сами.
  const { data: pend } = await db.from('pg_stage_marks').select('event_id, pg_crm_id, stage_name, at').is('applied_at', null).not('pg_crm_id', 'is', null).eq('backfill', false).limit(500)
  if (pend?.length) {
    const { data: stages } = await db.from('funnel_stages').select('id, name, sort_order, is_sale')
    const stageId = new Map((stages ?? []).map((s: any) => [s.name, s.id]))
    const crmIds = [...new Set(pend.map((p: any) => p.pg_crm_id))]
    const { data: deals } = await db.from('deals').select('id, crm_id').in('crm_id', crmIds)
    const dealOf = new Map((deals ?? []).map((d: any) => [d.crm_id, d.id]))
    const evRows: any[] = []
    for (const p of pend) {
      const deal = dealOf.get(p.pg_crm_id)
      if (!deal) continue
      for (const name of ladderStages(p.stage_name, stages ?? [])) evRows.push({ deal_id: deal, stage_id: stageId.get(name), entered_at: p.at })
    }
    // Самая ранняя отметка на ступень: сортируем, дубли (deal, stage) пропускает уникальный ключ.
    evRows.sort((a, b) => a.entered_at.localeCompare(b.entered_at))
    for (const r of evRows) {
      const { error } = await db.from('deal_stage_events').upsert(r, { onConflict: 'deal_id,stage_id', ignoreDuplicates: true })
      if (error) throw new Error(`deal_stage_events: ${error.message}`)
      out.pg_events++
    }
    await db.from('pg_stage_marks').update({ applied_at: new Date().toISOString() }).in('event_id', pend.map((p: any) => p.event_id))
  }
  // Директ: отметки заменённых сделок amo — на строку Polygram (0073).
  const { data: relinked } = await db.rpc('relink_superseded_marks')
  out.relinked += relinked ?? 0
  const { data: carried } = await db.rpc('carry_superseded')
  out.carried = carried ?? 0
  // Постоянные клиенты: обращение того, кто уже покупал (0074).
  const { data: rep, error: rErr } = await db.rpc('refresh_repeat_clients')
  if (rErr) throw new Error(`refresh_repeat_clients: ${rErr.message}`)
  out.repeat_clients = rep ?? 0
  // Продажи: тег «Сделка успешна», сумма — из заказа Битрикса (0069).
  const { data: sales, error: sErr } = await db.rpc('sync_pg_sales')
  if (sErr) throw new Error(`sync_pg_sales: ${sErr.message}`)
  out.sales = sales
  return out
}


// Заходы постоянных клиентов (0074): отметки «Повторных продаж» → строки 'pgr:<контакт>:<дата>'.
async function repeatRows(db: SupabaseClient, evs: any[], linked: Map<string, boolean>, convs: any[]) {
  const fresh = evs.filter((e) => !linked.has(e.id))
  const contacts = [...new Set(fresh.map((e) => e.contact_id).filter(Boolean))]
  const marks: any[] = []
  let created = 0
  for (const cid of contacts) {
    const { data: rows } = await db.from('deals').select('crm_id, created_at, sale_at').like('crm_id', `pgr:${cid}:%`).order('created_at')
    const { data: closes } = await db.from('pg_events').select('occurred_at').eq('type', 'tag.added').eq('contact_id', cid).eq('payload->>category', REPEAT_CATEGORY).eq('payload->>tag', 'Закрыто не реализовано')
    const cycles = (rows ?? []).map((r: any) => ({ crm_id: r.crm_id, created_at: new Date(r.created_at).toISOString(), closed: !!r.sale_at || (closes ?? []).some((c: any) => c.occurred_at >= r.created_at) }))
    const all = evs.filter((e) => e.contact_id === cid)
    const r = repeatMarks(cid, all, cycles)
    for (const c of r.created) {
      const conv = convs.filter((x) => x.contact_id === cid).sort((a, b) => String(b.first_message_at).localeCompare(String(a.first_message_at)))[0]
      const { error } = await db.from('deals').upsert({
        crm_id: c.crm_id, pg_contact_id: cid, pg_conversation_id: conv?.conversation_id ?? null, brand_id: BRANDS.neodiamond,
        created_at: c.created_at, utm_source: 'none', utm_medium: 'repeat', wa_phone: conv?.phone ?? null,
        is_repeat: true, is_unique: true, is_ignored: false,
      }, { onConflict: 'crm_id', ignoreDuplicates: true })
      if (error) throw new Error(`deals pgr: ${error.message}`)
      created++
    }
    marks.push(...r.marks.filter((m: any) => !linked.has(m.event_id)))
  }
  return { marks, created }
}

// Сделка Директа из amo по тому же первому сообщению (±30 с) — больше не считается: обращение теперь из Polygram.
async function supersedeDirect(db: SupabaseClient, c: any, by: string) {
  const t = Date.parse(c.first_inbound_at ?? c.first_message_at ?? '')
  if (!t) return 0
  const { data } = await db.from('crm_lead_first_in').select('lead_id, at, origin').gte('at', new Date(t - 60e3).toISOString()).lte('at', new Date(t + 60e3).toISOString())
  const lead = directLead(c, data ?? [])
  if (!lead) return 0
  await db.from('deal_superseded').upsert({ crm_id: String(lead), by_crm_id: by }, { onConflict: 'crm_id' })
  await db.from('deals').update({ is_ignored: true }).eq('crm_id', String(lead))
  return 1
}

// ------------------------------------------------------------------ 5. ответственный за диалог (0072)
// Менеджер в хабе — на кого назначен чат в Polygram. Публичный API отдаёт его в диалоге; читаем диалоги
// сделок за 45 дней не чаще раза в 3 часа на диалог, порциями.
const ASSIGNEE_BATCH = 40
async function assignees(db: SupabaseClient, api: Call) {
  const since = new Date(Date.now() - 45 * 86400e3).toISOString()
  const stale = new Date(Date.now() - 3 * 3600e3).toISOString()
  const { data: convs, error } = await db
    .from('pg_conversations')
    .select('conversation_id, contact_id, assignee')
    .gte('first_message_at', since)
    .or(`assignee_at.is.null,assignee_at.lt.${stale}`)
    .order('assignee_at', { ascending: true, nullsFirst: true })
    .limit(ASSIGNEE_BATCH)
  if (error) throw new Error(`pg_conversations: ${error.message}`)
  const out = { checked: 0, changed: 0 }
  for (const c of convs ?? []) {
    const r = await api('GET', `/public/conversations/${c.conversation_id}`)
    if (!r.ok) continue
    out.checked++
    const name = r.data?.assignee?.name ?? null
    await db.from('pg_conversations').update({ assignee: name, assignee_at: new Date().toISOString() }).eq('conversation_id', c.conversation_id)
    if (name !== c.assignee && c.contact_id) {
      await db.rpc('touch_pg_contact', { p_contact: c.contact_id })
      out.changed++
    }
  }
  return out
}

// ------------------------------------------------------------------ 6. источник в карточку Polygram (0075)
// Kelesu/хаб писали источник в сделку amo; в карточке Polygram «Конвертер» никто не заполнял (аудит 23.12.2026).
// Обращение старше 15 минут (хаб успел разобрать код и объявление) → сценарий cfg.cards.workflow_id с данными;
// сценарий шлёт их в polygram-card с текущими значениями полей и пишет ответ — только в пустые поля.
const CARDS_PER_RUN = 40
async function cardFills(db: SupabaseClient, api: Call, cfg: any, _state: any) {
  const cc = cfg.cards
  if (!cc?.enabled || !cc.workflow_id || !cc.since) return null
  const ripe = new Date(Date.now() - 15 * 60e3).toISOString()
  const { data: convs, error } = await db
    .from('pg_conversations')
    .select('conversation_id, contact_id, channel_type, channel_name, channel_id, ad_id, lead_id, first_text, first_message_at')
    .eq('started', true)
    .eq('started_by', 'customer')
    .gte('first_message_at', cc.since)
    .lte('received_at', ripe)
    .not('contact_id', 'is', null)
    .order('first_message_at', { ascending: false })
    .limit(1500)
  if (error) throw new Error(`pg_conversations: ${error.message}`)
  const ids = (convs ?? []).map((c: any) => c.conversation_id)
  const done = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('pg_card_fills').select('conversation_id, triggered_at, attempts, claimed_at').in('conversation_id', ids.slice(i, i + 200))
    for (const f of data ?? []) {
      if (f.triggered_at || f.attempts >= 5 || Date.now() - Date.parse(f.claimed_at) < 10 * 60e3) done.add(f.conversation_id)
    }
  }
  const todo = (convs ?? []).filter((c: any) => !done.has(c.conversation_id))
  const { data: cvs } = await db.from('converters').select('id, name')
  const convName = new Map((cvs ?? []).map((x: any) => [x.id, x.name]))
  const out = { candidates: todo.length, triggered: 0, skipped: 0, waiting: 0, errors: [] as string[] }
  for (const c of todo) {
    if (out.triggered + out.errors.length >= CARDS_PER_RUN) break
    try {
      const or = [`pg_conversation_id.eq.${c.conversation_id}`, ...(c.lead_id ? [`crm_id.eq.${c.lead_id}`] : [])].join(',')
      const { data: ds } = await db.from('deals').select('crm_id, is_ignored, converter_id, ad_id, utm_source, utm_medium, utm_campaign, utm_content').or(or)
      const deal = (ds ?? []).sort((a: any, b: any) => Number(!!a.is_ignored) - Number(!!b.is_ignored))[0] ?? null
      if (!deal && Date.now() - Date.parse(c.first_message_at) < 3 * 3600e3) {
        out.waiting++
        continue
      }
      const adId = deal?.ad_id ?? c.ad_id ?? null
      let adName: string | null = null
      if (adId) {
        const { data: ad } = await db.from('ad_entities').select('name').eq('external_id', String(adId)).limit(1)
        adName = ad?.[0]?.name ?? null
      }
      const converterName = deal?.converter_id ? convName.get(deal.converter_id) ?? null : null
      let firstText = c.first_text ?? null
      if (!adId && !firstText && (!converterName || converterName === 'WhatsApp') && /whatsapp/i.test(c.channel_type ?? '')) {
        const r = await api('GET', `/public/conversations/${c.conversation_id}/messages?limit=10`)
        firstText = (r.data?.items ?? []).find((m: any) => m.direction === 'inbound' && m.text)?.text ?? null
      }
      const payload = cardFill({
        channelType: c.channel_type, channelName: c.channel_name, channelId: c.channel_id, converterName, adId, adName,
        utmSource: deal?.utm_source, utmMedium: deal?.utm_medium, utmCampaign: deal?.utm_campaign, utmContent: deal?.utm_content,
        firstText, entries: ENTRIES,
      })
      const claim = { conversation_id: c.conversation_id, contact_id: c.contact_id, payload, claimed_at: new Date().toISOString() }
      const { data: prev } = await db.from('pg_card_fills').select('attempts').eq('conversation_id', c.conversation_id).maybeSingle()
      await db.from('pg_card_fills').upsert({ ...claim, attempts: (prev?.attempts ?? 0) + 1 }, { onConflict: 'conversation_id' })
      if (!Object.keys(payload).length) {
        await db.from('pg_card_fills').update({ triggered_at: new Date().toISOString(), response: { skipped: 'nothing' } }).eq('conversation_id', c.conversation_id)
        out.skipped++
        continue
      }
      const r = await api('POST', `/public/workflows/${cc.workflow_id}/trigger`, {
        contact: { id: String(c.contact_id) }, request_id: `src:${c.conversation_id}`, data: payload,
      })
      if (r.ok) {
        await db.from('pg_card_fills').update({ triggered_at: new Date().toISOString(), response: r.data, error: null }).eq('conversation_id', c.conversation_id)
        out.triggered++
      } else {
        const msg = `${r.status}: ${JSON.stringify(r.data).slice(0, 250)}`
        const final = r.status === 404 || r.status === 422
        await db.from('pg_card_fills').update({ error: msg, ...(final ? { attempts: 5 } : {}) }).eq('conversation_id', c.conversation_id)
        out.errors.push(`${c.conversation_id}: ${msg}`)
      }
    } catch (e) {
      out.errors.push(`${c.conversation_id}: ${(e as Error).message.slice(0, 200)}`)
    }
  }
  await siteFormCards(db, api, cc, convName, out)
  return { ...out, errors: out.errors.slice(0, 3) }
}

// Заявка с формы сайта (намёк, конструктор) создаёт сделку amo, а в Polygram появляется только чат с нашим
// шаблоном — без источника. Телефон берём из контакта сделки amo, карточку заполняем тем же сценарием.
async function siteFormCards(db: SupabaseClient, api: Call, cc: any, convName: Map<string, string>, out: any) {
  const since = cc.forms_since ?? '2026-12-17T00:00:00Z'
  const { data: leads } = await db
    .from('deals')
    .select('crm_id, created_at, converter_id, branch_id, utm_source, utm_medium, utm_campaign, utm_content')
    .gte('created_at', since)
    .eq('is_ignored', false)
    .in('utm_medium', ['site', 'hint'])
    .limit(200)
  const amoTok = Deno.env.get('AMO_TOKEN')
  if (!amoTok) return
  const dom = Deno.env.get('AMO_DOMAIN') ?? 'neodiamondkz'
  const amo = async (path: string) => {
    const r = await fetch(`https://${dom}.amocrm.ru/api/v4/${path}`, { headers: { Authorization: `Bearer ${amoTok}` } })
    return r.ok && r.status !== 204 ? await r.json() : null
  }
  const { data: brs } = await db.from('branches').select('id, name')
  const cityOf = new Map((brs ?? []).map((b: any) => [b.id, b.name === 'ЖК Атлант' ? 'Астана' : b.name === 'Есентай Сити' ? 'Алматы' : null]))
  for (const d of (leads ?? []).filter((x: any) => /^\d+$/.test(x.crm_id))) {
    if (out.triggered + out.errors.length >= CARDS_PER_RUN) return
    const key = `lead:${d.crm_id}`
    const { data: chat } = await db.from('pg_conversations').select('conversation_id').eq('lead_id', Number(d.crm_id)).eq('started_by', 'customer').limit(1)
    if (chat?.length) continue // клиент написал сам — карточку заполнит обычный путь
    const { data: f } = await db.from('pg_card_fills').select('triggered_at, attempts, claimed_at').eq('conversation_id', key).maybeSingle()
    if (f?.triggered_at || (f?.attempts ?? 0) >= 12 || (f && Date.now() - Date.parse(f.claimed_at) < 60 * 60e3)) continue
    try {
      const lead = await amo(`leads/${d.crm_id}?with=contacts`)
      const cid = lead?._embedded?.contacts?.[0]?.id
      const contact = cid ? await amo(`contacts/${cid}`) : null
      const phone = (contact?.custom_fields_values ?? []).find((x: any) => x.field_code === 'PHONE')?.values?.[0]?.value
      const digits = String(phone ?? '').replace(/\D/g, '')
      const { data: hint } = await db.from('site_leads').select('type').eq('lead_id', Number(d.crm_id)).limit(1)
      const converterName = d.converter_id ? convName.get(d.converter_id) ?? null : null
      const base = cardFill({ channelType: 'WHATSAPP', converterName, utmSource: d.utm_source, utmMedium: d.utm_medium === 'hint' ? 'site' : d.utm_medium, utmCampaign: d.utm_campaign, utmContent: d.utm_content, entries: ENTRIES })
      const payload: any = {
        ...(base.konverter ? { konverter: base.konverter } : {}),
        istochnik: hint?.length ? `Заявка с сайта (намёк): ${base.istochnik}` : `Заявка с формы на сайте: ${base.istochnik}`,
        ...(cityOf.get(d.branch_id) ? { gorod: cityOf.get(d.branch_id) } : {}),
      }
      await db.from('pg_card_fills').upsert({ conversation_id: key, contact_id: null, payload, claimed_at: new Date().toISOString(), attempts: (f?.attempts ?? 0) + 1 }, { onConflict: 'conversation_id' })
      if (digits.length < 10) {
        await db.from('pg_card_fills').update({ error: 'нет телефона в amo', attempts: 12 }).eq('conversation_id', key)
        continue
      }
      let r = await api('POST', `/public/workflows/${cc.workflow_id}/trigger`, { contact: { phone: digits }, request_id: `src:${key}`, data: payload })
      if (r.status === 409) {
        // У номера несколько контактов (импорт + чат — Polygram их не склеивает): берём контакт со свежей перепиской.
        const { data: pc } = await db.from('pg_conversations').select('contact_id').eq('phone', digits).not('contact_id', 'is', null).order('first_message_at', { ascending: false }).limit(1)
        if (pc?.[0]?.contact_id) r = await api('POST', `/public/workflows/${cc.workflow_id}/trigger`, { contact: { id: String(pc[0].contact_id) }, request_id: `src:${key}`, data: payload })
      }
      if (r.ok) {
        await db.from('pg_card_fills').update({ triggered_at: new Date().toISOString(), contact_id: r.data?.contact_id ?? null, response: r.data, error: null }).eq('conversation_id', key)
        out.forms = (out.forms ?? 0) + 1
        out.triggered++
      } else {
        // 404/422 — шаблон ещё не создал контакт в Polygram; повторим через час, до 12 раз.
        await db.from('pg_card_fills').update({ error: `${r.status}: ${JSON.stringify(r.data).slice(0, 200)}` }).eq('conversation_id', key)
      }
    } catch (e) {
      out.errors.push(`${key}: ${(e as Error).message.slice(0, 200)}`)
    }
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const expected = Deno.env.get('SYNC_KEY') ?? ''
  if (!expected || !safeEqual(req.headers.get('x-sync-key') ?? '', expected)) return json({ error: 'unauthorized' }, 401)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: integ } = await db.from('integrations').select('*').eq('key', 'polygram').single()
  if (!integ) return json({ error: 'polygram integration row missing' }, 500)
  const cfg = integ.config ?? {}
  if (!cfg.enabled) return json({ skipped: 'disabled' })
  const key = Deno.env.get('POLYGRAM_API_KEY')
  if (!key) return json({ error: 'no POLYGRAM_API_KEY' }, 500)
  const api = polygram(key)
  const stats: Record<string, unknown> = {}
  const problems: string[] = []
  const state = integ.state ?? {}
  for (const [name, fn] of [['webhook', watchWebhook], ['dialog', dialogStage], ['inquiries', inquiries], ['marks', marks], ['assignees', (d: any, a: any) => assignees(d, a)], ['cards', cardFills]] as const) {
    try {
      stats[name] = await fn(db, api, cfg, state)
    } catch (e) {
      stats[name] = { error: (e as Error).message.slice(0, 300) }
      problems.push(`${name}: ${(e as Error).message.slice(0, 200)}`)
    }
  }
  const w: any = stats.webhook
  if (w?.gaps && w.backfill !== 'recent') problems.unshift(`Вебхук Polygram терял сообщения с ${w.since}: диалогов без сообщений ${w.gaps}, догружено ${w.inserted ?? 0}`)
  const at = new Date().toISOString()
  await db
    .from('integrations')
    .update({ state, last_run_at: at, last_stats: stats, last_error: problems.length ? problems.join(' | ').slice(0, 1000) : null, ...(problems.length ? {} : { last_ok_at: at }) })
    .eq('key', 'polygram')
  return json(stats)
})
