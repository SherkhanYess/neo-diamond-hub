// Посещения сайта taena → столбец «Посещения» у конвертеров с входом «сайт».
// Сайт отдаёт визиты по дням и источнику входа (instagram / tiktok / 2gis / none — как utm_source
// сделок с сайта, _shared/inquiry.js). Конвертер берёт источник из своего UTM-правила (match_source),
// «Гайд-каталог» (match_campaign = guide) — визиты, где открыли гид, «Сайт-каталог» — остальные.

/** Сумма визитов за период по источнику: { instagram: { sessions, guide }, … }. */
export function sumVisits(days) {
  const out = {}
  for (const day of Object.values(days ?? {})) {
    for (const [src, v] of Object.entries(day ?? {})) {
      if (!out[src]) out[src] = { sessions: 0, guide: 0 }
      out[src].sessions += v?.sessions || 0
      out[src].guide += v?.guide || 0
    }
  }
  return out
}

/** Визиты конвертера с входом «сайт» или undefined (нет правила — неизвестно, чей визит). */
export function siteVisitsOf(converter, rules, totals) {
  const rule = rules.find((r) => r.converter_id === converter.id && r.match_source)
  if (!rule) return undefined
  const src = String(rule.match_source).toLowerCase()
  const v = totals[src] ?? { sessions: 0, guide: 0 }
  return rule.match_campaign === 'guide' ? v.guide : Math.max(0, v.sessions - v.guide)
}
