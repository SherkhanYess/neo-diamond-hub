import { useEffect, useMemo, useState } from 'react'
import { useSession } from '../../context/SessionContext'
import { can } from '../../lib/permissions'
import {
  loadFinanceRefs,
  loadAllTxs,
  loadOpening,
  loadLevels,
  createLevel,
  saveLevel,
  approveLevel,
  deleteLevelDraft,
  loadFpSettings,
  loadProjects,
} from '../../lib/api/finance'
import { listProfiles } from '../../lib/api/profiles'
import { buildDds } from '../../lib/finance/dds'
import { buildEntries } from '../../lib/finance/layer'
import { levelAverages, computeLevel, versionFor, draftFrom, okladOf } from '../../lib/finance/level'
import { buildSeries, ownerFunds, indicators, openOrders, cashNow } from '../../lib/finance/fp'
import { salesOf } from '../../lib/finance/sales'
import { nextMonth } from '../../lib/finance/opening'
import DdsTable from './DdsTable'
import FpView from './FpView'
import LevelView from './LevelView'
import NeedView from './NeedView'
import './Finance.css'

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const monthLabel = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`
function prevMonth(m) {
  const [y, mm] = m.split('-').map(Number)
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`
}
const todayIso = () => new Date().toISOString().slice(0, 10)
const FIRST = '2026-07' // копия Adesk — с 1 июля 2026 (история ФП с июля, ТЗ)
const LOAN_CATS = new Set([576824, 1469456]) // «Кредит», «Полученные займы»
const TABS = [
  { key: 'fp', label: 'ФП план/факт' },
  { key: 'need', label: 'Уровень необходимости' },
  { key: 'level', label: 'Эталон' },
  { key: 'dds', label: 'ДДС по фондам' },
]
const readTab = () => {
  try {
    const t = localStorage.getItem('fin.tab')
    return TABS.some((x) => x.key === t) ? t : 'fp'
  } catch {
    return 'fp'
  }
}

