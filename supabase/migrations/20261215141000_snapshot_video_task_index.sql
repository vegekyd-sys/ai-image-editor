-- Provider callbacks find their timeline card by task id.
-- On the shared live database, build it CONCURRENTLY as a separate statement;
-- the ordinary form also supports transactional fresh installs.
CREATE INDEX IF NOT EXISTS idx_snapshots_video_task_id
  ON public.snapshots ((video_meta->>'taskId'))
  WHERE type = 'video';
