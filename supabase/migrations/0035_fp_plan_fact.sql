-- 0035: блок «ФП план/факт» (ТЗ владельца 20.11.2026, методика «ФП план/факт»).
--
-- 1. Слой данных Adesk: плановые операции (в факт идут, только если начисление подтверждено —
--    так считает ОПиУ Adesk) и части разбитых операций (у частей свои статьи и даты начисления).
--    ДДС плановые операции не видит: денег по ним ещё не было.
-- 2. Фонды по ТЗ: «Комиссия Kaspi Pay» — отдельной строкой прямых переменных (в ДДС больше не
--    вычитается из поступлений), «Фонд благотворительности» — отдельно от дивидендов, «Фонд оплаты
--    долгов». Фонды владельца (дивиденды, благотворительность, развитие, резерв) помечены.
--    Источник факта у фонда/строки: дата оплаты (ДДС) или дата начисления.
-- 3. Уровень необходимости — версиями, а не по месяцам (fin_levels). Старые fin_models остаются
--    в базе для истории, экран их больше не показывает.
-- 4. Настройки ФП (fin_settings): статьи выручки, пороги подсказок, старт остатков фондов владельца.
-- 5. Право «Фонды владельца» (finance_owner) — у владельца по умолчанию.

-- ------------------------------------------------------------------ 1. Слой данных
alter table adesk_transactions add column if not exists is_planned boolean not null default false;
alter table adesk_transactions add column if not exists confirm_accrual boolean not null default false;
alter table adesk_transactions add column if not exists parts jsonb;
comment on column adesk_transactions.parts is 'Части разбитой операции: [{amount, category_id, related_date, confirm_accrual}] в валюте счёта';

update adesk_transactions
set confirm_accrual = coalesce((raw ->> 'confirmAccrual')::boolean, false),
    is_planned = coalesce((raw ->> 'isPlanned')::boolean, false),
    parts = case
      when coalesce((raw ->> 'isSplitted')::boolean, false) and jsonb_typeof(raw -> 'parts') = 'array' then (
        select jsonb_agg(jsonb_build_object(
          'amount', (p ->> 'amount')::numeric,
          'category_id', (p -> 'category' ->> 'id')::bigint,
          'related_date', p ->> 'relatedDateIso',
          'confirm_accrual', coalesce((p ->> 'confirmAccrual')::boolean, false)
        ) order by ord)
        from jsonb_array_elements(raw -> 'parts') with ordinality as x (p, ord)
      )
    end
where raw is not null;

-- Остаток ДДС двигают только проведённые операции.
create or replace function fin_flow(p_from date, p_to date)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(case when type = 1 then amount_kzt else -amount_kzt end), 0)
  from adesk_transactions
  where date >= p_from and date < p_to and not is_planned
$$;

-- ------------------------------------------------------------------ 2. Фонды
alter table fin_funds add column if not exists owner_fund boolean not null default false;
alter table fin_funds add column if not exists fact_source text not null default 'date';
alter table fin_funds drop constraint if exists fin_funds_fact_source_check;
alter table fin_funds add constraint fin_funds_fact_source_check check (fact_source in ('date', 'accrual'));
alter table fin_items add column if not exists fact_source text;
alter table fin_items drop constraint if exists fin_items_fact_source_check;
alter table fin_items add constraint fin_items_fact_source_check check (fact_source is null or fact_source in ('date', 'accrual'));
comment on column fin_funds.fact_source is 'Откуда факт в ФП: date — по дате оплаты (ДДС), accrual — по дате начисления';
comment on column fin_items.fact_source is 'Своё правило строки (null — как у фонда)';

insert into fin_funds (key, name, block, calc, per_sale, sort) values
  ('kaspi',   'Комиссия Kaspi Pay (эквайринг)', 'variable',   'pct_revenue', false, 55),
  ('charity', 'Фонд благотворительности',        'management', 'pct_margin',  false, 65),
  ('debts',   'Фонд оплаты долгов',              'management', 'fixed_month', false, 95)
on conflict (key) do nothing;

update fin_funds set name = 'Фонд дивидендов' where key = 'dividends';
update fin_funds set name = 'Фонд содержания офиса' where key = 'utilities';
update fin_funds set owner_fund = key in ('dividends', 'charity', 'development', 'reserve');
update fin_funds set fact_source = 'accrual' where key in ('taxes', 'pct_sales', 'piece', 'rent', 'salaries');
update fin_items set fact_source = 'accrual'
where key in ('other.internet', 'other.amocrm', 'other.adesk', 'other.kelesu', 'other.bitrix', 'other.meta', 'other.claude', 'other.wazzup', 'other.trustme');

insert into fin_items (fund_id, key, name, sort)
select f.id, v.key, v.name, v.sort
from (values ('kaspi', 'kaspi.pay', 'Комиссия за Pay', 1), ('debts', 'debts.loans', 'Кредиты и займы', 1)) v (fund, key, name, sort)
join fin_funds f on f.key = v.fund
on conflict (key) do nothing;

