// Таргет через профиль / сайт (владелец 09.12.2026): человек кликнул по объявлению WhatsApp, сразу
// не написал, а позже пришёл через профиль или сайт. Meta засчитывает переписку объявлению, хаб видит
// профиль / сайт. Кто именно — Meta не отдаёт, поэтому сделки не перекрашиваем, считаем разницу:
// по объявлению за день max(0, переписки Meta − лиды хаба с этим ad_id − вернувшиеся с рекламы).
// Квалы и продажи — только по сделкам с ad_id. В итогах канала переносим из профиля и сайта столько же,
// но только их заявки на номер WhatsApp Алматы (Директ не бывает перепиской WhatsApp-рекламы) и за вычетом
// рекламных заявок без кода объявления (они уже в «Реклама → WhatsApp»): по дням, пропорционально заявкам дня.
import { isUnique, inCohort } from './metrics'

export const dayOf = (ts) => new Date(Date.parse(String(ts).replace(' ', 'T').replace(/\+00$/, 'Z')) + 5 * 3600e3).toISOString().slice(0, 10)

/** Объявление участвует: WhatsApp и кампания по правилу { include, exclude } (подстроки, без регистра). */
export function assistRule(rule = {}) {
  const inc = (rule.include ?? ['алматы']).map((x) => String(x).toLowerCase())
  const exc = (rule.exclude ?? ['астана']).map((x) => String(x).toLowerCase())
  return (ad, campaignName) => {
    if (ad?.destination && ad.destination !== 'WHATSAPP') return false
    const n = String(campaignName ?? '').toLowerCase()
    return inc.some((x) => n.includes(x)) && !exc.some((x) => n.includes(x))
  }
}

/**
 * @param stats  [{ external_id, day, conversations }] — статистика объявлений за период
 * @param deals  сделки когорты (ad_id, created_at, is_unique, in_cohort)
 * @param touches засчитанные касания вернувшихся (adTouches.js: { ad_id, at })
 * @param eligible (externalId) → boolean
 * @returns { byAd: Map ad → { conversations, assist }, byDay: Map day → assist, total }
 */
export function adAssist({ stats, deals, touches = [], eligible }) {
  const conv = new Map()
  for (const s of stats) {
    const n = Number(s.conversations) || 0
    if (!n || !eligible(s.external_id)) continue
    const k = `${s.external_id}|${s.day}`
    conv.set(k, (conv.get(k) || 0) + n)
  }
  const leads = new Map()
  const add = (ad, ts) => {
    const k = `${ad}|${dayOf(ts)}`
    if (conv.has(k)) leads.set(k, (leads.get(k) || 0) + 1)
  }
  for (const d of deals) if (d.ad_id && isUnique(d) && inCohort(d)) add(d.ad_id, d.created_at)
  for (const t of touches) add(t.ad_id, t.at)
  const byAd = new Map()
  const byDay = new Map()
  let total = 0
  for (const [k, n] of conv) {
    const [ad, day] = k.split('|')
    const a = Math.max(0, n - (leads.get(k) || 0))
    const cur = byAd.get(ad) ?? { conversations: 0, assist: 0 }
    cur.conversations += n
    cur.assist += a
    byAd.set(ad, cur)
    if (a) byDay.set(day, (byDay.get(day) || 0) + a)
    total += a
  }
  return { byAd, byDay, total }
}

/**
 * Сколько вычесть из конвертеров профиля и сайта: по дням, пропорционально их заявкам дня
 * (наибольшие остатки), не больше их заявок. @returns Map converter_id → сколько вычесть
 */
export function splitAssist({ byDay, deals, ids }) {
  const per = new Map() // day → Map conv → leads
  for (const d of deals) {
    if (!isUnique(d) || !inCohort(d) || !ids.includes(d.converter_id)) continue
    const day = dayOf(d.created_at)
    if (!per.has(day)) per.set(day, new Map())
    const m = per.get(day)
    m.set(d.converter_id, (m.get(d.converter_id) || 0) + 1)
  }
  const out = new Map()
  for (const [day, a] of byDay) {
    const m = per.get(day)
    if (!m) continue
    const sum = [...m.values()].reduce((x, y) => x + y, 0)
    const take = Math.min(a, sum)
    if (!take) continue
    const parts = [...m].map(([id, n]) => ({ id, n, q: (take * n) / sum }))
    for (const p of parts) p.k = Math.min(p.n, Math.floor(p.q))
    let left = take - parts.reduce((x, p) => x + p.k, 0)
    for (const p of [...parts].sort((x, y) => y.q - Math.floor(y.q) - (x.q - Math.floor(x.q)))) {
      if (left <= 0) break
      if (p.k < p.n) {
        p.k++
        left--
      }
    }
    for (const p of parts) if (p.k) out.set(p.id, (out.get(p.id) || 0) + p.k)
  }
  return out
}

/** Разница по дням за вычетом рекламных заявок без кода объявления (уже в «Реклама → WhatsApp»). */
export function netAssistByDay({ byDay, deals, adsIds }) {
  const adless = new Map()
  for (const d of deals) {
    if (d.ad_id || !isUnique(d) || !inCohort(d) || !adsIds.includes(d.converter_id)) continue
    adless.set(dayOf(d.created_at), (adless.get(dayOf(d.created_at)) || 0) + 1)
  }
  const out = new Map()
  for (const [day, a] of byDay) {
    const n = Math.max(0, a - (adless.get(day) || 0))
    if (n) out.set(day, n)
  }
  return out
}
