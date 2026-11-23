-- 0038: эталон ФП ведётся в хабе (владелец 23.11.2026: «хаб — мастер-документ, как с ДДС»).
-- Стартовая версия — эталон Google-таблицы (fin_sheet_etalon, 0037). Дальше правится только в хабе
-- (вкладка «Финансы → Эталон», право finance_owner); dds-sheet отдаёт его скрипту таблицы, и тот
-- пишет ячейки ввода листа «фп планфакт мес» (C/D без формул) и ЦЕЛЬ % блоков месяцев.
create table if not exists fin_etalon (
  id int primary key default 1 check (id = 1),
  inputs jsonb not null,           -- { revenue, pct: {key}, sums: {key}, items: {itemKey: {label, sum}}, sources: {key}, charity_of_dividends }
  months jsonb not null default '{}'::jsonb, -- { 'YYYY-MM': { fundKey: pct } } — ЦЕЛЬ месяца, фиксируется в начале месяца
  updated_at timestamptz not null default now(),
  updated_by uuid references profiles(id)
);
alter table fin_etalon enable row level security;
drop policy if exists fin_etalon_read on fin_etalon;
create policy fin_etalon_read on fin_etalon for select to authenticated using (has_cap('finance'));
drop policy if exists fin_etalon_write on fin_etalon;
create policy fin_etalon_write on fin_etalon for update to authenticated using (has_cap('finance_owner')) with check (has_cap('finance_owner'));
comment on table fin_etalon is 'Эталон ФП (мастер — хаб): ввод владельца + ЦЕЛЬ % месяцев; в Google-таблицу уходит через dds-sheet';
