import { useState, useEffect, useCallback, useMemo } from 'react'
import { useBrand } from '../../context/BrandContext'
import { loadCohort, loadAdStats, loadManualSpend, loadCommercePlans, loadDictionaries, loadCityIndex } from './loaders'
import { sliceByCity } from './city'
import { spendIndex, stageIds } from './metrics'

const EMPTY_DICT = { brands: [], branches: [], tasks: [], sources: [], converters: [], stages: [] }
const EMPTY_CITY = { cities: [], branchCity: new Map(), ads: null }
let cityIndex = null // один раз на сессию: объявления меняются редко
const cityIndexOnce = () => (cityIndex ??= loadCityIndex().catch((e) => ((cityIndex = null), Promise.reject(e))))

// One loader for every v2 report page: same cohort, same spend, same plans —
// which is what keeps Коммерция, Маркетинг and Отдел продаж in agreement.
// `brandScoped: false` ignores the brand switcher (Отдел продаж).
// `cityId` — фильтр «Город» (lib/v2/city.js): '' все, 'none' не определён, иначе id города.
export function useV2Data({ period, month, cityId = '', brandScoped = true }) {
  // Period { from, to } of the reports, or a month (Планирование).
  const range = period ?? month
  const rangeKey = typeof range === 'string' ? range : `${range?.from}|${range?.to}`
  const brand = useBrand()
  const brandId = brandScoped ? brand.brandFilter : null
  const [dict, setDict] = useState(EMPTY_DICT)
  const [raw, setRaw] = useState({ deals: [], events: [], adStats: [], manual: [], plans: [] })
  const [city, setCity] = useState(EMPTY_CITY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    loadDictionaries(brandId).then(setDict).catch((e) => setError(e.message))
  }, [brandId])

  useEffect(() => {
    cityIndexOnce().then(setCity).catch((e) => setError(e.message))
  }, [])

  const reload = useCallback(async () => {
    if (!range) return
    setLoading(true)
    setError(null)
    try {
      const [cohort, adStats, manual, plans] = await Promise.all([
        loadCohort(null, range, brandId),
        loadAdStats(range, brandId),
        loadManualSpend(range, brandId),
        loadCommercePlans(range, { brandId }),
      ])
      setRaw({ deals: cohort.deals, events: cohort.events, adStats, manual, plans })
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, brandId])

  useEffect(() => {
    reload()
  }, [reload])

  // Город — срез на клиенте: город сделки = поле amo, иначе город кампании (нужны все сделки).
  const data = useMemo(() => sliceByCity(raw, cityId, city), [raw, cityId, city])

  const derived = useMemo(() => {
    const spend = spendIndex(data.adStats, data.manual)
    const spendBrands = new Set([...data.adStats.map((r) => r.brand_id), ...data.manual.map((r) => r.brand_id)])
    return { spend, spendBrands, stages: stageIds(dict.stages) }
  }, [data, dict.stages])

  const byId = useMemo(() => {
    const idx = (list) => Object.fromEntries(list.map((x) => [x.id, x]))
    return {
      brands: idx(dict.brands),
      tasks: idx(dict.tasks),
      sources: idx(dict.sources),
      converters: idx(dict.converters),
      branches: idx(dict.branches),
    }
  }, [dict])

  const cityReady = !cityId || !!city.ads
  return { ...data, dict, byId, ...derived, city, cityId, brandId, isAll: brandScoped && brand.isAll, loading: loading || !cityReady, error, reload }
}
