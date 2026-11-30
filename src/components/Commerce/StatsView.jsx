import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { statPeriods, monthsFor, buildStats } from '../../lib/analytics/stats'
import { useWeekStart } from '../../lib/v2/useWeekStart'
import './Stats.css'

// «Статистика» — графики по неделям и месяцам из «Аналитики дохода» (lib/analytics/stats.js).
// Месяцы грузятся параллельно и запоминаются на сессию: прошлый месяц не пересчитывается.
const cache = new Map() // 'YYYY-MM' → Promise<month>
const today = () => new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)

function loadMonth(m) {
  if (!cache.has(m)) {
    const p = supabase.functions.invoke(`dds-sheet?kind=analytics&from=${m}&to=${m}`, { method: 'GET' }).then(({ data, error }) => {
      if (error || !data?.ok) throw new Error(error?.message || data?.error || 'нет ответа')
      return data.months[0]
    })
    p.catch(() => cache.delete(m))
    cache.set(m, p)
  }
  return cache.get(m)
}

const GRAIN_KEY = 'com.stats.grain'
const readGrain = () => {
  try {
    return localStorage.getItem(GRAIN_KEY) || 'week'
  } catch {
    return 'week'
  }
}

/** Коротко: 4 765 350 → «4,8 млн», 89 690 → «89,7 тыс». */
function short(kind, v) {
  if (v == null) return '—'
  if (kind === 'money' || Math.abs(v) >= 10000) {
    const a = Math.abs(v)
    if (a >= 1e6) return `${(v / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн`
    if (a >= 1e4) return `${(v / 1e3).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} тыс`
  }
  return Math.round(v).toLocaleString('ru-RU')
}

/** Единица карточки — по наибольшему значению: подписи точек без «млн»/«тыс» (не налезают). */
function unitOf(card) {
  const max = Math.max(0, ...card.values.filter((v) => v != null).map(Math.abs))
  const money = card.kind === 'money'
  if (max >= 1e6) return { div: 1e6, digits: 1, label: money ? 'млн ₸' : 'млн' }
  if (max >= 1e4) return { div: 1e3, digits: 0, label: money ? 'тыс ₸' : 'тыс' }
  return { div: 1, digits: 0, label: money ? '₸' : '' }
}
const DAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']
const plural = (n, [one, few, many]) => {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}
const full = (kind, v) => (v == null ? 'нет данных' : `${Math.round(v).toLocaleString('ru-RU')}${kind === 'money' ? ' ₸' : ''}`)

function linkText(l) {
  if (!l) return null
  if (l.kind === 'pct') return `${(l.value * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`
  return short('money', l.value) + ' ₸'
}

const TREND = { up: '↑ рост', down: '↓ падение', flat: '→ ровно' }

function Chart({ card, periods }) {
  const W = 400
  const H = 220
  const pad = { l: 12, r: 12, t: 26, b: 40 }
  const vals = card.values
  const known = vals.filter((v) => v != null)
  const max = Math.max(...known, 0)
  const min = Math.min(...known, 0)
  const span = max - min || 1
  const x = (i) => pad.l + (vals.length > 1 ? (i * (W - pad.l - pad.r)) / (vals.length - 1) : (W - pad.l - pad.r) / 2)
  const y = (v) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b)
  const pts = vals.map((v, i) => (v == null ? null : [x(i), y(v)]))
  const segs = []
  let cur = []
  for (const p of pts) {
    if (p) cur.push(p)
    else if (cur.length) segs.push(cur), (cur = [])
  }
  if (cur.length) segs.push(cur)
  const line = (ps) => ps.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('')
  const base = y(Math.max(min, 0))
  const step = Math.ceil(vals.length / 6)
  const t = card.trend.line
  const last = pts.length - 1
  const u = unitOf(card)
  const fmt = (v) => (v / u.div).toLocaleString('ru-RU', { maximumFractionDigits: u.digits })
  // Подпись под точкой, если точка ниже соседей (провал), иначе над ней.
  const below = (i) => {
    const n = [vals[i - 1], vals[i + 1]].filter((v) => v != null)
    return n.length > 0 && n.every((v) => v > vals[i])
  }
  return (
    <svg className="stat__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={card.label}>
      {segs.map((s, i) => (
        <path key={`a${i}`} className="stat__area" d={`${line(s)}L${s[s.length - 1][0].toFixed(1)},${base}L${s[0][0].toFixed(1)},${base}Z`} />
      ))}
      {t && <line className="stat__trend" x1={x(0)} y1={y(t[0])} x2={x(vals.length - 1)} y2={y(t[1])} />}
      {segs.map((s, i) => (
        <path key={`l${i}`} className="stat__line" d={line(s)} />
      ))}
      {pts.map((p, i) =>
        p ? (
          <g key={i}>
            <circle className={`stat__dot ${i === last ? 'is-last' : ''}`} cx={p[0]} cy={p[1]} r={i === last ? 4.5 : 3}>
              <title>{`${periods[i].label}: ${full(card.kind, vals[i])}`}</title>
            </circle>
            <text className="stat__val" x={p[0]} y={below(i) ? p[1] + 17 : p[1] - 9} textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>
              {fmt(vals[i])}
            </text>
          </g>
        ) : null
      )}
      {periods.map((p, i) =>
        i % step === (vals.length - 1) % step ? (
          <text key={p.key} className="stat__axis" x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>
            {p.short}
          </text>
        ) : null
      )}
    </svg>
  )
}

