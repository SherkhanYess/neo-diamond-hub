import { useEffect, useState } from 'react'
import { loadFinanceRefs, loadFpSettings, saveFpSettings, saveFactSource } from '../../lib/api/finance'
import '../Finance/Finance.css'
import './FinanceRules.css'

// «Настройки → ФП план/факт»: откуда берётся факт строки (без правки кода), какие статьи — выручка,
// пороги подсказок под графиком прибыли и старт остатков фондов владельца. Право — «Финансы».
const SRC = { date: 'по дате оплаты (ДДС)', accrual: 'по дате начисления' }

export default function FpSettings() {
  const [refs, setRefs] = useState(null)
  const [cfg, setCfg] = useState(null)
  const [error, setError] = useState(null)
  const [saved, setSaved] = useState(false)

  const reload = () =>
    Promise.all([loadFinanceRefs(), loadFpSettings()])
      .then(([r, c]) => {
        setRefs(r)
        setCfg(c)
      })
      .catch((e) => setError(e.message))
  useEffect(() => {
    reload()
  }, [])

  const save = async (next) => {
    setCfg(next)
    setSaved(false)
    try {
      await saveFpSettings(next)
      setSaved(true)
    } catch (e) {
      setError(e.message)
    }
  }
  const source = async (kind, id, v) => {
    try {
      await saveFactSource(kind, id, v)
      await reload()
    } catch (e) {
      setError(e.message)
    }
  }

  if (error) return <div className="v2__banner">{error}</div>
  if (!refs || !cfg) return <div className="fin__loading">Загружаю…</div>
  const { funds, items, categories } = refs.raw
  const income = categories.filter((c) => c.type === 1 && !c.archived)
  const revSet = new Set((cfg.revenue_categories ?? []).map(Number))
  const num = (key, label, hint) => (
    <label className="fps__field">
      <span>{label}</span>
      <input
        className="finr__money"
        inputMode="decimal"
        defaultValue={cfg[key] ?? ''}
        placeholder={hint}
        onBlur={(e) => {
          const raw = e.target.value.trim().replace(',', '.')
          const v = raw === '' ? null : Number(raw)
          if (v === null || Number.isFinite(v)) save({ ...cfg, [key]: v })
        }}
      />
    </label>
  )

  return (
    <div className="finr">
      <p className="finr__intro">
        Как ФП план/факт берёт факт и что подсказывает под графиком прибыли. ДДС всегда считается по дате оплаты — эти настройки его не меняют.
        {saved && <b className="fps__saved"> Сохранено.</b>}
      </p>

      <h3>Откуда берём факт</h3>
      <p className="finr__hint">По начислению — за какой месяц платёж (зарплата за октябрь, выплаченная 2 ноября, — это октябрь). По оплате — когда ушли деньги. У строки можно задать своё правило.</p>
      <div className="finr__table">
        <table>
          <thead>
            <tr>
              <th>Фонд / строка</th>
              <th>Источник факта</th>
            </tr>
          </thead>
          <tbody>
            {funds.map((f) => [
              <tr key={f.id}>
                <td>
                  <b>{f.name}</b>
                  {f.owner_fund && <small>фонд владельца</small>}
                </td>
                <td>
                  <select value={f.fact_source ?? 'date'} onChange={(e) => source('fund', f.id, e.target.value)}>
                    {Object.entries(SRC).map(([k, l]) => (
                      <option key={k} value={k}>{l}</option>
                    ))}
                  </select>
                </td>
              </tr>,
              ...items
                .filter((i) => i.fund_id === f.id && i.fact_source)
                .map((i) => (
                  <tr key={i.id}>
                    <td className="fps__item">{i.name}</td>
                    <td>
                      <select value={i.fact_source} onChange={(e) => source('item', i.id, e.target.value || null)}>
                        <option value="">как у фонда</option>
                        {Object.entries(SRC).map(([k, l]) => (
                          <option key={k} value={k}>{l}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                )),
            ])}
          </tbody>
        </table>
      </div>
      <ItemOverride funds={funds} items={items} onSave={(id, v) => source('item', id, v)} />

      <h3>Выручка — какие поступления</h3>
      <p className="finr__hint">Живые деньги от клиентов, включая предоплаты. Займы, ввод денег, бартер, коррекции и переводы — не выручка. Исключения (статуэтка, транзит с возвратом) — в «Привязке статей к фондам».</p>
      <div className="fps__checks">
        {income.map((c) => (
          <label key={c.id}>
            <input
              type="checkbox"
              checked={revSet.has(Number(c.id))}
              onChange={(e) => {
                const next = new Set(revSet)
                e.target.checked ? next.add(Number(c.id)) : next.delete(Number(c.id))
                save({ ...cfg, revenue_categories: [...next] })
              }}
            />
            {c.name}
          </label>
        ))}
      </div>

      <h3>Подсказки под графиком</h3>
      <div className="fps__grid">
        {num('strong_growth_pct', 'Сильный рост прибыли, % к прошлому периоду', '20')}
        {num('flat_pct', '«Ровно» — изменение не больше, %', '5')}
        {num('norm_profitability_pct', 'Норма рентабельности, % (пусто — из Уровня необходимости)', 'из уровня')}
        {num('recalc_pct', 'Напомнить о пересчёте, если средняя выручка ушла больше чем на, %', '15')}
      </div>

      <h3>Фонды владельца: старт остатков</h3>
      <p className="finr__hint">С какого месяца копится остаток развития, резерва и благотворительности и с какими суммами на начало.</p>
      <div className="fps__grid">
        <label className="fps__field">
          <span>Начинаем с месяца</span>
          <input type="month" value={cfg.owner_start ?? ''} onChange={(e) => e.target.value && save({ ...cfg, owner_start: e.target.value })} />
        </label>
        {[
          ['development', 'Развитие на начало, ₸'],
          ['reserve', 'Резерв на начало, ₸'],
          ['charity', 'Благотворительность на начало, ₸'],
        ].map(([k, l]) => (
          <label key={k} className="fps__field">
            <span>{l}</span>
            <input
              className="finr__money"
              inputMode="decimal"
              defaultValue={cfg.owner_opening?.[k] ?? 0}
              onBlur={(e) => {
                const v = Number(e.target.value.replace(/\s/g, '').replace(',', '.'))
                if (Number.isFinite(v)) save({ ...cfg, owner_opening: { ...(cfg.owner_opening ?? {}), [k]: v } })
              }}
            />
          </label>
        ))}
      </div>
    </div>
  )
}

/** Своё правило для строки, у которой его ещё нет. */
function ItemOverride({ funds, items, onSave }) {
  const [id, setId] = useState('')
  const [v, setV] = useState('accrual')
  const free = items.filter((i) => !i.fact_source)
  return (
    <div className="finr__new">
      <select value={id} onChange={(e) => setId(e.target.value)}>
        <option value="">своё правило для строки…</option>
        {funds.map((f) => (
          <optgroup key={f.id} label={f.name}>
            {free.filter((i) => i.fund_id === f.id).map((i) => (
              <option key={i.id} value={i.id}>{i.name}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <select value={v} onChange={(e) => setV(e.target.value)}>
        {Object.entries(SRC).map(([k, l]) => (
          <option key={k} value={k}>{l}</option>
        ))}
      </select>
      <button className="finr__add" disabled={!id} onClick={() => onSave(id, v).then(() => setId(''))}>Добавить</button>
    </div>
  )
}
