-- Register a trusted watch in the receipt transaction. The job can settle
-- before the receipt, before chat completion or after both. No callback order
-- or open browser is required. Clients can write their own operation rows,
-- but cannot register, change or activate a service-funded repair.
BEGIN;
CREATE TABLE public.agent_media_wakes (
  operation_id uuid PRIMARY KEY REFERENCES public.agent_operations(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES public.agent_runs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  input_epoch bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('export','video')),
  task_id text NOT NULL,
  snapshot_id text,
  fingerprint text,
  created_at timestamptz NOT NULL DEFAULT now(),
  woken_at timestamptz,
  UNIQUE(run_id, input_epoch, task_id)
);
ALTER TABLE public.agent_media_wakes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_media_wakes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.agent_media_wakes TO service_role;
CREATE INDEX agent_media_pending ON public.agent_media_wakes(created_at) WHERE woken_at IS NULL;

CREATE FUNCTION public.watch_agent_media() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF current_user <> 'service_role' OR NEW.external_task_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO agent_media_wakes(operation_id,run_id,project_id,user_id,input_epoch,kind,task_id,snapshot_id,fingerprint)
    SELECT NEW.id,r.id,r.project_id,r.user_id,r.input_version,
      CASE WHEN NEW.tool_name='materialize_media' THEN 'export' ELSE 'video' END,
      NEW.external_task_id, COALESCE(NEW.result->>'snapshotId',NEW.result->>'publishSnapshotId'),NEW.result->>'fingerprint'
    FROM agent_runs r WHERE r.id=NEW.run_id AND r.user_id=NEW.user_id AND r.project_id IS NOT NULL
      AND r.input_version::text=NEW.result->>'asyncEpoch' AND r.execution_policy->>'durable'='true'
      AND ((NEW.tool_name='materialize_media' AND NEW.result->>'status' IN ('queued','rendering'))
        OR (NEW.tool_name='generate_animation' AND NEW.result->>'success'='true'))
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER watch_agent_media AFTER UPDATE OF result ON public.agent_operations
  FOR EACH ROW WHEN (NEW.status='completed' AND NEW.result ? 'asyncEpoch')
  EXECUTE FUNCTION public.watch_agent_media();

-- A completed conversational follow-up is harmless. Foreground work wins
-- while active, and a subsequent edit, generation or stop supersedes the task.
CREATE FUNCTION public.agent_media_superseded(p_project uuid, p_user uuid, p_started timestamptz,
  p_poll_only boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM agent_runs n WHERE n.project_id=p_project AND n.user_id=p_user AND n.started_at > p_started
      -- Keep the card observable while a newer chat is still answering.
      -- Dispatch and all mutation guards must wait until that run completes.
      AND ((n.status <> 'completed' AND NOT (p_poll_only AND n.status='running'))
        OR n.prompt ~* '(取消|停止|别再|不要再|不用了|中止|キャンセル|\m(cancel|stop|abort)\M)'
        OR EXISTS (SELECT 1 FROM agent_operations o WHERE o.run_id=n.id)
        OR EXISTS (SELECT 1 FROM agent_events e WHERE e.run_id=n.id
          AND (e.type IN ('render','image','video_snapshot')
            OR (e.type='tool_call' AND COALESCE(e.data->>'tool','') NOT IN ('read_file','list_files')))))
  )
