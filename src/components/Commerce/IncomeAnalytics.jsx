import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { viewRows, monthList } from '../../lib/analytics/view'
import { fmtValue } from '../v2/PlanFactTree'
import '../Reports/Reports.css'

// «Аналитика дохода» — воронка по дням, как лист владельца. Считает Edge Function dds-sheet
// (kind=analytics): тот же расчёт, что выгружается в таблицу, так что цифры совпадают.
const FIRST = '2026-08'
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const SECTIONS = { итого: 'Итого', 'новые клиенты': 'Новые клиенты', 'постоянные клиенты': 'Постоянные клиенты', производство: 'Производство' }
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const thisMonth = () => new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 7)

function fmt(kind, v) {
  if (v == null) return ''
  if (kind === 'count') return Math.round(v).toLocaleString('ru-RU')
  return fmtValue(kind, v)
}

export default function IncomeAnalytics() {
  const months = useMemo(() => monthList(FIRST, thisMonth()), [])
  const [month, setMonth] = useState(months[0])
  const [cache, setCache] = useState({})
  const [error, setError] = useState('')
  const data = cache[month]

  useEffect(() => {
    if (cache[month]) return
    let gone = false
    setError('')
    supabase.functions
      .invoke(`dds-sheet?kind=analytics&from=${month}&to=${month}`, { method: 'GET' })
      .then(({ data: body, error: err }) => {
        if (gone) return
        if (err || !body?.ok) return setError(err?.message || body?.error || 'нет ответа')
        setCache((c) => ({ ...c, [month]: { ...body.months[0], generated: body.generated } }))
      })
    return () => {
      gone = true
    }
  }, [month, cache])

  const rows = useMemo(() => viewRows(data), [data])
  const today = thisMonth() === month ? new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10) : null

  return (
    <div>
      <div className="mx__toolbar">
        <label className="v2__ctrl">
          <span>Месяц</span>
          <select className="select" value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => (
              <option key={m} value={m}>
                {cap(MONTHS[Number(m.slice(5, 7)) - 1])} {m.slice(0, 4)}
              </option>
            ))}
          </select>
        </label>
        {data && (
          <button className="btn btn--ghost" onClick={() => setCache((c) => ({ ...c, [month]: undefined }))}>
            Обновить
          </button>
        )}
      </div>

      {error && <p className="form-error">Не удалось загрузить: {error}</p>}
      {!data && !error && <p style={{ color: 'var(--ink-400)' }}>Считаю месяц… (5–10 секунд)</p>}

      {data && (
        <div className="rep__table-wrap">
          <table className="rep__table rnp">
            <thead>
              <tr>
                <th className="rep__lcol rnp__name">Показатель</th>
                <th className="rnp__fix">Итог месяца</th>
                {data.days.map((d) => (
                  <th key={d} className={`rnp__col${d === today ? ' rnp__today' : ''}`}>
                    {Number(d.slice(8))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const head = i === 0 || rows[i - 1].section !== r.section
                const cv = r.kind === 'pct' || r.match === 'средний чек'
                return [
                  head && (
                    <tr key={`s:${r.section}`} className="rnp__section">
                      <td className="rep__lcol rnp__name">{SECTIONS[r.section] ?? r.section}</td>
                      <td colSpan={1 + data.days.length} />
                    </tr>
                  ),
                  <tr key={`${r.section}|${r.parent}|${r.match}`} className={cv ? 'rnp__cv' : ''}>
                    <td className="rep__lcol rnp__name" style={r.parent ? { paddingLeft: 28, color: 'var(--ink-600)' } : undefined}>
                      {cap(r.match)}
                    </td>
                    <td className="rnp__fix mono">
                      <strong>{fmt(r.kind, r.total)}</strong>
                    </td>
                    {data.days.map((d) => (
                      <td key={d} className="rep__num mono">
                        {fmt(r.kind, r.byDay[d])}
                      </td>
                    ))}
                  </tr>,
                ]
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="rep__note">
        Те же цифры, что лист «Аналитика дохода» в таблице: лист каждый час берёт их отсюда. Заявки — новые уникальные обращения
        («Без источника» — если клиент написал 2+ сообщения); состоявшийся диалог — клиент ответил 3+ раза вперемешку с нами;
        игнор = 1 − диалоги ÷ заявки (как формула листа). «Сумма факт» в итоге — все деньги клиентов в Adesk за день (= выручка ФП);
        «сумма факт оплат» новых клиентов — поле amo «Сумма предоплаты» в день продажи. Строки, которые в листе вносят вручную (эфиры TikTok, бюджеты 2ГИС и др.),
        здесь пока не показаны.
      </p>
    </div>
  )
}
