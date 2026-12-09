import { useState, useMemo } from 'react'
import { responseStats, responseBy, sourceOf, SOURCE_ORDER, workKey } from '../../lib/v2/firstResponse'
import { fmtValue } from '../v2/PlanFactTree'

const CUTS = [
  { key: 'manager', label: 'Менеджер', col: 'Менеджер' },
  { key: 'source', label: 'Источник', col: 'Источник' },
  { key: 'work', label: 'Время обращения', col: 'Клиент написал' },
]
const WORK_NAMES = { work: 'В рабочее время (10–21)', off: 'Вне рабочего времени' }

const min = (v) => (v == null ? 'н/д' : `${fmtValue('num1', v)} мин`)
const pct = (v) => (v == null ? 'н/д' : `${Math.round(v * 100)}%`)

// Скорость первого ответа: по сделкам периода, где клиент написал. Автоответ Wazzup — не ответ.
export default function FirstResponseBlock({ deals, people, converters }) {
  const [cut, setCut] = useState('manager')
  const total = useMemo(() => responseStats(deals), [deals])
  const rows = useMemo(() => {
    if (cut === 'manager') return responseBy(deals, (d) => d.lead_manager_id)
    if (cut === 'source') return responseBy(deals, (d) => sourceOf(d, converters), { order: SOURCE_ORDER })
    return responseBy(deals, workKey, { order: ['work', 'off'] })
  }, [deals, cut, converters])
  const nameOf = (k) =>
    cut === 'manager' ? people[k]?.full_name ?? 'Не назначен' : cut === 'work' ? WORK_NAMES[k] : k

  const tiles = [
    { key: 'median', label: 'Медиана', value: min(total.median), hint: 'Половина клиентов получила ответ быстрее' },
    { key: 'avg', label: 'Среднее', value: min(total.avg), hint: 'Тянут вверх долгие ответы' },
    { key: 'le5', label: 'До 5 минут', value: pct(total.le5), hint: 'Доля ответов не дольше 5 минут' },
    { key: 'gt60', label: 'Дольше часа', value: pct(total.gt60), hint: 'Доля ответов дольше 60 минут' },
    {
      key: 'none',
      label: 'Без ответа',
      value: `${total.no_reply} из ${total.dialogs}`,
      hint: 'Клиент написал, прошёл час рабочего времени, а менеджер не ответил',
    },
  ]

  return (
    <section className="frblock">
      <h3 className="src__section">Скорость первого ответа</h3>
      <div className="kpis">
        {tiles.map((t) => (
          <div key={t.key} className="kpi" title={t.hint}>
            <span className="eyebrow">{t.label}</span>
            <span className="kpi__value">{t.value}</span>
          </div>
        ))}
      </div>

      <div className="rep__tabs" style={{ marginTop: 'var(--space-3)' }}>
        {CUTS.map((c) => (
          <button key={c.key} className={cut === c.key ? 'is-active' : ''} onClick={() => setCut(c.key)}>
            {c.label}
          </button>
        ))}
      </div>
      <div className="rep__table-wrap">
        <table className="rep__table">
          <thead>
            <tr>
              <th className="rep__lcol">{CUTS.find((c) => c.key === cut).col}</th>
              <th>Диалоги</th>
              <th>Медиана</th>
              <th>Среднее</th>
              <th>До 5 мин</th>
              <th>Дольше часа</th>
              <th>Без ответа</th>
              <th title="Сделки, где первым пришёл автоответ Wazzup «Спасибо, что написали»">Автоответ бота</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key ?? 'none'}>
                <td className="rep__lcol">{nameOf(r.key)}</td>
                <td className="rep__num mono">{r.dialogs}</td>
                <td className="rep__num mono">{min(r.median)}</td>
                <td className="rep__num mono">{min(r.avg)}</td>
                <td className="rep__num mono">{pct(r.le5)}</td>
                <td className="rep__num mono">{pct(r.gt60)}</td>
                <td className="rep__num mono">{r.no_reply || '—'}</td>
                <td className="rep__num mono">{r.bot || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="v2__note">
        Считается первое сообщение менеджера после первого сообщения клиента. Окно 10:00–21:00 по Алматы: если клиент
        написал ночью или после 21:00, отсчёт идёт с 10:00 утра, а ответ до этого времени = 0 мин. Автоответ Wazzup
        «Спасибо, что написали» ответом не считается, он показан отдельно.
      </p>
    </section>
  )
}
