import { supabase } from "../supabaseClient";
import { fetchAll, byBranch } from "../api/paging";
import { loadCohort } from "../api/reports";
import { listRef } from "../api/references";
import { sumVisits, siteVisitsOf } from "./siteVisits";
import { adCityIndex } from "./city";
import { monthPeriod, periodBounds, periodMonths, scalePlan } from "./period";

// Месяц ('YYYY-MM-01') или период { from, to } → период.
export const asPeriod = (x) => (typeof x === "string" ? monthPeriod(x) : x);
// Границы для timestamptz — по времени Алматы (UTC+5), а не UTC.
export function periodTs(x) {
  const { start, end } = periodBounds(asPeriod(x));
  return { start: `${start}T00:00:00+05:00`, end: `${end}T00:00:00+05:00` };
}

export function monthBounds(month) {
  const d = new Date(month);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const pad = (n) => String(n).padStart(2, "0");
  const start = `${y}-${pad(m + 1)}-01`;
  const ny = m === 11 ? y + 1 : y;
  const nm = m === 11 ? 1 : m + 2;
  return { start, end: `${ny}-${pad(nm)}-01` };
}

// Cabinet stats per day with their ad entity (brand, source, converter, hierarchy).
export async function loadAdStats(month, brandId) {
  const { start, end } = periodBounds(asPeriod(month));
  const rows = await fetchAll(() =>
    supabase
      .from("ad_daily_stats")
      .select(
        "day, spend, impressions, clicks, profile_visits, conversations, ad:ad_entities(id, parent_id, level, cabinet, name, external_id, brand_id, demand_source_id, converter_id)",
      )
      .gte("day", start)
      .lt("day", end),
  );
  return rows
    .filter((r) => r.ad && (!brandId || r.ad.brand_id === brandId))
    .map((r) => ({
      day: r.day,
      spend: Number(r.spend) || 0,
      impressions: r.impressions || 0,
      clicks: r.clicks || 0,
      profile_visits: r.profile_visits || 0,
      conversations: r.conversations || 0,
      ad_entity_id: r.ad.id,
      external_id: r.ad.external_id,
      brand_id: r.ad.brand_id,
      demand_source_id: r.ad.demand_source_id,
      converter_id: r.ad.converter_id,
    }));
}

