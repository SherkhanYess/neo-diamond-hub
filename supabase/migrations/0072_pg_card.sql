-- Хаб на Polygram (владелец 22.12.2026): город, срок, повод и менеджер — из Polygram, не из amo.
-- Поля карточки публичный API не отдаёт: сценарий Polygram на каждый тег этапа шлёт их в функцию
-- polygram-card ($contact.custom.*, сотрудник $me.name). Ответственного за чат читает polygram-sync (API).
-- Сделка берёт значение из Polygram, если оно есть; иначе остаётся то, что пришло из amo (история до 14.12).
create table if not exists pg_cards (
  contact_id text primary key,
  city       text,      -- «Город заказа»
  qual_when  text,      -- «Когда нужно» (те же варианты, что в amo)
  povod      text,      -- «Повод покупки»
  updated_at timestamptz not null default now()
);
create table if not exists pg_tag_actors (   -- кто поставил тег этапа: консультант встречи и продажи
  contact_id text not null,
  tag        text not null,
  actor      text,
  at         timestamptz not null default now(),
  primary key (contact_id, tag)
);
create table if not exists pg_user_alias (   -- сотрудник Polygram → пользователь хаба
  pg_name    text primary key,
  profile_id uuid references profiles(id) on delete cascade
);
alter table pg_conversations add column if not exists assignee text, add column if not exists assignee_at timestamptz;
create index if not exists pg_conversations_lead on pg_conversations (lead_id);
create index if not exists pg_conversations_contact on pg_conversations (contact_id);
alter table pg_cards enable row level security;
alter table pg_tag_actors enable row level security;
alter table pg_user_alias enable row level security;

insert into pg_user_alias (pg_name, profile_id)
select a.pg_name, p.id from (values ('Данель', 'Данеля'), ('Абылай', 'Абылай'), ('Алмас', 'Алмас')) a(pg_name, hub)
join profiles p on p.full_name = a.hub
on conflict (pg_name) do nothing;

create or replace function deals_pg_card() returns trigger language plpgsql set search_path = public as $$
declare
  cid text; conv text; card pg_cards; who uuid; cons uuid; b uuid; t uuid;
begin
  if new.pg_conversation_id is not null then
    select contact_id, assignee into cid, conv from pg_conversations where conversation_id = new.pg_conversation_id;
  else
    select contact_id, assignee into cid, conv from pg_conversations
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
drop trigger if exists deals_pg_card on deals;
create trigger deals_pg_card before insert or update on deals for each row execute function deals_pg_card();

-- Перечитать сделки контакта: триггер возьмёт свежие поля.
create or replace function touch_pg_contact(p_contact text) returns integer language sql security definer set search_path = public as $$
  with u as (
    update deals d set crm_updated_at = d.crm_updated_at
     where d.pg_conversation_id in (select conversation_id from pg_conversations where contact_id = p_contact)
        or d.crm_id in (select lead_id::text from pg_conversations where contact_id = p_contact and lead_id is not null)
    returning 1)
  select count(*)::int from u
$$;
revoke all on function touch_pg_contact(text) from public, anon, authenticated;
grant execute on function touch_pg_contact(text) to service_role;
