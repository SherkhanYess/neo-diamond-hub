// Маркетинг: demand sources → converters → ad campaigns. Pure functions over
// the same cohort/spend/plans as Коммерция.
import { touchesByAd } from "./adTouches";
import { qualClass } from "./qualClass.js";
import {
  UNKNOWN,
  emptySums,
  addSums,
  derive,
  planSums,
  dealSums,
  reachedStages,
  isWon,
  isUnique,
  inCohort,
} from "./metrics";

// Level 1 — one card per demand source of the brand.
export function sourceCards({
  deals,
  events,
  plans,
  spendBySource,
  spendBrands,
  stages,
  sources,
}) {
  const reached = reachedStages(events);
  const fact = new Map();
  const plan = new Map();
  const bump = (m, k, s) => m.set(k, addSums(m.get(k) || emptySums(), s));

  for (const d of deals)
    bump(
      fact,
      `${d.brand_id}:${d.demand_source_id ?? UNKNOWN}`,
      dealSums(d, reached, stages),
    );
  for (const p of plans) {
    for (const r of p.computed?.rows || [])
      bump(plan, `${p.brand_id}:${r.demand_source_id}`, planSums(r));
  }

  const cards = sources.map((s) => {
    const k = `${s.brand_id}:${s.id}`;
    const f = { ...(fact.get(k) || emptySums()) };
    f.budget = spendBySource.get(k) || 0;
    f.budgetKnown = spendBrands.has(s.brand_id);
    const p = plan.get(k) || emptySums();
    return { source: s, plan: p, fact: f, planM: derive(p), factM: derive(f) };
  });
  // Leads of deals whose source couldn't be resolved from UTM.
  const unknown = [...fact.entries()]
    .filter(([k]) => k.endsWith(`:${UNKNOWN}`))
    .reduce((a, [, s]) => addSums(a, s), emptySums());
  const active = (c) =>
    c.fact.leads || c.fact.budget || c.plan.revenue || c.plan.budget;
  return {
    cards: cards
      .filter((c) => !c.source.is_archived || active(c))
      .sort(
        (a, b) =>
          Number(!!active(b)) - Number(!!active(a)) ||
          b.fact.revenue - a.fact.revenue,
      ),
    unknown,
  };
}

// Funnel step counts for a set of deals.
export function funnelOf(deals, reached, stages) {
  let leads = 0,
    quals = 0,
    quals_a = 0,
    quals_b = 0,
    set = 0,
    held = 0,
    sales = 0,
    revenue = 0,
    ignored = 0,
    repeats = 0,
    replied = 0,
    dialogs = 0;
  for (const d of deals) {
    const r = reached.get(d.id) || new Set();
    if (isWon(d)) {
      sales++;
      revenue += Number(d.revenue) || 0;
    }
    if (!inCohort(d)) continue; // продана в периоде, заявка раньше — только продажа
    if (!isUnique(d)) {
      repeats++;
      continue;
    }
    leads++;
    if (r.has(stages.qual)) {
      quals++;
      // Класс квала — поле «Когда нужно» (qualClass.js): А до месяца, Б — до 3 месяцев.
      const qc = qualClass(d.qual_when);
      if (qc === "A") quals_a++;
      else if (qc === "B") quals_b++;
    }
    if (r.has(stages.set)) set++;
    if (r.has(stages.held)) held++;
    if (d.is_ignored) ignored++;
    // Переписка (0052): клиент ответил хоть раз / диалог 3+ — правило «Аналитики дохода».
    if (d.reply_at) replied++;
    if (d.dialog_at) dialogs++;
  }
  return { leads, quals, quals_a, quals_b, set, held, sales, revenue, ignored, repeats, replied, dialogs };
}

const div = (a, b) => (b ? a / b : null);
// Игнор по переписке, как в «Аналитике дохода»: 1 − диалоги 3+ ÷ заявки.
export const dialogRatios = (r) => ({
  reply_share: div(r.replied || 0, r.leads),
  dialog_share: div(r.dialogs || 0, r.leads),
  silent_share: r.leads ? 1 - (r.dialogs || 0) / r.leads : null,
});

