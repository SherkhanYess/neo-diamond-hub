import { useEffect, useState } from 'react'
import { getDisplaySettings } from '../api/settings'
import { normStart } from '../finance/weeks'

// Начало недели из «Настроек → Отображение» (0 — вс … 6 — сб; по умолчанию пн). Один запрос на сессию.
let cached = null
let pending = null
const subs = new Set()

/** После сохранения настроек — новое значение сразу во всех открытых экранах. */
export function setWeekStart(ws) {
  cached = normStart(ws)
  for (const f of subs) f(cached)
}

export function useWeekStart() {
  const [ws, setWs] = useState(cached ?? 1)
  useEffect(() => {
    subs.add(setWs)
    if (cached == null) {
      pending ??= getDisplaySettings()
        .then((s) => setWeekStart(s?.week_start ?? 1))
        .catch(() => setWeekStart(1))
    } else setWs(cached)
    return () => subs.delete(setWs)
  }, [])
  return ws
}
