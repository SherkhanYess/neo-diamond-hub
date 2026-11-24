-- 0040: автозакрытие дублей сделок Wazzup в amoCRM (ТЗ владельца 24.11.2026, баг Wazzup № 2308985).
-- Вебхук amoCRM «сделка добавлена» → amocrm-hook: у того же контакта «Заявка от (…)» с тегом WZ и
-- «Сделка #ID» в пределах seconds → «Сделка #» в «Закрыто и не реализовано» с причиной «Дубль».
-- Ничего не склеивает и не удаляет. Выключатель и порог — здесь (Настройки → Интеграции → amoCRM).
create table if not exists wazzup_dedup (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  seconds int not null default 10 check (seconds between 1 and 600),
  loss_reason_id bigint,               -- причина отказа «Дубль» в amoCRM (функция создаёт, если нет)
  updated_at timestamptz not null default now(),
  updated_by uuid references profiles(id)
);
insert into wazzup_dedup (id, enabled) values (1, false) on conflict do nothing; -- включается после проверки
alter table wazzup_dedup enable row level security;
drop policy if exists wazzup_dedup_read on wazzup_dedup;
create policy wazzup_dedup_read on wazzup_dedup for select to authenticated using (has_cap('settings') or has_cap('view_reports'));
drop policy if exists wazzup_dedup_write on wazzup_dedup;
create policy wazzup_dedup_write on wazzup_dedup for update to authenticated using (has_cap('settings')) with check (has_cap('settings'));

-- Журнал: каждое закрытие (обе сделки, контакт, время).
create table if not exists wazzup_dedup_log (
  closed_lead_id bigint primary key,   -- «Сделка #» — закрыта как дубль
  kept_lead_id bigint not null,        -- «Заявка от (…)» — осталась в работе
  contact_id bigint,
  kept_created_at timestamptz,
  closed_created_at timestamptz,
  gap_seconds int,
  closed_at timestamptz not null default now(),
  error text
);
alter table wazzup_dedup_log enable row level security;
drop policy if exists wazzup_dedup_log_read on wazzup_dedup_log;
create policy wazzup_dedup_log_read on wazzup_dedup_log for select to authenticated using (has_cap('settings') or has_cap('view_reports'));
comment on table wazzup_dedup is 'Автозакрытие дублей Wazzup в amoCRM: включено, порог секунд, id причины «Дубль»';
comment on table wazzup_dedup_log is 'Закрытые дубли Wazzup: «Сделка #» закрыта, «Заявка от» осталась';
