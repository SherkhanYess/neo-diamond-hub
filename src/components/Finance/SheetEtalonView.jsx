import { money } from '../../lib/format'

// Эталон из Google-таблицы (лист «фп планфакт мес», столбцы A–D) — источник правды для плана ФП
// и окладов в ДДС. Только просмотр: правится в таблице, сюда приходит скриптом раз в час.
const pc = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 })}%` : '—')
const SRC = { accrual: 'по начислению', date: 'по оплате (ДДС)' }
const GROUPS = [
  { title: 'Прямые переменные затраты — % от выручки', test: (f) => f.base === 'revenue' },
  { title: 'Фонды владельца — % от маржи', test: (f) => f.owner },
  { title: 'Расходы — % от маржи', test: (f) => f.base === 'margin' && !f.owner },
]

export default function SheetEtalonView({ et, updatedAt }) {
  if (!et) {
    return <div className="v2__banner">Эталон из Google-таблицы ещё не пришёл. Его присылает скрипт таблицы («ДДС из хаба») раз в час.</div>
  }
  const funds = Object.entries(et.funds).sort((a, b) => a[1].row - b[1].row)
  const items = (key) => Object.entries(et.items).filter(([k]) => k.startsWith(`${key}.`))
  return (
    <section className="fp__holes">
      <h3>Эталон — из Google-таблицы</h3>
      <p className="fin__legend">
        Лист «фп планфакт мес», столбцы A–D. План ФП в хабе = эти проценты; оклады в ДДС — суммы по людям отсюда; «откуда факт» — столбец B.
        Менять — в таблице{updatedAt ? `; получено ${new Date(updatedAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}.
      </p>
      <div className="fin__cards">
        <div className="fin__card"><span>Выручка</span><b>{money(et.revenue)}</b></div>
        <div className="fin__card"><span>Маржа</span><b>{money(et.margin)}</b><small>{pc(et.revenue ? et.margin / et.revenue : null)} выручки</small></div>
        <div className="fin__card"><span>Прибыль</span><b>{money(et.profit)}</b><small>рентабельность {pc(et.profitability)}</small></div>
      </div>
      <div className="fin__scroll">
        <table className="dds fm">
          <thead>
            <tr>
              <th className="dds__name">Фонд</th>
              <th>Сумма</th>
              <th>%</th>
              <th className="fp__src">Откуда факт</th>
            </tr>
          </thead>
          <tbody>
            {GROUPS.map((g) => {
              const rows = funds.filter(([, f]) => g.test(f))
              if (!rows.length) return null
              return [
                <tr key={g.title} className="dds__row dds__row--l0">
                  <td className="dds__name" colSpan={4}>{g.title}</td>
                </tr>,
                ...rows.flatMap(([k, f]) => [
                  <tr key={k} className="dds__row dds__row--fund">
                    <td className="dds__name">{f.label}</td>
                    <td>{money(f.sum)}</td>
                    <td>{f.pct == null && f.ofDividends != null ? `${pc(f.ofDividends)} от дивидендов` : pc(f.pct)}</td>
                    <td className="fp__src">{f.owner ? '% × маржа' : SRC[f.source]}</td>
                  </tr>,
                  ...items(k).map(([ik, sum]) => (
                    <tr key={ik} className="dds__row">
                      <td className="dds__name" style={{ paddingLeft: 24 }}>{et.itemLabels?.[ik] ?? ik}</td>
                      <td>{money(sum)}</td>
                      <td />
                      <td />
                    </tr>
                  )),
                ]),
              ]
            })}
          </tbody>
        </table>
      </div>
      <p className="fin__legend">Ниже — расчёт эталона по средним Adesk: подсказка, на план ФП не влияет.</p>
    </section>
  )
}
