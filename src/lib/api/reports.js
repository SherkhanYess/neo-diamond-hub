import { supabase } from '../supabaseClient'
import { fetchAll, byBranch } from './paging'

import { monthPeriod, periodBounds } from '../v2/period'

// Month ('YYYY-MM-01') or period { from, to } → timestamptz bounds in Almaty time.
function monthRange(month) {
  const p = typeof month === 'string' ? monthPeriod(month) : month
  const { start, end } = periodBounds(p)
  return { start: `${start}T00:00:00+05:00`, end: `${end}T00:00:00+05:00` }
}

// Deals of the period: обращения периода (created_at в периоде — заявки и воронка) плюс сделки,
// ПРОДАННЫЕ в периоде, даже если заявка была раньше (владелец 23.11.2026: продажи и выручка — по дате
// продажи, как в Adesk). Флаги: in_cohort — заявка в периоде, sold_in_period — продажа в периоде;
// у событий in_period — этап пройден в периоде. brandId null = every brand; branchId null = every
// branch. Stage events are embedded so no long id lists travel in the URL; results are paged.
export async function loadCohort(branchId, month, brandId = null) {
  const { start, end } = monthRange(month)
  const rows = await fetchAll(() => {
    let q = supabase
      .from('deals')
      .select('*, events:deal_stage_events(id, deal_id, stage_id, entered_at)')
      .or(`and(created_at.gte."${start}",created_at.lt."${end}"),and(sale_at.gte."${start}",sale_at.lt."${end}")`)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
    q = byBranch(q, branchId)
    if (brandId) q = q.eq('brand_id', brandId)
    return q
  })
  const s = Date.parse(start)
  const e = Date.parse(end)
  const inside = (ts) => ts != null && Date.parse(ts) >= s && Date.parse(ts) < e
  const events = []
  const deals = rows.map(({ events: ev, ...d }) => {
    for (const x of ev ?? []) events.push({ ...x, in_period: inside(x.entered_at) })
    return { ...d, in_cohort: inside(d.created_at), sold_in_period: inside(d.sale_at) }
  })
  return { deals, events }
}
