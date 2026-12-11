import { Fragment, useState, useMemo, useEffect } from 'react'
import { useParams, useNavigate, Link } from 'react-router-dom'
import { useV2Data } from '../../lib/v2/useV2Data'
import { sourceCards, converterFunnels, performanceTree, profileVisitsBlock } from '../../lib/v2/marketing'
import { periodPace } from '../../lib/v2/period'
import { usePeriod } from '../../context/PeriodContext'
import PeriodPicker from '../v2/PeriodPicker'
import CityFilter, { useCity } from '../v2/CityFilter'
import CycleBlock, { useClosedSales } from '../v2/CycleBlock'
import { loadAdEntities, loadMetaUi, loadAdTouches, loadConverterEntries, loadUtmRules } from '../../lib/v2/loaders'
import { countedTouches } from '../../lib/v2/adTouches'
import { adAssist, assistRule, splitAssist, netAssistByDay } from '../../lib/v2/adAssist'
import { getDisplaySettings } from '../../lib/api/settings'
import KpiCards from '../v2/KpiCards'
import { fmtValue } from '../v2/PlanFactTree'
import TaplinkPage from '../Taplink/TaplinkPage'
import EmptyState from '../common/EmptyState'
import TaskModal from '../Tasks/TaskModal'
import { listTags, listPeople } from '../../lib/api/tasks'
import '../v2/v2.css'
import './Marketing.css'

const CONVERTER_COLS = [
  { key: 'entry', label: 'Клики', fmt: 'int', hint: 'Профиль — переходы в профиль Instagram; реклама — клики по ссылке; сайт — сессии' },
  { key: 'cr_entry_lead', label: 'Клик → заявка', fmt: 'pct' },
  { key: 'profile_visits', label: 'В профиль', fmt: 'int', hint: 'Из рекламы воронки: нажали на аватарку аккаунта вместо кнопки (WhatsApp, «Перейти на сайт»)' },
  { key: 'leads', label: 'Заявки', fmt: 'int', hint: 'Уникальные: первая заявка клиента' },
  { key: 'repeats', label: 'Повторные', fmt: 'int', hint: 'Клиент уже оставлял заявку раньше — не новая заявка, но продажа засчитывается' },
  { key: 'cr_lead_qual', label: 'Заявка → квал', fmt: 'pct' },
  { key: 'quals', label: 'Квалы', fmt: 'int', hint: 'Все квалы: А + Б (+ без указанного срока)' },
  { key: 'quals_a', label: 'Квалы А', fmt: 'int', hint: 'Срок покупки до месяца (поле «Когда нужно»: срочно, 14 дней, месяц)' },
  { key: 'quals_b', label: 'Квалы Б', fmt: 'int', hint: 'Срок покупки до 3 месяцев (поле «Когда нужно»: «В течение 3-х месяцев»)' },
  { key: 'held', label: 'Встречи', fmt: 'int' },
  { key: 'sales', label: 'Продажи', fmt: 'int' },
  { key: 'revenue', label: 'Выручка', fmt: 'money' },
  { key: 'budget', label: 'Вложения', fmt: 'money' },
  { key: 'cpl', label: 'Цена заявки', fmt: 'money' },
  { key: 'cpq', label: 'Цена квала', fmt: 'money', hint: 'Вложения ÷ все квалы (А + Б)' },
  { key: 'cpq_a', label: 'Цена квала А', fmt: 'money', hint: 'Вложения ÷ квалы А' },
  { key: 'roas', label: 'ROAS', fmt: 'ratio1' },
  { key: 'ignore_share', label: 'Игнор', fmt: 'pct' },
]

