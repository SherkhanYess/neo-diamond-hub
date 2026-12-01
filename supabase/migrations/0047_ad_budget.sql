-- 0047_ad_budget.sql
-- Планирование, блок «Рекламный бюджет» (владелец 01.12.2026): направление × город на месяц —
-- бюджет, граница ROAS, условие по продажам, потолок, доли сегментов (задачи клиента) и правило.
-- Факт (расход, продажи, ROAS) хаб считает сам. Строки заводит и утверждает владелец — без сидов.

create table ad_budget_lines (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references brands (id),
  month date not null check (extract(day from month) = 1),
  converter_id uuid not null references converters (id),
  city_id uuid references cities (id),               -- null — все города
  budget numeric not null default 0 check (budget >= 0),
  roas_min numeric check (roas_min is null or roas_min >= 0),        -- граница ROAS, 2.2 = 220%
  sales_min numeric check (sales_min is null or sales_min >= 0),     -- продажи за месяц не меньше
  cap numeric check (cap is null or cap >= 0),                        -- выше этого бюджета не поднимаем
  segment_split jsonb not null default '{}',                         -- { client_task_id: доля 0..1 }
  note text not null default '',                                     -- правило: «+200 тыс при ROAS 400%+»
  sort int not null default 0,
  updated_by uuid references profiles (id),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create unique index ad_budget_lines_uniq
  on ad_budget_lines (brand_id, month, converter_id, coalesce(city_id, '00000000-0000-0000-0000-000000000000'::uuid));

alter table ad_budget_lines enable row level security;

create policy ad_budget_read on ad_budget_lines for select to authenticated
  using (has_cap('view_reports') or has_cap('edit_plan') or has_cap('approve_plan') or has_cap('settings'));
create policy ad_budget_write on ad_budget_lines for all to authenticated
  using (has_cap('edit_plan') or has_cap('approve_plan') or has_cap('settings'))
  with check (has_cap('edit_plan') or has_cap('approve_plan') or has_cap('settings'));
