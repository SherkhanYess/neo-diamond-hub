-- Продажи из Polygram (владелец 21.12.2026): продажа = тег «Сделка успешна», а не только успешная сделка amo.
-- Суммы продаж API Polygram не отдаёт — берём её из заказа «Производства» Битрикса по телефону клиента.
-- Продажи, закрытые в amo, считаются как раньше; одна и та же сделка второй раз не прибавится.
alter table b24_deals
  add column if not exists amount numeric,
  add column if not exists ordered_at timestamptz,
  add column if not exists phones text[];

create table if not exists pg_sales (
  crm_id      text primary key,        -- deals.crm_id: сделка amo или 'pg:<диалог>'
  contact_id  text,
  phone       text,                    -- последние 10 цифр
  tagged_at   timestamptz not null,    -- когда поставили «Сделка успешна»
  sale_at     timestamptz not null,    -- раньшее из тега и даты заказа: тег часто ставят позже
  b24_deal_id bigint,
  amount      numeric,                 -- null — заказа в Битриксе по телефону пока нет
  updated_at  timestamptz not null default now()
);
alter table pg_sales enable row level security;

-- amocrm-sync пишет сделку целиком и обнуляет продажу, если в amo она не закрыта, — возвращаем.
-- Имя раньше deals_sale_dup по алфавиту: проверка копий идёт уже по этой продаже.
create or replace function deals_pg_sale() returns trigger language plpgsql set search_path = public as $$
declare s pg_sales;
begin
  select * into s from pg_sales where crm_id = new.crm_id;
  if found then
    if new.sale_at is null then
      new.sale_at := s.sale_at;
      new.revenue := s.amount;
    elsif coalesce(new.revenue, 0) = 0 then
      new.revenue := s.amount;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists deals_pg_sale on deals;
create trigger deals_pg_sale before insert or update on deals for each row execute function deals_pg_sale();

create or replace function sync_pg_sales() returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; total int; nosum int;
begin
  for r in
    with t as (
      select coalesce(lead_id::text, pg_crm_id) crm_id, min(at) at, (array_agg(contact_id order by at))[1] contact_id
        from pg_stage_marks
       where tag = 'Сделка успешна' and not backfill and coalesce(lead_id::text, pg_crm_id) is not null
       group by 1
    ), p as (
      select t.*, (select right(regexp_replace(c.phone, '\D', '', 'g'), 10) from pg_conversations c
                    where c.contact_id = t.contact_id and c.phone is not null order by c.first_message_at desc limit 1) phone
        from t
    ), o as (
      select distinct on (p.crm_id) p.*, b.deal_id, b.amount, b.ordered_at
        from p left join b24_deals b
          on length(p.phone) = 10
         and exists (select 1 from unnest(b.phones) x where right(x, 10) = p.phone)
         and b.ordered_at between p.at - interval '10 days' and p.at + interval '14 days'
       order by p.crm_id, abs(extract(epoch from b.ordered_at - p.at)) nulls last
    )
    select o.crm_id, o.contact_id, o.phone, o.at, least(o.at, o.ordered_at) sale_at, o.deal_id, nullif(o.amount, 0) amount, s.sale_at old_at
      from o left join pg_sales s on s.crm_id = o.crm_id
     where s.crm_id is null or (s.sale_at, s.amount, s.b24_deal_id) is distinct from (least(o.at, o.ordered_at), nullif(o.amount, 0), o.deal_id)
  loop
    insert into pg_sales (crm_id, contact_id, phone, tagged_at, sale_at, b24_deal_id, amount)
    values (r.crm_id, r.contact_id, r.phone, r.at, r.sale_at, r.deal_id, r.amount)
    on conflict (crm_id) do update set sale_at = excluded.sale_at, amount = excluded.amount, b24_deal_id = excluded.b24_deal_id, updated_at = now();
    -- Продажу amo не трогаем; свою прежнюю (или пустую) обнуляем — триггер впишет новую.
    update deals set sale_at = null, revenue = null where crm_id = r.crm_id and (sale_at is null or sale_at = r.old_at);
    n := n + 1;
  end loop;
  select count(*), count(*) filter (where amount is null) into total, nosum from pg_sales;
  return jsonb_build_object('changed', n, 'total', total, 'no_sum', nosum);
end $$;
revoke all on function sync_pg_sales() from public, anon, authenticated;
grant execute on function sync_pg_sales() to service_role;
