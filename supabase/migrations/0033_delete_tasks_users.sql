-- 0033: удаление и редактирование клиентских задач и пользователей (просьба владельца 19.11.2026).
--
-- Задачи. amoCRM связывает «Повод» со задачей по НАЗВАНИЮ (integrations.amocrm.config:
-- occasion_task, brand_task). Поэтому переименование задачи переименовывает её и в этой
-- связке (триггер), а удаление задачи, которая уже есть в сделках и планах, переносит её
-- в другую задачу того же бренда (или «без задачи»): сделки — целиком, строки планов —
-- склеиваются так, что выручка, заказы и бюджет плана не меняются.
--
-- Пользователи. Менеджер в amoCRM находится по email. Прежние email сохраняются
-- (profiles.email_aliases), чтобы после смены email или удаления сделки не потеряли менеджера.
-- Удалённый пользователь с историей (сделки, планы, журнал) не стирается: вход закрыт,
-- email освобождён, из списков скрыт (deleted_at). Без истории — удаляется полностью
-- (edge function manage-user).

alter table profiles add column if not exists email_aliases text[] not null default '{}';
alter table profiles add column if not exists deleted_at timestamptz;

-- Email и последний вход — для экрана «Пользователи» (auth.users закрыт для клиента).
create or replace function admin_user_emails()
returns table (id uuid, email text, last_sign_in_at timestamptz)
language sql
security definer
set search_path = public, auth
stable
as $$
  select u.id, u.email::text, u.last_sign_in_at
  from auth.users u
  where has_cap('settings')
$$;
revoke all on function admin_user_emails() from public, anon;
grant execute on function admin_user_emails() to authenticated;

-- Название задачи в связке amoCRM: old → new (new null — убрать из связки).
create or replace function amo_task_rename(p_old text, p_new text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  k text;
begin
  foreach k in array array['occasion_task', 'brand_task'] loop
    update integrations i
    set config = jsonb_set(
      i.config,
      array[k],
      coalesce(
        (
          select jsonb_object_agg(e.key, case when lower(trim(e.value #>> '{}')) = lower(trim(p_old)) then to_jsonb(p_new) else e.value end)
          from jsonb_each(i.config -> k) e
          where p_new is not null or lower(trim(e.value #>> '{}')) <> lower(trim(p_old))
        ),
        '{}'::jsonb
      )
    )
    where i.key = 'amocrm' and jsonb_typeof(i.config -> k) = 'object';
  end loop;
end;
$$;
revoke all on function amo_task_rename(text, text) from public, anon, authenticated;

create or replace function client_tasks_rename_amo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if lower(trim(new.name)) <> lower(trim(old.name)) then
    perform amo_task_rename(old.name, new.name);
  end if;
  return new;
end;
$$;
drop trigger if exists client_tasks_rename_amo on client_tasks;
create trigger client_tasks_rename_amo after update of name on client_tasks
for each row execute function client_tasks_rename_amo();

-- Удалить задачу; её сделки и строки планов — в p_target (null — без задачи, строки планов удаляются).
create or replace function delete_client_task(p_id uuid, p_target uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t client_tasks;
  tg client_tasks;
  n_deals int;
  n_plans int;
  l plan_task_lines;
  tl plan_task_lines;
  ra numeric;
  rb numeric;
begin
  if not has_cap('settings') then
    raise exception 'Недостаточно прав';
  end if;
  select * into t from client_tasks where id = p_id;
  if not found then
    raise exception 'Задача не найдена';
  end if;
  if p_target is not null then
    select * into tg from client_tasks where id = p_target;
    if not found or tg.brand_id <> t.brand_id or tg.id = t.id then
      raise exception 'Перенести можно только в другую задачу того же бренда';
    end if;
  end if;

  update deals set client_task_id = p_target where client_task_id = p_id;
  get diagnostics n_deals = row_count;
  select count(*) into n_plans from (
    select plan_id from plan_task_lines where client_task_id = p_id
    union select plan_id from plan_source_lines where client_task_id = p_id
  ) x;

  if p_target is not null then
    for l in select * from plan_task_lines where client_task_id = p_id loop
      select * into tl from plan_task_lines where plan_id = l.plan_id and client_task_id = p_target;
      if not found then
        update plan_task_lines set client_task_id = p_target where id = l.id;
        update plan_source_lines set client_task_id = p_target where plan_id = l.plan_id and client_task_id = p_id;
        continue;
      end if;
      -- В плане есть обе задачи — склеиваем: выручка складывается, доли источников
      -- пересчитываются от новой выручки, бюджет фиксируется суммой (как был), чек — по заказам.
      ra := coalesce(l.target_revenue, 0);
      rb := coalesce(tl.target_revenue, 0);
      drop table if exists _merge;
      create temp table _merge on commit drop as
      with src as (
        select s.*, case when s.client_task_id = p_id then ra else rb end as task_rev,
               case when s.client_task_id = p_id then l.ad_budget_pct else tl.ad_budget_pct end as task_pct
        from plan_source_lines s
        where s.plan_id = l.plan_id and s.client_task_id in (p_id, p_target)
      )
      select demand_source_id,
             sum(task_rev * revenue_share / 100) as rev,
             sum(case when avg_check > 0 then task_rev * revenue_share / 100 / avg_check else 0 end) as ord,
             sum(coalesce(ad_budget, task_rev * revenue_share / 100 * task_pct / 100)) as budget,
             (array_agg(owner_id order by (client_task_id = p_target) desc))[1] as owner_id
      from src group by demand_source_id;
      delete from plan_source_lines where plan_id = l.plan_id and client_task_id in (p_id, p_target);
      insert into plan_source_lines (plan_id, client_task_id, demand_source_id, revenue_share, avg_check, ad_budget, owner_id)
      select l.plan_id, p_target, c.demand_source_id,
             case when ra + rb > 0 then c.rev / (ra + rb) * 100 else 0 end,
             case when c.ord > 0 then c.rev / c.ord else 0 end,
             c.budget, c.owner_id
      from _merge c;
      update plan_task_lines
      set target_revenue = ra + rb,
          ad_budget_pct = case when ra + rb > 0 then (ra * l.ad_budget_pct + rb * tl.ad_budget_pct) / (ra + rb) else tl.ad_budget_pct end
      where id = tl.id;
      delete from plan_task_lines where id = l.id;
    end loop;
  end if;
  delete from plan_source_lines where client_task_id = p_id;
  delete from plan_task_lines where client_task_id = p_id;

  perform amo_task_rename(t.name, tg.name);
  delete from client_tasks where id = p_id;
  insert into audit_log (actor_id, entity, entity_id, action, diff)
  values (auth.uid(), 'client_tasks', p_id, 'delete', jsonb_build_object('name', t.name, 'moved_to', tg.name, 'deals', n_deals, 'plans', n_plans));
  return jsonb_build_object('deals', n_deals, 'plans', n_plans);
end;
$$;
revoke all on function delete_client_task(uuid, uuid) from public, anon;
grant execute on function delete_client_task(uuid, uuid) to authenticated;
