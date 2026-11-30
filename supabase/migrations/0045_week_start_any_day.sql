-- 0045_week_start_any_day.sql
-- Начало недели — любой день (владелец 01.12.2026: «планёрка в пятницу, неделя начинается/заканчивается
-- в пятницу»). 0 — вс … 6 — сб, как getDay(). Действует на недели хаба, графики и недельный ФП листа.
alter table display_settings drop constraint if exists display_settings_week_start_check;
alter table display_settings add constraint display_settings_week_start_check check (week_start between 0 and 6);
