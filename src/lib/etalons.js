// Маркетинг → «Эталоны» (владелец 02.12.2026 через сессию «Маркетолог»). Реестр эталонов и подсказки
// кандидатов по алгоритму теста креативов (Claude Docs «Тест креативов Neo Diamond — алгоритм»):
//  — креатив = одна публикация Instagram (объявления с одним permalink складываем);
//  — связка = конвертер × задача клиента; у профиля задачи нет, З = цена перехода, проверки квалами нет;
//  — считаем только в городе теста, где у заявок есть ad_id (Алматы): кампании Астаны не берём;
//  — кандидат при эталоне: расход ≥ 4 × К эталона, квалов ≥ 3, квал дешевле эталона за те же дни,
//    «заявка → квал» не ниже эталона; без эталона — расход ≥ 4 × средний К конвертера и ≥ 3 квала;
//  — профиль: 7+ дней показов и переход дешевле эталона больше чем на 30% (допуск алгоритма);
//  — предупреждения: дешёвые заявки без квалов; выгорание эталона (З +30% две недели подряд).
import { funnelOf } from './v2/marketing.js'

export const MIN_QUALS = 3
export const QUAL_SPEND_X = 4 // порог проверки квалами: 4 × К
export const TOLERANCE = 0.3 // допуск алгоритма ±30%

const div = (a, b) => (b ? a / b : null)
export const permalinkKey = (url) => {
  const m = String(url || '').match(/instagram\.com\/(?:[\w.]+\/)?(p|reel|tv)\/([\w-]+)/)
  return m ? `${m[1] === 'tv' ? 'p' : m[1]}/${m[2]}` : null
}
export const isProfileConverter = (c) => /^профиль/i.test(c?.name ?? '')

// Задача клиента по тексту: «ТЕСТ · Подарок · …», название группы или кампании.
const TASK_WORDS = [
  [/помолв|предлож/i, /предлож/i],
  [/подар/i, /подар/i],
  [/для\s*себя|себе\b/i, /для себя/i],
  [/обручал|свадьб|загс/i, /обручал|свадьб/i],
]
export function taskOfText(text, tasks) {
  const t = String(text || '')
  for (const [word, nameRe] of TASK_WORDS) {
    if (!word.test(t)) continue
    const task = tasks.find((x) => nameRe.test(x.name))
    if (task) return task.id
  }
  return null
}

/**
 * Креативы окна: по публикации, только кампании города теста (cityOf(entityId) — id города или null;
 * Астана и «оба города» исключаются через excluded(cityId)).
 * @returns Map key → { key, permalink, converter_id, task_id, name, thumbnail_url, preview_url, ads:[ext ids],
 *   spend, profile_visits, days, first, last, leads, quals, held, sales, revenue, cpl, cpq, cpv, cr }
 */
