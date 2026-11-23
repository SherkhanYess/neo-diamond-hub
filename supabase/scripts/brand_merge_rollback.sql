-- ОТКАТ слияния брендов 0039 (taena → Neo Diamond). НЕ применять без решения владельца.
-- Возвращает прежние значения из brand_merge_backup и снимает перевод новых данных.
-- Сделки, созданные после слияния, остаются в Neo Diamond (у них нет прежнего бренда).
begin;

drop trigger if exists aa_brand_merge on deals;
drop trigger if exists aa_brand_merge on ad_entities;
drop trigger if exists aa_brand_merge on spend_entries;
drop trigger if exists aa_brand_merge on ig_daily_stats;

update deals d set
  brand_id = (b.old->>'brand_id')::uuid,
  client_task_id = (b.old->>'client_task_id')::uuid,
  demand_source_id = (b.old->>'demand_source_id')::uuid,
  converter_id = (b.old->>'converter_id')::uuid
from brand_merge_backup b where b.tbl = 'deals' and b.row_id = d.id::text;

update ad_entities a set
  brand_id = (b.old->>'brand_id')::uuid,
  demand_source_id = (b.old->>'demand_source_id')::uuid,
  converter_id = (b.old->>'converter_id')::uuid
from brand_merge_backup b where b.tbl = 'ad_entities' and b.row_id = a.id::text;

update ig_daily_stats s set brand_id = (b.old->>'brand_id')::uuid
from brand_merge_backup b where b.tbl = 'ig_daily_stats' and b.row_id = s.ig_user_id || '|' || s.day;

update spend_entries s set
  brand_id = (b.old->>'brand_id')::uuid,
  demand_source_id = (b.old->>'demand_source_id')::uuid,
  converter_id = (b.old->>'converter_id')::uuid
from brand_merge_backup b where b.tbl = 'spend_entries' and b.row_id = s.id::text;

update plans p set brand_id = (b.old->>'brand_id')::uuid from brand_merge_backup b where b.tbl = 'plans' and b.row_id = p.id::text;
update plan_task_lines l set client_task_id = (b.old->>'client_task_id')::uuid from brand_merge_backup b where b.tbl = 'plan_task_lines' and b.row_id = l.id::text;
update plan_source_lines l set client_task_id = (b.old->>'client_task_id')::uuid, demand_source_id = (b.old->>'demand_source_id')::uuid
from brand_merge_backup b where b.tbl = 'plan_source_lines' and b.row_id = l.id::text;
update plan_converter_lines l set converter_id = (b.old->>'converter_id')::uuid from brand_merge_backup b where b.tbl = 'plan_converter_lines' and b.row_id = l.id::text;

update utm_rules u set brand_id = (b.old->>'brand_id')::uuid, converter_id = (b.old->>'converter_id')::uuid, is_archived = (b.old->>'is_archived')::boolean
from brand_merge_backup b where b.tbl = 'utm_rules' and b.row_id = u.id::text;
update client_tasks t set brand_id = (b.old->>'brand_id')::uuid, is_archived = (b.old->>'is_archived')::boolean
from brand_merge_backup b where b.tbl = 'client_tasks' and b.row_id = t.id::text;
update demand_sources t set is_archived = (b.old->>'is_archived')::boolean from brand_merge_backup b where b.tbl = 'demand_sources' and b.row_id = t.id::text;
update converters t set is_archived = (b.old->>'is_archived')::boolean from brand_merge_backup b where b.tbl = 'converters' and b.row_id = t.id::text;
update integrations i set config = b.old from brand_merge_backup b where b.tbl = 'integrations' and b.row_id = i.key;

update brands set merged_into = null, is_archived = false where id = '20000000-0000-0000-0000-000000000002';

commit;
