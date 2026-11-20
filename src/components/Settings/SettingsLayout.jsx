import { useState } from 'react'
import { useSession } from '../../context/SessionContext'
import { canSettingsSection } from '../../lib/permissions'
import FpSettings from './FpSettings'
import FinanceRules from './FinanceRules'
import CrudSection from './CrudSection'
import Funnel from './Funnel'
import Roles from './Roles'
import Users from './Users'
import Display from './Display'
import ChangeLog from './ChangeLog'
import Integrations from './Integrations'
import UtmRules from './UtmRules'
import AdCampaigns from './AdCampaigns'
import SalesUnits from './SalesUnits'
import { useBrand } from '../../context/BrandContext'
import {
  citiesConfig,
  branchesConfig,
  clientTasksConfig,
  demandSourcesConfig,
  leadSourcesConfig,
  creativeTagsConfig,
  brandsConfig,
  convertersConfig,
  spendConfig,
} from './sections/configs'
import './SettingsLayout.css'

// `brand: true` — the section edits brand-owned data (scoped by the switcher).
const GROUPS = [
  {
    title: 'Доступ',
    items: [
      { key: 'users', label: 'Пользователи', render: () => <Users /> },
      { key: 'roles', label: 'Роли и права', render: () => <Roles /> },
    ],
  },
  {
    title: 'Бренды',
    items: [
      { key: 'brands', label: 'Бренды', render: (b, ctx) => <CrudSection key={b} config={brandsConfig} onChanged={ctx.reloadBrands} /> },
      { key: 'client_tasks', label: 'Клиентские задачи', brand: true, render: (b) => <CrudSection key={b} config={clientTasksConfig} /> },
      { key: 'demand_sources', label: 'Источники спроса', brand: true, render: (b) => <CrudSection key={b} config={demandSourcesConfig} /> },
      { key: 'converters', label: 'Конвертеры', brand: true, render: (b) => <CrudSection key={b} config={convertersConfig} /> },
      { key: 'utm', label: 'UTM-правила', brand: true, render: (b) => <UtmRules key={b} /> },
      { key: 'campaigns', label: 'Рекламные кампании', brand: true, render: (b) => <AdCampaigns key={b} /> },
      { key: 'spend', label: 'Расходы', brand: true, render: (b) => <CrudSection key={b} config={spendConfig} /> },
    ],
  },
  {
    title: 'Отдел продаж',
    items: [{ key: 'sales_units', label: 'Подотделы продаж', render: () => <SalesUnits /> }],
  },
  {
    title: 'Общее',
    items: [
      { key: 'cities', label: 'Города', render: () => <CrudSection config={citiesConfig} /> },
      { key: 'branches', label: 'Филиалы', render: () => <CrudSection config={branchesConfig} /> },
      { key: 'funnel', label: 'Воронка', render: () => <Funnel /> },
      { key: 'lead_sources', label: 'Источники лида', render: () => <CrudSection config={leadSourcesConfig} /> },
      { key: 'creative_tags', label: 'Теги креативов', render: () => <CrudSection config={creativeTagsConfig} /> },
    ],
  },
  {
    title: 'Финансы',
    items: [
      { key: 'fin_rules', label: 'Привязка статей к фондам', cap: 'finance', render: () => <FinanceRules /> },
      { key: 'fin_fp', label: 'ФП план/факт', cap: 'finance', render: () => <FpSettings /> },
    ],
  },
  {
    title: 'Система',
    items: [
      { key: 'integrations', label: 'Интеграции', render: () => <Integrations /> },
      { key: 'display', label: 'Отображение', render: () => <Display /> },
      { key: 'changelog', label: 'Журнал изменений', render: () => <ChangeLog /> },
    ],
  },
]

export default function SettingsLayout() {
  const { caps } = useSession()
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((s) => canSettingsSection(caps, s)) })).filter((g) => g.items.length)
  const all = groups.flatMap((g) => g.items)
  const [active, setActive] = useState(() => {
    // Ссылка вида /settings#fin_rules открывает нужный раздел (из ДДС: «Не распределено»).
    const h = typeof window !== 'undefined' ? window.location.hash.slice(1) : ''
    return all.some((s) => s.key === h) ? h : all[0]?.key ?? 'users'
  })
  const { isAll, currentBrand, brandId, reloadBrands } = useBrand()
  const section = all.find((s) => s.key === active) ?? all[0]
  if (!section) return null

  return (
    <div className="settings">
      <nav className="settings__nav">
        {groups.map((g) => (
          <div key={g.title} className="settings__group">
            <span className="settings__group-title">{g.title}</span>
            {g.items.map((s) => (
              <button
                key={s.key}
                className={`settings__nav-item ${active === s.key ? 'is-active' : ''}`}
                onClick={() => setActive(s.key)}
              >
                {s.label}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <section className="settings__body">
        <h2 className="settings__heading">
          {section.label}
          {section.brand && (
            <span className="settings__brand">{isAll ? 'все бренды' : currentBrand?.name}</span>
          )}
        </h2>
        {section.render(brandId, { reloadBrands })}
      </section>
    </div>
  )
}
