// Город сделки и расхода — для фильтра «Город» во всех отчётах (владелец 28.11: «amo + реклама»).
//
// Сделка: поле «Город» в amoCRM (через филиал, deals.branch_id) — его ставят к встрече; нет поля —
// город рекламной кампании, из которой пришла заявка (deals.ad_id → объявление → группа/кампания);
// нет и этого — «Город не определён».
// Расход: город по названию группы объявлений, иначе кампании («… · Алматы · …»). Кампании на оба
// города («Алматы и Астана») и без города в названии — «Город не определён», ручные бюджеты тоже.

export const NO_CITY = 'none'
export const BOTH = 'both'

const LATIN = { алматы: 'almaty', астана: 'astana' }

/** Город по названию кампании/группы: id города, BOTH или null. */
export function cityOfName(name, cities) {
  const n = String(name ?? '').toLowerCase()
  const hit = cities.filter((c) => {
    const ru = c.name.toLowerCase()
    const stems = [ru.slice(0, 5), LATIN[ru]].filter(Boolean)
    return stems.some((s) => new RegExp(`(^|[^а-яёa-z])${s}`).test(n))
  })
  if (hit.length > 1) return BOTH
  return hit[0]?.id ?? null
}

/**
 * Индекс городов рекламы: entity id → город и внешний id объявления → город.
 * entities: [{ id, parent_id, level, name, external_id }]
 */
export function adCityIndex(entities, cities) {
  const byId = new Map(entities.map((e) => [e.id, e]))
  const memo = new Map()
  const of = (e) => {
    if (!e) return null
    if (memo.has(e.id)) return memo.get(e.id)
    memo.set(e.id, null) // от циклов
    const own = e.level === 'ad' ? null : cityOfName(e.name, cities)
    const v = own ?? of(byId.get(e.parent_id))
    memo.set(e.id, v)
    return v
  }
  const byEntity = new Map()
  const byAd = new Map()
  for (const e of entities) {
    const c = of(e)
    byEntity.set(e.id, c)
    if (e.level === 'ad' && e.external_id) byAd.set(String(e.external_id), c)
  }
  return { byEntity, byAd }
}

const real = (c) => (c && c !== BOTH ? c : null)

/** Город сделки: id города или null. branchCity: Map(branch_id → city_id). */
export function dealCity(deal, branchCity, ads) {
  const own = deal.branch_id ? branchCity.get(deal.branch_id) : null
  if (own) return own
  return deal.ad_id ? real(ads?.byAd.get(String(deal.ad_id))) : null
}

const match = (c, cityId) => (cityId === NO_CITY ? !c : c === cityId)

/**
 * Срез данных отчёта по городу. cityId: '' / null — все, NO_CITY — не определён, иначе id города.
 * Планы — по филиалам города (у «не определён» планов нет).
 */
export function sliceByCity({ deals, events, adStats, manual, plans }, cityId, { branchCity, ads }) {
  if (!cityId) return { deals, events, adStats, manual, plans }
  const kept = deals.filter((d) => match(dealCity(d, branchCity, ads), cityId))
  const ids = new Set(kept.map((d) => d.id))
  return {
    deals: kept,
    events: events.filter((e) => ids.has(e.deal_id)),
    adStats: adStats.filter((r) => match(real(ads?.byEntity.get(r.ad_entity_id)), cityId)),
    manual: cityId === NO_CITY ? manual : [],
    plans: cityId === NO_CITY ? [] : plans.filter((p) => p.branch_id && branchCity.get(p.branch_id) === cityId),
  }
}
