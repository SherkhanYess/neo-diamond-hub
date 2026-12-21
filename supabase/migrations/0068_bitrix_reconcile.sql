-- Сверка производства Битрикс24 → Polygram каждые 5 минут (21.12.2026): событие вебхука может
-- потеряться, а с 18 по 21.12 они все отклонялись из-за неверного токена. Ключ берём из задания polygram-sync.
select cron.schedule(
  'bitrix-reconcile', '*/5 * * * *',
  (select replace(replace(command, '/functions/v1/polygram-sync', '/functions/v1/bitrix-hook'), '''{}''::jsonb', '''{"reconcile":true}''::jsonb')
     from cron.job where jobname = 'polygram-sync')
);