// Level 2 — compare the converters of one source.
// entries: Map converter_id → entry count (visits / clicks) or undefined (н/д).
// profileVisits: Map converter_id → переходы в профиль из этой воронки (реклама — из Meta;
// нет в Map — н/д: сайт пока не передаёт клики на Instagram).
export function converterFunnels({
  deals,
  events,
  stages,
  converters,
  spendByConverter,
  spendKnown,
  entries,
  brandId,
  profileVisits = new Map(),
}) {
  const reached = reachedStages(events);
  const rows = converters.map((c) => {
    const ds = deals.filter((d) => d.converter_id === c.id);
    const f = funnelOf(ds, reached, stages);
    const budget = spendKnown
      ? spendByConverter.get(`${brandId ?? c.brand_id}:${c.id}`) || 0
      : null;
    const entry = entries.get(c.id);
    const hasEntry = entry != null && !(entry === 0 && f.leads > 0);
    return {
      converter: c,
      entry: hasEntry ? entry : null,
      ...f,
      budget,
      cr_entry_lead: hasEntry ? div(f.leads, entry) : null,
      profile_visits:
        c.entry_source === "instagram"
          ? null
          : (profileVisits.get(c.id) ?? null),
      cr_lead_qual: div(f.quals, f.leads),
      cr_qual_held: div(f.held, f.quals),
      cr_held_sale: div(f.sales, f.held),
      cpl: budget == null ? null : div(budget, f.leads),
      cpq: budget == null ? null : div(budget, f.quals),
      cpq_a: budget == null ? null : div(budget, f.quals_a),
      roas: budget ? div(f.revenue, budget) : null,
      ignore_share: div(f.ignored, f.leads),
    };
  });
  // Leads of this source that no converter claimed (no UTM rule matched).
  const orphan = deals.filter((d) => !d.converter_id);
  return {
    rows,
    orphan: orphan.length ? funnelOf(orphan, reached, stages) : null,
  };
}

// Статус в Meta (effective_status) → что показываем. rank — порядок в списке.
const STATUS_GROUPS = [
  { key: "active", label: "Работает", rank: 0, codes: ["ACTIVE"] },
  {
    key: "review",
    label: "На проверке",
    rank: 1,
    codes: [
      "IN_PROCESS",
      "PENDING_REVIEW",
      "PREAPPROVED",
      "PENDING_BILLING_INFO",
    ],
  },
  {
    key: "issue",
    label: "Ошибка",
    rank: 2,
    codes: ["WITH_ISSUES", "DISAPPROVED"],
  },
];
const STATUS_OFF = { key: "off", label: "Отключена", rank: 3 };
const STATUS_HINT = {
  ACTIVE: "Работает",
  PAUSED: "Остановлена вручную",
  CAMPAIGN_PAUSED: "Остановлена кампания",
  ADSET_PAUSED: "Остановлена группа",
  ARCHIVED: "В архиве или удалена",
  DELETED: "Удалена",
  WITH_ISSUES: "Есть ошибки",
  DISAPPROVED: "Отклонено модерацией",
  IN_PROCESS: "Обновляется",
  PENDING_REVIEW: "На проверке",
  PENDING_BILLING_INFO: "Нужны платёжные данные",
};
export function adStatus(code) {
  const g = STATUS_GROUPS.find((x) => x.codes.includes(code)) ?? STATUS_OFF;
  return {
    key: g.key,
    label: g.label,
    rank: g.rank,
    hint: code ? (STATUS_HINT[code] ?? code) : "Статус ещё не загружен",
    unknown: !code,
  };
}
// Сначала работающие, внутри — по расходу, затем по лидам.
const byStatusThenSpend = (a, b) =>
  a.status.rank - b.status.rank || b.spend - a.spend || b.leads - a.leads;