export default function StatsView() {
  const weekStart = useWeekStart()
  const [grain, setGrainState] = useState(readGrain)
  const setGrain = (g) => {
    setGrainState(g)
    try {
      localStorage.setItem(GRAIN_KEY, g)
    } catch {
      /* без памяти */
    }
  }
  const periods = useMemo(() => statPeriods(grain, today(), { weekStart }), [grain, weekStart])
  const need = useMemo(() => monthsFor(periods), [periods])
  const [months, setMonths] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let gone = false
    setMonths(null)
    setError('')
    Promise.all(need.map(loadMonth))
      .then((ms) => !gone && setMonths(ms))
      .catch((e) => !gone && setError(e.message))
    return () => {
      gone = true
    }
  }, [need])

  const stats = useMemo(() => (months ? buildStats(months, periods) : null), [months, periods])
  const range = periods.length ? `${periods[0].label.split('–')[0]} — ${periods[periods.length - 1].label.split('–').pop()}` : ''
  const lastDay = (weekStart + 6) % 7

  return (
    <div className="stat">
      <div className="stat__head">
        <div className="rep__tabs">
          <button className={grain === 'week' ? 'is-active' : ''} onClick={() => setGrain('week')}>
            По неделям
          </button>
          <button className={grain === 'month' ? 'is-active' : ''} onClick={() => setGrain('month')}>
            По месяцам
          </button>
        </div>
        <span className="stat__note">
          {grain === 'week'
            ? `${periods.length} ${plural(periods.length, ['законченная неделя', 'законченные недели', 'законченных недель'])} (${DAYS[weekStart]}–${DAYS[lastDay]}) · ${range}`
            : `${periods.length} ${plural(periods.length, ['законченный месяц', 'законченных месяца', 'законченных месяцев'])}${periods.length ? ` · ${periods[0].label} — ${periods[periods.length - 1].label}` : ''}`}
        </span>
      </div>
      <p className="stat__src">
        Источник — «Аналитика дохода»: те же числа, что в таблице. В карточке: последний период и изменение к предыдущему; «из …» — конверсия (или цена шага, средний чек) из прошлого шага за весь показанный срок. Начало недели — в «Настройках → Отображение».
      </p>
      {error && <p className="stat__err">Не удалось загрузить: {error}</p>}
      {!stats && !error && <p className="stat__wait">Считаю… до 30 секунд</p>}
      {stats?.map((sec) => (
        <section className={`stat__sec stat__sec--${sec.key}`} key={sec.key}>
          <h3 className="stat__title">{sec.title}</h3>
          <div className="stat__grid">
            {sec.cards.map((c, i) => {
              const vals = c.values
              const lastV = vals[vals.length - 1]
              const prevV = vals[vals.length - 2]
              const delta = lastV != null && prevV ? (lastV - prevV) / Math.abs(prevV) : null
              return (
                <article className="stat__card" key={c.label}>
                  <header>
                    <h4>{c.label}</h4>
                    {c.trend.dir && (
                      <span className={`stat__badge is-${c.neutral ? 'flat' : c.trend.dir}`} title="Наклон линии тренда за показанный срок; меньше 2% — ровно">
                        {TREND[c.trend.dir]}
                      </span>
                    )}
                  </header>
                  <div className="stat__kpi">
                    <b>{full(c.kind, lastV)}</b>
                    {delta != null && (
                      <span className={`stat__delta ${c.neutral || Math.abs(delta) < 0.005 ? '' : delta > 0 ? 'is-up' : 'is-down'}`}>
                        {delta > 0 ? '+' : ''}
                        {(delta * 100).toLocaleString('ru-RU', { maximumFractionDigits: 0 })}% к {grain === 'week' ? 'прошлой неделе' : 'прошлому месяцу'}
                      </span>
                    )}
                  </div>
                  {i > 0 && c.link && (
                    <p className="stat__from">
                      из «{sec.cards[i - 1].label}»: <b>{linkText(c.link)}</b> {c.link.hint}
                    </p>
                  )}
                  <Chart card={c} periods={periods} />
                  {unitOf(c).label && <span className="stat__unit">подписи — {unitOf(c).label}</span>}
                </article>
              )
            })}
          </div>
        </section>
      ))}
      {stats && <p className="stat__src">Пока без графиков: производство и другие ручные строки листа — появятся, когда переедут в хаб.</p>}
    </div>
  )
}