-- Благотворительность — свой фонд; доли (Наргиза, Акмарал) — в сдельную ЗП (ТЗ).
update fin_items set fund_id = (select id from fin_funds where key = 'charity') where key = 'dividends.charity';
update fin_items set fund_id = (select id from fin_funds where key = 'piece'), sort = 10 where key = 'pct_sales.share';

-- ------------------------------------------------------------------ Правила
alter table fin_rules drop constraint if exists fin_rules_kind_check;
alter table fin_rules add constraint fin_rules_kind_check
  check (kind in ('exclude_project', 'exclude_text', 'account_no_category', 'category_description', 'category'));
comment on column fin_rules.text_match is 'exclude_project — часть названия проекта; exclude_text — часть описания операции; category_description — часть описания';

-- «Комиссия за Pay» — строка фонда Kaspi Pay; кредиты — фонд долгов.
delete from fin_rules where kind = 'category' and category_id in (583226, 576826, 576825, 1469497);
insert into fin_rules (kind, priority, category_id, item_id, note)
select 'category', 50, c.cat, i.id, c.note
from (values (583226::bigint, 'kaspi.pay', 'эквайринг — строка прямых переменных (ТЗ 20.11)'),
             (576826, 'debts.loans', null), (576825, 'debts.loans', null), (1469497, 'debts.loans', null)) c (cat, item, note)
join fin_items i on i.key = c.item;

-- Закупка под статуэтку без проекта (2 929 667, 25.09.2026) — исключить, как и сам проект.
insert into fin_rules (kind, priority, text_match, note)
select 'exclude_text', 1, 'статуэтк', 'статуэтка — разовая сделка, не считается (ТЗ)'
where not exists (select 1 from fin_rules where kind = 'exclude_text' and text_match = 'статуэтк');

-- Эквайринг больше не особая статья; аванс в счёт будущих выплат — не расход (не в фондах).
update integrations
set config = jsonb_set(config #- '{special,acquiring}', '{special,advance}', '[2073256]'::jsonb)
where key = 'adesk';

-- ------------------------------------------------------------------ 3. Версии Уровня необходимости
create table if not exists fin_levels (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid references profiles (id) on delete set null,
  reason text,
  period_from date not null,              -- средние доходов и прямых затрат — за этот период
  period_to date not null,
  valid_from date not null,               -- с какого месяца действует (ФП прошлых периодов — по своей версии)
  status text not null default 'draft' check (status in ('draft', 'approved')),
  approved_at timestamptz,
  approved_by uuid references profiles (id) on delete set null,
  inputs jsonb not null default '{}'::jsonb,   -- ручные вводы: суммы, %, оклады, строки
  averages jsonb,                               -- снимок средних Adesk на момент утверждения
  updated_at timestamptz not null default now()
);
comment on table fin_levels is 'Уровень необходимости: версии эталона распределения дохода по фондам';

-- ------------------------------------------------------------------ 4. Настройки ФП
create table if not exists fin_settings (
  id int primary key default 1 check (id = 1),
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into fin_settings (id, config) values (1, '{
  "revenue_categories": [1469454, 1469455],
  "strong_growth_pct": 20,
  "flat_pct": 5,
  "norm_profitability_pct": null,
  "recalc_pct": 15,
  "owner_start": "2026-11",
  "owner_opening": {"development": 0, "reserve": 0, "charity": 0}
}'::jsonb) on conflict (id) do nothing;

do $$
declare t text;
begin
  foreach t in array array['fin_levels', 'fin_settings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_finance on %I', t, t);
    execute format('create policy %I_finance on %I for all to authenticated using (has_cap(''finance'')) with check (has_cap(''finance''))', t, t);
  end loop;
end $$;

-- Первая версия — эталон август–октябрь 2026 (посчитан владельцем вручную). Черновик: утверждает владелец.
insert into fin_levels (reason, period_from, period_to, valid_from, status, inputs)
select 'Первая версия: эталон август–октябрь 2026', '2026-08-01', '2026-10-31', '2026-08-01', 'draft', jsonb_build_object(
  'charity_pct', 2.5,
  'funds', jsonb_build_object(
    'ads', jsonb_build_object('mode', 'amount', 'value', 4979806),
    'debts', jsonb_build_object('mode', 'amount', 'value', 0),
    'development', jsonb_build_object('mode', 'pct', 'value', 9.45),
    'reserve', jsonb_build_object('mode', 'pct', 'value', 2),
    'utilities', jsonb_build_object('mode', 'amount', 'value', 116292),
    'other', jsonb_build_object('mode', 'amount', 'value', 388680)
  ),
  'items', coalesce((
    select jsonb_object_agg(e.key, e.value)
    from fin_models m, jsonb_each(m.items) e
    where m.month = (select max(month) from fin_models) and (e.key like 'rent.%' or e.key like 'salaries.%')
  ), '{}'::jsonb)
)
where not exists (select 1 from fin_levels);

-- ------------------------------------------------------------------ 5. Право
update roles set caps = array_append(caps, 'finance_owner') where is_system and not ('finance_owner' = any (caps));
