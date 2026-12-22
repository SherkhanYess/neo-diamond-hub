-- Что забыли при переезде amo → Polygram (аудит 23.12.2026, владелец: «да, всё по порядку»).
--   1. Источник в карточку Polygram: раньше Kelesu/хаб писали код, объявление и конвертер в сделку amo,
--      в Polygram поле «Конвертер» никто не заполнял. Хаб (polygram-sync, шаг cards) запускает сценарий
--      «Хаб: источник в карточку» — журнал запусков pg_card_fills.
--   2. Город по номеру: у обращения без «Города заказа» шоурум — по номеру WhatsApp, на который написали
--      (Kelesu ставил тег номера; с переездом город остался у 0–1 лида в день).
--   3. Время встречи: на «Встреча назначена» сценарий спрашивает у менеджера дату и время — pg_meetings.

create table if not exists pg_card_fills (
  conversation_id text primary key,
  contact_id      text,
  payload         jsonb,          -- что предложили записать: konverter, istochnik, gorod
  claimed_at      timestamptz not null default now(),
  attempts        int not null default 0,
  triggered_at    timestamptz,
  response        jsonb,
  error           text
);
alter table pg_card_fills enable row level security;
comment on table pg_card_fills is 'Запуски сценария Polygram «Хаб: источник в карточку» по обращению (0075). Пишет polygram-sync.';

create table if not exists pg_meetings (
  id              bigserial primary key,
  contact_id      text not null,
  conversation_id text,
  meeting_at      timestamptz not null,   -- дата и время встречи (форма Polygram, время Алматы)
  category        text,                   -- Первичная / Повторные
  actor           text,                   -- кто назначил ($me.name)
  created_at      timestamptz not null default now()
);
create index if not exists pg_meetings_contact on pg_meetings (contact_id, created_at desc);
alter table pg_meetings enable row level security;
drop policy if exists pg_meetings_read on pg_meetings;
create policy pg_meetings_read on pg_meetings for select to authenticated using (has_cap('view_reports'));
comment on table pg_meetings is 'Назначенные встречи из формы Polygram на тег «Встреча назначена» (0075). Последняя запись контакта — актуальная.';

-- Номер канала Polygram → шоурум. У «WA Astana» в названии нет цифр — по id канала.
create or replace function pg_channel_branch(p_name text, p_id text) returns uuid language sql stable set search_path = public as $$
  select id from branches where name = case
    when p_id = 'cmxrom3wy04eitf326bfyf112' or regexp_replace(coalesce(p_name, ''), '\D', '', 'g') = '77776908505' or lower(trim(coalesce(p_name, ''))) = 'wa astana' then 'ЖК Атлант'
    when p_id = 'cmxjbb6yi026rh232ojprrnk0' or regexp_replace(coalesce(p_name, ''), '\D', '', 'g') = '77766708505' or lower(trim(coalesce(p_name, ''))) = 'whatsapp: almaty' then 'Есентай Сити'
  end
$$;

create or replace function deals_pg_card() returns trigger language plpgsql set search_path = public as $$
declare
  cid text; conv text; chname text; chid text; card pg_cards; who uuid; cons uuid; b uuid; t uuid;
begin
  if new.pg_conversation_id is not null then
    select contact_id, assignee, channel_name, channel_id into cid, conv, chname, chid from pg_conversations where conversation_id = new.pg_conversation_id;
  else
    select contact_id, assignee, channel_name, channel_id into cid, conv, chname, chid from pg_conversations
     where lead_id::text = new.crm_id order by first_message_at desc nulls last limit 1;
  end if;
  if cid is null then return new; end if;
  select * into card from pg_cards where contact_id = cid;
  if found then
    select id into b from branches where name = case card.city when 'Алматы' then 'Есентай Сити' when 'Астана' then 'ЖК Атлант' end;
    if b is not null then new.branch_id := b; end if;
    if card.qual_when is not null then new.qual_when := card.qual_when; end if;
    select id into t from client_tasks where brand_id = new.brand_id and name = case card.povod
      when 'Предложение руки и сердца' then 'Сделать предложение руки и сердца'
      when 'Подарок' then 'Сделать подарок, показать своё отношение'
      when 'Для себя' then 'Покупка для себя, подчеркнуть статус, порадовать себя'
      when 'Загс' then 'Обручальные кольца к свадьбе' end;
    if t is not null then new.client_task_id := t; end if;
  end if;
  -- 0075: города нет ни в карточке, ни в amo — шоурум по номеру, на который написал клиент.
  if new.branch_id is null then
    new.branch_id := pg_channel_branch(chname, chid);
  end if;
  select profile_id into who from pg_user_alias where pg_name = conv;
  if who is not null then
    new.manager_id := who;
    if not new.is_repeat then new.lead_manager_id := who; else new.account_manager_id := who; end if;
  end if;
  select a.profile_id into cons from pg_tag_actors x join pg_user_alias a on a.pg_name = x.actor
   where x.contact_id = cid and x.tag in ('Сделка успешна', 'Встреча проведена') order by x.tag = 'Сделка успешна' desc limit 1;
  if cons is not null then new.consultant_id := cons; new.manager_id := cons; end if;
  return new;
end $$;

-- Пересчитать обращения с переезда (11.12): триггер поставит шоурум по номеру там, где города нет.
update deals d set crm_updated_at = d.crm_updated_at
 where d.created_at >= '2026-12-11' and d.branch_id is null
   and (d.pg_conversation_id is not null or exists (select 1 from pg_conversations c where c.lead_id::text = d.crm_id));