const PERF_COLS = [
  { key: 'spend', label: 'Вложено', fmt: 'money' },
  { key: 'impressions', label: 'Показы', fmt: 'int' },
  { key: 'cpm', label: 'CPM', fmt: 'money', hint: 'Стоимость 1000 показов' },
  { key: 'clicks', label: 'Клики', fmt: 'int', hint: 'Клики по ссылке объявления — переход в WhatsApp или на сайт' },
  { key: 'ctr', label: 'CTR', fmt: 'pct', hint: 'Клики / показы' },
  { key: 'cpc', label: 'Цена клика', fmt: 'money' },
  { key: 'profile_visits', label: 'В профиль', fmt: 'int', hint: 'Переходы в профиль Instagram из объявления: нажали на аккаунт, а не на кнопку' },
  { key: 'leads', label: 'Заявки', fmt: 'int', hint: 'Уникальные: первая заявка клиента' },
  { key: 'cr_click_lead', label: 'Клик → заявка', fmt: 'pct', hint: 'Сколько кликнувших написали' },
  { key: 'cpl', label: 'Цена заявки', fmt: 'money' },
  { key: 'repeats', label: 'Повторные', fmt: 'int', hint: 'Клиент уже оставлял заявку раньше — не новая заявка, но продажа засчитывается' },
  { key: 'returned', label: 'Вернулись', fmt: 'int', hint: 'Клиенты с уже существующей сделкой, снова написавшие по клику на это объявление после 7+ дней тишины (как «начатая переписка» в Meta). Уже входят в «Заявки», «Ответили», «Диалог 3+» и «Квалы»; продажа остаётся на их сделке' },
  { key: 'conversations', label: 'Переписки Meta', fmt: 'int', hint: 'Начатые переписки по данным Meta (атрибуция как в Ads Manager)' },
  { key: 'assist', label: 'Через профиль/сайт', fmt: 'int', hint: 'Кликнули по объявлению, а написали позже через профиль или сайт: переписки Meta − заявки хаба с этим объявлением, по дням (не меньше нуля). Только WhatsApp Алматы. В «Заявки» не входят; квалы и продажи — только по сделкам с объявлением' },
  { key: 'replied', label: 'Ответили', fmt: 'int', hint: 'Заявки, где клиент ответил хоть раз после нашего сообщения (автоответ тоже наш)' },
  { key: 'dialogs', label: 'Диалог 3+', fmt: 'int', hint: 'Клиент ответил 3+ раза: подряд идущие сообщения — один ответ, самое первое не считается (как в «Аналитике дохода»)' },
  { key: 'silent_share', label: '% игнора', fmt: 'pct', hint: '1 − диалог 3+ ÷ заявки — как «Процент игнора» в «Аналитике дохода»' },
  { key: 'quals', label: 'Квалы', fmt: 'int', hint: 'Все квалы: А + Б (+ без указанного срока)' },
  { key: 'quals_a', label: 'Квалы А', fmt: 'int', hint: 'Срок покупки до месяца (поле «Когда нужно»: срочно, 14 дней, месяц)' },
  { key: 'quals_b', label: 'Квалы Б', fmt: 'int', hint: 'Срок покупки до 3 месяцев (поле «Когда нужно»: «В течение 3-х месяцев»)' },
  { key: 'cpq', label: 'Цена квала', fmt: 'money', hint: 'Вложения ÷ все квалы (А + Б)' },
  { key: 'cpq_a', label: 'Цена квала А', fmt: 'money', hint: 'Вложения ÷ квалы А' },
  { key: 'held', label: 'Встречи', fmt: 'int' },
  { key: 'sales', label: 'Продажи', fmt: 'int' },
  { key: 'revenue', label: 'Выручка', fmt: 'money' },
  { key: 'roas', label: 'ROAS', fmt: 'ratio1' },
  { key: 'ignore_share', label: 'Тег «игнор»', fmt: 'pct', hint: 'Доля заявок, которым менеджер поставил тег «игнор» в amoCRM' },
]

function Funnelette({ r }) {
  // Mini funnel: share of leads reaching qual / meeting / sale.
  const base = r.leads || 1
  const step = (v) => `${Math.max(2, (v / base) * 100)}%`
  return (
    <div className="funnelette" title={`заявки ${r.leads} → квал ${r.quals} → встреча ${r.held} → продажа ${r.sales}`}>
      <span style={{ width: '100%' }} />
      <span style={{ width: step(r.quals) }} />
      <span style={{ width: step(r.held) }} />
      <span style={{ width: step(r.sales) }} />
    </div>
  )
}

function StatusDot({ status }) {
  return <span className={`perf__dot perf__dot--${status.key}`} title={`${status.label}${status.hint && status.hint !== status.label ? ` · ${status.hint}` : ''}`} />
}

