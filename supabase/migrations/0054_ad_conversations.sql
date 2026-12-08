-- 0054: «начатые переписки» Meta по объявлению за день (messaging_conversation_started_7d) — владелец 09.12.2026.
-- Нужны, чтобы засчитать рекламе тех, кто кликнул и написал позже через профиль или сайт:
-- переписки Meta − лиды хаба с этим ad_id (adAssist.js). Атрибуция — как в Ads Manager (настройка группы),
-- день — день переписки (action_report_time = conversion).
alter table ad_daily_stats add column if not exists conversations int not null default 0;
