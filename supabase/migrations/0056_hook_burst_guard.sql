-- Пачка новых сделок (переподключение WhatsApp заливает сотни старых чатов за минуты):
-- amocrm-hook на каждую новую сделку ходил в amoCRM и 09.12 превысил лимит API — интеграцию заблокировали.
-- Счётчик новых сделок из вебхуков: при пачке дубли не проверяем (это не живые заявки).
create table if not exists hook_added_leads (
  lead_id bigint primary key,
  at timestamptz not null default now()
);
alter table hook_added_leads enable row level security;

create or replace function hook_burst(p_lead bigint, p_window_s int default 120)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into hook_added_leads(lead_id) values (p_lead) on conflict do nothing;
  delete from hook_added_leads where at < now() - interval '1 hour';
  select count(*) into n from hook_added_leads where at > now() - make_interval(secs => p_window_s);
  return n;
end $$;
revoke all on function hook_burst(bigint, int) from public, anon, authenticated;