function PerfRows({ nodes, depth, open, toggle, showOff, onCreative }) {
  return nodes
    .filter((n) => showOff || n.running)
    .map((n) => {
      const kids = n.children?.some((k) => showOff || k.running)
      const isOpen = open[n.entity.id] ?? (depth === 0 && n.status.key !== 'off')
      const isAd = n.entity.level === 'ad'
      return (
        <Fragment key={n.entity.id}>
          <tr className={`pft__row pft__row--d${depth} ${kids || isAd ? 'rep__clickable' : ''} ${n.status.key === 'off' ? 'perf__row--off' : ''}`}>
            <td
              className="rep__lcol pft__name"
              style={{ paddingLeft: 12 + depth * 22 }}
              onClick={() => (isAd ? onCreative(n) : kids && toggle(n.entity.id, isOpen))}
            >
              {kids ? <span className="mx__caret">{isOpen ? '▾' : '▸'}</span> : <span className="mx__caret" />}
              <StatusDot status={n.status} />
              {isAd && n.entity.thumbnail_url && <img className="perf__thumb" src={n.entity.thumbnail_url} alt="" loading="lazy" />}
              <span className={isAd ? 'perf__adname' : ''}>{n.entity.name.replace(/^v2demo · /, '')}</span>
              {isAd && n.low_data && <span className="perf__badge">мало данных</span>}
              {!showOff && n.hiddenKids > 0 && (
                <span className="perf__badge" title="Выключенные внутри скрыты, но их расход и обращения за период входят в цифры строки">
                  +{n.hiddenKids} выкл.
                </span>
              )}
            </td>
            {PERF_COLS.map((c) => (
              <td key={c.key} className={`rep__num mono ${isAd && (c.key === 'roas' || c.key === 'sales' || c.key === 'revenue') ? 'perf__muted' : ''}`}>
                {fmtValue(c.fmt, n[c.key])}
              </td>
            ))}
          </tr>
          {kids && isOpen && <PerfRows nodes={n.children} depth={depth + 1} open={open} toggle={toggle} showOff={showOff} onCreative={onCreative} />}
        </Fragment>
      )
    })
}

function ProfileVisits({ block }) {
  const v = (x) => (x == null ? 'н/д' : fmtValue('int', x))
  return (
    <section className="src__block pv">
      <h3 className="src__section">Переходы в профиль</h3>
      <div className="pv__grid">
        <div className="pv__card">
          <span className="pv__label">Всего переходов в профиль</span>
          <b className="pv__value mono">{v(block.total)}</b>
          <span className="pv__sub">статистика Instagram за период</span>
        </div>
        <div className="pv__card">
          <span className="pv__label">Из других воронок</span>
          <b className="pv__value mono">{v(block.fromOthers)}</b>
          <ul className="pv__list">
            {block.others.map((o) => (
              <li key={o.converter.id}>
                <span>{o.converter.name}</span>
                <b className="mono">{o.visits == null ? 'н/д' : fmtValue('int', o.visits)}</b>
              </li>
            ))}
          </ul>
        </div>
        <div className="pv__card">
          <span className="pv__label">Реклама на профиль</span>
          <b className="pv__value mono">{v(block.ownAds)}</b>
          <span className="pv__sub">РК с целью «посещения профиля»</span>
        </div>
        <div className="pv__card">
          <span className="pv__label">Органика</span>
          <b className="pv__value mono">{v(block.organic)}</b>
          <span className="pv__sub">посты, reels, сторис, поиск, рекомендации — без рекламы</span>
        </div>
        <div className="pv__card">
          <span className="pv__label">Заявки с профиля</span>
          <b className="pv__value mono">{v(block.leads)}</b>
          <span className="pv__sub">переход → заявка {block.cr == null ? 'н/д' : fmtValue('pct', block.cr)}</span>
        </div>
      </div>
      <p className="v2__note">
        Переходы из других воронок — из Meta: человек увидел рекламу с кнопкой WhatsApp или «Перейти на сайт», но нажал на
        аватарку аккаунта и попал в профиль. «н/д» — у воронки за период не было рекламы. Органика — всё остальное.
      </p>
    </section>
  )
}

// Instagram-пост объявления можно встроить: /p/<код>/embed показывает сам креатив (видео, карусель).
const igEmbed = (permalink) => {
  const m = String(permalink || '').match(/instagram\.com\/(p|reel|tv)\/([\w-]+)/)
  return m ? `https://www.instagram.com/${m[1]}/${m[2]}/embed` : null
}

