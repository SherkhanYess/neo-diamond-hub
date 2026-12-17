import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { statPeriods, monthsFor, buildStats, buildCohortStats, SECTIONS } from '../../lib/analytics/stats'
import { useWeekStart } from '../../lib/v2/useWeekStart'
import './Stats.css'

// «Статистика» — графики по неделям и месяцам из «Аналитики дохода» (lib/analytics/stats.js).
// Месяцы грузятся параллельно и запоминаются на сессию: прошлый месяц не пересчитывается.
const cache = new Map() // 'kind|YYYY-MM' → Promise<month>
const today = () => new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)

/** kind: analytics — строки листа по дням; cohort — заявки месяца с задержками шагов (окно — здесь). */
function loadMonth(m, kind = 'analytics') {
  const key = `${kind}|${m}`
  if (!cache.has(key)) {
    const p = supabase.functions.invoke(`dds-sheet?kind=${kind}&from=${m}&to=${m}`, { method: 'GET' }).then(({ data, error }) => {
      if (error || !data?.ok) throw new Error(error?.message || data?.error || 'нет ответа')
      return data.months[0]
    })
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return cache.get(key)
}
const loadCohort = (m) => loadMonth(m, 'cohort')

const read = (key, fallback) => {
  try {
    return localStorage.getItem(key) || fallback
  } catch {
    return fallback
  }
}
const write = (key, v) => {
  try {
    localStorage.setItem(key, v)
  } catch {
    /* без памяти */
  }
}
// Окно атрибуции «по неделе заявки» (владелец 01.12.2026: по умолчанию 14 дней).
const WINDOWS = [7, 14, 30, 60]
const DEFAULT_WINDOW = 14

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
  const max = Math.max(0, ...(card.raw ?? card.values).filter((v) => v != null).map(Math.abs))
  if (card.kind === 'roas') return { div: 0.01, digits: 0, label: '%, порог 220%' }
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
const full = (kind, v) =>
  v == null
    ? 'нет данных'
    : kind === 'roas'
      ? `ROAS ${Math.round(v * 100).toLocaleString('ru-RU')}%`
      : `${Math.round(v).toLocaleString('ru-RU')}${kind === 'money' ? ' ₸' : ''}`

function linkText(l) {
  if (!l) return null
  if (l.kind === 'pct') return `${(l.value * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`
  return short('money', l.value) + ' ₸'
}

const TREND = { up: '↑ рост', down: '↓ падение', flat: '→ ровно' }

/** График карточки. hover — индекс периода под мышью (общий для всех карточек), onHover — сменить его. */
function Chart({ card, periods, hover, onHover, grain }) {
  // Дозревающие периоды (режим «по неделе заявки») — всегда хвост: полые точки, пунктир.
  const pend = card.pending ?? []
  const firstPend = pend.indexOf(true)
  const W = 400
  const H = 220
  const pad = { l: 16, r: 16, t: 26, b: 40 }
  const vals = card.raw ?? card.values
  const known = vals.filter((v) => v != null)
  const max = Math.max(...known, 0)
  const min = Math.min(...known, 0)
  const span = max - min || 1
  const x = (i) => pad.l + (vals.length > 1 ? (i * (W - pad.l - pad.r)) / (vals.length - 1) : (W - pad.l - pad.r) / 2)
  const y = (v) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b)
  const pts = vals.map((v, i) => (v == null ? null : [x(i), y(v)]))
  const ripePts = firstPend < 0 ? pts : pts.map((p, i) => (i < firstPend ? p : null))
  const pendPts = firstPend < 0 ? [] : pts.slice(Math.max(0, firstPend - 1)).filter(Boolean)
  const segs = []
  let cur = []
  for (const p of ripePts) {
    if (p) cur.push(p)
    else if (cur.length) segs.push(cur), (cur = [])
  }
  if (cur.length) segs.push(cur)
  const line = (ps) => ps.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('')
  const base = y(Math.max(min, 0))
  const t = card.trend.line
  const last = pts.length - 1
  const lastRipe = firstPend < 0 ? last : firstPend - 1
  const u = unitOf(card)
  const fmt = (v) => (v / u.div).toLocaleString('ru-RU', { maximumFractionDigits: u.digits })
  // Подпись под точкой, если точка ниже соседей (провал), иначе над ней.
  const below = (i) => {
    const n = [vals[i - 1], vals[i + 1]].filter((v) => v != null)
    return n.length > 0 && n.every((v) => v > vals[i])
  }
  // Ближайший период к курсору: в любом месте графика, целиться в точку не нужно.
  const pick = (e) => {
    const r = e.currentTarget.ownerSVGElement.getBoundingClientRect()
    const vx = ((e.clientX - r.left) / r.width) * W
    const stepX = vals.length > 1 ? (W - pad.l - pad.r) / (vals.length - 1) : 1
    onHover(Math.max(0, Math.min(vals.length - 1, Math.round((vx - pad.l) / stepX))))
  }
  const h = hover != null && hover < vals.length ? hover : null
  const hv = h != null ? vals[h] : null
  const prev = h != null && h > 0 ? vals[h - 1] : null
  const delta = hv != null && prev ? (hv - prev) / Math.abs(prev) : null
  const tipX = h != null ? (x(h) / W) * 100 : 0
  return (
    <div className="stat__plot">
    <svg className="stat__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={card.label}>
      {segs.map((s, i) => (
        <path key={`a${i}`} className="stat__area" d={`${line(s)}L${s[s.length - 1][0].toFixed(1)},${base}L${s[0][0].toFixed(1)},${base}Z`} />
      ))}
      {t && <line className="stat__trend" x1={x(0)} y1={y(t[0])} x2={x(vals.length - 1)} y2={y(t[1])} />}
      {segs.map((s, i) => (
        <path key={`l${i}`} className="stat__line" d={line(s)} />
      ))}
      {pendPts.length > 1 && <path className="stat__line is-pending" d={line(pendPts)} />}
      {h != null && <line className="stat__cross" x1={x(h)} x2={x(h)} y1={pad.t - 14} y2={H - pad.b + 6} />}
      {pts.map((p, i) =>
        p ? (
          <g key={i}>
            <circle
              className={`stat__dot ${i === lastRipe ? 'is-last' : ''} ${pend[i] ? 'is-pending' : ''} ${i === h ? 'is-hover' : ''}`}
              cx={p[0]}
              cy={p[1]}
              r={i === h ? 6 : i === lastRipe ? 4.5 : 3}
            />
            <text className={`stat__val ${i === h ? 'is-hover' : ''}`} x={p[0]} y={below(i) ? p[1] + 17 : p[1] - 9} textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>
              {fmt(vals[i])}
            </text>
          </g>
        ) : null
      )}
      {/* Подпись под каждой точкой — каждая неделя (месяц) видна. */}
      {periods.map((p, i) => (
        <text key={p.key} className={`stat__axis ${i === h ? 'is-hover' : ''}`} x={x(i)} y={H - 8} textAnchor="middle">
          {p.short}
        </text>
      ))}
      <rect className="stat__hit" x="0" y="0" width={W} height={H} onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => e.pointerType === 'mouse' && onHover(null)} />
    </svg>
    {h != null && (
      <div className={`stat__tip ${tipX > 55 ? 'is-right' : ''}`} style={{ left: `${tipX}%` }}>
        <span>{periods[h].label}</span>
        <b>{full(card.kind, hv)}</b>
        {pend[h] && <span className="stat__ripe">дозревает: ещё {card.left[h]} {plural(card.left[h], ['день', 'дня', 'дней'])}</span>}
        {delta != null && (
          <span className={card.neutral || Math.abs(delta) < 0.005 ? '' : delta > 0 !== !!card.inverse ? 'is-up' : 'is-down'}>
            {delta > 0 ? '+' : ''}
            {(delta * 100).toLocaleString('ru-RU', { maximumFractionDigits: 0 })}% к {grain === 'day' ? 'прошлому дню' : grain === 'week' ? 'прошлой неделе' : 'прошлому месяцу'}
          </span>
        )}
      </div>
    )}
    </div>
  )
}