export async function loadManualSpend(month, brandId) {
  const { start, end } = periodBounds(asPeriod(month));
  let q = supabase
    .from("spend_entries")
    .select(
      "id, spent_on, amount, brand_id, demand_source_id, converter_id, name",
    )
    .eq("is_archived", false)
    .gte("spent_on", start)
    .lt("spent_on", end);
  if (brandId) q = q.eq("brand_id", brandId);
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

// Latest approved commerce plan per (branch, brand) for each month of the
// period, scaled to the share of the month inside the period.
export async function loadCommercePlans(
  month,
  { brandId = null, branchId = null } = {},
) {
  const out = [];
  for (const { month: m, factor } of periodMonths(asPeriod(month))) {
    let q = supabase
      .from("plans")
      .select(
        "id, branch_id, brand_id, version, month, computed, conversions:plan_sales_conversions(from_stage_id, to_stage_id, rate)",
      )
      .eq("month", m)
      .eq("kind", "commerce")
      .eq("status", "approved")
      .order("version", { ascending: false });
    if (brandId) q = q.eq("brand_id", brandId);
    q = byBranch(q, branchId);
    const { data, error } = await q;
    if (error) throw error;
    const latest = new Map();
    for (const p of data ?? []) {
      const k = `${p.branch_id}|${p.brand_id}`;
      if (!latest.has(k)) latest.set(k, p);
    }
    out.push(...[...latest.values()].map((p) => scalePlan(p, factor)));
  }
  return out;
}

// Every ad entity of the brand (hierarchy for Performance). Постранично: их > 1000.
export async function loadAdEntities(brandId) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase
      .from("ad_entities")
      .select(
        "id, parent_id, level, cabinet, account_id, name, external_id, brand_id, demand_source_id, converter_id, destination, status, thumbnail_url, permalink, preview_url",
      )
      .order("id")
      .range(from, from + 999);
    if (brandId) q = q.eq("brand_id", brandId);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

// Города для фильтра «Город»: список, город филиала и город рекламы (lib/v2/city.js).
export async function loadCityIndex() {
  const [cities, branches, entities] = await Promise.all([
    supabase
      .from("cities")
      .select("id, name")
      .order("name")
      .then((r) => r.data ?? []),
    supabase
      .from("branches")
      .select("id, city_id")
      .then((r) => r.data ?? []),
    fetchAll(() =>
      supabase
        .from("ad_entities")
        .select("id, parent_id, level, name, external_id")
        .order("id"),
    ),
  ]);
  return {
    cities,
    branchCity: new Map(branches.map((b) => [b.id, b.city_id])),
    ads: adCityIndex(entities, cities),
  };
}

export async function loadDictionaries(brandId) {
  const [brands, branches, tasks, sources, converters, stages] =
    await Promise.all([
      supabase
        .from("brands")
        .select("id, name, sort_order")
        .eq("is_archived", false)
        .order("sort_order")
        .then((r) => r.data ?? []),
      listRef("branches"),
      listRef("client_tasks", { brandId, includeArchived: true }),
      listRef("demand_sources", { brandId, includeArchived: true }),
      listRef("converters", { brandId, includeArchived: true }),
      listRef("funnel_stages"),
    ]);
  return {
    brands,
    branches,
    tasks,
    sources,
    converters,
    stages: [...stages].sort((a, b) => a.sort_order - b.sort_order),
  };
}

export { loadCohort };

// Посещения профиля Instagram бренда по дням (статистика аккаунта).
// null — у бренда нет подключённого аккаунта или данных за период.
export async function loadProfileViews(period, brandId) {
  const { start, end } = periodBounds(asPeriod(period));
  let q = supabase
    .from("ig_daily_stats")
    .select("day, profile_views, brand_id")
    .gte("day", start)
    .lt("day", end);
  if (brandId) q = q.eq("brand_id", brandId);
  const { data, error } = await q;
  if (error || !data?.length) return null;
  return data.reduce((a, r) => a + (r.profile_views || 0), 0);
}

// «Клики» (вход) of each converter for the period: переходы в профиль, клики
// рекламы, сессии сайта, таплинк. Missing data → no entry (н/д), never a fake zero.
// adsOnly — выбран город: по городам делятся только клики рекламы (adStats уже срезаны),
// посещения профиля, сайта и таплинка — нет (н/д).
export async function loadConverterEntries(
  month,
  converters,
  adStats,
  utmRules = [],
  { adsOnly = false } = {},
) {
  const { start, end } = periodTs(month);
  const out = new Map();
  if (adsOnly) converters = converters.filter((c) => c.entry_source === "ads");

  for (const c of converters) {
    if (c.entry_source !== "instagram") continue;
    const views = await loadProfileViews(month, c.brand_id);
    if (views != null) out.set(c.id, views);
  }

  if (converters.some((c) => c.entry_source === "taplink")) {
    const rows = await fetchAll(() =>
      supabase
        .from("taplink_events")
        .select("session_id")
        .eq("event_type", "page_view")
        .gte("created_at", start)
        .lt("created_at", end),
    ).catch(() => null);
    if (rows) {
      const sessions = new Set(rows.map((r) => r.session_id)).size;
      for (const c of converters)
        if (c.entry_source === "taplink") out.set(c.id, sessions);
    }
  }

  for (const c of converters) {
    if (c.entry_source !== "ads") continue;
    out.set(
      c.id,
      adStats
        .filter((r) => r.converter_id === c.id)
        .reduce((a, r) => a + r.clicks, 0),
    );
  }

  // Сайт — визиты сайта taena по источнику входа (Edge Function site-visits); нет ответа — н/д.
  const siteConverters = converters.filter((c) => c.entry_source === "site");
  if (siteConverters.length) {
    const p = asPeriod(month);
    const { data } = await supabase.functions
      .invoke(`site-visits?from=${p.from}&to=${p.to}`, { method: "GET" })
      .catch(() => ({ data: null }));
    if (data?.ok) {
      const totals = sumVisits(data.days);
      for (const c of siteConverters) {
        const v = siteVisitsOf(c, utmRules, totals);
        if (v != null) out.set(c.id, v);
      }
    }
  }
  return out;
}

export async function loadUtmRules(brandId) {
  return listRef("utm_rules", { brandId });
}

// Sales department structure: units, memberships and people.
export async function loadSalesStructure() {
  const [{ data: units }, { data: members }, { data: profiles }] =
    await Promise.all([
      supabase
        .from("sales_units")
        .select("*")
        .eq("is_archived", false)
        .order("sort_order"),
      supabase.from("sales_unit_members").select("unit_id, profile_id"),
      supabase.from("profiles").select("id, full_name, is_active"),
    ]);
  return {
    units: units ?? [],
    members: members ?? [],
    profiles: profiles ?? [],
  };
}

// Targets of the latest approved sales-department plan, per month of the
// period: counts and money are scaled to the share of the month, rates are not.
const RATE_METRIC = /^(cr_|first_response|avg_)/;
export async function loadSalesTargets(month) {
  const all = [];
  let planId = null;
  for (const { month: m, factor } of periodMonths(asPeriod(month))) {
    const { data: plans, error } = await supabase
      .from("plans")
      .select("id, version")
      .eq("month", m)
      .eq("kind", "sales")
      .eq("status", "approved")
      .order("version", { ascending: false })
      .limit(1);
    if (error) throw error;
    if (!plans?.length) continue;
    planId = planId ?? plans[0].id;
    const { data } = await supabase
      .from("plan_sales_targets")
      .select("unit_id, profile_id, metric, value")
      .eq("plan_id", plans[0].id);
    for (const t of data ?? [])
      all.push({
        ...t,
        value: RATE_METRIC.test(t.metric)
          ? Number(t.value)
          : Number(t.value) * factor,
        factor,
      });
  }
  // Same target in several months: sum counts, average rates (weighted by share).
  const merged = new Map();
  for (const t of all) {
    const k = `${t.unit_id}|${t.profile_id}|${t.metric}`;
    const cur = merged.get(k);
    if (!cur) merged.set(k, { ...t, w: t.factor });
    else if (RATE_METRIC.test(t.metric))
      merged.set(k, {
        ...cur,
        value: (cur.value * cur.w + t.value * t.factor) / (cur.w + t.factor),
        w: cur.w + t.factor,
      });
    else merged.set(k, { ...cur, value: cur.value + t.value });
  }
  return {
    planId,
    targets: [...merged.values()].map(({ w, factor, ...t }) => t),
  };
}

// Converter-level marketing plan lines of a brand, scaled to the period.
export async function loadMarketingPlan(month, brandId) {
  const out = [];
  for (const { month: m, factor } of periodMonths(asPeriod(month))) {
    let q = supabase
      .from("plans")
      .select(
        "id, brand_id, version, lines:plan_converter_lines(converter_id, budget, leads, quals)",
      )
      .eq("month", m)
      .eq("kind", "marketing")
      .eq("status", "approved")
      .order("version", { ascending: false });
    if (brandId) q = q.eq("brand_id", brandId);
    const { data, error } = await q;
    if (error) throw error;
    const latest = new Map();
    for (const p of data ?? [])
      if (!latest.has(p.brand_id)) latest.set(p.brand_id, p);
    for (const p of latest.values())
      for (const l of p.lines)
        out.push({
          ...l,
          brand_id: p.brand_id,
          budget: Number(l.budget) * factor,
          leads: Number(l.leads) * factor,
          quals: Number(l.quals) * factor,
        });
  }
  return out;
}

// Продажи, закрытые в периоде (по дате продажи) — для цикла сделки.
export async function loadClosedSales(
  period,
  { brandId = null, branchId = null } = {},
) {
  const { start, end } = periodTs(period);
  return fetchAll(() => {
    let q = supabase
      .from("deals")
      .select(
        "id, created_at, sale_at, revenue, brand_id, branch_id, ad_id, client_task_id, demand_source_id, converter_id, is_unique, is_repeat",
      )
      .gte("sale_at", start)
      .lt("sale_at", end)
      .order("sale_at", { ascending: true });
    if (brandId) q = q.eq("brand_id", brandId);
    q = byBranch(q, branchId);
    return q;
  });
}

// Названия рекламных кабинетов Meta (integrations.meta.config.accounts): act_… → «neo almaty».
export async function loadAdAccountNames() {
  return (await loadMetaUi()).names;
}
// Настройки Meta для экрана: названия кабинетов и правило «таргет через профиль/сайт» (adAssist.js).
export async function loadMetaUi() {
  const { data, error } = await supabase.from("integrations").select("config").eq("key", "meta").maybeSingle();
  if (error) throw error;
  const acc = data?.config?.accounts ?? {};
  return {
    names: Object.fromEntries(Object.entries(acc).map(([id, a]) => [id, a?.name ?? id])),
    assist: data?.config?.assist ?? {},
  };
}

// Касания рекламы повторными клиентами за период (0053, adTouches.js). Касания за 7 дней до начала
// периода тоже приходят — для окна; считает countedTouches.
export async function loadAdTouches(period) {
  const { start, end } = periodTs(period);
  const { data, error } = await supabase.rpc("ad_touches", { p_from: start, p_to: end });
  if (error) throw error;
  return { rows: data ?? [], from: start, to: end };
}
