-- One row per async video task: when a status caller last asked its provider.
-- The App, CLI, Agent and cron may watch the same task at once; only the
-- caller that advances checked_at queries the provider, the rest read the
-- snapshot. Server-side only: RLS on, no policies.
CREATE TABLE IF NOT EXISTS public.video_task_checks (
  task_id text PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.video_task_checks ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS video_task_checks_checked_at_idx ON public.video_task_checks (checked_at);
