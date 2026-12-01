-- 0046_tasks.sql
-- «Задачи» вместо «Журнала решений» (владелец 01.12.2026): доска как в Trello —
-- колонки Сделать → В работе → На проверке → Готово, цветные теги (маркетинг, отдел продаж…),
-- все сотрудники видят и правят задачи друг друга. Журнал переносится карточками; таблица
-- decisions остаётся как есть (история).

create table task_tags (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  color text not null default '#5B6B7F',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  status text not null default 'todo' check (status in ('todo', 'doing', 'review', 'done')),
  position double precision not null default 0,     -- порядок внутри колонки
  owner_id uuid references profiles (id),
  due_date date,
  tag_ids uuid[] not null default '{}',
  checklist jsonb not null default '[]',             -- [{ "text": "...", "done": false }]
  decision_id uuid references decisions (id),        -- перенесено из журнала
  created_by uuid references profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);

create index tasks_status_idx on tasks (status, position);

alter table task_tags enable row level security;
alter table tasks enable row level security;

-- Все вошедшие видят и правят задачи друг друга.
create policy task_tags_all on task_tags for all to authenticated using (true) with check (true);
create policy tasks_all on tasks for all to authenticated using (true) with check (true);

-- Теги по умолчанию.
insert into task_tags (name, color, sort) values
  ('Маркетинг', '#3B6EA8', 1),
  ('Отдел продаж', '#2F7D55', 2),
  ('Финансы', '#B08A1E', 3),
  ('Производство', '#B4532A', 4),
  ('Хаб и сайт', '#7A4FA0', 5);

-- Журнал решений → карточки (дубли с той же гипотезой и датой — одной карточкой).
insert into tasks (title, description, status, position, owner_id, due_date, tag_ids, decision_id, created_by, created_at, done_at)
select
  d.hypothesis,
  concat_ws(E'\n',
    'Из журнала решений: ' || case d.decision_type when 'scale' then 'масштабировать' when 'keep' then 'оставить' when 'change' then 'изменить' else 'остановить' end || '.',
    nullif('Показатель: ' || d.metric_name || coalesce(', цель ' || d.metric_target::text, ''), 'Показатель: '),
    'Итог: ' || case d.outcome when 'worked' then 'сработало' when 'partial' then 'частично' when 'failed' then 'не сработало' end || coalesce(' (было ' || d.metric_before::text || ', стало ' || d.metric_after::text || ')', '') || '.',
    nullif(d.outcome_comment, '')
  ),
  case when d.outcome is null then 'review' else 'done' end,
  row_number() over (order by d.created_at),
  d.owner_id,
  d.check_date,
  array[(select id from task_tags where name = case
    when d.hypothesis ilike '%лид-центр%' then 'Отдел продаж'
    when d.hypothesis ilike '%страниц%' then 'Хаб и сайт'
    else 'Маркетинг' end)],
  d.id,
  d.created_by,
  d.created_at,
  case when d.outcome is not null then coalesce(d.check_date::timestamptz, d.created_at) end
from (
  select distinct on (hypothesis, check_date) * from decisions order by hypothesis, check_date, created_at
) d;

