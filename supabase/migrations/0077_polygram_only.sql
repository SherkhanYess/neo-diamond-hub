-- «Одно обращение — одна строка из Polygram» (владелец 23.12.2026: «мы перешли на Polygram, нахуй в amo
-- отправлять… 2×2 = 4»). С момента integrations.polygram.config.cutover:
--   • хаб не создаёт и не заполняет сделки amo: каждый диалог, начатый клиентом, — строка 'pg:<диалог>';
--   • новый ли это клиент — по прошлым диалогам и сделкам того же человека (как «первая сделка контакта» в amo);
--   • события Meta (CAPI) уходят и по строкам Polygram: номер линии — по каналу, «Диалог 3+» — по pg_messages,
--     покупка — по дате продажи (sale_at, сумма из Битрикса);
--   • заявка с сайта (намёк, формы) не создаёт сделку amo: site_leads → строка хаба (polygram-sync).
-- История до cutover не меняется. Сверка на 17–23.12: новых клиентов 254 (было 259), по дням ±3,
-- с кликом рекламы 155 (было 156).

-- Номер линии WhatsApp по каналу Polygram ('+77766708505'); у «WA Astana» в названии нет цифр.
create or replace function pg_channel_line(p_name text, p_id text) returns text language sql immutable as $$
  select case
    when p_id = 'cmxrom3wy04eitf326bfyf112' or lower(trim(coalesce(p_name, ''))) = 'wa astana' then '+77776908505'
    when p_id = 'cmxjbb6yi026rh232ojprrnk0' or lower(trim(coalesce(p_name, ''))) = 'whatsapp: almaty' then '+77766708505'
    when length(regexp_replace(coalesce(p_name, ''), '\D', '', 'g')) >= 10 then '+' || regexp_replace(p_name, '\D', '', 'g')
  end
$$;

create or replace function pg_conv_line(p_conv text) returns text language sql stable set search_path = public as $$
  select pg_channel_line(channel_name, channel_id) from pg_conversations where conversation_id = p_conv and upper(coalesce(channel_type, '')) = 'WHATSAPP'
$$;

-- Новый ли клиент: у человека (тот же контакт Polygram или телефон) раньше этого диалога не было ни диалога,
-- ни строки хаба, ни сделки amo. Минута запаса — двойная доставка первого сообщения.
create or replace function pg_conv_is_new(p_conv text) returns boolean language sql stable set search_path = public as $$
  select not exists (
           select 1 from pg_conversations c2
            where c2.conversation_id <> c.conversation_id and c2.first_message_at < c.first_message_at - interval '1 minute'
              and (c2.contact_id = c.contact_id or (c.phone is not null and c2.phone = c.phone)))
     and not exists (
           select 1 from deals d
            where d.created_at < c.first_message_at - interval '1 minute'
              and (d.pg_contact_id = c.contact_id or (c.phone is not null and d.wa_phone = c.phone)))
     and not exists (
           select 1 from deals d join amo_contact_phones p on p.contact_id::text = d.contact_id::text
            where c.phone is not null and right(c.phone, 10) = any (p.phones) and d.created_at < c.first_message_at - interval '1 minute')
  from pg_conversations c where c.conversation_id = p_conv
$$;
revoke all on function pg_conv_is_new(text) from public, anon, authenticated;
grant execute on function pg_conv_is_new(text) to service_role;

-- CAPI: этапы сделок amo — как было; строки Polygram — линия по каналу, покупка — по sale_at.
create or replace function capi_candidates(p_since timestamptz, p_stages text[])
returns table (crm_id text, ctwa_clid text, wa_phone text, revenue numeric, stage text, entered_at timestamptz)
language sql stable security definer set search_path = public as $$
  select * from (
    select d.crm_id, d.ctwa_clid,
           case when d.pg_conversation_id is not null then pg_conv_line(d.pg_conversation_id) else d.wa_phone end,
           d.revenue, s.name, e.entered_at
    from deals d
    join deal_stage_events e on e.deal_id = d.id
    join funnel_stages s on s.id = e.stage_id
    where d.ctwa_clid is not null and not coalesce(d.is_ignored, false)
      and s.name = any (p_stages) and e.entered_at >= p_since
      and not exists (select 1 from meta_capi_events x where x.crm_id = d.crm_id and x.stage = s.name and (x.sent_at is not null or x.attempts >= 5))
    union all
    select d.crm_id, d.ctwa_clid, pg_conv_line(d.pg_conversation_id), d.revenue, 'Продажа', d.sale_at
    from deals d
    where d.crm_id like 'pg:%' and d.ctwa_clid is not null and not coalesce(d.is_ignored, false)
      and 'Продажа' = any (p_stages) and d.sale_at >= p_since and coalesce(d.revenue, 0) > 0
      and not exists (select 1 from deal_stage_events e join funnel_stages s on s.id = e.stage_id where e.deal_id = d.id and s.name = 'Продажа')
      and not exists (select 1 from meta_capi_events x where x.crm_id = d.crm_id and x.stage = 'Продажа' and (x.sent_at is not null or x.attempts >= 5))
  ) t
  order by 6
  limit 2000
$$;
revoke all on function capi_candidates(timestamptz, text[]) from public, anon, authenticated;
grant execute on function capi_candidates(timestamptz, text[]) to service_role;

-- «Диалог 3+» по строкам Polygram: переписка — pg_messages (у сделок amo — crm_chat_events, 0052).
create or replace function capi_pg_dialog_candidates(p_since timestamptz)
returns table (crm_id text, ctwa_clid text, wa_phone text, created_at timestamptz, conversation_id text)
language sql stable security definer set search_path = public as $$
  select d.crm_id, d.ctwa_clid, pg_conv_line(d.pg_conversation_id), d.created_at, d.pg_conversation_id
  from deals d
  cross join lateral (select count(*) n, max(m.at) last_in from pg_messages m where m.conversation_id = d.pg_conversation_id and m.dir = 'in') m
  where d.crm_id like 'pg:%' and d.ctwa_clid is not null and not coalesce(d.is_ignored, false)
    and m.n >= 3 and m.last_in >= p_since
    and not exists (select 1 from meta_capi_events x where x.crm_id = d.crm_id and x.stage = 'Диалог 3+' and (x.sent_at is not null or x.attempts >= 5))
  order by m.last_in desc
  limit 300
$$;
revoke all on function capi_pg_dialog_candidates(timestamptz) from public, anon, authenticated;
grant execute on function capi_pg_dialog_candidates(timestamptz) to service_role;

-- Заявки с сайта без amo: всё, что нужно строке хаба, — в site_leads.
alter table site_leads add column if not exists phone text;
alter table site_leads add column if not exists payload jsonb;
alter table site_leads add column if not exists deal_crm_id text;
comment on column site_leads.deal_crm_id is 'Строка хаба заявки после cutover (0077): pg:<диалог шаблона> или site:<id>.';
