// Дубли сделок Wazzup (баг Wazzup + amoCRM № 2308985, ТЗ владельца 24.11.2026).
// На одно обращение в WhatsApp в «Первичной продаже» появляются две сделки одного контакта
// почти в одну секунду (по факту «Сделка #…» на 2–10 с раньше):
//   • «Заявка от (Имя)» с тегом «WZ (номер)» — её создаёт Wazzup, в ней работают менеджеры;
//   • «Сделка #ID» без названия — лишняя (к ней amoCRM привязывает код обращения и UTM).
// Пара = такие две сделки одного контакта в одной воронке, созданные не дальше seconds друг от
// друга (и с одним источником, если он есть у обеих). Повторное обращение позже — не пара.

const name = (l) => String(l?.name ?? '').trim()
const tags = (l) => (l?._embedded?.tags ?? []).map((t) => String(t?.name ?? ''))
const srcId = (l) => l?._embedded?.source?.id ?? l?.source_id ?? null

/** «Заявка от (…)» с тегом «WZ (…)» — сделка Wazzup. */
export const isWzLead = (l) => /^Заявка от \(/.test(name(l)) && tags(l).some((t) => /^WZ \(/.test(t))
/** «Сделка #ID» — сделка без названия. */
export const isBareLead = (l) => /^Сделка #\d+$/.test(name(l))
export const isClosed = (l) => l?.status_id === 142 || l?.status_id === 143

/**
 * Пара Wazzup, в которую входит lead, среди сделок того же контакта.
 * @returns { keep: «Заявка от», dup: «Сделка #», gap: секунд } | null — ближайшая по времени пара.
 */
export function findPair(lead, contactLeads, seconds) {
  const all = [lead, ...contactLeads.filter((x) => x && x.id !== lead.id)].filter((l) => l.pipeline_id === lead.pipeline_id)
  let best = null
  for (const keep of all.filter(isWzLead)) {
    for (const dup of all.filter(isBareLead)) {
      if (keep.id !== lead.id && dup.id !== lead.id) continue
      const gap = Math.abs(Number(keep.created_at) - Number(dup.created_at))
      if (gap > seconds) continue
      if (srcId(keep) && srcId(dup) && srcId(keep) !== srcId(dup)) continue
      if (!best || gap < best.gap) best = { keep, dup, gap }
    }
  }
  return best
}

/** Автозакрытие: только пока обе сделки открыты (закрытую кем-то пару не трогаем). */
export const shouldClose = (pair) => !!pair && !isClosed(pair.keep) && !isClosed(pair.dup)

/**
 * Хаб: какую сделку пары не считать (is_ignored). Считается та, что ушла дальше по воронке
 * (продажа выше любого этапа, закрытая без продажи — ниже любого); поровну — «Заявка от»
 * (в ней работают; «Сделка #» закрывается как «Дубль»).
 * @param rank (lead) → номер этапа воронки
 */
export function ignoredOf(pair, rank) {
  const r = (l) => (l.status_id === 143 ? -1 : l.status_id === 142 ? 1e9 : Number(rank(l)) || 0)
  return r(pair.dup) > r(pair.keep) ? pair.keep : pair.dup
}
