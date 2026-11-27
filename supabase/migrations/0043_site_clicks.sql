-- 0043: клики «Открыть WhatsApp» на сайте taena → склейка со сделками по времени (владелец 27.11.2026).
-- Люди стирают код обращения из сообщения и пишут просто «здравствуйте»: сделка приходит «Без источника»
-- (за 20–27.11 сайт дал ~30 нажатий на WhatsApp, а в хабе 4 сделки «Сайт-каталог»). Сайт (функция track)
-- шлёт каждое нажатие сюда через Edge Function site-click: время, шоурум (номер WhatsApp), код из текста.
-- amocrm-sync после каждого прогона (_shared/siteClick.js, matchClicks):
--   1. сделки с кодом сайта забирают свои клики (тот же код, тот же шоурум) — чтобы их клики не ушли чужим;
--   2. сделка без кода (WhatsApp «Без источника»): если за WINDOW до первого сообщения клиента на тот же
--      номер нажимал ровно один посетитель сайта — сделке ставятся метки из кода его клика (Сайт-каталог и
--      источник входа), deals.site_match = 'time'; если нажимали двое и больше — 'maybe', метки не меняем.
-- В amoCRM ничего не пишется.
create table if not exists site_clicks (
  id text primary key,                 -- ключ события на сайте (повтор не двоит)
  at timestamptz not null,             -- время нажатия (часы сервера сайта)
  showroom text check (showroom in ('almaty', 'astana')),
  code text,                           -- код обращения, подставленный в текст
  utm jsonb,                           -- метки из кода — те же, что у сделки с этим кодом
  type text,                           -- price | fitting | help | hint | custom
  path text,
  visitor_id text,
  session_id text,
  geo_city text,
  lead_id bigint,                      -- сделка, к которой привязан клик
  match text check (match in ('code', 'time')),
  gap_sec int,                         -- секунд от нажатия до первого сообщения клиента
  created_at timestamptz not null default now()
);
create index if not exists site_clicks_at on site_clicks (at);
create index if not exists site_clicks_lead on site_clicks (lead_id) where lead_id is not null;
alter table site_clicks enable row level security;
drop policy if exists site_clicks_read on site_clicks;
create policy site_clicks_read on site_clicks for select to authenticated using (has_cap('view_reports'));
comment on table site_clicks is 'Нажатия «Открыть WhatsApp» на сайте taena и их сделки (склейка по коду или по времени)';

alter table deals add column if not exists site_click_id text;
alter table deals add column if not exists site_match text check (site_match in ('time', 'maybe'));
comment on column deals.site_match is 'Сделка без кода: time — склеена с кликом сайта по времени; maybe — рядом были клики нескольких посетителей';

notify pgrst, 'reload schema';
