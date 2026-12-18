// Производство Битрикс24 → Polygram (владелец 18.12.2026). Только чтение Битрикса.
// 1) Исходящий вебхук Битрикса (ONCRMDEALADD / ONCRMDEALUPDATE) → этап сделки «Производства»
//    ставится тегом категории «Производство» клиенту Polygram, найденному по телефону,
//    и запускается workflow «Битрикс → карточка».
// 2) Workflow «Битрикс → карточка» спрашивает здесь поля заказа (POST {deal_id}, X-Hub-Key)
//    и сохраняет их в список «Заказы Битрикс» в карточке клиента.
// 3) POST {backfill:true} с x-sync-key — пройти все открытые сделки производства.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { PROD_CATEGORY, PG_CATEGORY, phonesOf, buildCard, cardHash, parseBitrixEvent } from '../_shared/bitrix.js'

const PG = 'https://api.polygram.chat/api'
const PORTAL = 'neodiamond.bitrix24.kz'
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })

async function b24(method: string, params: Record<string, unknown> = {}) {
  const r = await fetch(Deno.env.get('B24_HOOK') + method + '.json', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  })
  const b = await r.json().catch(() => ({}))
  if (!r.ok || b.error) throw new Error(`Битрикс ${method}: ${b.error_description || b.error || r.status}`)
  return b.result
}

