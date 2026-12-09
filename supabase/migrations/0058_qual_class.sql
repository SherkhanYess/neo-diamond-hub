-- 0058: класс квала А/Б (владелец 09.12.2026) — по полю amoCRM «Когда нужно» (420035, обязательно на
-- «Квалифицирован»): А — срочно / 14 дней / месяц, Б — «В течение 3-х месяцев». Дальше 3 месяцев — не квал.
-- Значение пишет amocrm-sync; класс считает src/lib/v2/qualClass.js. ad_touches отдаёт его для касаний.
alter table deals add column if not exists qual_when text;
comment on column deals.qual_when is 'Поле amoCRM «Когда нужно» (срок покупки) — класс квала А/Б';
drop function if exists ad_touches(timestamptz, timestamptz);
create or replace function ad_touches(p_from timestamptz, p_to timestamptz)
returns table (deal_id uuid, crm_id text, ad_id text, at timestamptz, kind text, prev_msg_at timestamptz,
  reply_at timestamptz, dialog_at timestamptz, qual_at timestamptz, set_at timestamptz, held_at timestamptz, qual_when text)
language sql stable security definer set search_path = public as $$
  -- security definer: под RLS (построчные has_cap по deals / чатам) запрос не укладывается в таймаут;
  -- доступ проверяем один раз — как у чтения отчётов.
  with inq as (
    select i.lead_id, i.ad_id, min(i.at) at from crm_inquiries i
    where i.ad_id is not null and i.at >= p_from - interval '7 days' and i.at < p_to
    group by i.lead_id, i.ad_id, date_trunc('hour', i.at)
  ), cand as (
    select d.id deal_id, d.crm_id, d.contact_id, inq.ad_id, inq.at, 'return'::text kind
    from inq join deals d on d.crm_id = inq.lead_id::text
    where (has_cap('view_reports') or has_cap('settings')) and inq.at > d.created_at + interval '10 minutes' and not coalesce(d.is_ignored, false) and not coalesce(d.is_repeat, false)
    union all
    select d.id, d.crm_id, d.contact_id, d.ad_id, d.created_at, 'repeat_deal'
    from deals d
    where (has_cap('view_reports') or has_cap('settings')) and d.ad_id is not null and d.is_unique = false and not coalesce(d.is_ignored, false) and not coalesce(d.is_repeat, false)
      and d.created_at >= p_from - interval '7 days' and d.created_at < p_to and d.crm_id ~ '^\d+$'
  )
  select c.deal_id, c.crm_id, c.ad_id, c.at, c.kind, pm.prev_msg_at, dl.reply_at, dl.dialog_at,
    (select min(s.entered_at) from deal_stage_events s join funnel_stages f on f.id = s.stage_id
      where s.deal_id = c.deal_id and f.is_qualification and s.entered_at >= c.at - interval '2 minutes') qual_at,
    (select min(s.entered_at) from deal_stage_events s join funnel_stages f on f.id = s.stage_id
      where s.deal_id = c.deal_id and f.name = 'Встреча назначена' and s.entered_at >= c.at - interval '2 minutes') set_at,
    (select min(s.entered_at) from deal_stage_events s join funnel_stages f on f.id = s.stage_id
      where s.deal_id = c.deal_id and f.name = 'Встреча состоялась' and s.entered_at >= c.at - interval '2 minutes') held_at,
    (select d2.qual_when from deals d2 where d2.id = c.deal_id) qual_when
  from cand c
  -- Последнее сообщение человека (все его сделки по контакту) за 7 дней до касания.
  cross join lateral (
    select array_agg(t.crm_id::bigint) ids from deals t
    where t.crm_id ~ '^\d+$' and (t.id = c.deal_id or (c.contact_id is not null and t.contact_id = c.contact_id))
  ) p
  cross join lateral (
    select max(e.at) prev_msg_at from crm_chat_events e
    where e.lead_id = any (p.ids) and e.at >= c.at - interval '7 days' and e.at < c.at - interval '5 minutes'
  ) pm
  -- Ответ и диалог 3+ после касания (правило dialogOf: первое сообщение клиента не считается,
  -- подряд идущие = 1 ответ; ответил — входящее строго позже нашего первого сообщения).
  cross join lateral (
    select min(x.at) filter (where x.dir = 'in' and x.at > x.first_out) reply_at,
           min(x.at) filter (where x.rr = 3) dialog_at
    from (
      select y.*, count(*) filter (where y.dir = 'in' and y.prev = 'out') over (order by y.at, y.id) rr
      from (
        select e.at, e.id, e.dir, lag(e.dir) over (order by e.at, e.id) prev,
          min(e.at) filter (where e.dir = 'out') over () first_out
        from crm_chat_events e where e.lead_id = c.crm_id::bigint and e.at >= c.at - interval '2 minutes'
      ) y
    ) x
  ) dl
  where c.at >= p_from - interval '7 days'
$$;
revoke all on function ad_touches(timestamptz, timestamptz) from public, anon;
grant execute on function ad_touches(timestamptz, timestamptz) to authenticated;

notify pgrst, 'reload schema';
