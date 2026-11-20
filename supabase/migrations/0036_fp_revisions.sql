-- 0036: правки ТЗ «ФП план/факт» (владелец, 20.11.2026, вечер).
--
-- 1. Эквайринг (комиссия Kaspi Pay) снова вычитается из выручки, отдельной строки в фондах нет
--    (Махач: выручка — деньги, реально пришедшие на счёт, за вычетом комиссий). Откат части 0035.
-- 2. «Фонд закупок» → «Фонд производства»: камни и золото покупаются под клиента. С ноября 2026
--    бриллианты идут статьёй «Расходы на бриллианты» — тоже в фонд.
-- 3. Сделки Adesk: признак «закрыта» (isFinished) — для индикатора «Обязательства по открытым заказам».

-- 1
delete from fin_rules where kind = 'category' and category_id = 583226;
delete from fin_funds where key = 'kaspi'; -- строки фонда — каскадом
update integrations
set config = jsonb_set(config, '{special,acquiring}', '[583226]'::jsonb)
where key = 'adesk';

-- 2
update fin_funds set name = 'Фонд производства' where key = 'purchases';
insert into fin_rules (kind, priority, category_id, item_id, note)
select 'category', 50, c.cat, i.id, c.note
from (values (1486038::bigint, 'purchases.diamonds', 'бриллианты под клиента с 11.2026'),
             (1469488, 'purchases.gold', null),
             (1531458, 'purchases.service', null)) c (cat, item, note)
join fin_items i on i.key = c.item
where not exists (select 1 from fin_rules r where r.kind = 'category' and r.category_id = c.cat);

-- 3
alter table adesk_projects add column if not exists finished boolean not null default false;
comment on column adesk_projects.finished is 'Сделка закрыта в Adesk (isFinished)';
