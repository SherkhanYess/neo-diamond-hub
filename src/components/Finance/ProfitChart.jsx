import { useMemo, useRef, useState } from 'react'
import { money } from '../../lib/format'

// График чистой прибыли (ТЗ «ФП план/факт»: главный экран блока). Две линии — факт (сплошная, ink)
// и план (пунктир, champagne), под ними — рентабельность отдельным графиком (одна ось на график).
// Ось не с нуля, чтобы был виден наклон. Незакрытый период — полый маркер.
const W = 720
const H = 200
const H2 = 90
const PAD = { l: 56, r: 16, t: 14, b: 26 }

const short = (v) => {
  const a = Math.abs(v)
  if (a >= 1e6) return `${(v / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн`
  if (a >= 1e3) return `${Math.round(v / 1e3)} тыс`
  return String(Math.round(v))
}
const pc = (v) => `${(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`

function domain(values) {
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.12
  return [lo - pad, hi + pad]
}
const ticks = ([lo, hi], n = 4) => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1))

export default function ProfitChart({ points, selected, onSelect, labelOf }) {
  const [hover, setHover] = useState(null)
  const ref = useRef(null)
  const geo = useMemo(() => {
    if (!points.length) return null
    const x = (i) => PAD.l + (points.length === 1 ? (W - PAD.l - PAD.r) / 2 : (i * (W - PAD.l - PAD.r)) / (points.length - 1))
    const d1 = domain(points.flatMap((p) => [p.netFact, p.netPlan]))
    const y1 = (v) => PAD.t + (1 - (v - d1[0]) / (d1[1] - d1[0])) * (H - PAD.t - PAD.b)
    const d2 = domain(points.flatMap((p) => [p.profitabilityFact, p.profitabilityPlan]))
    const y2 = (v) => 8 + (1 - (v - d2[0]) / (d2[1] - d2[0])) * (H2 - 8 - 18)
    const path = (fn, y) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(fn(p)).toFixed(1)}`).join('')
    return { x, y1, y2, d1, d2, path }
  }, [points])
  if (!geo) return <p className="fin__legend">Нет данных для графика.</p>
  const { x, y1, y2, d1, d2, path } = geo
  const every = Math.max(1, Math.ceil(points.length / 10))
  const hi = hover ?? points.findIndex((p) => p.key === selected)

  const near = (e) => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return null
    const px = ((e.clientX - box.left) / box.width) * W
    let best = 0
    points.forEach((_, i) => {
      if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i
    })
    return best
  }
  const tip = hover != null ? points[hover] : null

  return (
    <div className="pc">
      <div className="pc__legend">
        <span><i className="pc__key pc__key--fact" /> Факт</span>
        <span><i className="pc__key pc__key--plan" /> План</span>
        <span className="pc__muted">○ период ещё идёт</span>
      </div>
      <div className="pc__wrap">
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H + H2}`}
          className="pc__svg"
          role="img"
          aria-label="Чистая прибыль, план и факт"
          onPointerMove={(e) => setHover(near(e))}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => {
            const i = near(e)
            if (i != null) onSelect?.(points[i].key)
          }}
        >
          {ticks(d1).map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y1(t)} y2={y1(t)} className="pc__grid" />
              <text x={PAD.l - 8} y={y1(t) + 4} className="pc__axis" textAnchor="end">{short(t)}</text>
            </g>
          ))}
          {hi >= 0 && <line x1={x(hi)} x2={x(hi)} y1={PAD.t} y2={H + H2 - 18} className="pc__cross" />}
          <path d={path((p) => p.netPlan, y1)} className="pc__line pc__line--plan" />
          <path d={path((p) => p.netFact, y1)} className="pc__line pc__line--fact" />
          {points.map((p, i) => (
            <circle key={p.key} cx={x(i)} cy={y1(p.netFact)} r={4.5} className={`pc__dot ${p.partial ? 'is-partial' : ''} ${p.key === selected ? 'is-sel' : ''}`} />
          ))}
          {/* подписи по краям: последнее значение факта */}
          <text x={x(points.length - 1)} y={y1(points[points.length - 1].netFact) - 10} className="pc__val" textAnchor="end">
            {short(points[points.length - 1].netFact)}
          </text>
          {points.map((p, i) =>
            i % every === 0 || i === points.length - 1 ? (
              <text key={p.key} x={x(i)} y={H - 6} className="pc__axis" textAnchor="middle">{labelOf(p)}</text>
            ) : null
          )}

          <g transform={`translate(0, ${H})`}>
            <text x={W - PAD.r} y={10} className="pc__axis" textAnchor="end">рентабельность</text>
            {[d2[0], d2[1]].map((t) => (
              <text key={t} x={PAD.l - 8} y={y2(t) + 4} className="pc__axis" textAnchor="end">{pc(t)}</text>
            ))}
            <line x1={PAD.l} x2={W - PAD.r} y1={H2 - 18} y2={H2 - 18} className="pc__grid" />
            <path d={path((p) => p.profitabilityPlan, y2)} className="pc__line pc__line--plan pc__line--thin" />
            <path d={path((p) => p.profitabilityFact, y2)} className="pc__line pc__line--fact pc__line--thin" />
          </g>
        </svg>
        {tip && (
          <div className="pc__tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
            <b>{labelOf(tip, true)}{tip.partial ? ' (идёт)' : ''}</b>
            <span><i className="pc__key pc__key--fact" /> <strong>{money(tip.netFact)}</strong> факт</span>
            <span><i className="pc__key pc__key--plan" /> <strong>{money(tip.netPlan)}</strong> план</span>
            <span>рентабельность <strong>{pc(tip.profitabilityFact)}</strong> · план {pc(tip.profitabilityPlan)}</span>
            <span>выручка {money(tip.revenue)}</span>
          </div>
        )}
      </div>
    </div>
  )
}
