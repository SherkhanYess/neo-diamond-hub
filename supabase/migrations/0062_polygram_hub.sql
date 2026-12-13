-- 0062: хаб ориентирован на Polygram (владелец 13.12.2026). Функция polygram-sync:
--   • контроль вебхука: диалог пришёл, а сообщений нет — догрузка через API;
--   • этапы в Polygram (теги «Первичная продажа») через сценарии Polygram, а не этапы amo.

-- Журнал запусков сценариев Polygram: одна строка на диалог × правило (например, 'dialog').
create table if not exists pg_stage_triggers (
  conversation_id text not null,
  rule text not null,
  contact_id text,
  replies int,
  dialog_at timestamptz,
  claimed_at timestamptz not null default now(),
  triggered_at timestamptz,
  attempts int not null default 0,
  response jsonb,
  error text,
  primary key (conversation_id, rule)
);
alter table pg_stage_triggers enable row level security;
drop policy if exists pg_stage_triggers_read on pg_stage_triggers;
create policy pg_stage_triggers_read on pg_stage_triggers for select to authenticated using (has_cap('settings'));
comment on table pg_stage_triggers is 'Запуски сценариев Polygram от инфоцентра (этапы-теги): одна строка на диалог и правило';

create index if not exists pg_messages_conv_at_idx on pg_messages (conversation_id, at);
create index if not exists pg_messages_received_idx on pg_messages (received_at);

-- Настройки функции polygram-sync.
insert into integrations (key, config)
values ('polygram', jsonb_build_object(
  'enabled', true,
  'backfill', true,
  'dialog', jsonb_build_object('enabled', false, 'since', '2026-12-12T00:00:00Z', 'workflow_id', 'cmxjbi6ya02eih232olj8b90i')
))
on conflict (key) do nothing;

notify pgrst, 'reload schema';
