// Производство Битрикс24 → Polygram (владелец 18.12.2026). Только чтение Битрикса.
// 1) Исходящий вебхук Битрикса (ONCRMDEALADD / ONCRMDEALUPDATE) → этап сделки «Производства»
//    ставится тегом категории «Производство» клиенту Polygram, найденному по телефону,
//    и запускается workflow «Битрикс → карточка».
// 2) Workflow «Битрикс → карточка» спрашивает здесь поля заказа (POST {deal_id}, X-Hub-Key)
//    и сохраняет их в список «Заказы Битрикс» в карточке клиента.
// 3) POST {backfill:true} с x-sync-key — пройти все открытые сделки производства.
// 4) POST {reconcile:true} с x-sync-key — сверка по расписанию (0068): догнать сделки, чьё событие потерялось.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { PROD_CATEGORY, PG_CATEGORY, phonesOf, buildCard, cardHash, parseBitrixEvent, needSync } from '../_shared/bitrix.js'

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

// Токен исходящего вебхука храним отпечатком: сам токен знает только Битрикс.
async function tokenOk(token: string) {
  if (!token) return false
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('') === Deno.env.get('B24_APP_TOKEN_SHA256')
}

// Сделки производства, которые сейчас открыты или двигались с запуска связки (18.12.2026).
const SINCE = '2026-12-18T00:00:00+05:00'
async function prodDeals(filter: Record<string, unknown>) {
  const out: any[] = []
  let last = 0
  for (;;) {
    const r = await b24('crm.deal.list', {
      filter: { CATEGORY_ID: PROD_CATEGORY, ...filter, '>ID': last }, order: { ID: 'ASC' }, start: -1,
      select: ['ID', 'STAGE_ID', 'MOVED_TIME'],
    })
    out.push(...r)
    if (r.length < 50) return out
    last = r[r.length - 1].ID
  }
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
    // Сумма и дата заказа — для продаж из Polygram (0069): в его API суммы нет.
    amount: Number(deal.OPPORTUNITY) || null, ordered_at: new Date(deal.DATE_CREATE).toISOString(), phones,
  }
  if (!phones.length) {
    await db.from('b24_deals').upsert({ ...row, pg_matched: false, last_error: 'у контакта нет телефона' })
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
  // Заказ выдан → клиент в «Повторных». Workflow Polygram делает это только там, где есть чат,
  // а у импортированных клиентов чата ещё нет (владелец 21.12: все купившие — в «Повторных»).
  if (tagged && deal.STAGE_ID === 'C2:WON' && prev?.tag_stage_id !== 'C2:WON') {
    const r = await pg('/public/contacts/tag', {
      match: { field: 'phone', value: phone }, category: 'Повторные продажи', tag: 'Повторный клиент создан', source: 'Битрикс',
    })
    if (!r.ok) { tagged = false; row.last_error = `повторные: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}` }
  }
  if (tagged) row.tag_stage_id = deal.STAGE_ID

  // Поля заказа → карточка, только если что-то видимое поменялось.
  const hash = cardHash(card)
  if (phone && prev?.card_hash !== hash) {
    const run = (contact: Record<string, string>) => pg(`/public/workflows/${Deno.env.get('B24_CARD_WF')}/trigger`, {
      contact, data: { deal_id: String(id) }, request_id: `b24-${id}-${hash}`,
    })
    let r = await run({ phone })
    // Две карточки с одним номером (импорт + чат): берём ту, где последний чат.
    if (r.status === 409) {
      const { data: c } = await db.from('pg_conversations').select('contact_id').in('phone', [phone, phone.slice(1)])
        .order('first_message_at', { ascending: false }).limit(1).maybeSingle()
      if (c?.contact_id) r = await run({ id: c.contact_id })
    }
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
    if (!(await tokenOk(ev.token))) return json({ error: 'forbidden' }, 403)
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
  // Сверка по расписанию. Порядок — по времени сдвига: у клиента один тег, побеждает последний заказ.
  if (b.reconcile) {
    if (req.headers.get('x-sync-key') !== Deno.env.get('SYNC_KEY')) return json({ error: 'forbidden' }, 403)
    const found = [...(await prodDeals({ STAGE_SEMANTIC_ID: 'P' })), ...(await prodDeals({ '>=MOVED_TIME': SINCE }))]
    const deals = [...new Map(found.map((d) => [String(d.ID), d])).values()]
    const { data: logs, error } = await db.from('b24_deals').select('deal_id, stage_id, tag_stage_id, last_error, updated_at').in('deal_id', deals.map((d) => Number(d.ID)))
    if (error) throw new Error(`b24_deals: ${error.message}`)
    const byId = new Map((logs ?? []).map((l: any) => [String(l.deal_id), l]))
    const todo = deals.filter((d) => needSync(d, byId.get(String(d.ID)))).sort((x, y) => Date.parse(x.MOVED_TIME) - Date.parse(y.MOVED_TIME))
    const out = []
    const t0 = Date.now()
    for (const d of todo) {
      if (Date.now() - t0 > 90e3) break // остаток заберёт следующий запуск
      try { out.push(await syncDeal(db, String(d.ID), 'RECONCILE')) } catch (e) { out.push({ deal: d.ID, error: String(e) }) }
    }
    return json({ total: deals.length, todo: todo.length, done: out.length, results: out })
  }
  return json({ error: 'unknown request' }, 400)
})
