-- Run only against a disposable, local cluster.
\set ON_ERROR_STOP on
do $$ begin
  if inet_server_addr() is not null or current_database() <> 'video_original_test' then
    raise exception 'Expected local Unix socket video_original_test';
  end if;
end $$;
begin;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users values(gen_random_uuid());
create table projects (id uuid primary key, user_id uuid references auth.users);
insert into projects select gen_random_uuid(), id from auth.users;
create table snapshots(id text primary key, project_id uuid references projects, type text,
  video_meta jsonb, created_at timestamptz default now());
create table project_animations(id uuid primary key,project_id uuid references projects, status text,
  video_url text, piapi_task_id text, created_at timestamptz default now());
insert into snapshots(id,project_id,type,video_meta)
select 'legacy-' || suffix, id,'video',jsonb_build_object('status','completed','taskId','job','videoUrl',
  'https://files.evolink.ai/ab/videos/2026/12/29/a.mp4'||suffix)
from projects cross join (values(''),('?token=private')) t(suffix);
insert into project_animations(id, project_id, status, video_url, piapi_task_id)
select gen_random_uuid(), id,'completed','https://files.evolink.ai/ab/videos/2026/12/29/a.mp4','job' from projects;
\ir ../migrations/20261230170000_video_original_transfers.sql
grant select on projects, snapshots, project_animations to service_role;
set local role service_role;
select recover_video_original_transfers();
update video_original_transfers set stored_at = now(), attempts = 2 where target='snapshot';
update video_original_transfers set attempts = 3 where target='animation';
select recover_video_original_transfers();
do $$ begin
  if (select attempts from video_original_transfers where target='animation') <> 3
    or exists(select from video_original_transfers where stored_at is not null)
    or has_function_privilege('authenticated','public.recover_video_original_transfers()','EXECUTE')
    then raise exception 'Invalid retry or permissions'; end if;
end $$;
insert into video_original_transfers(user_id,source_url,target,target_id,project_id,task_id)
select user_id,source_url,target,target_id,project_id,task_id from video_original_transfers
on conflict(user_id,source_url,target,target_id) do nothing;
do $$ begin
  if (select count(*) from video_original_transfers) <> 2 or not exists
    (select from video_original_transfers where target_id='legacy-')
    or exists (select from video_original_transfers where source_url like '%?%')
    or has_table_privilege('authenticated','public.video_original_transfers','SELECT')
    then raise exception 'Invalid backfill or permissions'; end if;
  update video_original_transfers set attempts=1 where attempts=0 and stored_at is null;
  update video_original_transfers set attempts=1 where attempts=0 and stored_at is null;
  if found then raise exception 'Concurrent claim accepted'; end if;
end $$;
insert into video_original_transfers (user_id, target, target_id, task_id)
select user_id,'standalone','task-unified-a','task-unified-a' from video_original_transfers
on conflict(user_id,source_url,target,target_id) do nothing;
do $$ begin
  if (select count(*) from video_original_transfers where source_url is null) <> 1
    then raise exception 'Duplicate unpolled tasks'; end if;
end $$;
rollback;