export function creativesOf({ entities, stats, deals, events, stages, tasks, cityOf = () => null, excluded = () => false }) {
  const byId = new Map(entities.map((e) => [e.id, e]))
  const chain = (e) => {
    const g = byId.get(e.parent_id)
    const c = g ? byId.get(g.parent_id) : null
    return { group: g?.name ?? '', campaign: c?.name ?? g?.name ?? '' }
  }
  const out = new Map()
  const reached = new Map()
  for (const ev of events) {
    if (!reached.has(ev.deal_id)) reached.set(ev.deal_id, new Set())
    reached.get(ev.deal_id).add(ev.stage_id)
  }
  const adStat = new Map()
  for (const s of stats) {
    const a = adStat.get(s.ad_entity_id) ?? { spend: 0, pv: 0, days: new Set(), first: null, last: null }
    const v = Number(s.spend) || 0
    a.spend += v
    a.pv += Number(s.profile_visits) || 0
    if (v > 0) {
      a.days.add(s.day)
      a.first = !a.first || s.day < a.first ? s.day : a.first
      a.last = !a.last || s.day > a.last ? s.day : a.last
    }
    adStat.set(s.ad_entity_id, a)
  }
  for (const e of entities) {
    if (e.level !== 'ad' || !e.converter_id || excluded(cityOf(e.id))) continue
    const st = adStat.get(e.id)
    if (!st || !st.spend) continue
    const key = permalinkKey(e.permalink) ?? `ad/${e.external_id}`
    const { group, campaign } = chain(e)
    const c = out.get(key) ?? {
      key, permalink: e.permalink ?? null, converter_id: e.converter_id, name: e.name, thumbnail_url: e.thumbnail_url ?? null,
      preview_url: e.preview_url ?? null, ads: [], entityIds: [], spend: 0, profile_visits: 0, days: new Set(), first: null, last: null,
      texts: [], _bySpend: new Map(),
    }
    c.ads.push(String(e.external_id))
    c.entityIds.push(e.id)
    c.spend += st.spend
    c.profile_visits += st.pv
    for (const d of st.days) c.days.add(d)
    c.first = !c.first || (st.first && st.first < c.first) ? st.first : c.first
    c.last = !c.last || (st.last && st.last > c.last) ? st.last : c.last
    c.texts.push(e.name, group, campaign)
    c._bySpend.set(e.converter_id, (c._bySpend.get(e.converter_id) ?? 0) + st.spend)
    if (st.spend >= (c._top ?? 0)) Object.assign(c, { _top: st.spend, name: e.name, thumbnail_url: e.thumbnail_url ?? c.thumbnail_url })
    out.set(key, c)
  }
  const dealsByAd = new Map()
  for (const d of deals) if (d.ad_id) (dealsByAd.get(String(d.ad_id)) ?? dealsByAd.set(String(d.ad_id), []).get(String(d.ad_id))).push(d)
  for (const c of out.values()) {
    c.converter_id = [...c._bySpend].sort((a, b) => b[1] - a[1])[0][0]
    const ds = c.ads.flatMap((id) => dealsByAd.get(id) ?? [])
    Object.assign(c, funnelOf(ds, reached, stages))
    // Задача: шаблон «ТЕСТ/ЭТАЛОН · {задача} · …», затем группа/кампания, затем большинство квал-сделок.
    let task = null
    for (const t of c.texts) if (!task) task = taskOfText(t, tasks)
    if (!task) {
      const counts = new Map()
      for (const d of ds) if (d.client_task_id) counts.set(d.client_task_id, (counts.get(d.client_task_id) ?? 0) + 1)
      const top = [...counts].sort((a, b) => b[1] - a[1])[0]
      const all = [...counts.values()].reduce((a, v) => a + v, 0)
      if (top && top[1] >= 2 && top[1] / all >= 0.6) task = top[0]
    }
    c.task_id = task
    c.days = c.days.size
    c.cpl = div(c.spend, c.leads)
    c.cpq = div(c.spend, c.quals)
    c.cpv = div(c.spend, c.profile_visits)
    c.cr = div(c.quals, c.leads)
    delete c.texts
    delete c._bySpend
    delete c._top
  }
  return out
}

export const plural = (n, [one, few, many]) => {
  const a = Math.abs(n) % 100
  const b = a % 10
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many
}
const nWord = (n, forms) => `${n} ${plural(n, forms)}`
const LEADS = ['заявка', 'заявки', 'заявок']
const QUALS = ['квал', 'квала', 'квалов']
/** Публикации эталона: permalinks (идея), иначе главная публикация. */
export const etalonKeys = (et) => new Set([...(et.permalinks ?? []), et.permalink].map(permalinkKey).filter(Boolean))
export const isEtalonCreative = (et, c) =>
  etalonKeys(et).has(c.key) || (et.ad_external_ids ?? []).some((id) => c.ads.includes(String(id)))

/** Несколько креативов (публикаций одной идеи) → один: суммы и цены заново. */
export function combine(cs) {
  if (!cs.length) return null
  if (cs.length === 1) return cs[0]
  const sum = (k) => cs.reduce((a, c) => a + (c[k] || 0), 0)
  const out = {
    ...cs[0], key: cs.map((c) => c.key).join('+'), ads: cs.flatMap((c) => c.ads), entityIds: cs.flatMap((c) => c.entityIds ?? []),
    spend: sum('spend'), profile_visits: sum('profile_visits'), leads: sum('leads'), quals: sum('quals'), set: sum('set'),
    held: sum('held'), sales: sum('sales'), revenue: sum('revenue'), days: Math.max(...cs.map((c) => c.days || 0)), publications: cs.length,
  }
  out.cpl = div(out.spend, out.leads)
  out.cpq = div(out.spend, out.quals)
  out.cpv = div(out.spend, out.profile_visits)
  out.cr = div(out.quals, out.leads)
  return out
}

