-- Independent of provider billing. Only the service role may schedule or inspect copies.
create table public.video_original_transfers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_url text check (length(source_url) <= 1500 and source_url ~ '^https://files[.]evolink[.]ai/[A-Za-z0-9_-]+/videos/[0-9]+/[0-9]+/[0-9]+/[A-Za-z0-9._-]+[.]mp4$'),
  target text not null check (target in ('standalone','snapshot','animation')),
  target_id text not null,
  project_id uuid references public.projects(id) on delete cascade,
  task_id text,
  attempts int not null default 0,
  retry_at timestamptz not null default now(),
  stored_at timestamptz,
  stored_url text,
  created_at timestamptz not null default now(),
  unique nulls not distinct (user_id, source_url, target, target_id),
  check (source_url is not null or (target = 'standalone' and task_id is not null and task_id ~ '^(sd26-(f-)?|k45-evo-)?task-unified-[A-Za-z0-9_-]+$')),
  check ((target = 'standalone') = (project_id is null))
);
alter table public.video_original_transfers enable row level security;
revoke all on public.video_original_transfers from public, anon, authenticated;
grant select, insert, update on public.video_original_transfers to service_role;
create index video_original_transfers_due on public.video_original_transfers (retry_at) where stored_at is null;

create index video_original_transfers_task on public.video_original_transfers (user_id, task_id)
  where stored_at is not null;

-- Bounded catch-up for old instances and a lost response callback. The service
-- role runs this on the regular poll only. Reopen a stale card, never reset a live lease.
create function public.recover_video_original_transfers() returns void
language sql security invoker set search_path = '' as $$
insert into public.video_original_transfers (user_id, source_url, target, target_id, project_id, task_id)
select p.user_id, v.url, v.kind, v.id, v.project_id, v.task_id
from (
  select id::text, project_id, 'snapshot' as kind, video_meta->>'videoUrl' as url, video_meta->>'taskId' as task_id
  from public.snapshots where created_at >= now() - interval '7 days' and type = 'video' and video_meta->>'status' = 'completed'
  union all
  select id::text, project_id, 'animation', video_url, piapi_task_id
  from public.project_animations where created_at >= now() - interval '7 days' and status = 'completed' and piapi_task_id is not null
) v join public.projects p on p.id = v.project_id
where p.user_id is not null and length(v.url) <= 1500
  and v.url ~ '^https://files[.]evolink[.]ai/[A-Za-z0-9_-]+/videos/[0-9]+/[0-9]+/[0-9]+/[A-Za-z0-9._-]+[.]mp4$'
  and not exists (
    select 1 from public.video_original_transfers t where t.user_id = p.user_id
      and t.source_url = v.url and t.target = v.kind and t.target_id = v.id and t.stored_at is null
  )
order by v.id limit 16
on conflict (user_id, source_url, target, target_id) do update
  set stored_at = null, stored_url = null, retry_at = now(), attempts = 0, task_id = excluded.task_id
  where video_original_transfers.stored_at is not null
    and video_original_transfers.project_id = excluded.project_id;
$$;
revoke all on function public.recover_video_original_transfers() from public, anon, authenticated;
grant execute on function public.recover_video_original_transfers() to service_role;

-- Merge only storage fields. Never put prompts or transcripts in a REST filter,
-- and preserve concurrent poster/ASR changes as well as the original task ID.
create function public.bind_video_original(
  p_user uuid, p_project uuid, p_snapshot text, p_task text, p_source text,
  p_url text, p_path text, p_width integer, p_height integer
) returns boolean language sql security invoker set search_path = '' as $$
  with changed as (
    update public.snapshots s
    set video_meta = s.video_meta || jsonb_strip_nulls(jsonb_build_object(
      'videoUrl',p_url,'videoPath',p_path,'providerUrl',p_source,'width',p_width,'height',p_height))
    from public.projects p
    where s.id = p_snapshot and s.project_id = p_project and p.id = s.project_id
      and p.user_id = p_user and s.type = 'video' and s.video_meta->>'status' = 'completed'
      and (s.video_meta->>'taskId') is not distinct from p_task
      and s.video_meta->>'videoUrl' = p_source
    returning s.id
  )
  select exists(select from changed);
$$;
revoke all on function public.bind_video_original(uuid,uuid,text,text,text,text,text,integer,integer) from public, anon, authenticated;
grant execute on function public.bind_video_original(uuid,uuid,text,text,text,text,text,integer,integer) to service_role;
