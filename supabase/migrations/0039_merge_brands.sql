-- 0039: слияние брендов taena → Neo Diamond (владелец 23.11.2026: «объединяем оба бренда, дальше
-- отрабатываем по клиентским задачам; без потери данных»).
-- • Справочники taena склеиваются с двойниками Neo Diamond по названию (источники, конвертеры), задача
--   «Сделать предложение» → «Сделать предложение руки и сердца»; «Обручальные кольца к свадьбе» —
--   переносится в Neo Diamond как есть. Строки taena не удаляются — архивируются.
-- • Сделки, реклама, статистика Instagram, планы и UTM-правила переводятся на Neo Diamond.
-- • Прежние значения — в brand_merge_backup (откат: supabase/scripts/brand_merge_rollback.sql, не применять без нужды).
-- • Дальше: бренд taena остаётся строкой с merged_into = Neo Diamond, триггеры переводят всё, что
--   интеграции (amoCRM, Meta, сайт) ещё пришлют с брендом taena, в Neo Diamond.
begin;

alter table brands add column if not exists merged_into uuid references brands (id);

create table if not exists brand_merge_map (
  kind text not null check (kind in ('task', 'source', 'converter')),
  from_id uuid not null,
  to_id uuid not null,
  primary key (kind, from_id)
);
alter table brand_merge_map enable row level security;

-- Резервная копия: таблица, id строки, прежние значения изменённых полей.
create table if not exists brand_merge_backup (
  tbl text not null,
  row_id text not null,
  old jsonb not null,
  saved_at timestamptz not null default now(),
  primary key (tbl, row_id)
);
alter table brand_merge_backup enable row level security;

do $$
declare
  nd uuid := '20000000-0000-0000-0000-000000000001';
  ta uuid := '20000000-0000-0000-0000-000000000002';
begin
  -- 1) Карта склейки
  insert into brand_merge_map (kind, from_id, to_id)
  select 'source', t.id, n.id
  from demand_sources t join demand_sources n on n.brand_id = nd and n.name = t.name
  where t.brand_id = ta
  on conflict do nothing;

  insert into brand_merge_map (kind, from_id, to_id)
  select 'converter', tc.id, nc.id
  from converters tc
  join demand_sources ts on ts.id = tc.demand_source_id
  join demand_sources ns on ns.brand_id = nd and ns.name = ts.name
  join converters nc on nc.brand_id = nd and nc.demand_source_id = ns.id and nc.name = tc.name
  where tc.brand_id = ta
  on conflict do nothing;

  insert into brand_merge_map (kind, from_id, to_id)
  select 'task', t.id, n.id
  from client_tasks t, client_tasks n
  where t.brand_id = ta and t.name = 'Сделать предложение'
    and n.brand_id = nd and n.name = 'Сделать предложение руки и сердца'
  on conflict do nothing;

  -- 2) Резервная копия всего, что меняется
  insert into brand_merge_backup (tbl, row_id, old)
  select 'deals', id::text, jsonb_build_object('brand_id', brand_id, 'client_task_id', client_task_id, 'demand_source_id', demand_source_id, 'converter_id', converter_id)
  from deals where brand_id = ta
     or client_task_id in (select from_id from brand_merge_map)
     or demand_source_id in (select from_id from brand_merge_map)
     or converter_id in (select from_id from brand_merge_map)
  on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'ad_entities', id::text, jsonb_build_object('brand_id', brand_id, 'demand_source_id', demand_source_id, 'converter_id', converter_id)
  from ad_entities where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'ig_daily_stats', ig_user_id || '|' || day, jsonb_build_object('brand_id', brand_id)
  from ig_daily_stats where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'spend_entries', id::text, jsonb_build_object('brand_id', brand_id, 'demand_source_id', demand_source_id, 'converter_id', converter_id)
  from spend_entries where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'plans', id::text, jsonb_build_object('brand_id', brand_id) from plans where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'plan_task_lines', id::text, to_jsonb(l) from plan_task_lines l where client_task_id in (select from_id from brand_merge_map where kind = 'task') on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'plan_source_lines', id::text, to_jsonb(l) from plan_source_lines l
  where client_task_id in (select from_id from brand_merge_map where kind = 'task') or demand_source_id in (select from_id from brand_merge_map where kind = 'source') on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'plan_converter_lines', id::text, to_jsonb(l) from plan_converter_lines l where converter_id in (select from_id from brand_merge_map where kind = 'converter') on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'utm_rules', id::text, jsonb_build_object('brand_id', brand_id, 'converter_id', converter_id, 'is_archived', is_archived) from utm_rules where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'client_tasks', id::text, jsonb_build_object('brand_id', brand_id, 'is_archived', is_archived) from client_tasks where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'demand_sources', id::text, jsonb_build_object('is_archived', is_archived) from demand_sources where brand_id = ta on conflict do nothing;
  insert into brand_merge_backup (tbl, row_id, old)
  select 'converters', id::text, jsonb_build_object('is_archived', is_archived) from converters where brand_id = ta on conflict do nothing;

  -- 3) Перевод данных
  update deals d set
    brand_id = nd,
    client_task_id = coalesce((select to_id from brand_merge_map where kind = 'task' and from_id = d.client_task_id), d.client_task_id),
    demand_source_id = coalesce((select to_id from brand_merge_map where kind = 'source' and from_id = d.demand_source_id), d.demand_source_id),
    converter_id = coalesce((select to_id from brand_merge_map where kind = 'converter' and from_id = d.converter_id), d.converter_id)
  where d.brand_id = ta
     or d.client_task_id in (select from_id from brand_merge_map)
     or d.demand_source_id in (select from_id from brand_merge_map)
     or d.converter_id in (select from_id from brand_merge_map);

  update ad_entities a set
    brand_id = nd,
    demand_source_id = coalesce((select to_id from brand_merge_map where kind = 'source' and from_id = a.demand_source_id), a.demand_source_id),
    converter_id = coalesce((select to_id from brand_merge_map where kind = 'converter' and from_id = a.converter_id), a.converter_id)
  where a.brand_id = ta;

  update ig_daily_stats set brand_id = nd where brand_id = ta;

  update spend_entries s set
    brand_id = nd,
    demand_source_id = coalesce((select to_id from brand_merge_map where kind = 'source' and from_id = s.demand_source_id), s.demand_source_id),
    converter_id = coalesce((select to_id from brand_merge_map where kind = 'converter' and from_id = s.converter_id), s.converter_id)
  where s.brand_id = ta;

  update plans set brand_id = nd where brand_id = ta;
  update plan_task_lines l set client_task_id = m.to_id from brand_merge_map m where m.kind = 'task' and m.from_id = l.client_task_id;
  update plan_source_lines l set client_task_id = m.to_id from brand_merge_map m where m.kind = 'task' and m.from_id = l.client_task_id;
  update plan_source_lines l set demand_source_id = m.to_id from brand_merge_map m where m.kind = 'source' and m.from_id = l.demand_source_id;
  update plan_converter_lines l set converter_id = m.to_id from brand_merge_map m where m.kind = 'converter' and m.from_id = l.converter_id;

  -- UTM-правила taena — точные копии правил Neo Diamond: переводятся и архивируются.
  update utm_rules u set
    converter_id = coalesce((select to_id from brand_merge_map where kind = 'converter' and from_id = u.converter_id), u.converter_id),
    brand_id = nd,
    is_archived = true
  where u.brand_id = ta;

  -- Справочники: склеенные — в архив (остаются у taena), задача без пары — переезжает в Neo Diamond.
  update client_tasks set is_archived = true where id in (select from_id from brand_merge_map where kind = 'task');
  update client_tasks set brand_id = nd,
    sort_order = (select coalesce(max(sort_order), 0) + 1 from client_tasks where brand_id = nd)
  where brand_id = ta and id not in (select from_id from brand_merge_map where kind = 'task');
  update demand_sources set is_archived = true where brand_id = ta;
  update converters set is_archived = true where brand_id = ta;

  update brands set merged_into = nd, is_archived = true where id = ta;
