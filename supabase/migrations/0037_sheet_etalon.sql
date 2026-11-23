-- 0037: эталон ФП — из Google-таблицы (решение владельца 23.11.2026: «принципы берутся из таблицы»).
-- Скрипт таблицы («ДДС из хаба», syncFp) раз в час отправляет сюда лист «фп планфакт мес»:
-- строки эталона (A название, B откуда факт, C сумма, D процент) и проценты ЦЕЛИ каждого месяца.
-- Хаб по нему считает ФП план/факт и оклады в ДДС; свой расчёт эталона (fin_levels) — только подсказка.
create table if not exists fin_sheet_etalon (
  id int primary key default 1 check (id = 1),
  data jsonb not null,            -- { rows: [{ row, label, source, sum, pct }], months: { 'YYYY-MM': { row: pct } } }
  updated_at timestamptz not null default now()
);
alter table fin_sheet_etalon enable row level security;
drop policy if exists fin_sheet_etalon_finance on fin_sheet_etalon;
create policy fin_sheet_etalon_finance on fin_sheet_etalon for select to authenticated using (has_cap('finance'));
comment on table fin_sheet_etalon is 'Эталон ФП из Google-таблицы (лист «фп планфакт мес»); пишет Edge Function dds-sheet (POST kind=etalon)';
