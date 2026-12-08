-- Preserve the complete existing allowlist and add the Alibaba model.
DO $migration$
DECLARE existing_check text;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  LOCK TABLE public.video_retake_jobs IN ACCESS EXCLUSIVE MODE;
  SELECT pg_get_constraintdef(oid, true) INTO STRICT existing_check
  FROM pg_constraint
  WHERE conrelid = 'public.video_retake_jobs'::regclass
    AND conname = 'video_retake_jobs_model_id_check';
  IF position(quote_literal('happywan') IN existing_check) = 0 THEN
    ALTER TABLE public.video_retake_jobs DROP CONSTRAINT video_retake_jobs_model_id_check;
    EXECUTE format(
      'ALTER TABLE public.video_retake_jobs ADD CONSTRAINT video_retake_jobs_model_id_check CHECK (%s OR model_id = %L) NOT VALID',
      regexp_replace(existing_check, '^CHECK ', ''), 'happywan'
    );
  END IF;
END
$migration$;

ALTER TABLE public.video_retake_jobs VALIDATE CONSTRAINT video_retake_jobs_model_id_check;