async function pg(path: string, body: unknown) {
  const r = await fetch(PG + path, {
    method: 'POST',
    headers: { 'X-Api-Key': Deno.env.get('POLYGRAM_API_KEY')!, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const t = await r.text()
  let b: any = t
  try { b = JSON.parse(t) } catch { /* текст */ }
  return { ok: r.ok, status: r.status, body: b }
}

// Этапы и поля Битрикса меняются редко — держим в памяти экземпляра функции.
let stagesCache: Map<string, string> | null = null
let fieldsCache: Record<string, any> | null = null
async function stages() {
  if (!stagesCache) {
    const list = await b24('crm.status.list', { filter: { ENTITY_ID: `DEAL_STAGE_${PROD_CATEGORY}` } })
    stagesCache = new Map(list.map((s: any) => [s.STATUS_ID, s.NAME]))
  }
  return stagesCache
}
async function fields() {
  if (!fieldsCache) fieldsCache = await b24('crm.deal.fields')
  return fieldsCache!
}

async function loadDeal(id: string) {
  const deal = await b24('crm.deal.get', { id })
  if (String(deal.CATEGORY_ID) !== PROD_CATEGORY) return { deal, prod: false as const }
  const stageName = (await stages()).get(deal.STAGE_ID) ?? deal.STAGE_ID
  const contact = deal.CONTACT_ID && deal.CONTACT_ID !== '0' ? await b24('crm.contact.get', { id: deal.CONTACT_ID }) : null
  const card = buildCard(deal, stageName, await fields(), PORTAL)
  return { deal, prod: true as const, stageName, phones: phonesOf(contact), card }
}

async function syncDeal(db: any, id: string, event: string) {
  const d = await loadDeal(id)
  if (!d.prod) return { deal: id, skipped: 'не производство' }
  const { deal, stageName, phones, card } = d
  const { data: prev } = await db.from('b24_deals').select('*').eq('deal_id', id).maybeSingle()
  const row: Record<string, unknown> = {
    deal_id: Number(id), title: deal.TITLE, stage_id: deal.STAGE_ID, stage_name: stageName,
    last_event: event, last_error: null, updated_at: new Date().toISOString(),
  }
  if (!phones.length) {
    await db.from('b24_deals').upsert({ ...row, pg_matched: false, last_error: 'у контакта нет телефона +7' })
    return { deal: id, matched: false, reason: 'no_phone' }
  }

  // Этап → тег. Тег один на клиента; повтор того же тега Polygram ничего не меняет.
  let phone = prev?.phone && phones.includes(prev.phone) ? prev.phone : null
  let tagged = prev?.tag_stage_id === deal.STAGE_ID && !!phone
  if (!tagged) {
    for (const p of phone ? [phone] : phones) {
      const r = await pg('/public/contacts/tag', {
        match: { field: 'phone', value: p }, category: PG_CATEGORY, tag: stageName, source: 'Битрикс',
      })
      if (!r.ok) { row.last_error = `тег: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`; break }
      if (r.body?.matched > 0) { phone = p; tagged = true; break }
    }
  }
  row.phone = phone
  row.pg_matched = !!phone
  if (tagged) row.tag_stage_id = deal.STAGE_ID

  // Поля заказа → карточка, только если что-то видимое поменялось.
  const hash = cardHash(card)
  if (phone && prev?.card_hash !== hash) {
    const r = await pg(`/public/workflows/${Deno.env.get('B24_CARD_WF')}/trigger`, {
      contact: { phone }, data: { deal_id: String(id) }, request_id: `b24-${id}-${hash}`,
    })
    if (r.ok) row.card_hash = hash
    else row.last_error = `карточка: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`
  }
  await db.from('b24_deals').upsert(row)
  return { deal: id, stage: stageName, matched: !!phone, error: row.last_error ?? undefined }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const type = req.headers.get('content-type') ?? ''

  // Исходящий вебхук Битрикса.
  if (type.includes('application/x-www-form-urlencoded')) {
    const ev = parseBitrixEvent(new URLSearchParams(await req.text()))
    if (!ev.token || ev.token !== Deno.env.get('B24_APP_TOKEN')) return json({ error: 'forbidden' }, 403)
    if (!ev.dealId || !/^ONCRMDEAL(ADD|UPDATE)$/.test(ev.event)) return json({ ok: true, ignored: ev.event })
    try {
      return json(await syncDeal(db, ev.dealId, ev.event))
    } catch (e) {
      await db.from('b24_deals').upsert({ deal_id: Number(ev.dealId), last_event: ev.event, last_error: String(e).slice(0, 300), updated_at: new Date().toISOString() })
      return json({ error: String(e) }, 200) // Битрикс не повторяет — ошибку видно в b24_deals
    }
  }

  let b: any = {}
  try { b = await req.json() } catch { b = {} }

  // Workflow «Битрикс → карточка»: поля заказа для списка в карточке.
  if (b.deal_id !== undefined) {
    if (req.headers.get('x-hub-key') !== Deno.env.get('B24_CARD_KEY')) return json({ error: 'forbidden' }, 403)
    const d = await loadDeal(String(b.deal_id).replace(/\D/g, ''))
    if (!d.prod) return json({ error: 'не сделка производства' }, 404)
    return json({ order: d.card })
  }

  // Догрузка открытых сделок производства.
  if (b.backfill) {
    if (req.headers.get('x-sync-key') !== Deno.env.get('SYNC_KEY')) return json({ error: 'forbidden' }, 403)
    const ids: string[] = []
    let start = 0
    while (start !== undefined && start !== null) {
      const r = await fetch(Deno.env.get('B24_HOOK') + 'crm.deal.list.json', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filter: { CATEGORY_ID: PROD_CATEGORY, STAGE_SEMANTIC_ID: 'P' }, select: ['ID'], start }),
      }).then((x) => x.json())
      for (const x of r.result ?? []) ids.push(String(x.ID))
      start = r.next
      if (b.limit && ids.length >= b.limit) break
    }
    const out = []
    for (const id of b.limit ? ids.slice(0, b.limit) : ids) {
      try { out.push(await syncDeal(db, id, 'BACKFILL')) } catch (e) { out.push({ deal: id, error: String(e) }) }
    }
    return json({ total: ids.length, matched: out.filter((o: any) => o.matched).length, results: out })
  }
  return json({ error: 'unknown request' }, 400)
})
