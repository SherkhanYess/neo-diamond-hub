-- 0041: сообщения чатов amoCRM по сделкам (входящие и исходящие) — для диалогов в «Аналитике дохода»
-- (владелец 25.11.2026): состоявшийся диалог — клиент ответил после нашего сообщения; исходящий
-- диалог (повторные продажи) — первым написали мы. Текст сообщений не храним — только время и канал.
create table if not exists crm_chat_events (
  id text primary key,                -- id события amoCRM
  lead_id bigint not null,
  at timestamptz not null,
  dir text not null check (dir in ('in', 'out')),
  origin text
);
create index if not exists crm_chat_events_lead on crm_chat_events (lead_id, at);
create index if not exists crm_chat_events_at on crm_chat_events (at);
alter table crm_chat_events enable row level security;
drop policy if exists crm_chat_events_read on crm_chat_events;
create policy crm_chat_events_read on crm_chat_events for select to authenticated using (has_cap('view_reports'));

-- Диалог сделки: первое входящее, первое исходящее и первый ответ клиента после нашего сообщения.
create or replace view crm_lead_dialogs as
with f as (
  select lead_id, min(at) filter (where dir = 'in') first_in, min(at) filter (where dir = 'out') first_out
  from crm_chat_events group by lead_id
)
select f.lead_id, f.first_in, f.first_out,
  (select min(c.at) from crm_chat_events c where c.lead_id = f.lead_id and c.dir = 'in' and c.at > f.first_out) as reply_at
from f;
comment on table crm_chat_events is 'Сообщения чатов amoCRM по сделкам: время, направление, канал (без текста)';