const fmtMoney = (v) => `${Math.round(v).toLocaleString('ru-RU')} ₸`
const fmtPct = (v) => `${Math.round(v * 100)}%`
const dm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '')
const signed = (r) => `${r > 0 ? '+' : '−'}${Math.abs(Math.round(r * 100))}%`

/**
 * Кандидаты в эталоны и предупреждения.
 * converters, etalons (действующие), window { from, to }.
 * @returns { candidates: [{ creative, etalon, ref, reason, primary }], warnings: [{ kind, creative, etalon?, text }], etalonNow: Map(id → creative окна) }
 */
export function suggest({ creatives, converters, etalons, window, weekly = null }) {
  const conv = new Map(converters.map((c) => [c.id, c]))
  const list = [...creatives.values()]
  const sameLink = (et, c) => isEtalonCreative(et, c)
  // Эталон = идея: все его публикации в окне складываются в один креатив.
  const etalonNow = new Map()
  for (const et of etalons) {
    const c = combine(list.filter((x) => sameLink(et, x)))
    if (c) etalonNow.set(et.id, c)
  }
  const etalonOf = (c) =>
    etalons.find((et) => et.converter_id === c.converter_id && (isProfileConverter(conv.get(c.converter_id)) || (et.client_task_id ?? null) === (c.task_id ?? null)))
  // Средние по конвертеру за окно (город теста): цена заявки, квала, перехода, «заявка → квал».
  const avg = new Map()
  for (const c of list) {
    const a = avg.get(c.converter_id) ?? { spend: 0, leads: 0, quals: 0, pv: 0 }
    a.spend += c.spend
    a.leads += c.leads
    a.quals += c.quals
    a.pv += c.profile_visits
    avg.set(c.converter_id, a)
  }
  const avgOf = (id) => {
    const a = avg.get(id) ?? { spend: 0, leads: 0, quals: 0, pv: 0 }
    return { cpl: div(a.spend, a.leads), cpq: div(a.spend, a.quals), cpv: div(a.spend, a.pv), cr: div(a.quals, a.leads) }
  }
  const period = `${dm(window.from)}–${dm(window.to)}`
  const candidates = []
  const warnings = []

  for (const c of list) {
    const cv = conv.get(c.converter_id)
    const et = etalonOf(c)
    if (et && sameLink(et, c)) continue
    const now = et ? etalonNow.get(et.id) : null
    if (isProfileConverter(cv)) {
      const refCpv = now?.cpv ?? (et?.cpl != null ? Number(et.cpl) : avgOf(c.converter_id).cpv)
      if (c.days >= 7 && c.cpv != null && refCpv && c.cpv <= refCpv * (1 - TOLERANCE)) {
        candidates.push({
          creative: c, etalon: et ?? null, ref: { cpv: refCpv },
          reason: `Переход в профиль ${fmtMoney(c.cpv)} против ${fmtMoney(refCpv)} у ${et ? 'эталона' : 'среднего по профилю'} за ${period} (${signed(c.cpv / refCpv - 1)}), ${c.days} дн. показов, ${c.profile_visits.toLocaleString('ru-RU')} переходов на ${fmtMoney(c.spend)} расхода. Квалами профиль не проверяется — заявки к объявлению не привязать.`,
        })
      }
      continue
    }
    const a = avgOf(c.converter_id)
    // Эталон за те же дни, если он крутился; иначе — цифры из реестра.
    const etCpq = now?.quals ? now.cpq : et?.cpq != null ? Number(et.cpq) : null
    const etCr = now?.leads >= 10 ? now.cr : et?.cpl != null && et?.cpq ? Number(et.cpl) / Number(et.cpq) : null
    const etCpl = now?.leads ? now.cpl : et?.cpl != null ? Number(et.cpl) : null
    // У эталона нет своих цифр (например, только назначен) — сравниваем со средним по конвертеру.
    const known = et && etCpq != null
    const refK = known ? (et.cpq != null ? Number(et.cpq) : etCpq) : a.cpq
    if (refK && c.spend >= QUAL_SPEND_X * refK && c.quals >= MIN_QUALS) {
      const cheaper = known ? c.cpq < etCpq : et ? a.cpq == null || c.cpq < a.cpq : true
      const crOk = known ? etCr == null || (c.cr ?? 0) >= etCr : true
      if (cheaper && crOk) {
        const vs = known
          ? `Квал ${fmtMoney(c.cpq)} против ${fmtMoney(etCpq)} у эталона${now?.quals ? ` за ${period}` : ' (реестр)'} (${signed(c.cpq / etCpq - 1)})` +
            (etCr != null ? `, заявка → квал ${fmtPct(c.cr ?? 0)} против ${fmtPct(etCr)}` : '')
          : `${et ? 'У эталона связки ещё нет цены квала; ' : 'Первый в связке креатив с 3+ квалами: '}квал ${fmtMoney(c.cpq)} при среднем по конвертеру ${a.cpq ? fmtMoney(a.cpq) : '—'} за ${period}`
        candidates.push({
          creative: c, etalon: et ?? null, ref: { cpq: etCpq ?? a.cpq, cr: etCr ?? a.cr },
          reason: `${vs}; ${nWord(c.quals, QUALS)} · ${nWord(c.held, ['встреча', 'встречи', 'встреч'])} · ${nWord(c.sales, ['продажа', 'продажи', 'продаж'])} на ${fmtMoney(c.spend)} расхода (порог проверки — ${fmtMoney(QUAL_SPEND_X * refK)}).`,
        })
      }
    }
    // Дешёвые заявки без квалов.
    const refCpl = etCpl ?? a.cpl
    const refCr = etCr ?? a.cr
    if (c.leads >= 15 && refCpl && c.cpl <= refCpl && refCr && (c.cr ?? 0) < refCr / 2) {
      warnings.push({
        kind: 'no_quals', creative: c,
        text: `Дешёвые заявки без квалов: ${nWord(c.leads, LEADS)} по ${fmtMoney(c.cpl)} → ${nWord(c.quals, QUALS)} (заявка → квал ${fmtPct(c.cr ?? 0)} против ${fmtPct(refCr)}). По алгоритму это плохой креатив, даже если заявки дешёвые.`,
      })
    }
  }
  // Связки без эталона: главный кандидат — самый дешёвый квал.
  const seen = new Set()
  for (const x of [...candidates].sort((p, q) => (p.creative.cpq ?? p.creative.cpv) - (q.creative.cpq ?? q.creative.cpv))) {
    const k = `${x.creative.converter_id}|${x.creative.task_id ?? ''}`
    x.primary = !seen.has(k)
    seen.add(k)
  }
  // Выгорание эталона: цена заявки каждой из двух последних недель выше З из реестра больше чем на 30%.
  if (weekly) {
    for (const et of etalons) {
      if (et.cpl_kind !== 'lead' || et.cpl == null) continue
      const w = weekly(et)
      if (!w || w.length < 2) continue
      const [prev, last] = w.slice(-2)
      const lim = Number(et.cpl) * (1 + TOLERANCE)
      if (prev.cpl > lim && last.cpl > lim) {
        warnings.push({
          kind: 'burnout', etalon: et,
          text: `Выгорание эталона «${et.title}»: заявка ${fmtMoney(prev.cpl)} и ${fmtMoney(last.cpl)} две недели подряд против ${fmtMoney(Number(et.cpl))} при внесении (больше +30%). Ставим креатив из резерва, свежую съёмку сценария — в тест.`,
        })
      }
    }
  }
  return { candidates, warnings, etalonNow }
}

/** Недельные цены заявки креатива: окно делится на две последние недели (to−13…to−7, to−6…to). */
export function lastTwoWeeks(c, { stats, deals, window }) {
  const add = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
  const weeks = [
    [add(window.to, -13), add(window.to, -7)],
    [add(window.to, -6), window.to],
  ]
  return weeks.map(([from, to]) => {
    const spend = stats.filter((s) => c.entityIds.includes(s.ad_entity_id) && s.day >= from && s.day <= to).reduce((a, s) => a + (Number(s.spend) || 0), 0)
    const day = (ts) => new Date(Date.parse(ts) + 5 * 3600000).toISOString().slice(0, 10) // Алматы
    const leads = deals.filter((d) => d.ad_id && c.ads.includes(String(d.ad_id)) && d.is_unique !== false && !d.is_repeat && !d.is_ignored && day(d.created_at) >= from && day(d.created_at) <= to).length
    return { from, to, spend, leads, cpl: leads ? spend / leads : spend ? Infinity : 0 }
  })
}
