-- Владелец 21.12.2026 («Да внеси»): встречи, найденные в переписках и не отмеченные в учёте,
-- и ночные отметки Polygram, которые раньше не считались (backfill = true).
-- Дата встречи — по переписке. pg_stage_marks переживает пересборку этапов amocrm-sync.

-- 1. Клиенты, с которыми первыми переписывались мы (до этого звонок): обращения без сделки amo.
insert into deals (crm_id, pg_conversation_id, pg_contact_id, brand_id, created_at, utm_source, utm_medium, wa_phone, is_repeat, is_unique, is_ignored)
select 'pg:' || c.conversation_id, c.conversation_id, c.contact_id, b.id, c.first_message_at, 'none', 'whatsapp', c.phone, false, true, false
  from pg_conversations c cross join (select id from brands where slug = 'neodiamond') b
 where c.conversation_id in ('cmxrlgzh0032etg326nb3u0a2', 'cmxu6ew2b00pub9325l6jnbq3')
on conflict (crm_id) do nothing;

update pg_stage_marks m
   set pg_crm_id = 'pg:' || c.conversation_id, applied_at = null
  from pg_conversations c
 where c.contact_id = m.contact_id and m.lead_id is null and m.pg_crm_id is null
   and c.conversation_id in ('cmxrlgzh0032etg326nb3u0a2', 'cmxu6ew2b00pub9325l6jnbq3');

-- 2. Остальные десять встреч.
insert into pg_stage_marks (event_id, tag, stage_name, at, lead_id, pg_crm_id)
values
  ('chat-2112:12919351', 'Встреча проведена', 'Встреча состоялась', '2026-12-05 12:55+05', 12919351, null),
  ('chat-2112:12938363', 'Встреча проведена', 'Встреча состоялась', '2026-12-06 14:24+05', 12938363, null),
  ('chat-2112:12962025', 'Встреча проведена', 'Встреча состоялась', '2026-12-12 12:42+05', 12962025, null),
  ('chat-2112:13045167', 'Встреча проведена', 'Встреча состоялась', '2026-12-13 17:40+05', 13045167, null),
  ('chat-2112:cmxltv70v02udjy32zy0bf1ce', 'Встреча проведена', 'Встреча состоялась', '2026-12-13 18:39+05', null, 'pg:cmxltv70v02udjy32zy0bf1ce'),
  ('chat-2112:cmxskz2h00dcbtg32vxmt0f0k', 'Встреча проведена', 'Встреча состоялась', '2026-12-18 11:30+05', null, 'pg:cmxskz2h00dcbtg32vxmt0f0k'),
  ('chat-2112:cmxsqt1d10fzwtg32h5li197g', 'Встреча проведена', 'Встреча состоялась', '2026-12-18 14:12+05', null, 'pg:cmxsqt1d10fzwtg32h5li197g'),
  ('chat-2112:12819579', 'Встреча проведена', 'Встреча состоялась', '2026-12-19 14:40+05', 12819579, null),
  ('chat-2112:12878117', 'Встреча проведена', 'Встреча состоялась', '2026-12-19 14:34+05', 12878117, null),
  ('chat-2112:13031431', 'Встреча проведена', 'Встреча состоялась', '2026-12-19 21:26+05', 13031431, null)
on conflict (event_id) do nothing;

-- 3. Ночные отметки: с полуночи до 06:00 — прошедший рабочий день (как markAt в polygramHub.js).
update pg_stage_marks
   set backfill = false, applied_at = null,
       at = case when extract(hour from at at time zone 'Asia/Almaty') < 6
                 then (date_trunc('day', at at time zone 'Asia/Almaty') - interval '1 minute') at time zone 'Asia/Almaty'
                 else at end
 where backfill;
