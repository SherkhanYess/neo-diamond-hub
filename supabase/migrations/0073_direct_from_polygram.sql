-- Директ из Polygram (владелец 22.12.2026): обращение Instagram — строка 'pg:<диалог>', как WhatsApp.
-- Сделка Директа, которую создаёт интеграция amo, для того же первого сообщения больше не считается.
create table if not exists deal_superseded (
  crm_id    text primary key,          -- сделка amo, которую заменила строка Polygram
  by_crm_id text not null,
  at        timestamptz not null default now()
);
alter table deal_superseded enable row level security;

-- amocrm-sync каждый раз пишет is_ignored заново — держим его.
create or replace function deals_superseded() returns trigger language plpgsql set search_path = public as $$
begin
  if exists (select 1 from deal_superseded where crm_id = new.crm_id) then new.is_ignored := true; end if;
  return new;
end $$;
drop trigger if exists deals_superseded on deals;
create trigger deals_superseded before insert or update on deals for each row execute function deals_superseded();

-- Отметки этапов, привязанные к заменённой сделке, — на строку Polygram.
create or replace function relink_superseded_marks() returns integer language sql security definer set search_path = public as $$
  with u as (
    update pg_stage_marks m set lead_id = null, pg_crm_id = s.by_crm_id, applied_at = null
      from deal_superseded s
     where m.lead_id::text = s.crm_id
    returning 1)
  select count(*)::int from u
$$;
revoke all on function relink_superseded_marks() from public, anon, authenticated;
grant execute on function relink_superseded_marks() to service_role;

update integrations set config = jsonb_set(config, '{inquiries,direct_since}', '"2026-12-13T19:00:00Z"', true) where key = 'polygram';

-- История, накопленная в сделке amo до замены (этапы, продажа с суммой), переходит на строку Polygram.
create or replace function carry_superseded() returns integer language plpgsql security definer set search_path = public as $$
declare n int := 0; k int;
begin
  insert into deal_stage_events (deal_id, stage_id, entered_at)
  select p.id, e.stage_id, e.entered_at
    from deal_superseded s join deals a on a.crm_id = s.crm_id join deals p on p.crm_id = s.by_crm_id
    join deal_stage_events e on e.deal_id = a.id
  on conflict (deal_id, stage_id) do update set entered_at = least(deal_stage_events.entered_at, excluded.entered_at)
   where excluded.entered_at < deal_stage_events.entered_at;
  get diagnostics k = row_count; n := n + k;
  update deals p set sale_at = least(coalesce(p.sale_at, a.sale_at), a.sale_at), revenue = coalesce(nullif(p.revenue, 0), a.revenue), prepay = coalesce(p.prepay, a.prepay)
    from deal_superseded s join deals a on a.crm_id = s.crm_id
   where p.crm_id = s.by_crm_id and a.sale_at is not null
     and (p.sale_at is distinct from least(coalesce(p.sale_at, a.sale_at), a.sale_at) or coalesce(p.revenue, 0) = 0 or (p.prepay is null and a.prepay is not null));
  get diagnostics k = row_count; n := n + k;
  return n;
end $$;
revoke all on function carry_superseded() from public, anon, authenticated;
grant execute on function carry_superseded() to service_role;