end $$;

-- 4) Всё, что придёт с брендом taena (amoCRM, Meta, сайт), — сразу в Neo Diamond.
create or replace function brand_merge_remap() returns trigger
language plpgsql as $$
declare
  tgt uuid;
begin
  select merged_into into tgt from brands where id = new.brand_id;
  if tgt is null then
    return new;
  end if;
  new.brand_id := tgt;
  if tg_table_name in ('deals') then
    new.client_task_id := coalesce((select to_id from brand_merge_map where kind = 'task' and from_id = new.client_task_id), new.client_task_id);
  end if;
  if tg_table_name in ('deals', 'ad_entities', 'spend_entries') then
    new.demand_source_id := coalesce((select to_id from brand_merge_map where kind = 'source' and from_id = new.demand_source_id), new.demand_source_id);
    new.converter_id := coalesce((select to_id from brand_merge_map where kind = 'converter' and from_id = new.converter_id), new.converter_id);
  end if;
  return new;
end $$;

-- «aa_» — раньше deals_resolve_attribution (триггеры одного момента идут по алфавиту).
drop trigger if exists aa_brand_merge on deals;
create trigger aa_brand_merge before insert or update on deals for each row execute function brand_merge_remap();
drop trigger if exists aa_brand_merge on ad_entities;
create trigger aa_brand_merge before insert or update on ad_entities for each row execute function brand_merge_remap();
drop trigger if exists aa_brand_merge on spend_entries;
create trigger aa_brand_merge before insert or update on spend_entries for each row execute function brand_merge_remap();
drop trigger if exists aa_brand_merge on ig_daily_stats;
create trigger aa_brand_merge before insert or update on ig_daily_stats for each row execute function brand_merge_remap();

comment on column brands.merged_into is 'Бренд влит в другой (0039): триггеры aa_brand_merge переводят его данные в целевой';
comment on table brand_merge_backup is 'Прежние значения строк до слияния брендов taena → Neo Diamond (0039), для отката';

commit;
