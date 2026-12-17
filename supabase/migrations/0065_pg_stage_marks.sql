-- Этапы из тегов Polygram (владелец 17.12.2026): менеджеры с 13.12 ставят этапы тегами категории
-- «Первичная продажа», а в amo многие не доходят — хаб недосчитывал квалы, встречи и продажи.
-- polygram-sync переводит события tag.added в отметки; amocrm-sync вливает их в этапы сделки amo
-- как переходы, обращениям Polygram без amo этапы пишет сам polygram-sync.
create table if not exists pg_stage_marks (
  event_id   text primary key,          -- id события вебхука (pg_events.id)
  contact_id text,
  tag        text not null,
  stage_name text not null,             -- этап хаба (funnel_stages.name)
  at         timestamptz not null,      -- когда поставили тег
  lead_id    bigint,                    -- сделка amo
  pg_crm_id  text,                      -- или обращение Polygram без amo ('pg:<диалог>')
  backfill   boolean not null default false, -- ночная пачка задним числом — не считается
  applied_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pg_stage_marks_lead on pg_stage_marks (lead_id);
create index if not exists pg_stage_marks_pending on pg_stage_marks (applied_at) where applied_at is null;
alter table pg_stage_marks enable row level security;

update integrations
   set config = jsonb_set(coalesce(config, '{}'::jsonb), '{marks}', '{"enabled": true, "since": "2026-12-13T00:00:00Z"}'::jsonb, true)
 where key = 'polygram' and not (config ? 'marks');
