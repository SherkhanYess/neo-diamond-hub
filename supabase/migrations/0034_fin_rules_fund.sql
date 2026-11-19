-- 0034: статью Adesk можно привязать к фонду целиком, без строки (просьба владельца 19.11.2026).
-- Правило: item_id (строка фонда) ИЛИ fund_id (весь фонд). В ДДС такие операции — строка
-- «без строки» внутри фонда. Нужно и для фондов без строк (резервный).
alter table fin_rules add column if not exists fund_id uuid references fin_funds (id) on delete cascade;