// Вкладка «Финансы»: ФП план/факт (главное — график чистой прибыли), Уровень необходимости (идеальная
// картина по доходам: сколько нужно выручки, один), Эталон (идеальная картина по расходам: распределение
// среднего дохода по фондам, версии — по нему считается план ФП) и ДДС по фондам. Все три читают один слой данных Adesk (src/lib/finance/layer.js). Учёт общий
// на компанию — переключатель бренда здесь не действует.
export default function FinancePage() {
  const { profile, caps } = useSession()
  const ownerOk = can(caps, 'finance_owner')
  const [tab, setTab] = useState(readTab)
  const [month, setMonth] = useState(() => todayIso().slice(0, 7))
  const [base, setBase] = useState(null)
  const [levels, setLevels] = useState(null)
  const [levelSel, setLevelSel] = useState(null)
  const [opening, setOpening] = useState(null)
  const [names, setNames] = useState(new Map())
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const today = todayIso()

  useEffect(() => {
    Promise.all([loadFinanceRefs(), loadAllTxs(), loadLevels(), loadFpSettings(), loadProjects()])
      .then(([refs, txs, lv, settings, projects]) => {
        setBase({ refs, txs, settings, projects })
        setLevels(lv)
      })
      .catch((e) => setError(e.message))
    listProfiles()
      .then((list) => setNames(new Map(list.map((p) => [p.id, p.full_name]))))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!base) return
    let alive = true
    setOpening(null)
    loadOpening(month, base.refs.config)
      .then((v) => alive && setOpening(v))
      .catch((e) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [month, base])

  const calc = useMemo(() => {
    if (!base || !levels) return null
    const { refs, txs, settings, projects } = base
    const R = refs.R
    const revCats = settings.revenue_categories
    const okl = new Map()
    const okladsOf = (v) => {
      if (!v) return null
      if (!okl.has(v.id)) okl.set(v.id, okladOf(v))
      return okl.get(v.id)
    }
    const itemKey = (id) => R.itemById.get(id)?.key
    const entries = buildEntries(txs, R, { okladFor: (person, m) => okladsOf(versionFor(levels, m))?.get(itemKey(person.item_id)) })
    const cache = new Map()
    const calcFor = (v) => {
      if (!v) return null
      if (!cache.has(v.id)) {
        const avg = v.status === 'approved' && v.averages ? v.averages : levelAverages(entries, String(v.period_from), String(v.period_to), revCats)
        cache.set(v.id, { avg, level: computeLevel(v, avg, R) })
      }
      return cache.get(v.id)
    }
    const levelFor = (m) => calcFor(versionFor(levels, m))?.level ?? null
    const series = buildSeries({ entries, levelFor, firstMonth: FIRST, today, revenueCats: revCats })
    const owner = ownerFunds(series.months, {
      start: settings.owner_start,
      opening: settings.owner_opening,
      charityPctFor: (m) => versionFor(levels, m)?.inputs?.charity_pct ?? 0,
    })
    const curVersion = versionFor(levels, today.slice(0, 7))
    const curLevel = calcFor(curVersion)?.level ?? null
    const closed = series.months.filter((p) => !p.partial)
    const last3 = closed.slice(-3)
    const avgRevenue = last3.length ? last3.reduce((a, p) => a + p.revenue, 0) / last3.length : null
    const lastClosed = closed[closed.length - 1]
    const debt = !!lastClosed && (
      (lastClosed.fp.rows.find((r) => r.key === 'debts')?.fact ?? 0) > 0 ||
      entries.some((e) => e.kind === 'income' && LOAN_CATS.has(Number(e.t.category_id)) && e.payDay >= lastClosed.from && e.payDay <= lastClosed.to)
    )
    const hints = {
      month: indicators({ points: series.months, level: curLevel, settings, debt, avgRevenue }).hints,
      week: indicators({ points: series.weeks, level: curLevel, settings, debt, avgRevenue }).hints,
    }
    const acts = new Map()
    const actRevenue = (m) => {
      if (!acts.has(m)) acts.set(m, salesOf(m, { projects, txs: txs.filter((t) => !t.is_planned), R }).revenue)
      return acts.get(m)
    }
    const orders = openOrders({ entries, projects, level: curLevel })
    const cash = cashNow(refs.raw.accounts)
    return { R, entries, calcFor, levelFor, series, owner, hints, curVersion, actRevenue, okladsOf, orders, cash }
  }, [base, levels, today])

  const dds = useMemo(() => {
    if (!calc || opening == null) return null
    return buildDds({ month, txs: base.txs, R: calc.R, opening, okladByItem: calc.okladsOf(versionFor(levels, month)) })
  }, [calc, opening, month, base, levels])

  const choose = (k) => {
    setTab(k)
    try {
      localStorage.setItem('fin.tab', k)
    } catch {
      /* без сохранения вкладки */
    }
  }

  const run = async (fn) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const onSave = (id, patch) => {
    setLevels((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)))
    saveLevel(id, patch).catch((e) => setError(e.message))
  }
  const onCreate = ({ reason, months }) =>
    run(async () => {
      const draft = draftFrom(calc.curVersion, { today, months, reason: reason.trim(), actorId: profile?.id ?? null })
      const row = await createLevel(draft)
      setLevels((list) => [row, ...list])
      setLevelSel(row.id)
    })
  const onApprove = (v, avg) =>
    run(async () => {
      const row = await approveLevel(v.id, avg, profile?.id ?? null)
      setLevels((list) => list.map((x) => (x.id === v.id ? row : x)))
    })
  const onDelete = (v) => {
    if (!window.confirm('Удалить черновик версии? Утверждённые версии не затрагиваются.')) return
    run(async () => {
      await deleteLevelDraft(v.id)
      setLevels((list) => list.filter((x) => x.id !== v.id))
      setLevelSel(null)
    })
  }

  const fpLevel = calc?.curVersion ? { version: calc.curVersion } : null
  const sortedLevels = levels ? [...levels].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) : []

  return (
    <div className="fin">
      <div className="fin__head">
        {tab === 'dds' ? (
          <div className="fin__month">
            <button onClick={() => setMonth(prevMonth(month))} disabled={month <= FIRST} aria-label="Предыдущий месяц">‹</button>
            <span>{monthLabel(month)}</span>
            <button onClick={() => setMonth(nextMonth(month))} disabled={month >= nextMonth(today.slice(0, 7))} aria-label="Следующий месяц">›</button>
          </div>
        ) : (
          <span />
        )}
        <div className="fin__sync">
          Общий учёт компании · Adesk
          {base?.refs?.lastOk && ` · обновлено ${new Date(base.refs.lastOk).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
          {base?.refs?.lastError && <span className="fin__err"> · ошибка синхронизации: {base.refs.lastError}</span>}
        </div>
      </div>
      <div className="rep__tabs fin__tabs">
        {TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? 'is-active' : ''} onClick={() => choose(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {error && <div className="v2__banner">{error}</div>}
      {!calc && !error && <div className="fin__loading">Загружаю данные Adesk…</div>}
      {calc && tab === 'fp' && (
        <FpView
          series={calc.series}
          level={fpLevel}
          levelDraft={calc.curVersion?.status !== 'approved'}
          ownerOk={ownerOk}
          owner={calc.owner}
          hints={calc.hints}
          refs={base.refs}
          actRevenue={calc.actRevenue}
          orders={calc.orders}
          cash={calc.cash}
          onOpenLevel={() => choose('level')}
        />
      )}
      {calc && tab === 'need' && <NeedView refs={base.refs} txs={base.txs} actorId={profile?.id ?? null} />}
      {calc && tab === 'level' && (
        <LevelView
          versions={sortedLevels}
          selectedId={levelSel ?? calc.curVersion?.id}
          onSelect={setLevelSel}
          calc={calc.calcFor}
          ownerOk={ownerOk}
          people={names}
          onCreate={onCreate}
          onSave={onSave}
          onApprove={onApprove}
          onDelete={onDelete}
          busy={busy}
        />
      )}
      {calc && tab === 'dds' && (dds ? <DdsTable dds={dds} refs={base.refs} /> : <div className="fin__loading">Считаю остаток…</div>)}
    </div>
  )
}
