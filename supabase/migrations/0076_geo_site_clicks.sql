-- 23.12.2026. Запрос сессии витрины (владелец: «пожени GEO с инфоцентром») + дыра переезда на Polygram.
--   1. Источник «GEO (ИИ)»: код сайта [N·ge-…] (пришли по ссылке из ответа ChatGPT, Perplexity и др.) —
--      utm_source = geo. Конвертеры как у «Билборда»: сайт-каталог и гайд-каталог; прямо в чат — «ИИ → WhatsApp».
--   2. Нажатие «WhatsApp» на сайте склеивалось только со сделками amo: с 15.12 связано 1 нажатие из 45.
--      Теперь и с обращениями Polygram без сделки amo — site_clicks.pg_conversation_id.
--   3. «Откуда о нас узнал в первый раз» из карточки Polygram (значение GEO = ИИ, владелец 23.12) — pg_cards.otkuda.
--      Как показывать в отчётах — решение владельца; пока только сохраняем.

alter table site_clicks add column if not exists pg_conversation_id text;
create index if not exists site_clicks_pg_conv on site_clicks (pg_conversation_id) where pg_conversation_id is not null;
comment on column site_clicks.pg_conversation_id is 'Обращение Polygram без сделки amo, к которому склеено нажатие (0076).';

alter table pg_cards add column if not exists otkuda text;
comment on column pg_cards.otkuda is '«Откуда о нас узнал в первый раз» из карточки Polygram (GEO = ИИ-ассистенты).';

do $$
declare
  nd uuid := '20000000-0000-0000-0000-000000000001';
  ds uuid; c_site uuid; c_guide uuid; c_chat uuid;
begin
  select id into ds from demand_sources where brand_id = nd and name = 'GEO (ИИ)';
  if ds is null then
    insert into demand_sources (name, sort_order, brand_id) values ('GEO (ИИ)', 14, nd) returning id into ds;
  end if;
  select id into c_chat from converters where demand_source_id = ds and name = 'ИИ → WhatsApp';
  if c_chat is null then
    insert into converters (brand_id, demand_source_id, name, entry_source, sort_order) values (nd, ds, 'ИИ → WhatsApp', 'none', 1) returning id into c_chat;
  end if;
  select id into c_site from converters where demand_source_id = ds and name = 'Сайт-каталог';
  if c_site is null then
    insert into converters (brand_id, demand_source_id, name, entry_source, sort_order) values (nd, ds, 'Сайт-каталог', 'site', 2) returning id into c_site;
  end if;
  select id into c_guide from converters where demand_source_id = ds and name = 'Гайд-каталог';
  if c_guide is null then
    insert into converters (brand_id, demand_source_id, name, entry_source, sort_order) values (nd, ds, 'Гайд-каталог', 'site', 3) returning id into c_guide;
  end if;
  if not exists (select 1 from utm_rules where brand_id = nd and match_source = 'geo' and not is_archived) then
    insert into utm_rules (brand_id, converter_id, name, match_source, match_medium, match_campaign, priority) values
      (nd, c_guide, 'Гайд: GEO (ИИ)', 'geo', 'site', 'guide', 19),
      (nd, c_site, 'GEO (ИИ) → сайт', 'geo', 'site', null, 20),
      (nd, c_chat, 'GEO (ИИ) → WhatsApp', 'geo', null, null, 90);
  end if;
end $$;
