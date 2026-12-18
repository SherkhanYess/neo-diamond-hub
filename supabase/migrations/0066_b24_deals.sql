-- Производство Битрикс24 → Polygram (владелец 18.12.2026). Что хаб уже передал по каждой сделке
-- воронки «Производство»: этап (тег) и отпечаток карточки заказа — чтобы не дёргать Polygram зря.
create table if not exists b24_deals (
  deal_id      bigint primary key,
  title        text,
  stage_id     text,
  stage_name   text,
  phone        text,                 -- телефон, по которому нашёлся клиент Polygram
  pg_matched   boolean,              -- нашёлся ли клиент в Polygram
  tag_stage_id text,                 -- этап, который уже стоит тегом
  card_hash    text,                 -- отпечаток карточки, уже отправленной в Polygram
  last_event   text,
  last_error   text,
  updated_at   timestamptz not null default now(),
  created_at   timestamptz not null default now()
);
alter table b24_deals enable row level security;
