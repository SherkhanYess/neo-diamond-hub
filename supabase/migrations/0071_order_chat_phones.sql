-- Заказ в Битриксе записан на один номер, а переписка идёт с другого (муж / жена). chat_phones — номера чата,
-- найденные вручную; bitrix-hook эту колонку не трогает. Продажа ищет заказ по обоим спискам (владелец 21.12.2026).
alter table b24_deals add column if not exists chat_phones text[];
do $$
declare src text;
begin
  select pg_get_functiondef('sync_pg_sales()'::regprocedure) into src;
  if src not like '%chat_phones%' then
    execute replace(src, 'unnest(b.phones)', 'unnest(coalesce(b.phones, ''{}'') || coalesce(b.chat_phones, ''{}''))');
  end if;
end $$;
-- Алина (10596) — чат мужа, сделка 13060135; Дарина (10580) — чат жениха, обращение cmxsqt1….
update b24_deals b set chat_phones = array[c.phone] from pg_conversations c
 where (b.deal_id = 10596 and c.conversation_id = 'cmxkaaqao02dj0f32v31pufw4')
    or (b.deal_id = 10580 and c.conversation_id = 'cmxsqt1d10fzwtg32h5li197g');
-- Тимур (заказ 10600): был в шоуруме 18.12, встречу не отметили. Без этой строки тег продажи поставил бы её на 21.12.
insert into pg_stage_marks (event_id, tag, stage_name, at, lead_id)
values ('chat-2112:12099759', 'Встреча проведена', 'Встреча состоялась', '2026-12-18 16:12+05', 12099759)
on conflict (event_id) do nothing;
