-- 0061: Polygram вместо Kelesu (владелец 12.12.2026). WhatsApp Алматы +7 776 670 8505 — в Polygram.
-- Polygram пишет в amoCRM только сделку «Обращение: …» и примечание со ссылкой на диалог; сообщения и рекламу
-- хаб берёт из вебхуков Polygram (функция polygram-hook) и сам раскладывает по сделкам (amocrm-sync, syncPolygram;
-- чистые функции — src/lib/analytics/polygram.js). Текст сообщений не храним; первый текст диалога — только
-- до записи «Кода обращения» в сделку (потом first_text = null). Строки старше 60 дней удаляются.

create table if not exists pg_conversations (
  conversation_id text primary key,
  channel_id text,
  channel_type text,               -- WHATSAPP / INSTAGRAM / TELEGRAM
  channel_name text,               -- «WhatsApp: +7 776 670 8505» (из API) — номер шоурума
  contact_id text,
  phone text,                      -- цифры номера клиента — для поиска сделки
  first_message_at timestamptz,
  first_inbound_at timestamptz,
  started_by text,                 -- customer / business
  ad_id text,                      -- source.ad_id (реклама Meta)
  click_id text,                   -- source.click_id = ctwa_clid
  utm jsonb,
  first_text text,                 -- до записи «Кода обращения», потом null
  started boolean not null default false, -- пришёл conversation.started (иначе диалог узнали по сообщению)
  lead_id bigint,                  -- сделка amoCRM
  match_how text,                  -- note / created / open / last
  match_attempts int not null default 0,
  plan jsonb,                      -- что записали (или записали бы) в сделку
  written_at timestamptz,
  error text,
  received_at timestamptz not null default now()
);
create index if not exists pg_conversations_nolead on pg_conversations (received_at) where lead_id is null;

create table if not exists pg_messages (
  message_id text primary key,
  conversation_id text not null,
  channel_id text,
  channel_type text,
  contact_id text,
  phone text,
  dir text not null check (dir in ('in', 'out')),
  at timestamptz not null,
  sender_user_id text,             -- сотрудник Polygram; null у входящих и у сценариев / автоответов
  bot boolean not null default false,
  message_type text,
  lead_id bigint,
  stored_at timestamptz,           -- когда переложили в crm_chat_events
  received_at timestamptz not null default now()
);
create index if not exists pg_messages_conv on pg_messages (conversation_id, at);
create index if not exists pg_messages_pending on pg_messages (received_at) where stored_at is null;

alter table pg_conversations enable row level security;
alter table pg_messages enable row level security;
drop policy if exists pg_conversations_read on pg_conversations;
create policy pg_conversations_read on pg_conversations for select to authenticated using (has_cap('settings'));
drop policy if exists pg_messages_read on pg_messages;
create policy pg_messages_read on pg_messages for select to authenticated using (has_cap('settings'));
comment on table pg_conversations is 'Диалоги Polygram (вебхук и API): реклама и сделка amoCRM; без текста, 60 дней';
comment on table pg_messages is 'Сообщения Polygram: время, направление, сотрудник/бот; без текста, 60 дней';

-- Признак «не ответ менеджера» прямо в сообщении: у Polygram — исходящее без сотрудника (сценарий, автоответ, API).
alter table crm_chat_events add column if not exists bot boolean;
comment on column crm_chat_events.bot is 'Исходящее от сценария / автоответа (Polygram). null — не известно (amoCRM), бот Wazzup — по времени';
comment on view crm_lead_first_in is 'Первое входящее сообщение сделки: время и канал (Polygram polygram.wa.<номер>; до 11.12.2026 Kelesu — Алматы; Wazzup — Астана)';

-- Скорость первого ответа (0059): бот = признак из сообщения (Polygram) или автоответ Wazzup < 3 с.
CREATE OR REPLACE FUNCTION public.refresh_first_response(p_since timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n int;
begin
  with touched as (
    select distinct lead_id from crm_chat_events where at >= p_since
  ), tdeals as (
    select d.id, d.contact_id, d.is_ignored from deals d
    where d.crm_id ~ '^\d+$' and d.crm_id::bigint in (select lead_id from touched)
  ), cand as (
    select d.id, d.contact_id, d.created_at, d.crm_id::bigint lead_id from deals d
    where not coalesce(d.is_ignored, false) and d.crm_id ~ '^\d+$'
      and (d.id in (select id from tdeals)
           or d.contact_id in (select contact_id from tdeals where is_ignored and contact_id is not null))
  ), chats as (
    select c.id deal_id, c.lead_id from cand c
    union all
    select c.id, t.crm_id::bigint from cand c join deals t
      on t.contact_id = c.contact_id and t.is_ignored and t.id <> c.id and t.crm_id ~ '^\d+$'
     and abs(extract(epoch from t.created_at - c.created_at)) <= 60
  ), e as (
    select ch.deal_id, ev.at, ev.dir, ev.origin, ev.bot ev_bot,
      max(ev.at) filter (where ev.dir = 'in') over (partition by ch.deal_id order by ev.at, ev.id) last_in
    from chats ch join crm_chat_events ev on ev.lead_id = ch.lead_id
  ), b as (
    select e.*, (coalesce(e.ev_bot, false) or (e.dir = 'out' and e.origin = 'com.wazzup24.wz' and e.last_in is not null
                 and e.at - e.last_in < interval '3 seconds')) bot
    from e
  ), fi as (
    select deal_id, min(at) filter (where dir = 'in') first_in from b group by deal_id
  ), o as (
    select b.deal_id, fi.first_in,
      min(b.at) filter (where b.dir = 'out' and b.at >= fi.first_in and not b.bot) human,
      min(b.at) filter (where b.dir = 'out' and b.at >= fi.first_in and b.bot) botr
    from b join fi using (deal_id)
    group by b.deal_id, fi.first_in
  ), w as (
    select o.*, (o.first_in at time zone 'Asia/Almaty') loc from o
  ), agg as (
    select c.id, w.first_in, w.human, w.botr,
      case when w.first_in is null then null
           else w.loc::time < time '10:00' or w.loc::time >= time '21:00' end offh,
      case when w.human is null then null
           else greatest(0, extract(epoch from w.human - (
             case when w.loc::time < time '10:00' then (w.loc::date + time '10:00') at time zone 'Asia/Almaty'
                  when w.loc::time >= time '21:00' then (w.loc::date + 1 + time '10:00') at time zone 'Asia/Almaty'
                  else w.first_in end)))::int end sec
    from cand c left join w on w.deal_id = c.id
  )
  update deals d set first_in_at = agg.first_in, first_reply_at = agg.human, bot_reply_at = agg.botr,
    first_response_offhours = agg.offh, first_response_sec = agg.sec,
    first_response_minutes = case when agg.sec is null then null else round(agg.sec / 60.0)::int end
  from agg
  where d.id = agg.id
    and (d.first_in_at is distinct from agg.first_in or d.first_reply_at is distinct from agg.human
         or d.bot_reply_at is distinct from agg.botr or d.first_response_sec is distinct from agg.sec
         or d.first_response_offhours is distinct from agg.offh);
  get diagnostics n = row_count;
  return n;
end $function$;
revoke all on function refresh_first_response(timestamptz) from public, anon, authenticated;
grant execute on function refresh_first_response(timestamptz) to service_role;

notify pgrst, 'reload schema';