-- Задачи из «Плана маркетинга на декабрь 2026».
with t as (select name, id from task_tags)
insert into tasks (title, description, status, position, due_date, tag_ids, checklist) values
  ('Тратить бюджет по плану',
   'В неделю: WhatsApp Алматы 350 тыс, WhatsApp Астана 350 тыс, профиль 350 тыс, сайт-каталог 115 тыс. Отклонение больше 20% — сразу сообщать. На неделе 27.11 WhatsApp получил в 3–6 раз меньше плана.',
   'todo', 1, '2026-12-03', array[(select id from t where name = 'Маркетинг')], '[]'),
  ('Возраст 22–50 во всех группах объявлений',
   'Advantage+ аудитория выключена. Новые и перезапущенные группы — только так. До 30.11 шло до 65 лет: 27% бюджета уходило на 55+.',
   'todo', 2, '2026-12-02', array[(select id from t where name = 'Маркетинг')], '[]'),
  ('Сегмент и город в названии каждой кампании',
   'Например: «Neo · Подарок · WhatsApp · Алматы». Иначе хаб не посчитает, что окупилось.',
   'todo', 3, '2026-12-03', array[(select id from t where name = 'Маркетинг')], '[]'),
  ('Свой текст первого сообщения у каждого оффера',
   'Помолвка — «Хочу кольцо для предложения», подарок — «Хочу подобрать подарок». По нему видно сегмент ещё до квалификации.',
   'todo', 4, '2026-12-05', array[(select id from t where name = 'Маркетинг'), (select id from t where name = 'Хаб и сайт')], '[]'),
  ('Креативы «Подарок» для рекламы в WhatsApp',
   'Оффер: «Подарок к Новому году, который она будет носить каждый день — подберём по её вкусу и успеем до 31 декабря». Он, 28–50. Серьги, подвески, браслеты. Первое сообщение: «Хочу подобрать подарок». 50% бюджета WhatsApp.',
   'todo', 5, '2026-12-05', array[(select id from t where name = 'Маркетинг')],
   '[{"text":"Повод и срок — «успей к Новому году»","done":false},{"text":"«Не знаешь, что подарить — поможем»","done":false},{"text":"Её реакция, когда открывает подарок","done":false}]'),
  ('Креативы «Помолвка» для рекламы в WhatsApp',
   'Оффер: «Кольцо для предложения — подберём модель и размер, сделаем к вашей дате». Он, 23–38. Первое сообщение: «Хочу кольцо для предложения». 50% бюджета WhatsApp.',
   'todo', 6, '2026-12-08', array[(select id from t where name = 'Маркетинг')],
   '[{"text":"Одна модель крупно — «узнай стоимость и срок»","done":false},{"text":"Страх ошибиться — «поможем угадать её стиль и размер»","done":false},{"text":"Дата — «успеем к вашему предложению»","done":false}]'),
  ('Реклама на профиль: отзывы клиентов и украшения',
   'Отзывы: пара после предложения, муж о подарке, примерка в шоуруме. Украшения: одна вещь крупно, в движении. Судим по продажам с профиля (≥ 19 млн за месяц), не по цене перехода.',
   'todo', 7, '2026-12-08', array[(select id from t where name = 'Маркетинг')], '[]'),
  ('Кампания на сайт: оптимизация на заявку, а не на клики',
   'Проверить цель кампании сайта-каталога. Если события заявки на сайте нет — сообщить, настроим.',
   'todo', 8, '2026-12-04', array[(select id from t where name = 'Маркетинг'), (select id from t where name = 'Хаб и сайт')], '[]'),
  ('Астана: источник «Реклама → WhatsApp» каждой заявке с рекламы',
   'Сейчас ставят в основном купившим — из-за этого ROAS Астаны считается неточно.',
   'todo', 9, '2026-12-03', array[(select id from t where name = 'Отдел продаж')], '[]'),
  ('Задача клиента в amoCRM — каждому квал-лиду',
   'Предложение / подарок / для себя. По ней считаем окупаемость сегментов.',
   'todo', 10, '2026-12-03', array[(select id from t where name = 'Отдел продаж')], '[]'),
  ('Обзвон: возраст и «для кого покупаете»',
   'Записывать возраст (до 30 / 30–45 / 45+) пишущих и купивших. Спрашивать «для кого покупаете» — проверить, не сырга салу ли это (свекровь ищет серьги для невестки).',
   'todo', 11, '2026-12-14', array[(select id from t where name = 'Отдел продаж')], '[]'),
  ('Подключить Conversions API',
   'Передавать в Meta квал-лиды и продажи, чтобы алгоритм искал покупателей, а не пишущих.',
   'todo', 12, '2026-12-10', array[(select id from t where name = 'Маркетинг'), (select id from t where name = 'Хаб и сайт')],
   '[{"text":"ID набора данных (пикселя) из Events Manager","done":false},{"text":"Токен Conversions API — создаёт владелец","done":false},{"text":"Политика конфиденциальности: передача данных рекламным сервисам","done":false}]'),
  ('Проверка 10.12: расход, ROAS, возраст',
   'Расход против плана, ROAS по каналам, доля 55+ с 1 декабря. Исправить перекосы.',
   'todo', 13, '2026-12-10', array[(select id from t where name = 'Маркетинг')], '[]'),
  ('Решение 17.12: помолвка и подарок 50/50 или 70/30',
   'Если ROAS подарка ниже 220%, а помолвки выше — переложить 70/30 в пользу помолвки.',
   'todo', 14, '2026-12-17', array[(select id from t where name = 'Маркетинг')], '[]'),
  ('Решение 24.12: бюджет на январь',
   'Профиль ≥ 19 млн продаж — оставляем 1,5 млн, иначе 0,7–1,2. Сайт ≥ 5 млн — оставляем, иначе выключаем. Астана +200 тыс при ROAS 400%+. Подарок после Нового года — 20–30%.',
   'todo', 15, '2026-12-24', array[(select id from t where name = 'Маркетинг')], '[]');
