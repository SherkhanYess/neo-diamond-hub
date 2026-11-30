// «По неделе заявки» с окном атрибуции (владелец 01.12.2026, окно по умолчанию 14 дней).
// Заявка остаётся в дне своего создания; её шаги — диалог, квал, примерки, продажа — засчитываются ей,
// если случились не позже окна после заявки. Сервер (dds-sheet?kind=cohort) отдаёт каждую сделку с
// задержками шагов в днях, окно применяет фронтенд — 7/14/30/60 переключаются без новой загрузки.
// Кто заявка — те же правила, что в листе (leadRules); постоянные — повторные сделки от их создания.
import { leadRules } from './daily.js'

const day = (ts) => (ts ? new Date(Date.parse(ts) + 5 * 3600000).toISOString().slice(0, 10) : null)
const lag = (from, to) => (to ? Math.round(Math.max(0, (Date.parse(to) - Date.parse(from)) / 864e2)) / 1000 : null)

/**
 * @param deals [{ id, crm_id, is_repeat, is_ignored, is_unique, created_at, sale_at, revenue, demand_source_id }] — созданные в месяце
 * @param events [{ deal_id, stage_id, entered_at }] — этапы этих сделок за всё время; stages { qual, set, held }
 * @param dialogs [{ lead_id, dialog_at, first_in, first_out, n_in }]
 * @returns [{ seg: 'new'|'old', via — конвертер Instagram (wa | profile | site | null), day, dialog, out, qual, set, held,
 *   sale — дни от заявки или null, revenue }]
 */
export function cohortDeals({ deals, events, stages, dialogs, groups }) {
  const { isLead, dialogOf } = leadRules(dialogs, groups)
  const keyOf = new Map([[stages.qual, 'qual'], [stages.set, 'set'], [stages.held, 'held']])
  const first = new Map() // сделка → { qual, set, held }: первый вход в этап
  for (const e of events) {
    const k = keyOf.get(e.stage_id)
    if (!k) continue
    const f = first.get(e.deal_id) ?? {}
    if (!f[k] || e.entered_at < f[k]) f[k] = e.entered_at
    first.set(e.deal_id, f)
  }
  // Конвертеры Instagram — те же группы, что строки бюджета листа («Таргет вотсап / на профиль / сайт»).
  const viaOf = (d) => (d.demand_source_id !== groups.instagram ? null : ['wa', 'profile', 'site'].find((k) => groups[k].includes(d.converter_id)) ?? null)
  const out = []
  for (const d of deals) {
    if (d.is_ignored) continue
    const seg = d.is_repeat ? 'old' : isLead(d) ? 'new' : null
    if (!seg) continue
    const c = d.created_at
    const g = dialogOf.get(String(d.crm_id))
    const f = first.get(d.id) ?? {}
    // Исходящий диалог (постоянные) — первыми написали мы.
    const wroteFirst = seg === 'old' && g?.first_out && (!g.first_in || g.first_out <= g.first_in)
    out.push({
      seg,
      via: viaOf(d),
      day: day(c),
      dialog: lag(c, g?.dialog_at),
      out: wroteFirst ? lag(c, g.first_out) : null,
      qual: lag(c, f.qual),
      set: lag(c, f.set),
      held: lag(c, f.held),
      sale: lag(c, d.sale_at),
      revenue: d.sale_at ? Number(d.revenue) || 0 : 0,
    })
  }
  return out
}
