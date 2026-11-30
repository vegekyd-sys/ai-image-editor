-- Standard speech generation only. One separate price per provider model.
INSERT INTO public.media_pricing (id, kind, model_id, resolution, operation, output_usd_per_second)
VALUES ('audio:evolink-seed-audio-1.5:default:generate','audio','evolink-seed-audio-1.5','default','generate',0.0025)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE public.seed_audio_jobs (
  project_id uuid REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  request jsonb NOT NULL,
  price jsonb NOT NULL,
  attribution jsonb NOT NULL,
  task_id text UNIQUE,
  status text NOT NULL CHECK (status IN ('submitting','processing','failed','completed')),
  message text,
  artifacts jsonb,
  result jsonb,
  check_after timestamptz NOT NULL DEFAULT now() + interval '2 minutes',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id)
);
CREATE INDEX seed_audio_due ON public.seed_audio_jobs (check_after) WHERE status='processing';
ALTER TABLE public.seed_audio_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.seed_audio_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.seed_audio_jobs TO service_role;

-- Reserve stable Audio Index labels even when two status callers finish at once.
ALTER TABLE public.seed_audio_jobs ADD COLUMN first_track integer, ADD COLUMN track_count integer;
CREATE FUNCTION public.seed_audio_track_index(p_project uuid, p_request uuid, p_count integer, p_existing integer)
RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE first_index integer;
BEGIN
  IF p_count NOT BETWEEN 1 AND 6 OR p_existing < 0 THEN RAISE EXCEPTION 'Invalid track allocation'; END IF;
  PERFORM 1 FROM public.projects WHERE id = p_project FOR UPDATE;
  SELECT first_track INTO STRICT first_index FROM public.seed_audio_jobs
    WHERE project_id=p_project AND request_id=p_request FOR UPDATE;
  IF first_index IS NULL THEN
    SELECT GREATEST(p_existing, COALESCE(MAX(first_track + track_count),0)) INTO first_index
      FROM public.seed_audio_jobs WHERE project_id=p_project;
    UPDATE public.seed_audio_jobs SET first_track=first_index, track_count=p_count
      WHERE project_id=p_project AND request_id=p_request;
  END IF;
  RETURN first_index;
END; $$;
REVOKE ALL ON FUNCTION public.seed_audio_track_index(uuid,uuid,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_audio_track_index(uuid,uuid,integer,integer) TO service_role;
