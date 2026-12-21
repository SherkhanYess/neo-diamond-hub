-- Сообщения Polygram чистим через 60 дней, кроме обращений без сделки amo (deals.crm_id = 'pg:<диалог>'):
-- их переписки больше нигде нет, по ней считаются диалоги в «Аналитике дохода» (владелец 21.12.2026). Текста в таблице нет.
create or replace function clean_pg_messages() returns integer language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from pg_messages m where m.at < now() - interval '60 days'
    and not exists (select 1 from deals d where d.crm_id = 'pg:' || m.conversation_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function clean_pg_messages() from public, anon, authenticated;
grant execute on function clean_pg_messages() to service_role;
