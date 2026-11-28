import PeriodPicker from '../v2/PeriodPicker'
import CityFilter from '../v2/CityFilter'
import '../v2/v2.css'

// Отдел продаж filters: brand is a slice here (both brands share the team).
export default function SalesFilters({ value, onChange, brands, cities }) {
  const set = (k, v) => onChange({ ...value, [k]: v })
  return (
    <div className="v2__controls">
      <div className="v2__ctrl">
        <span>Период</span>
        <PeriodPicker />
      </div>
      {brands.length > 1 && (
      <label className="v2__ctrl">
        <span>Бренд</span>
        <select className="select" value={value.brandId} onChange={(e) => set('brandId', e.target.value)}>
          <option value="">Все бренды</option>
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      )}
      <CityFilter value={value.cityId} onChange={(v) => set('cityId', v)} cities={cities} />
    </div>
  )
}
