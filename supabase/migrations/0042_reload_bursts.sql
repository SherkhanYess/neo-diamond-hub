-- 0042: перезагрузки WhatsApp (владелец 26.11.2026). Когда Wazzup/WhatsApp переподключается, старые
-- переписки заливаются в amoCRM пачкой: 20–50 сделок за 10 минут (06.10 18:01–18:10, 06.11 17:13–17:29,
-- 22.11 18:49–18:55), вся история чата — одной минутой. Это не новые заявки. В обычный день — не больше
-- 9 сделок за 10 минут. Правило: 15+ сделок (без двойников) в окне ±5 минут — пачка перезагрузки.
-- Такие сделки — не уникальный лид (is_unique = false): не идут в заявки, CPL, игнор и воронку;
-- продажа, если была, засчитывается как обычно. Синк amoCRM ставит is_unique сам — триггер держит false.
alter table deals add column if not exists is_reload boolean not null default false;
comment on column deals.is_reload is 'Сделка из пачки перезагрузки WhatsApp (15+ сделок за ±5 мин) — не новая заявка';

create or replace function deals_reload_not_unique() returns trigger language plpgsql as $$
begin
  if new.is_reload then new.is_unique := false; end if;
  return new;
end $$;
drop trigger if exists deals_reload_not_unique on deals;
create trigger deals_reload_not_unique before insert or update on deals
  for each row execute function deals_reload_not_unique();

-- Отмечает пачки за последние days дней. Вызывает amocrm-sync после каждого прогона.
create or replace function mark_reload_bursts(days int default 60) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with w as (
    select id, count(*) over (order by created_at range between interval '5 minutes' preceding and interval '5 minutes' following) c
    from deals where not coalesce(is_ignored, false) and created_at > now() - make_interval(days => days + 1)
  )
  update deals d set is_reload = true from w
  where w.id = d.id and w.c >= 15 and not d.is_reload and d.created_at > now() - make_interval(days => days);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function mark_reload_bursts(int) from public, anon, authenticated;

select mark_reload_bursts(120);
