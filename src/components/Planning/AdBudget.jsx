import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useSession } from '../../context/SessionContext'
import { useBrand } from '../../context/BrandContext'
import { useToast } from '../common/Toast'
import EmptyState from '../common/EmptyState'
import ConfirmDialog from '../common/ConfirmDialog'
import { listRef } from '../../lib/api/references'
import { loadAdStats, loadClosedSales, loadCityIndex } from '../../lib/v2/loaders'
import { dealCity } from '../../lib/v2/city'
import { listBudgetLines, saveBudgetLine, insertBudgetLines, deleteBudgetLine } from '../../lib/api/adBudget'
import { lineFact, budgetTotals, copyLines, prevMonth } from '../../lib/adBudget'
import './AdBudget.css'

// Планирование → «Рекламный бюджет» (владелец 01.12.2026): направление × город, граница ROAS,
// условия; факт расхода, продаж и ROAS — сам. Строки заводит и утверждает владелец.
const today = () => new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)
const money = (v) => (v == null ? '—' : Math.round(v).toLocaleString('ru-RU'))
const mln = (v) => (v == null ? '—' : `${(v / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} млн`)
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100).toLocaleString('ru-RU')}%`)
const STATUS = {
  under: ['недотрата', 'warn'],
  over: ['перерасход', 'warn'],
  ok: ['в плане', 'ok'],
  minus: ['в минус', 'bad'],
  early: ['рано судить', 'muted'],
  behind: ['не успевает', 'bad'],
}
const Badge = ({ s }) => (s && STATUS[s] ? <span className={`ab__badge is-${STATUS[s][1]}`}>{STATUS[s][0]}</span> : null)

export default function AdBudget({ month }) {
  const { profile, caps } = useSession()
  const { brandFilter } = useBrand()
  const toast = useToast()
  const canEdit = caps.includes('edit_plan') || caps.includes('approve_plan') || caps.includes('settings')
  const [lines, setLines] = useState(null)
  const [prevCount, setPrevCount] = useState(0)
  const [dict, setDict] = useState(null) // { converters, tasks, city }
  const [fact, setFact] = useState(null) // { spendRows, sales }
  const [editing, setEditing] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    if (!brandFilter) return
    setLines(null)
    setFact(null)
    setError('')
    try {
      const [ls, prev, converters, tasks, city] = await Promise.all([
        listBudgetLines(brandFilter, month),
        listBudgetLines(brandFilter, prevMonth(month)),
        listRef('converters', { brandId: brandFilter, includeArchived: true }),
        listRef('client_tasks', { brandId: brandFilter, includeArchived: true }),
        loadCityIndex(),
      ])
      setLines(ls)
      setPrevCount(prev.length)
      setDict({ converters, tasks, city })
      const [spendRows, sales] = await Promise.all([loadAdStats(month, brandFilter), loadClosedSales(month, { brandId: brandFilter })])
      setFact({ spendRows, sales })
    } catch (e) {
      setError(e.message)
    }
  }, [brandFilter, month])
  useEffect(() => {
    load()
  }, [load])

  const facts = useMemo(() => {
    if (!lines || !fact || !dict) return []
    const { city } = dict
    const ctx = {
      spendRows: fact.spendRows,
      sales: fact.sales,
      cityOfEntity: (id) => city.ads.byEntity.get(id) ?? null,
      cityOfDeal: (d) => dealCity(d, city.branchCity, city.ads),
      month,
      today: today(),
    }
    return lines.map((l) => lineFact(l, ctx))
  }, [lines, fact, dict, month])
  const totals = useMemo(() => (lines ? budgetTotals(lines, facts) : null), [lines, facts])

  if (!brandFilter) return <EmptyState title="Выберите бренд" description="Рекламный бюджет планируется по бренду — выберите его в шапке." />
  if (error) return <p className="ab__err">Не удалось загрузить: {error}</p>
  if (!lines || !dict) return <p className="ab__muted">Загрузка…</p>

  const convName = (id) => dict.converters.find((c) => c.id === id)?.name ?? '—'
  const cityName = (id) => (id ? dict.city.cities.find((c) => c.id === id)?.name ?? '—' : 'Все города')
  const taskName = (id) => dict.tasks.find((t) => t.id === id)?.name ?? 'Без задачи'

  const copyPrev = async () => {
    try {
      const prev = await listBudgetLines(brandFilter, prevMonth(month))
      const made = await insertBudgetLines(copyLines(prev, month), profile?.id)
      setLines(made)
      toast.show({ message: `Скопировано строк: ${made.length}. Проверьте суммы.` })
    } catch (e) {
      toast.show({ message: `Не удалось скопировать: ${e.message}` })
    }
  }

  return (
    <div className="ab">
      <div className="ab__head">
        <div>
          <h3 className="ab__title">Рекламный бюджет</h3>
          <p className="ab__muted">
            ROAS = продажи ÷ расход. Расход — кабинет Meta (город по названию кампании), продажи — новые клиенты по дате продажи. Первую неделю месяца ROAS не судим.
          </p>
        </div>
        {canEdit && (
          <div className="ab__actions">
            {lines.length === 0 && prevCount > 0 && (
              <button className="btn btn--ghost" onClick={copyPrev}>
                Скопировать прошлый месяц
              </button>
            )}
            <button className="btn btn--primary" onClick={() => setEditing({ budget: '', roas_min: 2.2, segment_split: {}, note: '' })}>
              + Строка
            </button>
          </div>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="ab__empty">На этот месяц бюджет не заведён.{canEdit ? ' Добавьте строки: направление и город.' : ''}</p>
      ) : (
        <div className="ab__scroll">
          <table className="ab__table">
            <thead>
              <tr>
                <th>Направление</th>
                <th className="n">Бюджет</th>
                <th className="n">Расход</th>
                <th className="n">Продажи</th>
                <th className="n">ROAS</th>
                <th>Условия</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const f = facts[i]
                const split = Object.entries(l.segment_split ?? {}).filter(([, v]) => Number(v) > 0)
                return (
                  <Fragment key={l.id}>
                    <tr>
                      <td>
                        <b>{convName(l.converter_id)}</b>
                        <div className="ab__sub">{cityName(l.city_id)}</div>
                      </td>
                      <td className="n">
                        <span className="ab__money">{money(l.budget)}</span>
                        <div className="ab__sub">≈ {money((Number(l.budget) || 0) / ((f?.days ?? 30) / 7))} / нед</div>
                      </td>
                      <td className="n">
                        {f ? money(f.spend) : '…'}
                        <div className="ab__sub">
                          план на сегодня {f ? money(f.planToDate) : '…'} <Badge s={f?.status.spend} />
                        </div>
                      </td>
                      <td className="n">
                        {f ? mln(f.revenue) : '…'}
                        <div className="ab__sub">{f ? `${f.salesN} шт.` : ''}</div>
                      </td>
                      <td className="n">
                        <b className="mono">{f ? pct(f.roas) : '…'}</b>
                        <div className="ab__sub">
                          {l.roas_min != null ? `граница ${pct(l.roas_min)}` : 'без границы'} <Badge s={f?.status.roas} />
                        </div>
                      </td>
                      <td className="ab__cond">
                        {l.sales_min != null && (
                          <div>
                            продажи ≥ {mln(l.sales_min)} · прогноз {f ? mln(f.forecastSales) : '…'} <Badge s={f?.status.sales} />
                          </div>
                        )}
                        {l.cap != null && (
                          <div className={f?.status.cap ? 'ab__bad' : ''}>
                            выше {mln(l.cap)} не поднимаем{f?.status.cap ? ' — бюджет выше потолка' : ''}
                          </div>
                        )}
                        {l.note && <div>{l.note}</div>}
                        {split.length > 0 && (
                          <div className="ab__split">
                            {split.map(([tid, share]) => (
                              <span key={tid}>
                                {taskName(tid)}: план {pct(Number(share))}
                                {f && f.revenue > 0 ? ` · продажи ${pct((f.byTask[tid] ?? 0) / f.revenue)}` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      {canEdit && (
                        <td>
                          <button className="btn btn--ghost ab__edit" onClick={() => setEditing(l)}>
                            Изменить
                          </button>
                        </td>
                      )}
                    </tr>
                  </Fragment>
                )
              })}
            </tbody>
            {totals && (
              <tfoot>
                <tr>
                  <td>Итого</td>
                  <td className="n ab__money">{money(totals.budget)}</td>
                  <td className="n">
                    {money(totals.spend)}
                    <div className="ab__sub">план на сегодня {money(totals.planToDate)}</div>
                  </td>
                  <td className="n">
                    {mln(totals.revenue)}
                    <div className="ab__sub">{totals.salesN} шт.</div>
                  </td>
                  <td className="n mono">{pct(totals.roas)}</td>
                  <td colSpan={canEdit ? 2 : 1} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {editing && (
        <LineModal
          line={editing}
          month={month}
          brandId={brandFilter}
          converters={dict.converters.filter((c) => !c.is_archived || c.id === editing.converter_id)}
          cities={dict.city.cities}
          tasks={dict.tasks.filter((t) => !t.is_archived)}
          taken={lines.filter((l) => l.id !== editing.id).map((l) => `${l.converter_id}|${l.city_id ?? ''}`)}
          onClose={() => setEditing(null)}
          onSaved={(saved, removed) =>
            setLines((ls) =>
              removed ? ls.filter((l) => l.id !== removed) : ls.some((l) => l.id === saved.id) ? ls.map((l) => (l.id === saved.id ? saved : l)) : [...ls, saved]
            )
          }
        />
      )}
    </div>
  )
}

const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/\s/g, '').replace(',', '.')))

function LineModal({ line, month, brandId, converters, cities, tasks, taken, onClose, onSaved }) {
  const { profile } = useSession()
  const toast = useToast()
  const [f, setF] = useState({
    converter_id: line.converter_id ?? '',
    city_id: line.city_id ?? '',
    budget: line.budget ?? '',
    roas_min: line.roas_min != null ? Math.round(Number(line.roas_min) * 100) : '',
    sales_min: line.sales_min ?? '',
    cap: line.cap ?? '',
    note: line.note ?? '',
    split: Object.fromEntries(Object.entries(line.segment_split ?? {}).map(([k, v]) => [k, Math.round(Number(v) * 100)])),
  })
  const [confirmDel, setConfirmDel] = useState(false)
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }))
  const splitSum = Object.values(f.split).reduce((a, v) => a + (Number(v) || 0), 0)

  const save = async () => {
    if (!f.converter_id) return toast.show({ message: 'Выберите направление.' })
    if (taken.includes(`${f.converter_id}|${f.city_id}`)) return toast.show({ message: 'Такая строка (направление и город) уже есть.' })
    if (splitSum > 0 && splitSum !== 100) return toast.show({ message: `Доли сегментов должны давать 100%, сейчас ${splitSum}%.` })
    try {
      const saved = await saveBudgetLine(
        {
          id: line.id,
          brand_id: brandId,
          month,
          converter_id: f.converter_id,
          city_id: f.city_id || null,
          budget: num(f.budget) ?? 0,
          roas_min: num(f.roas_min) == null ? null : num(f.roas_min) / 100,
          sales_min: num(f.sales_min),
          cap: num(f.cap),
          note: f.note.trim(),
          segment_split: Object.fromEntries(Object.entries(f.split).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v) / 100])),
        },
        profile?.id
      )
      onSaved(saved)
      onClose()
    } catch (e) {
      toast.show({ message: `Не удалось сохранить: ${e.message}` })
    }
  }
  const remove = async () => {
    try {
      await deleteBudgetLine(line.id, profile?.id)
      onSaved(null, line.id)
      onClose()
    } catch (e) {
      toast.show({ message: `Не удалось удалить: ${e.message}` })
    }
  }

  return (
    <>
      <div className="confirm__backdrop" onClick={onClose}>
        <div className="confirm ab__modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
          <h3 className="confirm__title">{line.id ? 'Строка бюджета' : 'Новая строка бюджета'}</h3>
          <div className="ab__grid">
            <div className="field">
              <label>Направление</label>
              <select className="select" value={f.converter_id} onChange={(e) => set('converter_id', e.target.value)}>
                <option value="">—</option>
                {converters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Город</label>
              <select className="select" value={f.city_id} onChange={(e) => set('city_id', e.target.value)}>
                <option value="">Все города</option>
                {cities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Бюджет в месяц, ₸</label>
              <input className="input" inputMode="numeric" value={f.budget} onChange={(e) => set('budget', e.target.value)} />
            </div>
            <div className="field">
              <label>Граница ROAS, %</label>
              <input className="input" inputMode="numeric" value={f.roas_min} placeholder="220" onChange={(e) => set('roas_min', e.target.value)} />
            </div>
            <div className="field">
              <label>Продажи за месяц не меньше, ₸</label>
              <input className="input" inputMode="numeric" value={f.sales_min} placeholder="не нужно" onChange={(e) => set('sales_min', e.target.value)} />
            </div>
            <div className="field">
              <label>Потолок бюджета, ₸</label>
              <input className="input" inputMode="numeric" value={f.cap} placeholder="не нужно" onChange={(e) => set('cap', e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label>Доли сегментов (задачи клиента), %</label>
            <div className="ab__splitedit">
              {tasks.map((t) => (
                <label key={t.id}>
                  <span>{t.name}</span>
                  <input className="input" inputMode="numeric" value={f.split[t.id] ?? ''} placeholder="0" onChange={(e) => set('split', { ...f.split, [t.id]: e.target.value })} />
                </label>
              ))}
            </div>
            {splitSum > 0 && <p className={splitSum === 100 ? 'ab__muted' : 'ab__bad'}>Сумма долей: {splitSum}%</p>}
          </div>
          <div className="field">
            <label>Правило</label>
            <input className="input" value={f.note} placeholder="Например: +200 тыс со следующего месяца при ROAS 400%+" onChange={(e) => set('note', e.target.value)} />
          </div>
          <div className="confirm__actions">
            {line.id && (
              <button className="btn btn--ghost ab__del" onClick={() => setConfirmDel(true)}>
                Удалить
              </button>
            )}
            <button className="btn btn--ghost" onClick={onClose}>
              Отмена
            </button>
            <button className="btn btn--primary" onClick={save}>
              Сохранить
            </button>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDel}
        title="Удалить строку?"
        message="Строка бюджета пропадёт из плана месяца. Вернуть будет нельзя."
        confirmLabel="Удалить"
        danger
        onConfirm={remove}
        onCancel={() => setConfirmDel(false)}
      />
    </>
  )
}
