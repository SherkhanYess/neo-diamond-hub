-- 0057: продажа не считается дважды (владелец 09.12.2026). Сделки копируют роботом в «Повторную продажу»
-- (и «Производство» — эту воронку хаб не ведёт). Если копию тоже закроют успешно, выручка удвоится.
-- Правило: успешная сделка — дубль продажи, если у того же контакта есть более ранняя успешная сделка
-- с той же суммой (±1%, минимум 1 ₸) или у копии сумма пустая/0. У дубля sale_at и revenue обнуляются,
-- в sale_dup_of — номер исходной сделки. Синк amoCRM каждый раз пишет продажу заново — триггер снова
-- обнуляет. Настоящая повторная покупка на ту же сумму тоже уйдёт в дубли (редкий случай).
alter table deals add column if not exists sale_dup_of text;
comment on column deals.sale_dup_of is 'Продажа — копия продажи сделки с этим crm_id (тот же контакт, та же сумма): не считается';

create or replace function deals_sale_dup() returns trigger language plpgsql as $$
begin
  new.sale_dup_of := null;
  if new.sale_at is not null and new.contact_id is not null then
    select o.crm_id into new.sale_dup_of
    from deals o
    where o.contact_id = new.contact_id and o.crm_id <> new.crm_id
      and o.sale_at is not null and o.created_at < new.created_at
      and (coalesce(new.revenue, 0) = 0
           or abs(coalesce(o.revenue, 0) - new.revenue) <= greatest(1, 0.01 * coalesce(o.revenue, 0)))
    order by o.created_at
    limit 1;
    if new.sale_dup_of is not null then
      new.sale_at := null;
      new.revenue := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists deals_sale_dup on deals;
create trigger deals_sale_dup before insert or update on deals
  for each row execute function deals_sale_dup();

-- Копию закрыли раньше исходной: когда продажа появляется у более ранней сделки, перепроверяем
-- более поздние успешные сделки того же контакта (их BEFORE-триггер обнулит дубль).
create or replace function deals_sale_dup_recheck() returns trigger language plpgsql as $$
begin
  if new.sale_at is not null and new.contact_id is not null
     and (tg_op = 'INSERT' or old.sale_at is null or old.revenue is distinct from new.revenue) then
    update deals set sale_dup_of = sale_dup_of
    where contact_id = new.contact_id and crm_id <> new.crm_id
      and created_at > new.created_at and sale_at is not null;
  end if;
  return null;
end $$;
drop trigger if exists deals_sale_dup_recheck on deals;
create trigger deals_sale_dup_recheck after insert or update of sale_at, revenue on deals
  for each row execute function deals_sale_dup_recheck();
