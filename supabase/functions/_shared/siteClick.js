// Нажатия «Открыть WhatsApp» на сайте taena и склейка их со сделками по времени (миграция 0043).
//
// Код обращения в тексте люди часто стирают — сделка приходит «Без источника / WhatsApp». Но сайт
// знает, когда и на какой номер человек нажал. Если первое сообщение клиента пришло на тот же номер
// вскоре после нажатия ровно одного посетителя сайта — это он: сделке ставятся метки из кода его клика.
// Здесь чистые функции; сеть — в site-click/index.ts (приём) и amocrm-sync (склейка).
import { parseInquiry } from './inquiry.js'

/** Окно: первое сообщение клиента — не позже стольких секунд после нажатия. */
export const WINDOW_SEC = 5 * 60
/** Часы сайта и amoCRM расходятся: сообщение может «прийти» чуть раньше нажатия. */
export const SKEW_SEC = 60

const SHOWROOMS = { 'Алматы': 'almaty', 'Астана': 'astana', almaty: 'almaty', astana: 'astana' }

/** Номера WhatsApp шоурумов (без «+»). */
export const SHOWROOM_NUMBERS = { '77766708505': 'almaty', '77776908505': 'astana' }

/**
 * Шоурум по каналу, на который пришло сообщение: Polygram (polygram.wa.<номер>) — по номеру;
 * Kelesu (до 11.12.2026) — Алматы; Wazzup — Астана.
 */
export function showroomOf(origin) {
  const o = String(origin ?? '')
  const pg = o.match(/^polygram\.wa\.(\d+)/)
  if (pg) return SHOWROOM_NUMBERS[pg[1]] ?? null
  if (o.startsWith('kz.api.kelesu')) return 'almaty'
  if (o.startsWith('com.wazzup24')) return 'astana'
  return null
}

const str = (v, n) => (v === null || v === undefined || v === '' ? null : String(v).slice(0, n))

/** Проверка тела запроса сайта. Возвращает строку site_clicks или { ok: false, error }. */
export function validateClick(body) {
  const b = body && typeof body === 'object' ? body : {}
  const id = str(b.id, 160)
  if (!id) return { ok: false, error: 'id' }
  const at = Date.parse(String(b.at ?? ''))
  if (!Number.isFinite(at)) return { ok: false, error: 'at' }
  const showroom = SHOWROOMS[String(b.city ?? '')] ?? null
  const code = str(b.code, 80)
  const p = code ? parseInquiry(code, null) : null
  return {
    ok: true,
    row: {
      id,
      at: new Date(at).toISOString(),
      showroom,
      code,
      utm: p && p.kind === 'site' ? p.utm : null,
      type: str(b.type, 20),
      path: str(b.path, 120),
      visitor_id: str(b.visitorId, 40),
      session_id: str(b.sessionId, 64),
      geo_city: str(b.geoCity, 60),
    },
  }
}

// Клик без разборного кода — всё равно сайт, вход неизвестен (как шаблон без кода в inquiry.js).
const SITE_UNKNOWN = { utm_source: 'none', utm_medium: 'site', utm_campaign: 'other', utm_content: 'nk' }

const ms = (iso) => Date.parse(iso)
const who = (c) => c.visitor_id || c.session_id || c.id

/**
 * Склейка.
 * @param {Array} deals  { crm_id, first_in, origin, code } — code есть у сделок с кодом сайта;
 *                       без кода — сделки «Без источника / WhatsApp»
 * @param {Array} clicks { id, at, showroom, code, utm, visitor_id, session_id } — ещё свободные
 * @returns {{ links: Array<{ id, lead_id, match, gap_sec }>, deals: Array<{ crm_id, site_click_id, site_match, utm }> }}
 */
export function matchClicks(deals, clicks, { windowSec = WINDOW_SEC, skewSec = SKEW_SEC } = {}) {
  const free = new Map(clicks.map((c) => [c.id, c]))
  const links = []
  const out = []
  const near = (d) => {
    const room = showroomOf(d.origin)
    const t = ms(d.first_in)
    if (!room || !Number.isFinite(t)) return []
    return [...free.values()].filter((c) => c.showroom === room && ms(c.at) >= t - windowSec * 1000 && ms(c.at) <= t + skewSec * 1000)
  }
  // Клики одного посетителя (нажимал два раза) уходят одной сделке; главный — последний перед сообщением.
  const take = (d, cands, match) => {
    const t = ms(d.first_in)
    const main = cands.reduce((a, c) => (ms(c.at) > ms(a.at) ? c : a))
    for (const c of cands.filter((x) => who(x) === who(main))) {
      free.delete(c.id)
      // Обращение Polygram без сделки amo ('pg:<диалог>', 0076) — номера сделки нет, связь по crm_id.
      const amo = /^\d+$/.test(String(d.crm_id))
      links.push({ id: c.id, lead_id: amo ? Number(d.crm_id) : null, crm_id: String(d.crm_id), match, gap_sec: Math.round((t - ms(c.at)) / 1000) })
    }
    return main
  }
  const byTime = (a, b) => ms(a.first_in) - ms(b.first_in)

  // 1. Сделки с кодом сайта забирают свои клики первыми.
  for (const d of deals.filter((x) => x.code).sort(byTime)) {
    const cands = near(d).filter((c) => c.code === d.code)
    if (cands.length) take(d, cands, 'code')
  }
  // 2. Без кода: ровно один посетитель рядом — его клик; несколько — «возможно, с сайта».
  for (const d of deals.filter((x) => !x.code).sort(byTime)) {
    const cands = near(d)
    if (!cands.length) continue
    if (new Set(cands.map(who)).size > 1) {
      out.push({ crm_id: d.crm_id, site_click_id: null, site_match: 'maybe', utm: null })
      continue
    }
    const main = take(d, cands, 'time')
    out.push({ crm_id: d.crm_id, site_click_id: main.id, site_match: 'time', utm: main.utm ?? SITE_UNKNOWN })
  }
  return { links, deals: out }
}