// Level 3 — Performance inside the source: campaign → group → ad.
// entities: ad_entities of the source; stats: daily rows (period); deals: the source's cohort.
export function performanceTree({
  entities,
  stats,
  deals,
  events,
  stages,
  minQuals = 10,
  touches = [],
  assist = new Map(),
}) {
  const reached = reachedStages(events);
  // Повторные клиенты с рекламы (adTouches.js): лид / ответ / диалог / этапы — объявлению касания.
  const touchBy = touchesByAd(touches);
  const statBy = new Map();
  for (const s of stats) {
    const cur = statBy.get(s.ad_entity_id) || {
      spend: 0,
      impressions: 0,
      clicks: 0,
      profile_visits: 0,
    };
    cur.spend += s.spend;
    cur.impressions += s.impressions;
    cur.clicks += s.clicks;
    cur.profile_visits += s.profile_visits || 0;
    statBy.set(s.ad_entity_id, cur);
  }
  const dealsByAd = new Map();
  for (const d of deals) {
    if (!d.ad_id) continue;
    if (!dealsByAd.has(d.ad_id)) dealsByAd.set(d.ad_id, []);
    dealsByAd.get(d.ad_id).push(d);
  }
  const children = (id) => entities.filter((e) => e.parent_id === id);

  const node = (e) => {
    const kids =
      e.level === "ad" ? [] : children(e.id).map(node).sort(byStatusThenSpend);
    let base;
    if (e.level === "ad") {
      const st = statBy.get(e.id) || {
        spend: 0,
        impressions: 0,
        clicks: 0,
        profile_visits: 0,
      };
      const ds = dealsByAd.get(e.external_id) || [];
      const f = funnelOf(ds, reached, stages);
      const tc = touchBy.get(e.external_id);
      const as = assist.get(e.external_id);
      base = {
        ...st,
        ...f,
        returned: tc?.returned || 0,
        // Переписки Meta и «через профиль/сайт после клика» (adAssist.js) — в лиды не входят.
        conversations: as?.conversations || 0,
        assist: as?.assist || 0,
        ...(tc
          ? {
              leads: f.leads + tc.returned,
              replied: f.replied + tc.replied,
              dialogs: f.dialogs + tc.dialogs,
              quals: f.quals + tc.quals,
              quals_a: f.quals_a + (tc.quals_a || 0),
              quals_b: f.quals_b + (tc.quals_b || 0),
              set: f.set + tc.set,
              held: f.held + tc.held,
            }
          : {}),
      };
    } else {
      base = kids.reduce(
        (a, k) => ({
          spend: a.spend + k.spend,
          impressions: a.impressions + k.impressions,
          clicks: a.clicks + k.clicks,
          profile_visits: a.profile_visits + (k.profile_visits || 0),
          leads: a.leads + k.leads,
          quals: a.quals + k.quals,
          quals_a: a.quals_a + (k.quals_a || 0),
          quals_b: a.quals_b + (k.quals_b || 0),
          set: a.set + k.set,
          held: a.held + k.held,
          sales: a.sales + k.sales,
          revenue: a.revenue + k.revenue,
          ignored: a.ignored + k.ignored,
          repeats: a.repeats + (k.repeats || 0),
          replied: a.replied + (k.replied || 0),
          dialogs: a.dialogs + (k.dialogs || 0),
          returned: a.returned + (k.returned || 0),
          conversations: a.conversations + (k.conversations || 0),
          assist: a.assist + (k.assist || 0),
        }),
        {
          spend: 0,
          impressions: 0,
          clicks: 0,
          profile_visits: 0,
          leads: 0,
          quals: 0,
          quals_a: 0,
          quals_b: 0,
          set: 0,
          held: 0,
          sales: 0,
          revenue: 0,
          ignored: 0,
          repeats: 0,
          replied: 0,
          dialogs: 0,
          returned: 0,
          conversations: 0,
          assist: 0,
        },
      );
    }
    const status = adStatus(e.status);
    return {
      entity: e,
      ...base,
      status,
      // Крутится сейчас: сама включена и внутри есть хоть одно включённое объявление
      // (статус объявления в Meta уже учитывает остановленные группу и кампанию).
      // Остальное прячем под «показать выключенные»; суммы строк — по всем детям.
      running: e.level === "ad" ? status.key !== "off" : status.key !== "off" && kids.some((k) => k.running),
      hiddenKids: kids.filter((k) => !k.running).length,
      ctr: div(base.clicks, base.impressions),
      cpc: div(base.spend, base.clicks),
      cpm: base.impressions ? (base.spend / base.impressions) * 1000 : null,
      cr_click_lead: div(base.leads, base.clicks),
      cpl: div(base.spend, base.leads),
      cpq: div(base.spend, base.quals),
      cpq_a: div(base.spend, base.quals_a),
      roas: base.spend ? div(base.revenue, base.spend) : null,
      ignore_share: div(base.ignored, base.leads),
      ...dialogRatios(base),
      low_data: base.quals < minQuals,
      children: kids,
    };
  };

  const campaigns = entities
    .filter((e) => e.level === "campaign")
    .map(node)
    .sort(byStatusThenSpend);
  // По кабинетам (наш neo almaty против подрядчиков): сумма кампаний кабинета.
  const byAcc = new Map();
  for (const c of campaigns) {
    const k = c.entity.account_id || "—";
    if (!byAcc.has(k)) byAcc.set(k, []);
    byAcc.get(k).push(c);
  }
  const cabinets = [...byAcc]
    .map(([account_id, cs]) => {
      const sum = (f) => cs.reduce((a, c) => a + (c[f] || 0), 0);
      const b = Object.fromEntries(
        ["spend", "impressions", "clicks", "profile_visits", "leads", "quals", "quals_a", "quals_b", "set", "held", "sales", "revenue", "ignored", "repeats", "replied", "dialogs", "returned", "conversations", "assist"].map((f) => [f, sum(f)]),
      );
      return {
        account_id,
        ...b,
        ctr: div(b.clicks, b.impressions),
        cpc: div(b.spend, b.clicks),
        cpm: b.impressions ? (b.spend / b.impressions) * 1000 : null,
        cr_click_lead: div(b.leads, b.clicks),
        cpl: div(b.spend, b.leads),
        cpq: div(b.spend, b.quals),
        cpq_a: div(b.spend, b.quals_a),
        roas: b.spend ? div(b.revenue, b.spend) : null,
        ignore_share: div(b.ignored, b.leads),
        ...dialogRatios(b),
      };
    })
    .sort((a, b) => b.spend - a.spend || b.leads - a.leads);
  const known = new Set(
    entities.filter((e) => e.level === "ad").map((e) => e.external_id),
  );
  // Leads that came through an ad converter but carry no (known) ad id.
  const noAd = deals.filter(
    (d) => d.utm_campaign && (!d.ad_id || !known.has(d.ad_id)),
  );
  return {
    campaigns,
    cabinets,
    hidden: campaigns.filter((c) => !c.running).length,
    noAd: noAd.length ? funnelOf(noAd, reached, stages) : null,
  };
}

