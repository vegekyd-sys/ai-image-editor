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
  check (source_url is not null or (target = 'standalone' and task_id is not null and task_id ~ '^task-unified-[A-Za-z0-9_-]+$')),
  check ((target = 'standalone') = (project_id is null))
);
alter table public.video_original_transfers enable row level security;
revoke all on public.video_original_transfers from public, anon, authenticated;
grant select, insert, update on public.video_original_transfers to service_role;
create index video_original_transfers_due on public.video_original_transfers (retry_at) where stored_at is null;

create index video_original_transfers_task on public.video_original_transfers (user_id, task_id)
  where stored_at is not null;

-- Seed recent known unsigned, completed provider receipts. No changes to the
-- source cards here. The same guarded worker handles old and new receipts.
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
order by v.id
on conflict do nothing;