export default function StatsView() {
  return <StatsBoard />
}

/**
 * Графики по неделям и месяцам. sections — разделы карточек (stats.js); cohortOnly — только «по неделе
 * заявки» (Маркетинг: квалы по конвертерам есть лишь там); prefix — ключи памяти вида.
 */
export function StatsBoard({ sections = SECTIONS, cohortOnly = false, prefix = 'com.stats', intro, cols = 3 }) {
  const weekStart = useWeekStart()
  const [grain, setGrainState] = useState(() => read(`${prefix}.grain`, 'week'))
  const setGrain = (g) => (setGrainState(g), write(`${prefix}.grain`, g))
  // event — шаг в неделе, когда случился; cohort — в неделе заявки, если случился в окне.
  const [modeState, setModeState] = useState(() => read(`${prefix}.mode`, 'event'))
  const mode = cohortOnly ? 'cohort' : modeState
  const setMode = (v) => (setModeState(v), write(`${prefix}.mode`, v))
  const [win, setWinState] = useState(() => Number(read(`${prefix}.window`, DEFAULT_WINDOW)) || DEFAULT_WINDOW)
  const setWin = (v) => (setWinState(v), write(`${prefix}.window`, String(v)))
  const periods = useMemo(() => statPeriods(grain, today(), { weekStart, n: grain === 'day' ? 14 : 12 }), [grain, weekStart])
  const need = useMemo(() => monthsFor(periods), [periods])
  const [months, setMonths] = useState(null)
  const [cohorts, setCohorts] = useState(null)
  const [error, setError] = useState('')
  const [hover, setHover] = useState(null) // индекс периода — линия сразу на всех графиках
  useEffect(() => setHover(null), [periods])

  useEffect(() => {
    let gone = false
    setMonths(null)
    setCohorts(null)
    setError('')
    Promise.all([Promise.all(need.map((m) => loadMonth(m))), mode === 'cohort' ? Promise.all(need.map(loadCohort)) : null])
      .then(([ms, cs]) => !gone && (setMonths(ms), setCohorts(cs)))
      .catch((e) => !gone && setError(e.message))
    return () => {
      gone = true
    }
  }, [need, mode])

  const stats = useMemo(() => {
    if (!months) return null
    if (mode !== 'cohort') return buildStats(months, periods, sections)
    return cohorts ? buildCohortStats(months, cohorts, periods, { window: win, today: today(), sections }) : null
  }, [months, cohorts, periods, mode, win, sections])
  const cohort = mode === 'cohort'
  const range = periods.length ? `${periods[0].label.split('–')[0]} — ${periods[periods.length - 1].label.split('–').pop()}` : ''
  const lastDay = (weekStart + 6) % 7

  return (
    <div className="stat">
      <div className="stat__head">
        <div className="rep__tabs">
          <button className={grain === 'day' ? 'is-active' : ''} onClick={() => setGrain('day')}>
            По дням
          </button>
          <button className={grain === 'week' ? 'is-active' : ''} onClick={() => setGrain('week')}>
            По неделям
          </button>
          <button className={grain === 'month' ? 'is-active' : ''} onClick={() => setGrain('month')}>
            По месяцам
          </button>
        </div>
        {!cohortOnly && (
        <div className="rep__tabs">
          <button className={!cohort ? 'is-active' : ''} onClick={() => setMode('event')} title="Каждый шаг — в неделе, когда он случился">
            По дате события
          </button>
          <button className={cohort ? 'is-active' : ''} onClick={() => setMode('cohort')} title="Шаги заявки — в неделе заявки, если случились в окне">
            По неделе заявки
          </button>
        </div>
        )}
        {cohort && (
          <div className="rep__tabs" aria-label="Окно атрибуции">
            {WINDOWS.map((w) => (
              <button key={w} className={win === w ? 'is-active' : ''} onClick={() => setWin(w)}>
                {w} дн.
              </button>
            ))}
          </div>
        )}
        <span className="stat__note">
          {grain === 'day'
            ? `${periods.length} ${plural(periods.length, ['законченный день', 'законченных дня', 'законченных дней'])} · ${periods.length ? `${periods[0].short} — ${periods[periods.length - 1].short}` : ''}`
            : grain === 'week'
            ? `${periods.length} ${plural(periods.length, ['законченная неделя', 'законченные недели', 'законченных недель'])} (${DAYS[weekStart]}–${DAYS[lastDay]}) · ${range}`
            : `${periods.length} ${plural(periods.length, ['законченный месяц', 'законченных месяца', 'законченных месяцев'])}${periods.length ? ` · ${periods[0].label} — ${periods[periods.length - 1].label}` : ''}`}
        </span>
      </div>
      <p className="stat__src">
        {intro && <>{intro} </>}
        {cohort
          ? `По неделе заявки: диалог, квал, примерки и продажа засчитываются неделе заявки, если случились в первые ${win} ${plural(win, ['день', 'дня', 'дней'])} после неё. Свежие недели ещё дозревают — полые точки и пунктир, в тренд и конверсии они не входят. Заявки — те же, что в «Аналитике дохода».`
          : 'Источник — «Аналитика дохода»: те же числа, что в таблице. В карточке «из …» — конверсия (или цена шага, средний чек) из прошлого шага за весь показанный срок.'}{' '}
        Начало недели — в «Настройках → Отображение».
      </p>
      {error && <p className="stat__err">Не удалось загрузить: {error}</p>}
      {!stats && !error && <p className="stat__wait">Считаю… до 30 секунд</p>}
      {stats?.map((sec) => (
        <section className={`stat__sec stat__sec--${sec.key}`} key={sec.key}>
          <h3 className="stat__title">{sec.title}</h3>
          <div className={`stat__grid${cols === 4 ? ' stat__grid--4' : ''}`}>
            {sec.cards.map((c, i) => {
              return (
                <article className="stat__card" key={c.label}>
                  <header>
                    <h4>{c.label}</h4>
                    {c.trend.dir && (
                      <span className={`stat__badge is-${c.neutral ? 'flat' : c.inverse ? { up: 'down', down: 'up' }[c.trend.dir] ?? 'flat' : c.trend.dir}`} title="Наклон линии тренда за показанный срок; меньше 2% — ровно">
                        {c.inverse ? { up: '↑ дороже', down: '↓ дешевле', flat: '→ ровно' }[c.trend.dir] : TREND[c.trend.dir]}
                      </span>
                    )}
                  </header>
                  {cohort && c.byDate && <p className="stat__from">{c.byDate}</p>}
                  {i > 0 && c.link && (
                    <p className="stat__from">
                      из «{sec.cards[i - 1].label}»: <b>{linkText(c.link)}</b> {c.link.hint}
                    </p>
                  )}
                  <Chart card={c} periods={periods} hover={hover} onHover={setHover} grain={grain} />
                  {unitOf(c).label && <span className="stat__unit">подписи — {unitOf(c).label}</span>}
                </article>
              )
            })}
          </div>
        </section>
      ))}
      {stats && !cohortOnly && <p className="stat__src">Пока без графиков: производство и другие ручные строки листа — появятся, когда переедут в хаб.</p>}
    </div>
  )
}
