import { useEffect, useMemo, useState } from 'react'
import { loadClosedSales } from '../../lib/v2/loaders'
import { cycleStats, cycleBy } from '../../lib/v2/cycle'
import { UNKNOWN } from '../../lib/v2/metrics'
import { dealCity, NO_CITY } from '../../lib/v2/city'
import './CycleBlock.css'

const fmtDays = (d) => (d == null ? '—' : `${d.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} дн.`)

/**
 * Продажи, закрытые в периоде, с городом сделки (city_id: поле amo, иначе город рекламы) — для
 * цикла сделки. city — индекс городов из useV2Data (d.city), cityId — фильтр «Город».
 */
export function useClosedSales(period, { brandId = null, cityId = '', city } = {}) {
  const [state, setState] = useState({ rows: [], loading: true, error: null })
  useEffect(() => {
    let alive = true
    setState((s) => ({ ...s, loading: true }))
    loadClosedSales(period, { brandId })
      .then((rows) => alive && setState({ rows, loading: false, error: null }))
      .catch((e) => alive && setState({ rows: [], loading: false, error: e.message }))
    return () => {
      alive = false
    }
  }, [period.from, period.to, brandId]) // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => {
    const ready = !!city?.ads
    const withCity = ready ? state.rows.map((d) => ({ ...d, city_id: dealCity(d, city.branchCity, city.ads) })) : state.rows
    const deals = !cityId ? withCity : withCity.filter((d) => (cityId === NO_CITY ? !d.city_id : d.city_id === cityId))
    const cities = Object.fromEntries((city?.cities ?? []).map((c) => [c.id, c]))
    return { deals, cities, loading: state.loading || (!!cityId && !ready), error: state.error }
  }, [state, cityId, city])
}

/**
 * Блок «Цикл сделки»: общий цикл и разрезы.
 * groups: [{ key, label, col, keyOf(deal), nameOf(id) }]
 */
export default function CycleBlock({ title = 'Цикл сделки', deals, groups, loading, error }) {
  const [tab, setTab] = useState(groups[0]?.key)
  const total = useMemo(() => cycleStats(deals), [deals])
  const group = groups.find((g) => g.key === tab) ?? groups[0]
  const rows = useMemo(() => (group ? cycleBy(deals, group.keyOf) : []), [deals, group])

  return (
    <section className="cycle">
      <div className="cycle__head">
        <h3 className="cycle__title">{title}</h3>
        <div className="cycle__total">
          <span>
            Средний <b className="mono">{fmtDays(total.avg)}</b>
          </span>
          <span>
            Медиана <b className="mono">{fmtDays(total.median)}</b>
          </span>
          <span>
            Продаж <b className="mono">{total.n}</b>
          </span>
        </div>
      </div>
      {groups.length > 1 && (
        <div className="mx__group-toggle cycle__tabs">
          {groups.map((g) => (
            <button key={g.key} className={g.key === group?.key ? 'is-active' : ''} onClick={() => setTab(g.key)}>
              {g.label}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <p className="form-error">Не удалось загрузить продажи: {error}</p>
      ) : loading ? (
        <p className="cycle__empty">Загрузка…</p>
      ) : !rows.length ? (
        <p className="cycle__empty">В периоде нет закрытых продаж.</p>
      ) : (
        <div className="rep__table-wrap">
          <table className="rep__table cycle__table">
            <thead>
              <tr>
                <th className="rep__lcol">{group.col ?? group.label}</th>
                <th>Продаж</th>
                <th>Средний цикл</th>
                <th>Медиана</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="rep__lcol">{r.key === UNKNOWN ? 'Не определено' : group.nameOf(r.key)}</td>
                  <td className="rep__num mono">{r.n}</td>
                  <td className="rep__num mono">{fmtDays(r.avg)}</td>
                  <td className="rep__num mono">{fmtDays(r.median)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="v2__note">
        Цикл — от первой заявки (создание сделки) до продажи. Считается по продажам, закрытым в выбранном периоде:
        у свежих заявок долгие сделки ещё не закрыты, и цикл по заявкам периода вышел бы заниженным. Медиана — типичная
        сделка: половина продаж закрывается быстрее; среднее сильно тянут редкие долгие сделки.
      </p>
    </section>
  )
}
