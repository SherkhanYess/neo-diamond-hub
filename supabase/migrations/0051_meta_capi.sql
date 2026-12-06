-- 0051: события этапов хаба → Meta Conversions API for Business Messaging (CTWA, владелец 07.12.2026).
-- ctwa_clid пишет Kelesu в поле amoCRM «CTWA» (422091); номер WhatsApp — по тегу Kelesu («+77766708505»).
-- Одна строка на сделку × событие: что ушло, ответ Meta, ошибка. Правило — src/lib/analytics/metaCapi.js,
-- настройки (выключатель, номера → WABA/датасет, этапы → события) — integrations.config.capi (key = 'amocrm').
alter table deals add column if not exists ctwa_clid text;
alter table deals add column if not exists wa_phone text;

create table if not exists meta_capi_events (
  crm_id text not null,
  event_name text not null,
  stage text not null,
  event_time timestamptz not null,
  value numeric,
  wa_phone text,
  dataset_id text not null,
  claimed_at timestamptz not null default now(),
  attempts int not null default 1,
  sent_at timestamptz,                -- null — Meta не приняла, см. error (повтор до 5 раз)
  response jsonb,
  error text,
  primary key (crm_id, event_name)
);
alter table meta_capi_events enable row level security;
drop policy if exists meta_capi_events_read on meta_capi_events;
create policy meta_capi_events_read on meta_capi_events for select to authenticated using (has_cap('view_reports'));
comment on table meta_capi_events is 'Журнал отправки событий в Meta CAPI (business_messaging): одна строка на сделку × событие';

-- Первые входы в этапы за последние дни у сделок с ctwa_clid, ещё не отправленные.
create or replace function capi_candidates(p_since timestamptz, p_stages text[])
returns table (crm_id text, ctwa_clid text, wa_phone text, revenue numeric, stage text, entered_at timestamptz)
language sql stable security definer set search_path = public as $$
  select d.crm_id, d.ctwa_clid, d.wa_phone, d.revenue, s.name, e.entered_at
  from deals d
  join deal_stage_events e on e.deal_id = d.id
  join funnel_stages s on s.id = e.stage_id
  where d.ctwa_clid is not null and not coalesce(d.is_ignored, false)
    and s.name = any (p_stages) and e.entered_at >= p_since
    and not exists (select 1 from meta_capi_events x where x.crm_id = d.crm_id and x.stage = s.name and (x.sent_at is not null or x.attempts >= 5))
  order by e.entered_at
  limit 2000
$$;
revoke all on function capi_candidates(timestamptz, text[]) from public, anon, authenticated;
grant execute on function capi_candidates(timestamptz, text[]) to service_role;

-- Занять событие перед отправкой: два запуска синхронизации не отправят его дважды.
create or replace function claim_capi_event(p_crm text, p_event text, p_stage text, p_time timestamptz, p_value numeric, p_phone text, p_dataset text)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into meta_capi_events as m (crm_id, event_name, stage, event_time, value, wa_phone, dataset_id)
  values (p_crm, p_event, p_stage, p_time, p_value, p_phone, p_dataset)
  on conflict (crm_id, event_name) do update set attempts = m.attempts + 1, claimed_at = now()
    where m.sent_at is null and m.attempts < 5 and m.claimed_at < now() - interval '5 minutes';
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function claim_capi_event(text, text, text, timestamptz, numeric, text, text) from public, anon, authenticated;
grant execute on function claim_capi_event(text, text, text, timestamptz, numeric, text, text) to service_role;
