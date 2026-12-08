-- 0055: номер Астаны (+77776908505, WABA 2790488587980795, coexistence) без Kelesu — владелец 09.12.2026.
-- Вебхук Cloud API (функция wa-hook) пишет сюда входящие: время, номер клиента, данные рекламы (referral).
-- Текст сообщений не храним — только признак «есть код обращения». Строки старше 30 дней удаляются.
-- Сверка со сделками amoCRM (amocrm-sync, шаг matchWaInbound): какую сделку нашли и что записали бы.
-- Запись в amoCRM — только после сверки (config.wa_inbound.write = true в integrations key = 'amocrm').
create table if not exists wa_inbound (
  wamid text primary key,
  at timestamptz not null,
  phone_number_id text,
  wa_from text,                 -- номер клиента (для поиска сделки); удаляется вместе со строкой через 30 дней
  type text,
  has_code boolean not null default false,
  ad_id text,                   -- referral.source_id (source_type = ad)
  source_type text,
  ctwa_clid text,
  headline text,
  error_code int,               -- например 131060
  received_at timestamptz not null default now(),
  match_status text,            -- null — ещё ищем; found / not_found / skipped
  match_attempts int not null default 0,
  lead_id bigint,
  plan jsonb,                   -- что записали бы в сделку (поля, тег) — сухой режим
  written_at timestamptz,
  error text
);
create index if not exists wa_inbound_pending on wa_inbound (at) where match_status is null;
alter table wa_inbound enable row level security;
drop policy if exists wa_inbound_read on wa_inbound;
create policy wa_inbound_read on wa_inbound for select to authenticated using (has_cap('settings'));
comment on table wa_inbound is 'Входящие WhatsApp Астаны из Cloud API (coexistence): реклама и сверка со сделками amoCRM; без текста, 30 дней';
