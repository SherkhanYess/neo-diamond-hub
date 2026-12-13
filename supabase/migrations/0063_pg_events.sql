-- 0063: прочие события вебхука Polygram (теги-этапы, звонки) — раньше хаб их получал и выбрасывал.
-- Теги категории «Первичная продажа» — это этапы Polygram: отсюда хаб будет брать квалы и встречи.
-- Личные данные (contact.name / contact.phone) не храним — только id.
create table if not exists pg_events (
  id text primary key,                 -- id события Polygram (evt_…)
  type text not null,                  -- tag.added | tag.removed | call.* | …
  occurred_at timestamptz,
  conversation_id text,
  contact_id text,
  payload jsonb not null default '{}',
  received_at timestamptz not null default now()
);
create index if not exists pg_events_type_at_idx on pg_events (type, occurred_at);
create index if not exists pg_events_contact_idx on pg_events (contact_id, occurred_at);
alter table pg_events enable row level security;
drop policy if exists pg_events_read on pg_events;
create policy pg_events_read on pg_events for select to authenticated using (has_cap('settings'));
comment on table pg_events is 'События вебхука Polygram кроме диалогов и сообщений: теги (этапы), звонки. Без имени и телефона';
notify pgrst, 'reload schema';
