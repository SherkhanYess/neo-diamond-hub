-- Постоянный клиент (владелец 22.12.2026, «задним числом исправить воронку повторных продаж»): обращение того,
-- кто уже покупал. Покупка — заказ производства Битрикса (кроме провала) или продажа хаба по тому же
-- телефону / контакту amo, раньше обращения больше чем на 21 день (иначе это та же покупка: двойник,
-- доплата, вторая позиция заказа). Та же сумма продажи, что у прошлой покупки, — тоже та же покупка.
-- Такое обращение считается в «Постоянных клиентах» (is_repeat), даже если сделка в «Первичной».
create table if not exists b24_orders (          -- история заказов производства (из Битрикса, только чтение)
  deal_id    bigint primary key,
  ordered_at timestamptz not null,
  amount     numeric,
  stage_id   text,
  phones     text[] not null default '{}'
);
create table if not exists amo_contact_phones (  -- телефоны контактов amo для сделок до Polygram
  contact_id bigint primary key,
  phones     text[] not null default '{}'
);
create table if not exists deal_repeat (
  crm_id     text primary key,
  first_buy  timestamptz,
  source     text,
  at         timestamptz not null default now()
);
alter table b24_orders enable row level security;
alter table amo_contact_phones enable row level security;
alter table deal_repeat enable row level security;

-- Имя раньше deals_pg_card по алфавиту: менеджер пишется уже как у постоянного клиента.
create or replace function deals_a_repeat() returns trigger language plpgsql set search_path = public as $$
begin
  if not new.is_repeat and exists (select 1 from deal_repeat where crm_id = new.crm_id) then new.is_repeat := true; end if;
  return new;
end $$;
drop trigger if exists deals_a_repeat on deals;
create trigger deals_a_repeat before insert or update on deals for each row execute function deals_a_repeat();

create or replace function refresh_repeat_clients() returns integer language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with ph as (   -- телефоны сделки: контакт amo, диалог Polygram, диалоги со сделкой amo
    select d.crm_id, p.phone from deals d
      join amo_contact_phones a on a.contact_id = d.contact_id cross join unnest(a.phones) p(phone)
    union select d.crm_id, right(regexp_replace(c.phone, '\D', '', 'g'), 10) from deals d join pg_conversations c on c.conversation_id = d.pg_conversation_id where c.phone is not null
    union select c.lead_id::text, right(regexp_replace(c.phone, '\D', '', 'g'), 10) from pg_conversations c where c.lead_id is not null and c.phone is not null
  ), buys as (
    select right(x, 10) phone, o.ordered_at at, o.amount, 'b24:' || o.deal_id src from b24_orders o cross join unnest(o.phones) x where coalesce(o.stage_id, '') <> 'C2:LOSE'
    union select right(x, 10), b.ordered_at, b.amount, 'b24:' || b.deal_id from b24_deals b cross join unnest(coalesce(b.phones, '{}') || coalesce(b.chat_phones, '{}')) x where b.ordered_at is not null and coalesce(b.stage_id, '') <> 'C2:LOSE'
    union select ph.phone, d.sale_at, d.revenue, 'deal:' || d.crm_id from deals d join ph on ph.crm_id = d.crm_id where d.sale_at is not null and d.sale_dup_of is null and not coalesce(d.is_ignored, false)
  ), cand as (
    select d.crm_id, min(b.at) first_buy, (array_agg(b.src order by b.at))[1] src
      from deals d
      join ph on ph.crm_id = d.crm_id
      join buys b on b.phone = ph.phone and b.at < d.created_at - interval '21 days' and b.src <> 'deal:' || d.crm_id
     where d.created_at >= '2026-08-01' and not d.is_repeat and not coalesce(d.is_ignored, false) and d.crm_id not like 'pgr:%'
       and not (coalesce(d.revenue, 0) > 0 and abs(coalesce(b.amount, 0) - d.revenue) <= greatest(1, 0.01 * d.revenue))
     group by d.crm_id
    union
    select d.crm_id, min(o.sale_at), 'deal:' || (array_agg(o.crm_id order by o.sale_at))[1]
      from deals d join deals o on o.contact_id = d.contact_id and o.crm_id <> d.crm_id and o.sale_at is not null and o.sale_dup_of is null
       and o.sale_at < d.created_at - interval '21 days'
     where d.created_at >= '2026-08-01' and not d.is_repeat and not coalesce(d.is_ignored, false) and d.contact_id is not null
       and not (coalesce(d.revenue, 0) > 0 and abs(coalesce(o.revenue, 0) - d.revenue) <= greatest(1, 0.01 * d.revenue))
     group by d.crm_id
  ), ins as (
    insert into deal_repeat (crm_id, first_buy, source)
    select distinct on (crm_id) crm_id, first_buy, src from cand order by crm_id, first_buy
    on conflict (crm_id) do nothing
    returning crm_id)
  update deals d set is_repeat = true from ins where d.crm_id = ins.crm_id;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function refresh_repeat_clients() from public, anon, authenticated;
grant execute on function refresh_repeat_clients() to service_role;
