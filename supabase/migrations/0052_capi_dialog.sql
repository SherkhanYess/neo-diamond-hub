-- 0052: событие Meta CAPI «Диалог 3+» → LeadSubmitted (владелец 07.12.2026).
-- Сделки с ctwa_clid, где клиент писал после p_since и всего 3+ входящих (своя переписка и двойника
-- Wazzup: тот же контакт, ±60 с, не считаемая). Точное правило и время — metaCapi.js dialogStageRow.
create or replace function capi_dialog_candidates(p_since timestamptz)
returns table (crm_id text, ctwa_clid text, wa_phone text, created_at timestamptz, is_reload boolean, chat_ids bigint[])
language sql stable security definer set search_path = public as $$
  select d.crm_id, d.ctwa_clid, d.wa_phone, d.created_at, d.is_reload, c.ids
  from deals d
  cross join lateral (
    select array_agg(t.crm_id::bigint) ids from deals t
    where t.id = d.id
       or (t.contact_id = d.contact_id and t.is_ignored and abs(extract(epoch from t.created_at - d.created_at)) <= 60)
  ) c
  cross join lateral (
    select count(*) n, max(e.at) last_in from crm_chat_events e where e.lead_id = any (c.ids) and e.dir = 'in'
  ) m
  where d.ctwa_clid is not null and not coalesce(d.is_ignored, false) and d.crm_id ~ '^\d+$'
    and m.n >= 3 and m.last_in >= p_since
    and not exists (select 1 from meta_capi_events x where x.crm_id = d.crm_id and x.stage = 'Диалог 3+' and (x.sent_at is not null or x.attempts >= 5))
  order by m.last_in desc
  limit 300
$$;
revoke all on function capi_dialog_candidates(timestamptz) from public, anon, authenticated;
grant execute on function capi_dialog_candidates(timestamptz) to service_role;

-- Ответ клиента и диалог 3+ по каждой сделке (владелец 07.12: игнорщики по объявлениям в Performance).
-- reply_at — первый ответ клиента после нашего сообщения; dialog_at — третий ответ (правило dialogOf:
-- подряд идущие сообщения клиента = 1 ответ, его самое первое сообщение не считается). Переписка двойника
-- Wazzup (тот же контакт, ±60 с, не считаемая) — к считаемой. Пересчитывает amocrm-sync каждую минуту
-- для сделок, где были сообщения после p_since.
alter table deals add column if not exists reply_at timestamptz;
alter table deals add column if not exists dialog_at timestamptz;

create or replace function refresh_deal_dialogs(p_since timestamptz)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with touched as (
    select distinct lead_id from crm_chat_events where at >= p_since
  ), tdeals as (
    select d.id, d.contact_id, d.is_ignored from deals d
    where d.crm_id ~ '^\d+$' and d.crm_id::bigint in (select lead_id from touched)
  ), cand as (
    select d.id, d.contact_id, d.created_at, d.crm_id::bigint lead_id from deals d
    where not coalesce(d.is_ignored, false) and d.crm_id ~ '^\d+$'
      and (d.id in (select id from tdeals)
           or d.contact_id in (select contact_id from tdeals where is_ignored and contact_id is not null))
  ), chats as (
    select c.id deal_id, c.lead_id from cand c
    union all
    select c.id, t.crm_id::bigint from cand c join deals t
      on t.contact_id = c.contact_id and t.is_ignored and t.id <> c.id and t.crm_id ~ '^\d+$'
     and abs(extract(epoch from t.created_at - c.created_at)) <= 60
  ), m as (
    select ch.deal_id, e.at, e.dir, lag(e.dir) over (partition by ch.deal_id order by e.at, e.id) prev,
      min(e.at) filter (where e.dir = 'out') over (partition by ch.deal_id) first_out
    from chats ch join crm_chat_events e on e.lead_id = ch.lead_id
  ), r as (
    select deal_id, at, row_number() over (partition by deal_id order by at) rn from m where dir = 'in' and prev = 'out'
  ), rep as (
    -- ответил = входящее строго позже нашего первого сообщения (как any_reply в dialogOf)
    select deal_id, min(at) filter (where dir = 'in' and at > first_out) reply_at from m group by deal_id
  ), dlg as (
    select deal_id, min(at) filter (where rn = 3) dialog_at from r group by deal_id
  ), agg as (
    select c.id, rep.reply_at, dlg.dialog_at
    from cand c left join rep on rep.deal_id = c.id left join dlg on dlg.deal_id = c.id
  )
  update deals d set reply_at = agg.reply_at, dialog_at = agg.dialog_at
  from agg where d.id = agg.id and (d.reply_at is distinct from agg.reply_at or d.dialog_at is distinct from agg.dialog_at);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function refresh_deal_dialogs(timestamptz) from public, anon, authenticated;
grant execute on function refresh_deal_dialogs(timestamptz) to service_role;
