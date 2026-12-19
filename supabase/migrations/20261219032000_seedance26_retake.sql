-- Extend the installed constraint without changing prior model eligibility.
DO $migration$
DECLARE existing_check text;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOCK TABLE public.video_retake_jobs IN ACCESS EXCLUSIVE MODE;
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT existing_check
  FROM pg_constraint WHERE conrelid = 'public.video_retake_jobs'::regclass
    AND conname = 'video_retake_jobs_model_id_check' AND contype = 'c';
  IF position(quote_literal('seedance-2.6') IN existing_check) = 0
     OR position(quote_literal('seedance-2.6-flash') IN existing_check) = 0 THEN
    ALTER TABLE public.video_retake_jobs DROP CONSTRAINT video_retake_jobs_model_id_check;
    EXECUTE format(
      'ALTER TABLE public.video_retake_jobs ADD CONSTRAINT video_retake_jobs_model_id_check CHECK ((%s) OR model_id IN (%L, %L)) NOT VALID',
      existing_check, 'seedance-2.6', 'seedance-2.6-flash'
    );
  END IF;
END
$migration$;
ALTER TABLE public.video_retake_jobs VALIDATE CONSTRAINT video_retake_jobs_model_id_check;
