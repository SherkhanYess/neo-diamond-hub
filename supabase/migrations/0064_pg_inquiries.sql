-- 0064: обращения по диалогам Polygram (шаг 2, владелец 13.12.2026).
-- Строка deals 'pg:<диалог>' — обращение без сделки amo (связка Polygram → amo упала, Polygram её не создал).
-- Если позже у этого номера появилась сделка amo — строка Polygram становится не считаемой (is_ignored).
-- Источник считает то же правило resolve_utm (триггер deals) по меткам из кода / рекламы Polygram.
alter table deals add column if not exists pg_conversation_id text;
alter table deals add column if not exists pg_contact_id text;
create unique index if not exists deals_pg_conversation_key on deals (pg_conversation_id) where pg_conversation_id is not null;

-- Журнал кодов: код из Polygram пишется сразу по диалогу, даже без сделки amo.
alter table crm_inquiries alter column lead_id drop not null;
alter table crm_inquiries add column if not exists pg_conversation_id text;
-- Полный уникальный индекс (NULL не мешают): частичный не подходит для upsert on_conflict.
create unique index if not exists crm_inquiries_pg_uniq on crm_inquiries (pg_conversation_id);

update integrations
   set config = config || jsonb_build_object('inquiries', jsonb_build_object('enabled', false, 'since', '2026-12-11T18:00:00Z'))
 where key = 'polygram' and not (config ? 'inquiries');

notify pgrst, 'reload schema';
