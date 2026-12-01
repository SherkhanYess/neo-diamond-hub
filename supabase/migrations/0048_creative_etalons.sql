-- 0048_creative_etalons.sql
-- Маркетинг → «Эталоны» (владелец 02.12.2026 через сессию «Маркетолог»): реестр эталонов креативов.
-- Связка = конвертер × задача клиента (для профиля задачи нет). Эталон — креатив (публикация Instagram)
-- с ценой заявки З и квала К; для профиля З — цена перехода в профиль. Смена эталона не удаляет
-- прежний: он помечается «заменён» с датой и ссылкой на новый. Правила — алгоритм теста креативов
-- (Claude Docs «Тест креативов Neo Diamond — алгоритм»).

create table creative_etalons (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands (id),
  converter_id uuid not null references converters (id),
  client_task_id uuid references client_tasks (id),     -- null — связка без задачи (профиль)
  permalink text,                                       -- публикация Instagram (ключ креатива)
  ad_external_ids text[] not null default '{}',         -- объявления креатива на момент внесения
  title text not null,
  cpl numeric,                                          -- З: цена заявки (профиль — цена перехода)
  cpl_kind text not null default 'lead' check (cpl_kind in ('lead', 'profile_visit')),
  cpq numeric,                                          -- К: цена квала
  period_from date,                                     -- за какие дни посчитаны З и К
  period_to date,
  stats jsonb not null default '{}',                    -- расход, заявки, квалы, встречи, продажи, выручка за период
  since date not null default current_date,             -- эталон с
  reason text not null default '',                      -- за какие заслуги
  status text not null default 'active' check (status in ('active', 'replaced')),
  replaced_at timestamptz,
  replaced_by uuid references creative_etalons (id),
  created_by uuid references profiles (id),
  created_at timestamptz not null default now()
);

-- Один действующий эталон на связку.
create unique index creative_etalons_active
  on creative_etalons (brand_id, converter_id, coalesce(client_task_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'active';

alter table creative_etalons enable row level security;

-- Видят и меняют все с отчётами (решение владельца 02.12.2026), история — в журнале изменений.
create policy creative_etalons_all on creative_etalons for all to authenticated
  using (has_cap('view_reports') or has_cap('settings'))
  with check (has_cap('view_reports') or has_cap('settings'));

-- Смена эталона одной транзакцией: прежний действующий → «заменён», новый → действующий.
create or replace function promote_etalon(p jsonb)
returns creative_etalons
language plpgsql
security invoker
as $$
declare
  new_row creative_etalons;
  task uuid := nullif(p->>'client_task_id', '')::uuid;
begin
  insert into creative_etalons (brand_id, converter_id, client_task_id, permalink, ad_external_ids, title, cpl, cpl_kind, cpq,
    period_from, period_to, stats, since, reason, status, created_by)
  values ((p->>'brand_id')::uuid, (p->>'converter_id')::uuid, task, p->>'permalink',
    coalesce(array(select jsonb_array_elements_text(p->'ad_external_ids')), '{}'), p->>'title',
    nullif(p->>'cpl', '')::numeric, coalesce(p->>'cpl_kind', 'lead'), nullif(p->>'cpq', '')::numeric,
    nullif(p->>'period_from', '')::date, nullif(p->>'period_to', '')::date, coalesce(p->'stats', '{}'),
    coalesce(nullif(p->>'since', '')::date, current_date), coalesce(p->>'reason', ''), 'replaced', auth.uid())
  returning * into new_row;
  update creative_etalons set status = 'replaced', replaced_at = now(), replaced_by = new_row.id
    where brand_id = new_row.brand_id and converter_id = new_row.converter_id
      and coalesce(client_task_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(task, '00000000-0000-0000-0000-000000000000'::uuid)
      and status = 'active' and id <> new_row.id;
  update creative_etalons set status = 'active' where id = new_row.id returning * into new_row;
  return new_row;
end;
$$;