// Переходы в профиль: всего по статистике Instagram, из рекламы других воронок
// (нажали на аватарку вместо кнопки), из РК на профиль; остальное — органика.
export function profileVisitsBlock({ total, rows, ownAds = 0 }) {
  const others = rows
    .filter((r) => r.converter.entry_source !== "instagram")
    .map((r) => ({ converter: r.converter, visits: r.profile_visits }));
  const known = others
    .filter((o) => o.visits != null)
    .reduce((a, o) => a + o.visits, 0);
  const profile = rows.find((r) => r.converter.entry_source === "instagram");
  return {
    total,
    others,
    fromOthers: known,
    ownAds,
    organic: total == null ? null : Math.max(0, total - known - ownAds),
    leads: profile?.leads ?? null,
    cr: total ? div(profile?.leads ?? 0, total) : null,
  };
}

// Маркетинг → «Конвертеры»: один конвертер (по названию — «Сайт-каталог», «Гайд-каталог»…) по всем
// источникам сразу. Строка конвертера — сумма выбранных источников, вложенные строки — по источнику.
// Посещения складываются, только если известны у всех слагаемых; иначе у суммы — н/д.
const SUMMED = [
  "leads",
  "quals",
  "quals_a",
  "quals_b",
  "set",
  "held",
  "sales",
  "revenue",
  "ignored",
  "repeats",
];
function withRatios(r) {
  return {
    ...r,
    cr_entry_lead: r.entry ? div(r.leads, r.entry) : null,
    cr_lead_qual: div(r.quals, r.leads),
    cr_qual_held: div(r.held, r.quals),
    cr_held_sale: div(r.sales, r.held),
    cpl: r.budget == null ? null : div(r.budget, r.leads),
    cpq: r.budget == null ? null : div(r.budget, r.quals),
    cpq_a: r.budget == null ? null : div(r.budget, r.quals_a),
    roas: r.budget ? div(r.revenue, r.budget) : null,
    ignore_share: div(r.ignored, r.leads),
  };
}
export function converterMatrix({
  deals,
  events,
  stages,
  converters,
  sources,
  sourceSel = [],
  spendByConverter,
  spendKnown,
  entries,
  brandId,
}) {
  const picked = (id) => !sourceSel.length || sourceSel.includes(id);
  const live = converters.filter(
    (c) => !c.is_archived && picked(c.demand_source_id),
  );
  const { rows } = converterFunnels({
    deals,
    events,
    stages,
    converters: live,
    spendByConverter,
    spendKnown,
    entries,
    brandId,
  });
  const srcName = new Map(sources.map((s) => [s.id, s.name]));
  const groups = new Map();
  for (const r of rows) {
    const name = r.converter.name;
    if (!groups.has(name)) groups.set(name, []);
    groups
      .get(name)
      .push({ ...r, source: srcName.get(r.converter.demand_source_id) ?? "—" });
  }
  const out = [...groups].map(([name, kids]) => {
    const sum = Object.fromEntries(
      SUMMED.map((k) => [k, kids.reduce((a, x) => a + (x[k] || 0), 0)]),
    );
    const entry = kids.every((x) => x.entry != null)
      ? kids.reduce((a, x) => a + x.entry, 0)
      : null;
    const budget = kids.every((x) => x.budget == null)
      ? null
      : kids.reduce((a, x) => a + (x.budget || 0), 0);
    const visible = kids.filter(
      (x) => x.leads || x.repeats || x.sales || x.entry || x.budget,
    );
    return {
      name,
      ...withRatios({ ...sum, entry, budget }),
      children: (visible.length ? visible : kids).sort(
        (a, b) =>
          (b.entry || 0) + b.leads * 100 - ((a.entry || 0) + a.leads * 100),
      ),
    };
  });
  return out.sort(
    (a, b) => b.leads - a.leads || (b.entry || 0) - (a.entry || 0),
  );
}
