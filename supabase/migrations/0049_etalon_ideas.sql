-- 0049_etalon_ideas.sql
-- Эталон = идея (сессия «Маркетолог», 02.12.2026): одна строка реестра — несколько публикаций одного
-- сценария (перезаливки, свежая съёмка). З и К — по всей идее. permalink остаётся главной публикацией.

alter table creative_etalons add column permalinks text[] not null default '{}';
update creative_etalons set permalinks = array[permalink] where permalink is not null and permalinks = '{}';

create or replace function promote_etalon(p jsonb)
returns creative_etalons
language plpgsql
security invoker
as $$
declare
  new_row creative_etalons;
  task uuid := nullif(p->>'client_task_id', '')::uuid;
  links text[] := coalesce(array(select jsonb_array_elements_text(p->'permalinks')), '{}');
begin
  if cardinality(links) = 0 and nullif(p->>'permalink', '') is not null then links := array[p->>'permalink']; end if;
  insert into creative_etalons (brand_id, converter_id, client_task_id, permalink, permalinks, ad_external_ids, title, cpl, cpl_kind, cpq,
    period_from, period_to, stats, since, reason, status, created_by)
  values ((p->>'brand_id')::uuid, (p->>'converter_id')::uuid, task, coalesce(nullif(p->>'permalink', ''), links[1]), links,
    coalesce(array(select jsonb_array_elements_text(p->'ad_external_ids')), '{}'), p->>'title',
    nullif(p->>'cpl', '')::numeric, coalesce(p->>'cpl_kind', 'lead'), nullif(p->>'cpq', '')::numeric,
    nullif(p->>'period_from', '')::date, nullif(p->>'period_to', '')::date, coalesce(p->'stats', '{}'),
    coalesce(nullif(p->>'since', '')::date, current_date), coalesce(p->>'reason', ''), 'replaced', auth.uid())
  returning * into new_row;
  update creative_etalons set status = 'replaced', replaced_at = now(), replaced_by = new_row.id
    where brand_id = new_row.brand_id and converter_id = new_row.converter_id
      and coalesce(client_task_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(task, '00000000-0000-0000-0000-000000000000'::uuid)
      and status = 'active' and id <> new_row.id;
  update creative_etalons set status = 'active' where id = new_row.id returning * into new_row;
  return new_row;
end;
$$;
