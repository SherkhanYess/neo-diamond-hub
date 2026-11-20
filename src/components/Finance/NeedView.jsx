import { useEffect, useMemo, useState } from 'react'
import { loadNeed, saveModel, loadSalesRefs, loadPlanningRevenue } from '../../lib/api/finance'
import { buildDds } from '../../lib/finance/dds'
import { computeModel, itemPlan } from '../../lib/finance/model'
import { salesOf } from '../../lib/finance/sales'
import ModelTable from './ModelTable'

// «Уровень необходимости» — идеальная картина по ДОХОДАМ (владелец, 20.11.2026): вводим, сколько
// нужно (дивиденды и развитие — суммой, постоянные, оклады, % фондов, нормы на продажу, чек) —
// получаем выручку, которую должна сделать компания. Один, без месяцев.
// Не путать с «Эталоном» — идеальной картиной по РАСХОДАМ (распределение среднего дохода по фондам).
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
function prevMonth(m) {
  const [y, mm] = m.split('-').map(Number)
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`
}

/** Факт прошлого месяца на одну продажу: фонды per_sale и их строки (оплачено ÷ продажи). */
function factPerSale(dds, count) {
  const out = new Map()
  if (!dds || !count) return out
  for (const r of dds.rows) {
    if (!r.fund?.per_sale) continue
    out.set(r.fund.key, r.total / count)
    for (const i of r.items ?? []) out.set(i.key, i.total / count)
  }
  return out
}

export default function NeedView({ refs, txs, actorId }) {
  const month = new Date().toISOString().slice(0, 7)
  const prev = prevMonth(month)
  const [model, setModel] = useState(null)
  const [extra, setExtra] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let alive = true
    Promise.all([loadNeed(), loadSalesRefs(month), loadSalesRefs(prev), loadPlanningRevenue(month).catch(() => null)])
      .then(([m, salesRefs, prevSalesRefs, planning]) => {
        if (!alive) return
        setModel(m)
        setExtra({ salesRefs, prevSalesRefs, planning })
      })
      .catch((e) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [month, prev])

  const calc = useMemo(() => {
    if (!model || !extra) return null
    const R = refs.R
    const live = txs.filter((t) => !t.is_planned)
    const prevDds = buildDds({ month: prev, txs: live, R, opening: 0, okladByItem: itemPlan(model) })
    const sales = salesOf(month, { projects: extra.salesRefs.projects, txs: live, R, amo: extra.salesRefs.amo })
    const prevSales = salesOf(prev, { projects: extra.prevSalesRefs.projects, txs: live, R, amo: extra.prevSalesRefs.amo })
    return { m: computeModel(model, R), sales, prevFact: factPerSale(prevDds, prevSales.count) }
  }, [model, extra, refs, txs, month, prev])

  const save = async (patch) => {
    // Выручка — результат; храним её рядом с вводными.
    const next = { ...model, ...patch }
    const full = { ...patch, revenue: Math.round(computeModel(next, refs.R).revenue * 100) / 100 }
    setModel(next)
    try {
      setModel(await saveModel(String(model.month).slice(0, 7), full, actorId))
    } catch (e) {
      setError(e.message)
    }
  }

  if (error) return <div className="v2__banner">{error}</div>
  if (!extra) return <div className="fin__loading">Загружаю…</div>
  if (!model || !calc) return <div className="v2__banner">Уровня необходимости ещё нет.</div>
  return (
    <ModelTable
      model={model}
      m={calc.m}
      onSave={save}
      prevFact={calc.prevFact}
      prevLabel={MONTHS_GEN[Number(prev.slice(5, 7)) - 1]}
      planning={extra.planning}
      sales={calc.sales}
    />
  )
}
