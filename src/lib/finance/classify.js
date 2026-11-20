// Операция Adesk → место в ДДС по фондам.
//
// Правила (fin_rules, fin_people) хранятся в базе и правятся в «Настройках → Привязка статей
// к фондам»; здесь только их применение. Порядок — от самого точного к общему:
//   1. исключённый проект или операция с текстом в описании (статуэтка) — нигде не считается;
//   2. перевод между счетами — не доход и не расход;
//   3. эквайринг («Комиссия за Pay») — вычитается из поступлений (выручка — за вычетом комиссий);
//      аванс в счёт будущих выплат (долг Наргизы) — не расход, в фондах не сидит;
//   4. возврат клиенту — уменьшает поступления, в фондах не сидит;
//   5. поступление: направление по сделке Adesk (заказ / из наличия / прочее), нал или безнал по счёту;
//   6. выплата человеку (fin_people): до оклада месяца начисления — в оклады, сверх — в его фонд;
//   7. расход без статьи с указанного счёта;
//   8. статья + текст в описании;
//   9. статья;
//  10. иначе — «Не распределено» (itemId и fundId null): видно, не теряется.
// Правило ведёт в строку фонда (item_id) или в фонд целиком (fund_id — строка «без строки»).

/** Особые статьи Adesk (id): не строки фондов. */
export const SPECIAL = {
  acquiring: [583226], // «Комиссия за Pay»
  refund: [2071983, 1469483], // «Возврат денег клиенту (не расход)», «Возвраты клиентам»
  advance: [2073256], // «Долг Наргизы (выдано в счёт будущих выплат)»
}

const lc = (s) => String(s ?? '').toLowerCase()
const month = (d) => String(d ?? '').slice(0, 7)

/** Справочники из базы → удобные для поиска структуры. */
export function prepareRules({ funds = [], items = [], rules = [], people = [], accounts = [], categories = [], special = SPECIAL }) {
  const itemById = new Map(items.map((i) => [i.id, i]))
  const sorted = [...rules].sort((a, b) => a.priority - b.priority)
  return {
    funds: [...funds].sort((a, b) => a.sort - b.sort),
    items,
    itemById,
    exclude: sorted.filter((r) => r.kind === 'exclude_project' && r.text_match).map((r) => lc(r.text_match)),
    excludeText: sorted.filter((r) => r.kind === 'exclude_text' && r.text_match).map((r) => lc(r.text_match)),
    noCategory: sorted.filter((r) => r.kind === 'account_no_category'),
    byText: sorted.filter((r) => r.kind === 'category_description'),
    byCategory: new Map(sorted.filter((r) => r.kind === 'category').map((r) => [Number(r.category_id), r])),
    people: people.filter((p) => p.active !== false),
    accountKind: new Map(accounts.map((a) => [Number(a.id), a.kind])),
    accountName: new Map(accounts.map((a) => [Number(a.id), a.name])),
    // Статья, привязанная к фонду целиком, становится в ДДС строкой со своим названием.
    categoryName: new Map(categories.map((c) => [Number(c.id), c.name])),
    acquiring: new Set((special.acquiring ?? SPECIAL.acquiring).map(Number)),
    refund: new Set((special.refund ?? SPECIAL.refund).map(Number)),
    advance: new Set((special.advance ?? SPECIAL.advance).map(Number)),
  }
}

export const itemKeyOf = (R, itemId) => R.itemById.get(itemId)?.key ?? null
const fundOf = (R, itemId) => R.itemById.get(itemId)?.fund_id ?? null

/** Куда ведёт правило: строка фонда или весь фонд (fund_id, без строки). */
export function targetOf(R, rule) {
  if (!rule) return { itemId: null, fundId: null }
  if (rule.item_id) return { itemId: rule.item_id, fundId: fundOf(R, rule.item_id) }
  return { itemId: null, fundId: rule.fund_id ?? null }
}

