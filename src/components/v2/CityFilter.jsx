import { useState } from 'react'
import { NO_CITY } from '../../lib/v2/city'

const KEY = 'hub.city'
const read = () => {
  try {
    return localStorage.getItem(KEY) || ''
  } catch {
    return ''
  }
}

/** Выбранный город — общий для Коммерции, Маркетинга и сводки (запоминается в браузере). */
export function useCity() {
  const [cityId, setState] = useState(read)
  const set = (v) => {
    setState(v)
    try {
      if (v) localStorage.setItem(KEY, v)
      else localStorage.removeItem(KEY)
    } catch {
      /* без памяти */
    }
  }
  return [cityId, set]
}

/**
 * Фильтр «Город». Город сделки — поле «Город» в amoCRM, а если его нет — город рекламной
 * кампании; бюджет — по городу кампании (lib/v2/city.js).
 */
export default function CityFilter({ value, onChange, cities, bare = false }) {
  const select = (
    <select
      className="select"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      title="Город сделки — поле «Город» в amoCRM, а если его нет — город рекламной кампании. Бюджет — по городу кампании; кампании на оба города и ручные бюджеты — «Город не определён»."
    >
      <option value="">Все города</option>
      {cities.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
      <option value={NO_CITY}>Город не определён</option>
    </select>
  )
  if (bare) return select
  return (
    <label className="v2__ctrl">
      <span>Город</span>
      {select}
    </label>
  )
}
