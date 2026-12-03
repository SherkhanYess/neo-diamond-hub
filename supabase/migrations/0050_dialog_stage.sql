-- 0050: автоперенос сделок amoCRM на этап «диалог состоялся» (владелец 03.12.2026).
-- Клиент ответил 3+ раза (правило «Аналитики дохода») → amocrm-sync переносит сделку с «Новой заявки» /
-- «Ответственный назначен». Один раз на сделку: строка здесь = скрипт её больше не трогает.
-- Выключатель, дата старта и этапы — integrations.config.dialog_stage (key = 'amocrm').
create table if not exists crm_dialog_moves (
  lead_id bigint primary key,
  pipeline_id bigint not null,
  from_status bigint not null,
  to_status bigint not null,
  replies int not null,
  dialog_at timestamptz not null,
  claimed_at timestamptz not null default now(),
  attempts int not null default 1,
  moved_at timestamptz,               -- null — amoCRM не приняла, см. error (повтор до 5 раз)
  error text
);
alter table crm_dialog_moves enable row level security;
drop policy if exists crm_dialog_moves_read on crm_dialog_moves;
create policy crm_dialog_moves_read on crm_dialog_moves for select to authenticated using (has_cap('view_reports'));
comment on table crm_dialog_moves is 'Журнал автопереноса на «диалог состоялся» в amoCRM: одна строка на сделку';

-- Сделки на ранних этапах, где клиент писал после since и всего 3+ сообщений (своя переписка и
-- двойника Wazzup: тот же контакт, ±60 с, не считаемая). Точное правило — src/lib/analytics/dialogStage.js.
create or replace function dialog_stage_candidates(p_since timestamptz, p_statuses bigint[])
returns table (crm_id bigint, crm_pipeline_id bigint, crm_status_id bigint, created_at timestamptz, is_reload boolean, chat_ids bigint[])
language sql stable security definer set search_path = public as $$
  select d.crm_id::bigint, d.crm_pipeline_id, d.crm_status_id, d.created_at, d.is_reload, c.ids
  from deals d
  cross join lateral (
    select array_agg(t.crm_id::bigint) ids from deals t
    where t.id = d.id
       or (t.contact_id = d.contact_id and t.is_ignored and abs(extract(epoch from t.created_at - d.created_at)) <= 60)
  ) c
  cross join lateral (
    select count(*) n, max(e.at) last_in from crm_chat_events e where e.lead_id = any (c.ids) and e.dir = 'in'
  ) m
  where d.crm_status_id = any (p_statuses) and not coalesce(d.is_ignored, false) and d.crm_id ~ '^\d+$'
    and m.n >= 3 and m.last_in >= p_since
    and not exists (select 1 from crm_dialog_moves x where x.lead_id = d.crm_id::bigint and (x.moved_at is not null or x.attempts >= 5))
  order by m.last_in desc
  limit 100
$$;
revoke all on function dialog_stage_candidates(timestamptz, bigint[]) from public, anon, authenticated;
grant execute on function dialog_stage_candidates(timestamptz, bigint[]) to service_role;

-- Занять сделку перед записью: два запуска синхронизации не перенесут её дважды.
create or replace function claim_dialog_move(p_lead bigint, p_pipeline bigint, p_from bigint, p_to bigint, p_replies int, p_dialog_at timestamptz)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into crm_dialog_moves as m (lead_id, pipeline_id, from_status, to_status, replies, dialog_at)
  values (p_lead, p_pipeline, p_from, p_to, p_replies, p_dialog_at)
  on conflict (lead_id) do update set attempts = m.attempts + 1, claimed_at = now(), from_status = excluded.from_status, replies = excluded.replies
    where m.moved_at is null and m.attempts < 5 and m.claimed_at < now() - interval '3 minutes';
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function claim_dialog_move(bigint, bigint, bigint, bigint, int, timestamptz) from public, anon, authenticated;
grant execute on function claim_dialog_move(bigint, bigint, bigint, bigint, int, timestamptz) to service_role;