/** Значение списка «фонд → строка»: 'i:<id>' — строка, 'f:<id>' — весь фонд. */
export const targetValue = (rule) => (rule?.item_id ? `i:${rule.item_id}` : rule?.fund_id ? `f:${rule.fund_id}` : '')
export function parseTarget(v) {
  if (!v) return { item_id: null, fund_id: null }
  const [t, id] = String(v).split(':')
  return t === 'f' ? { item_id: null, fund_id: id } : { item_id: id ?? v, fund_id: null }
}

function findPerson(R, t) {
  const cat = Number(t.category_id)
  const hay = `${lc(t.description)} ${lc(t.contractor)}`
  return R.people.find((p) => (p.categories ?? []).map(Number).includes(cat) && (p.match ?? []).some((m) => m && hay.includes(lc(m))))
}

/**
 * @param t   строка adesk_transactions (+ project_type, project_name)
 * @param R   prepareRules(...)
 * @param ctx { okladUsed: Map, oklad?: (person) → ₸ } — сколько оклада уже выплачено человеку
 *            за месяц начисления и оклад из финмодели; операции подавать по порядку дат.
 */
export function classify(t, R, ctx = { okladUsed: new Map() }) {
  const amount = Number(t.amount_kzt)
  const priorMonth = !!t.related_date && month(t.related_date) < month(t.date)
  const out = (o) => ({ direction: null, money: null, itemId: null, fundId: null, priorMonth, amount, ...o })

  const pname = lc(t.project_name)
  if (pname && R.exclude.some((x) => pname.includes(x))) return out({ kind: 'excluded' })
  const desc0 = lc(t.description)
  if (desc0 && R.excludeText?.some((x) => desc0.includes(x))) return out({ kind: 'excluded' })
  if (t.is_transfer) return out({ kind: 'transfer' })
  const cat = t.category_id == null ? null : Number(t.category_id)
  if (cat != null && R.acquiring.has(cat)) return out({ kind: 'acquiring' })
  if (cat != null && R.advance.has(cat)) return out({ kind: 'advance' })
  if (cat != null && R.refund.has(cat)) return out({ kind: 'refund' })

  if (Number(t.type) === 1) {
    const direction = t.project_type === 'deal' ? 'orders' : t.project_type === 'product_deal' ? 'stock' : 'other'
    const kind = R.accountKind.get(Number(t.account_id))
    const money = kind === 'cash' ? 'cash' : kind === 'bank' ? 'bank' : 'other'
    return out({ kind: 'income', direction, money })
  }

  const person = cat != null ? findPerson(R, t) : null
  if (person) {
    const key = `${person.id}|${month(t.related_date || t.date)}`
    const used = ctx.okladUsed.get(key) ?? 0
    // Оклад месяца — из финмодели (ctx.oklad), иначе из карточки человека.
    const oklad = Number(ctx.oklad ? ctx.oklad(person, month(t.related_date || t.date)) ?? person.oklad : person.oklad) || 0
    const okladPart = person.overflow_item_id ? Math.min(Math.max(oklad - used, 0), amount) : amount
    ctx.okladUsed.set(key, used + okladPart)
    const split = []
    if (okladPart > 0) split.push({ itemId: person.item_id, fundId: fundOf(R, person.item_id), amount: okladPart })
    if (amount - okladPart > 0) split.push({ itemId: person.overflow_item_id, fundId: fundOf(R, person.overflow_item_id), amount: amount - okladPart })
    return out({ kind: 'expense', itemId: split[0].itemId, fundId: split[0].fundId, split, person: person.name })
  }

  if (cat == null) {
    const r = R.noCategory.find((x) => Number(x.account_id) === Number(t.account_id))
    if (r) return out({ kind: 'expense', ...targetOf(R, r) })
    return out({ kind: 'expense' })
  }
  const desc = lc(t.description)
  const byText = R.byText.find((x) => Number(x.category_id) === cat && x.text_match && desc.includes(lc(x.text_match)))
  if (byText) return out({ kind: 'expense', ...targetOf(R, byText) })
  return out({ kind: 'expense', ...targetOf(R, R.byCategory.get(cat)) })
}

/** Части расхода: выплата человеку может делиться на оклад и «сверх оклада». */
export const partsOf = (c) => (c.split?.length ? c.split : [{ itemId: c.itemId, fundId: c.fundId, amount: c.amount }])
