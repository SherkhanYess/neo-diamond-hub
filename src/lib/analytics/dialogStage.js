// amoCRM: автоперенос сделки на этап «диалог состоялся» (владелец 03.12.2026).
// Правило диалога — то же, что в «Аналитике дохода»: 3+ ответа клиента (dialogOf, DIALOG_REPLIES).
// Сделка переносится только вперёд, с этапов rule.from («Новая заявка», «Ответственный назначен»), и
// только один раз в жизни (журнал crm_dialog_moves). Дальше по воронке её ведёт менеджер.
import { dialogOf, DIALOG_REPLIES } from './daily.js'

const CLOSED_LOST = 143
// История чата, залитая при переподключении WhatsApp (0042), — не ответы клиента.
const RELOAD_MS = 15 * 60000

/**
 * Переносить ли сделку сейчас.
 * @param deal { crm_status_id, created_at, is_reload }
 * @param messages [{ at, dir }] — переписка сделки и её двойника Wazzup
 * @param moves [{ at, status_id, prev_id }] — смены этапа сделки
 * @param rule { to, from: [status_id] } — этап и этапы до него в этой воронке
 * @param since ISO — клиент написал не раньше этого времени (старые сделки сами не переносятся)
 * @returns { move: true, dialog_at, replies } | { move: false, why }
 */
export function dialogMove({ deal, messages, moves, rule, since }) {
  if (!rule?.to || !rule.from?.includes(Number(deal.crm_status_id))) return { move: false, why: 'stage' }
  const ms = deal.is_reload
    ? messages.filter((m) => Date.parse(m.at) > Date.parse(deal.created_at) + RELOAD_MS)
    : messages
  const d = dialogOf(ms)
  if (d.replies < DIALOG_REPLIES) return { move: false, why: 'replies' }
  if (!ms.some((m) => m.dir === 'in' && Date.parse(m.at) >= Date.parse(since))) return { move: false, why: 'old' }
  // После диалога сделку уже вели руками (была дальше или закрыта и её вернули) — решение менеджера.
  const early = (s) => s == null || rule.from.includes(Number(s))
  const manual = moves.some((e) => Date.parse(e.at) >= Date.parse(d.dialog_at) && !(early(e.status_id) && early(e.prev_id)))
  if (manual) return { move: false, why: 'manual' }
  return { move: true, dialog_at: d.dialog_at, replies: d.replies }
}

/** Свежая сделка из amoCRM перед самой записью: этап всё ещё ранний, воронка та же. */
export const stillEarly = (lead, pipelineId, rule) =>
  !!lead && !lead.is_deleted && Number(lead.pipeline_id) === Number(pipelineId) &&
  Number(lead.status_id) !== CLOSED_LOST && rule.from.includes(Number(lead.status_id))