function CreativeModal({ node, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const e = node.entity
  const embed = igEmbed(e.permalink)
  return (
    <div className="confirm__backdrop" onClick={onClose}>
      <div className="creative" role="dialog" aria-modal="true" onClick={(ev) => ev.stopPropagation()}>
        <div className="creative__head">
          <div>
            <h3 className="creative__title">{e.name}</h3>
            <span className="creative__status">
              <StatusDot status={node.status} /> {node.status.label}
              {node.status.hint && node.status.hint !== node.status.label ? ` · ${node.status.hint}` : ''}
            </span>
          </div>
          <button className="creative__close" onClick={onClose} aria-label="Закрыть">
            ×
          </button>
        </div>
        <div className="creative__media">
          {embed ? (
            <iframe title={e.name} src={embed} loading="lazy" allowFullScreen />
          ) : e.thumbnail_url ? (
            <img src={e.thumbnail_url} alt={e.name} />
          ) : (
            <p className="cycle__empty">Превью нет — Meta не отдала креатив (объявление удалено или в архиве).</p>
          )}
        </div>
        <div className="creative__stats">
          {[
            ['Расход', fmtValue('money', node.spend)],
            ['Клики', fmtValue('int', node.clicks)],
            ['В профиль', fmtValue('int', node.profile_visits)],
            ['Заявки', fmtValue('int', node.leads)],
            ['Квалы', fmtValue('int', node.quals)],
            ['Цена квала', fmtValue('money', node.cpq)],
            ['Продажи', fmtValue('int', node.sales)],
          ].map(([k, v]) => (
            <span key={k}>
              {k} <b className="mono">{v}</b>
            </span>
          ))}
        </div>
        <div className="creative__links">
          {e.permalink && (
            <a className="btn btn--ghost" href={e.permalink} target="_blank" rel="noreferrer">
              Открыть в Instagram
            </a>
          )}
          {e.preview_url && (
            <a className="btn btn--ghost" href={e.preview_url} target="_blank" rel="noreferrer">
              Превью рекламы в Facebook
            </a>
          )}
        </div>
      </div>
    </div>
  )
}

// Маркетинг, уровни 2–3 — дашборд источника: конвертеры и Performance.
export default function SourcePage() {
  const { sourceId } = useParams()
  const { period } = usePeriod()
  const month = `${period.from.slice(0, 7)}-01`
  const navigate = useNavigate()
  const [cityId, setCityId] = useCity()
  const d = useV2Data({ period, cityId })
  const [entities, setEntities] = useState([])
  const [entries, setEntries] = useState(new Map())
  const [minQuals, setMinQuals] = useState(10)
  const [open, setOpen] = useState({})
  const [showTaplink, setShowTaplink] = useState(false)
  const [deciding, setDeciding] = useState(false)
  const [showOff, setShowOff] = useState(false)
  const [creative, setCreative] = useState(null)
  const [metaUi, setMetaUi] = useState({ names: {}, assist: {} })
  const accNames = metaUi.names
  useEffect(() => {
    loadMetaUi().then(setMetaUi).catch(() => {})
  }, [])
  const [touchRaw, setTouchRaw] = useState(null)

  const source = d.byId.sources[sourceId]
  const converters = useMemo(
    () => d.dict.converters.filter((c) => c.demand_source_id === sourceId && !c.is_archived),
    [d.dict.converters, sourceId]
  )
  const deals = useMemo(() => d.deals.filter((x) => x.demand_source_id === sourceId), [d.deals, sourceId])
  const brandOfSource = source?.brand_id
  const closed = useClosedSales(period, { brandId: d.brandId, cityId, city: d.city })
  const closedHere = useMemo(() => closed.deals.filter((x) => x.demand_source_id === sourceId), [closed.deals, sourceId])

  useEffect(() => {
    if (!brandOfSource) return
    loadAdEntities(brandOfSource).then((all) => setEntities(all.filter((e) => e.demand_source_id === sourceId)))
    getDisplaySettings().then((s) => setMinQuals(s?.perf_min_quals ?? 10))
  }, [brandOfSource, sourceId])

  useEffect(() => {
    if (!converters.length) return
    loadUtmRules(brandOfSource).then((rules) => loadConverterEntries(period, converters, d.adStats, rules, { adsOnly: !!cityId }).then(setEntries))
  }, [period, converters, d.adStats, brandOfSource, cityId])

  const card = useMemo(() => {
    if (!source) return null
    const { cards } = sourceCards({
      deals,
      events: d.events,
      plans: d.plans,
      spendBySource: d.spend.bySource,
      spendBrands: d.spendBrands,
      stages: d.stages,
      sources: [source],
    })
    return cards[0]
  }, [source, deals, d.events, d.plans, d.spend, d.spendBrands, d.stages])

  // Переходы в профиль из рекламы (нажали на аватарку, а не на кнопку объявления) —
  // из Meta, по конвертеру объявления: WhatsApp, сайт, гайд, а у «Профиля» — РК на профиль.
  const profileVisits = useMemo(() => {
    const m = new Map()
    for (const r of d.adStats) {
      if (!r.converter_id || !converters.some((c) => c.id === r.converter_id)) continue
      m.set(r.converter_id, (m.get(r.converter_id) || 0) + (r.profile_visits || 0))
    }
    return m
  }, [converters, d.adStats])

  const funnels = useMemo(
    () =>
      converterFunnels({
        deals,
        events: d.events,
        stages: d.stages,
        converters,
        spendByConverter: d.spend.byConverter,
        spendKnown: d.spendBrands.has(brandOfSource),
        entries,
        brandId: brandOfSource,
        profileVisits,
      }),
    [deals, d.events, d.stages, converters, d.spend, d.spendBrands, entries, brandOfSource, profileVisits]
  )
  const profileBlock = useMemo(() => {
    const prof = converters.find((c) => c.entry_source === 'instagram')
    return prof
      ? profileVisitsBlock({ total: entries.get(prof.id) ?? null, rows: funnels.rows, ownAds: profileVisits.get(prof.id) ?? 0 })
      : null
  }, [converters, entries, funnels.rows, profileVisits])

  // Повторные клиенты, пришедшие с рекламы, — лиды объявлений (0053, adTouches.js).
  useEffect(() => {
    let live = true
    loadAdTouches(period).then((r) => live && setTouchRaw(r)).catch(() => live && setTouchRaw(null))
    return () => {
      live = false
    }
  }, [period])
  const touches = useMemo(() => (touchRaw ? countedTouches(touchRaw.rows, touchRaw) : []), [touchRaw])

  // Таргет через профиль / сайт (adAssist.js): переписки Meta − лиды хаба по объявлению за день.
  const assist = useMemo(() => {
    const byId = new Map(entities.map((e) => [e.id, e]))
    const campOf = (e) => {
      let x = e
      while (x && x.level !== 'campaign') x = byId.get(x.parent_id)
      return x
    }
    const ok = assistRule(metaUi.assist)
    const adByExt = new Map(entities.filter((e) => e.level === 'ad').map((e) => [e.external_id, e]))
    const eligible = (ext) => {
      const a = adByExt.get(ext)
      return !!a && ok(a, campOf(a)?.name)
    }
    const res = adAssist({ stats: d.adStats, deals, touches, eligible })
    // Только профиль (владелец 09.12: «Да, только профиль»): заявки сайта остаются в «Сайт» по их кодам входа.
    const ids = converters.filter((c) => c.entry_source === 'instagram').map((c) => c.id)
    const convOfAds = new Map()
    for (const ext of res.byAd.keys()) {
      const c = adByExt.get(ext)?.converter_id
      if (c) convOfAds.set(c, (convOfAds.get(c) || 0) + 1)
    }
    const adsConv = [...convOfAds].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    // Переносим только заявки на номер WhatsApp Алматы (Polygram, до 11.12.2026 Kelesu) и за вычетом рекламных заявок без кода.
    const phone = metaUi.assist?.phone ?? '+77766708505'
    const onPhone = deals.filter((x) => x.wa_phone === phone)
    const net = netAssistByDay({ byDay: res.byDay, deals: onPhone, adsIds: adsConv ? [adsConv] : [] })
    const minus = splitAssist({ byDay: net, deals: onPhone, ids })
    const moved = [...minus.values()].reduce((a, v) => a + v, 0)
    const netTotal = [...net.values()].reduce((a, v) => a + v, 0)
    return { ...res, minus, moved, notFound: netTotal - moved, adsConv }
  }, [entities, metaUi.assist, d.adStats, deals, touches, converters])

  // Конвертеры с поправкой: профиль / сайт − пришедшие после клика, строка «Таргет вкл. через профиль/сайт».
  const convRows = useMemo(() => {
    const withLeads = (r, leads) => ({
      ...r,
      leads,
      cr_entry_lead: r.entry ? leads / r.entry : r.cr_entry_lead,
      cr_lead_qual: leads ? r.quals / leads : null,
      cpl: r.budget == null || !leads ? null : r.budget / leads,
    })
    const out = []
    for (const r of funnels.rows) {
      const minus = assist.minus.get(r.converter.id) || 0
      out.push(minus ? { ...withLeads(r, r.leads - minus), assistMinus: minus } : r)
      if (assist.moved && r.converter.id === assist.adsConv) {
        out.push({ ...withLeads(r, r.leads + assist.moved), converter: { id: 'assist', name: 'Таргет вкл. через профиль/сайт' }, assistRow: true })
      }
    }
    return out
  }, [funnels.rows, assist])

  const perf = useMemo(() => {
    const ids = new Set(entities.map((e) => e.id))
    return performanceTree({
      entities,
      stats: d.adStats.filter((r) => ids.has(r.ad_entity_id)),
      deals,
      events: d.events,
      stages: d.stages,
      minQuals,
      touches,
      assist: assist.byAd,
    })
  }, [entities, d.adStats, deals, d.events, d.stages, minQuals, touches, assist.byAd])

  if (!d.loading && !source) {
    return <EmptyState title="Источник не найден" description="Возможно, он относится к другому бренду." action={<button className="btn btn--primary" onClick={() => navigate('/marketing')}>К источникам</button>} />
  }
  if (!card) return <p style={{ color: 'var(--ink-400)' }}>Загрузка…</p>

  const pace = periodPace(period)
  const kpis = [
    { key: 'budget', label: 'Бюджет', plan: card.planM.budget, fact: card.factM.budget, fmt: 'money', lowerBetter: true, additive: true },
    { key: 'revenue', label: 'Выручка', plan: card.planM.revenue, fact: card.factM.revenue, fmt: 'money', additive: true },
    { key: 'leads', label: 'Заявки', plan: null, fact: card.fact.leads, fmt: 'int' },
    { key: 'repeats', label: 'Повторные заявки', plan: null, fact: card.fact.repeats || 0, fmt: 'int' },
    { key: 'quals', label: 'Квал-лиды', plan: null, fact: card.fact.quals, fmt: 'int' },
    { key: 'roas', label: 'ROAS', plan: card.planM.roas, fact: card.factM.roas, fmt: 'ratio1' },
    { key: 'cpq', label: 'Стоимость квала', plan: null, fact: card.factM.cpq, fmt: 'money' },
  ]
  const hasTaplink =
    converters.some((c) => c.entry_source === 'taplink') ||
    (d.byId.brands[brandOfSource]?.slug === 'neodiamond' && converters.some((c) => c.entry_source === 'instagram'))
  const toggle = (id, cur) => setOpen((o) => ({ ...o, [id]: !cur }))

  return (
    <div>
      <div className="v2__controls">
        <Link to="/marketing" className="crud__link">
          ← Источники
        </Link>
        <h2 className="src__title">{source.name}</h2>
        <div className="v2__ctrl" style={{ marginLeft: 'auto' }}>
          <span>Период</span>
          <PeriodPicker />
        </div>
        <CityFilter value={cityId} onChange={setCityId} cities={d.city.cities} />
        <button className="btn btn--ghost" onClick={() => setDeciding(true)}>
          + Задача по источнику
        </button>
      </div>

      <KpiCards items={kpis} pace={pace} />

      <h3 className="src__section">Конвертеры</h3>
      {converters.length === 0 ? (
        <p className="v2__note">У источника нет конвертеров — добавьте их в Настройках → Конвертеры.</p>
      ) : (
        <div className="rep__table-wrap">
          <table className="rep__table pft">
            <thead>
              <tr>
                <th className="rep__lcol">Конвертер</th>
                <th>Воронка</th>
                {CONVERTER_COLS.map((c) => (
                  <th key={c.key} title={c.hint || ''}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {convRows.map((r) => (
                <tr key={r.converter.id} className={r.assistRow ? 'perf__assist' : ''}>
                  <td
                    className="rep__lcol pft__name"
                    title={
                      r.assistRow
                        ? `Реклама → WhatsApp + ${assist.moved} заявок профиля на WhatsApp Алматы, пришедших после клика. По объявлениям разница «переписки Meta − заявки хаба» — ${assist.total}; рекламные заявки без кода уже в «Реклама → WhatsApp»; не найдено — ${assist.notFound} (заявок профиля за день не хватило). Квалы и продажи — только по сделкам с объявлением`
                        : r.assistMinus
                          ? `Без ${r.assistMinus} пришедших после клика по рекламе — они в строке «Таргет вкл. через профиль/сайт»`
                          : ''
                    }
                  >
                    {r.converter.name}
                    {r.assistMinus ? <span className="perf__badge">−{r.assistMinus} после клика</span> : null}
                  </td>
                  <td>
                    <Funnelette r={r} />
                  </td>
                  {CONVERTER_COLS.map((c) => (
                    <td key={c.key} className="rep__num mono">
                      {fmtValue(c.fmt, r[c.key])}
                    </td>
                  ))}
                </tr>
              ))}
              {funnels.orphan && (
                <tr className="perf__noad">
                  <td className="rep__lcol">Без конвертера</td>
                  <td />
                  {CONVERTER_COLS.map((c) => (
                    <td key={c.key} className="rep__num mono">
                      {['leads', 'repeats', 'quals', 'quals_a', 'quals_b', 'held', 'sales'].includes(c.key) ? fmtValue('int', funnels.orphan[c.key]) : c.key === 'revenue' ? fmtValue('money', funnels.orphan.revenue) : ''}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="v2__note">
        Воронка: заявка → квал → встреча → продажа (ширина — доля от заявок). Заявка — первая заявка клиента;
        «Повторные» — клиент уже оставлял заявку раньше: в заявки и конверсии не входит, его продажа и выручка
        засчитываются. «Клики» — у профиля переходы в профиль Instagram, у рекламы клики по ссылке, у сайта сессии;
        «В профиль» — сколько людей из воронки перешли в профиль Instagram вместо её кнопки; «н/д» — данных нет.
        «Таргет вкл. через профиль/сайт» — «Реклама → WhatsApp» плюс заявки профиля на WhatsApp Алматы, пришедшие после клика:
        по дням разница «переписки Meta − заявки хаба по объявлениям» за вычетом рекламных заявок без кода; на столько же
        уменьшен профиль. Сайт не трогаем — его заявки по кодам входа. Если профиля за день не хватило, остаток — «не найдено»
        (в подсказке строки). Квалы и продажи не переносятся.
      </p>

      {profileBlock && <ProfileVisits block={profileBlock} />}

      {hasTaplink && (
        <div className="src__block">
          <button className="btn btn--ghost" onClick={() => setShowTaplink((v) => !v)}>
            {showTaplink ? 'Скрыть' : 'Показать'} вход «Профиль»: таплинк (link.neodiamond.kz)
          </button>
          {showTaplink && (
            <div className="src__embed">
              <TaplinkPage />
            </div>
          )}
        </div>
      )}

      <div className="perf__head">
        <h3 className="src__section">Performance</h3>
        {perf.campaigns.length > 0 && (
          <div className="perf__legend">
            <span>
              <StatusDot status={{ key: 'active', label: 'Работает' }} /> крутится <b className="mono">{perf.campaigns.filter((c) => c.running).length}</b>
            </span>
            <span>
              <StatusDot status={{ key: 'off', label: 'Отключена' }} /> выключена <b className="mono">{perf.hidden}</b>
            </span>
            {perf.hidden > 0 && (
              <button className="crud__link" onClick={() => setShowOff((v) => !v)}>
                {showOff ? 'Скрыть выключенные' : `Показать выключенные (${perf.hidden})`}
              </button>
            )}
          </div>
        )}
      </div>
      {creative && <CreativeModal node={creative} onClose={() => setCreative(null)} />}
      {perf.cabinets.length > 1 && (
        <div className="rep__table-wrap perf__cabinets">
          <table className="rep__table pft">
            <thead>
              <tr>
                <th className="rep__lcol">Кабинет</th>
                {PERF_COLS.map((c) => (
                  <th key={c.key} title={c.hint || ''}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {perf.cabinets.map((r) => (
                <tr key={r.account_id} className="pft__row pft__row--d0">
                  <td className="rep__lcol pft__name">{accNames[r.account_id] ?? r.account_id}</td>
                  {PERF_COLS.map((c) => (
                    <td key={c.key} className="rep__num mono">
                      {fmtValue(c.fmt, r[c.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {perf.campaigns.length === 0 ? (
        <p className="v2__note">
          Рекламных кампаний, привязанных к этому источнику, нет. Привяжите кампании в Настройках → Рекламные кампании.
        </p>
      ) : (
        <div className="rep__table-wrap">
          <table className="rep__table pft">
            <thead>
              <tr>
                <th className="rep__lcol">Кампания / группа / объявление</th>
                {PERF_COLS.map((c) => (
                  <th key={c.key} title={c.hint || ''}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <PerfRows nodes={perf.campaigns} depth={0} open={open} toggle={toggle} showOff={showOff} onCreative={setCreative} />
              {perf.noAd && (
                <tr className="perf__noad">
                  <td className="rep__lcol">Без объявления</td>
                  {PERF_COLS.map((c) => (
                    <td key={c.key} className="rep__num mono">
                      {['leads', 'repeats', 'returned', 'replied', 'dialogs', 'quals', 'quals_a', 'quals_b', 'held', 'sales'].includes(c.key) ? fmtValue('int', perf.noAd[c.key]) : c.key === 'revenue' ? fmtValue('money', perf.noAd.revenue) : ''}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="v2__note">
        Бюджет по РК не планируется — им распоряжается performance, здесь только факт. Креативы оцениваются по цене
        квала, игнору и квалам; «Ответили», «Диалог 3+» и «% игнора» — по переписке amoCRM, как в «Аналитике дохода»; продажи и ROAS на уровне объявления — серым (решения — на уровне кампании и
        группы). Меньше {minQuals} квалов — «мало данных». Показаны только кампании, группы и объявления, которые
        крутятся сейчас (включены и внутри есть включённое объявление); выключенные — по кнопке «Показать выключенные»,
        их расход за период всё равно входит в строку кампании («+N выкл.»). Внутри — по расходу; статус из Meta
        обновляется раз в час. Нажмите на объявление, чтобы посмотреть креатив.
      </p>

      <CycleBlock
        title="Цикл сделки по конвертерам"
        deals={closedHere}
        loading={closed.loading}
        error={closed.error}
        groups={[
          { key: 'conv', label: 'По конвертерам', col: 'Конвертер', keyOf: (x) => x.converter_id, nameOf: (id) => d.byId.converters[id]?.name ?? '—' },
          { key: 'city', label: 'По городам', col: 'Город', keyOf: (x) => x.city_id, nameOf: (id) => closed.cities[id]?.name ?? 'Город не определён' },
        ]}
      />

      {deciding && (
        <SourceTask
          label={`${d.byId.brands[brandOfSource]?.name ?? ''} · ${source.name} · ${month}`}
          onClose={() => setDeciding(false)}
        />
      )}
    </div>
  )
}

/** Задача по источнику — та же карточка, что на доске «Задачи», с тегом «Маркетинг». */
function SourceTask({ label, onClose }) {
  const [ctx, setCtx] = useState(null)
  useEffect(() => {
    Promise.all([listTags(), listPeople()]).then(([tags, people]) => setCtx({ tags, people }))
  }, [])
  if (!ctx) return null
  const mkt = ctx.tags.find((t) => t.name === 'Маркетинг')
  return (
    <TaskModal
      task={{ status: 'todo', title: '', description: `Источник: ${label}`, tag_ids: mkt ? [mkt.id] : [] }}
      tags={ctx.tags}
      people={ctx.people}
      nextPosition={Date.now() / 1e9}
      subtitle={label}
      onClose={onClose}
    />
  )
}
