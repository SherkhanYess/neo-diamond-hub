-- 0060: «Сумма предоплаты» сделки из amoCRM (поле 428783) — «сумма факт оплат» новых клиентов
-- в листе «Аналитика дохода», в день продажи (владелец 10.12.2026). Пишет amocrm-sync.
alter table deals add column if not exists prepay numeric;
notify pgrst, 'reload schema';
