-- 0044: первое входящее сообщение сделки с каналом — для склейки кликов сайта (siteClick.js) за 30 дней.
-- Выборка всех событий упиралась в лимит 1000 строк PostgREST (история чатов после перезагрузок Wazzup).
create or replace view crm_lead_first_in as
select distinct on (lead_id) lead_id, at, origin
from crm_chat_events where dir = 'in'
order by lead_id, at;
comment on view crm_lead_first_in is 'Первое входящее сообщение сделки: время и канал (Kelesu — Алматы, Wazzup — Астана)';
notify pgrst, 'reload schema';