$$;
REVOKE ALL ON FUNCTION public.agent_media_superseded(uuid,uuid,timestamptz,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_media_superseded(uuid,uuid,timestamptz,boolean) TO service_role;

CREATE FUNCTION public.wake_failed_agent_media(p_origin text)
RETURNS TABLE(run_id uuid) LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  candidate record;
BEGIN
  FOR candidate IN
    SELECT r.id AS rid, w.operation_id AS oid
    FROM agent_media_wakes w
    JOIN agent_runs r ON r.id=w.run_id AND r.project_id=w.project_id AND r.user_id=w.user_id
    JOIN agent_operations o ON o.id=w.operation_id AND o.run_id=r.id AND o.user_id=r.user_id
      AND o.external_task_id=w.task_id AND o.status='completed'
    LEFT JOIN remotion_export_jobs j ON w.kind='export'
      AND j.id=CASE WHEN o.result->>'jobId' ~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$'
        THEN (o.result->>'jobId')::uuid END
      AND j.project_id=r.project_id AND j.user_id=r.user_id AND j.output_type='video'
      AND j.metadata->>'fingerprint'=w.fingerprint AND w.fingerprint=o.result->>'fingerprint'
      AND w.task_id='remotion-export-'||j.id::text
    LEFT JOIN snapshots s ON w.kind='video' AND s.project_id=r.project_id AND s.id=w.snapshot_id
      AND s.type='video' AND s.video_meta->>'taskId'=w.task_id
    WHERE w.woken_at IS NULL AND w.created_at >= now() - interval '24 hours'
      AND w.input_epoch=r.input_version AND r.status='completed'
      AND r.lease_token IS NULL AND r.attempt_count BETWEEN 1 AND 39
      AND (r.metadata->>'executionOwnerOrigin'=p_origin
        OR (p_origin='https://www.makaron.app' AND r.metadata->>'executionOwnerOrigin'='https://makaron.app'))
      AND ((j.status='failed' AND o.result->>'status' IN ('queued','rendering')
        AND NOT EXISTS (SELECT 1 FROM agent_operations n WHERE n.run_id=r.id
          AND n.tool_name=o.tool_name AND n.started_at > o.started_at))
        OR (s.video_meta->>'status'='failed' AND COALESCE(s.video_meta->>'videoUrl','')=''))
      AND NOT agent_media_superseded(r.project_id,r.user_id,r.started_at)
    ORDER BY w.created_at, w.operation_id LIMIT 2 FOR UPDATE OF r,w SKIP LOCKED
  LOOP
    -- Serialize multiple failed operations in a single conversation.
    UPDATE agent_runs SET status='running', current_work_unit='media_repair',
      next_attempt_at=now(), ended_at=NULL, lease_expires_at=NULL, lease_owner=NULL,
      metadata=jsonb_set(metadata,'{mediaWakeId}',to_jsonb(candidate.oid))
      WHERE id=candidate.rid AND status='completed';
    IF NOT FOUND THEN CONTINUE; END IF;
    UPDATE agent_media_wakes SET woken_at=now() WHERE operation_id=candidate.oid;
    run_id := candidate.rid;
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.wake_failed_agent_media(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wake_failed_agent_media(text) TO service_role;
-- The timeline polls processing cards. Keep a failed card observable during
-- the cron gap and the repair lease without changing the stored failure.
CREATE INDEX agent_media_snapshot ON public.agent_media_wakes(project_id,snapshot_id);
CREATE FUNCTION public.pending_agent_media_repairs(p_project uuid,p_snapshots text[])
RETURNS TABLE(snapshot_id text) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT w.snapshot_id FROM agent_media_wakes w
    JOIN agent_runs r ON r.id=w.run_id AND r.project_id=w.project_id AND r.user_id=w.user_id
    JOIN snapshots s ON s.id=w.snapshot_id AND s.project_id=w.project_id
  WHERE w.project_id=p_project AND w.snapshot_id=ANY(p_snapshots)
    AND w.input_epoch=r.input_version AND w.created_at >= now() - interval '24 hours'
    AND s.video_meta->>'status'='failed'
    AND replace(s.video_meta->>'taskId','remotion-export-pending-','remotion-export-')=w.task_id
    AND ((w.woken_at IS NOT NULL AND r.status='running' AND r.current_work_unit='media_repair'
        AND r.metadata->>'mediaWakeId'=w.operation_id::text)
      OR (w.woken_at IS NULL AND r.status IN ('running','completed') AND r.attempt_count < 40
        AND NOT agent_media_superseded(r.project_id,r.user_id,r.started_at,true)
        AND NOT EXISTS (SELECT 1 FROM agent_operations n JOIN agent_operations o ON o.id=w.operation_id
          WHERE w.kind='export' AND n.run_id=w.run_id AND n.tool_name=o.tool_name AND n.started_at>o.started_at)))
$$;
REVOKE ALL ON FUNCTION public.pending_agent_media_repairs(uuid,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pending_agent_media_repairs(uuid,text[]) TO service_role;
COMMIT;
