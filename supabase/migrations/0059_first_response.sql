-- 0059: скорость первого ответа отдела продаж (владелец 09.12.2026).
-- Правило владельца: рабочее окно 10:00–21:00 по Алматы. Клиент написал до 10:00 или после 21:00 —
-- отсчёт с 10:00 ближайшего утра; ответили раньше этого утра — 0 мин.
-- Ответ = первое исходящее человека после первого входящего клиента. Автоответ Wazzup
-- («Здравствуйте! Спасибо, что написали. Мы скоро ответим.», отправитель whatsappWZ) приходит
-- через 0–2 с после входящего — его не считаем ответом, время бота — отдельно (bot_reply_at).
-- У Kelesu автоответа нет: приветствие «меня зовут …» отправляет менеджер шаблоном (имена разные,
-- бывает через минуты), ночью быстрых ответов нет. Переписка двойника Wazzup (тот же контакт, ±60 с,
-- не считаемая) — к считаемой, как в 0052. Пересчитывает amocrm-sync для сделок с новыми сообщениями.
alter table deals add column if not exists first_in_at timestamptz;              -- первое сообщение клиента
alter table deals add column if not exists first_reply_at timestamptz;           -- первый ответ человека
alter table deals add column if not exists bot_reply_at timestamptz;             -- автоответ (Wazzup)
alter table deals add column if not exists first_response_sec int;               -- рабочие секунды до ответа
alter table deals add column if not exists first_response_offhours boolean;      -- клиент написал вне 10–21

create or replace function refresh_first_response(p_since timestamptz)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with touched as (
    select distinct lead_id from crm_chat_events where at >= p_since
  ), tdeals as (
    select d.id, d.contact_id, d.is_ignored from deals d
    where d.crm_id ~ '^\d+$' and d.crm_id::bigint in (select lead_id from touched)
  ), cand as (
    select d.id, d.contact_id, d.created_at, d.crm_id::bigint lead_id from deals d
    where not coalesce(d.is_ignored, false) and d.crm_id ~ '^\d+$'
      and (d.id in (select id from tdeals)
           or d.contact_id in (select contact_id from tdeals where is_ignored and contact_id is not null))
  ), chats as (
    select c.id deal_id, c.lead_id from cand c
    union all
    select c.id, t.crm_id::bigint from cand c join deals t
      on t.contact_id = c.contact_id and t.is_ignored and t.id <> c.id and t.crm_id ~ '^\d+$'
     and abs(extract(epoch from t.created_at - c.created_at)) <= 60
  ), e as (
    select ch.deal_id, ev.at, ev.dir, ev.origin,
      max(ev.at) filter (where ev.dir = 'in') over (partition by ch.deal_id order by ev.at, ev.id) last_in
    from chats ch join crm_chat_events ev on ev.lead_id = ch.lead_id
  ), b as (
    select e.*, (e.dir = 'out' and e.origin = 'com.wazzup24.wz' and e.last_in is not null
                 and e.at - e.last_in < interval '3 seconds') bot
    from e
  ), fi as (
    select deal_id, min(at) filter (where dir = 'in') first_in from b group by deal_id
  ), o as (
    select b.deal_id, fi.first_in,
      min(b.at) filter (where b.dir = 'out' and b.at >= fi.first_in and not b.bot) human,
      min(b.at) filter (where b.dir = 'out' and b.at >= fi.first_in and b.bot) botr
    from b join fi using (deal_id)
    group by b.deal_id, fi.first_in
  ), w as (
    select o.*, (o.first_in at time zone 'Asia/Almaty') loc from o
  ), agg as (
    select c.id, w.first_in, w.human, w.botr,
      case when w.first_in is null then null
           else w.loc::time < time '10:00' or w.loc::time >= time '21:00' end offh,
      case when w.human is null then null
           else greatest(0, extract(epoch from w.human - (
             case when w.loc::time < time '10:00' then (w.loc::date + time '10:00') at time zone 'Asia/Almaty'
                  when w.loc::time >= time '21:00' then (w.loc::date + 1 + time '10:00') at time zone 'Asia/Almaty'
                  else w.first_in end)))::int end sec
    from cand c left join w on w.deal_id = c.id
  )
  update deals d set first_in_at = agg.first_in, first_reply_at = agg.human, bot_reply_at = agg.botr,
    first_response_offhours = agg.offh, first_response_sec = agg.sec,
    first_response_minutes = case when agg.sec is null then null else round(agg.sec / 60.0)::int end
  from agg
  where d.id = agg.id
    and (d.first_in_at is distinct from agg.first_in or d.first_reply_at is distinct from agg.human
         or d.bot_reply_at is distinct from agg.botr or d.first_response_sec is distinct from agg.sec
         or d.first_response_offhours is distinct from agg.offh);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function refresh_first_response(timestamptz) from public, anon, authenticated;
grant execute on function refresh_first_response(timestamptz) to service_role;

notify pgrst, 'reload schema';
