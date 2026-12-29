-- Server-side receipts, written atomically with the existing wallet debit.
begin;
create table public.scene_credit_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  operation text not null check (operation in ('upload','search','agent')),
  scene_project_id text,
  charged integer not null check (charged >= 0),
  details jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, run_id)
);
-- Carry forward prepaid fractions across concurrent uploads, even across batches.
-- 60,000 units per credit gives exact integer prices for millisecond durations.
create table public.scene_video_rounding (
  user_id uuid primary key references auth.users(id) on delete cascade,
  prepaid_units integer not null check (prepaid_units between 0 and 59999)
);
alter table public.scene_credit_receipts enable row level security;
alter table public.scene_video_rounding enable row level security;
revoke all on public.scene_credit_receipts, public.scene_video_rounding from anon, authenticated, public;
grant select, insert on public.scene_credit_receipts to service_role;
grant select, insert, update on public.scene_video_rounding to service_role;

create function public.settle_scene_usage(
  p_user_id uuid, p_run_id uuid, p_operation text, p_project text,
  p_units bigint, p_models text, p_details jsonb, p_key_id uuid default null
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  prior public.scene_credit_receipts;
  prepaid integer := 0;
  amount integer;
  remaining integer;
  input_count integer;
  output_count integer;
  cached_count integer;
  media_ms integer := (p_details->>'duration_ms')::integer;
  -- A subscription receipt must never spend or report a paid video's rounding credit.
  is_video boolean := p_operation = 'upload' and p_details->>'media' = 'video' and p_units > 0;
begin
  if p_units is null or p_units < 0 or p_units > 6000000000000
     or (not coalesce(is_video,false) and p_units % 60000 <> 0)
     or jsonb_typeof(p_details) <> 'object' then
    raise exception 'invalid scene units' using errcode = '22023';
  end if;
  select greatest(0, balance - case when trial_expires_at <= now() then trial_balance else 0 end)
    into remaining from public.credit_balances where user_id = p_user_id for update;
  -- An activated account with no welcome grant can have no wallet row.
  if not found then
    if p_units > 0 then raise exception 'insufficient_credits'; end if;
    remaining := 0;
  end if;
  if is_video then
    select coalesce((select prepaid_units from public.scene_video_rounding
      where user_id = p_user_id), 0) into prepaid;
  end if;
  amount := ((p_units - prepaid + 59999) / 60000)::integer;
  -- Claim the run before changing rounding or writing usage. This also serializes
  -- concurrent free replays when there is no balance row to lock.
  insert into public.scene_credit_receipts(user_id, run_id, operation,
    scene_project_id, charged, details)
  values(p_user_id, p_run_id, p_operation, p_project, amount,
    p_details || jsonb_build_object('prepaid_units', prepaid))
  on conflict (user_id, run_id) do nothing;
  if not found then
    select * into strict prior from public.scene_credit_receipts
      where user_id = p_user_id and run_id = p_run_id;
    if prior.operation <> p_operation then raise exception 'scene_run_conflict'; end if;
    return jsonb_build_object('charged', prior.charged, 'balance', remaining, 'replayed', true);
  end if;
  if is_video then
    insert into public.scene_video_rounding(user_id, prepaid_units)
      values(p_user_id, prepaid + amount::bigint * 60000 - p_units)
      on conflict (user_id) do update set prepaid_units = excluded.prepaid_units;
  end if;
  -- Keep Makaron's standard usage view useful without exposing project metadata.
  select sum((item->>'input')::integer), sum((item->>'output')::integer),
         sum((item->>'cached')::integer)
    into input_count, output_count, cached_count
    from jsonb_array_elements(p_details->'calls') as item;
  if amount > 0 then
    remaining := public.deduct_and_log(
      p_user_id, amount, 'scene_' || p_operation, p_models,
      p_input_tokens => input_count, p_output_tokens => output_count,
      p_duration_ms => media_ms, p_cache_read_tokens => cached_count,
      p_source => 'scene', p_api_key_id => p_key_id, p_run_id => p_run_id
    );
  else
    insert into public.usage_logs(user_id, api_key_id, tool_name, model_used,
                                  credits_charged, source, run_id, input_tokens,
                                  output_tokens, duration_ms, cache_read_tokens)
    values (p_user_id, p_key_id, 'scene_' || p_operation, p_models, 0, 'scene', p_run_id,
            input_count, output_count, media_ms, cached_count);
  end if;
  return jsonb_build_object('charged', amount, 'balance', remaining, 'replayed', false);
end;
$$;
revoke all on function public.settle_scene_usage(uuid, uuid, text, text, bigint, text, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.settle_scene_usage(uuid, uuid, text, text, bigint, text, jsonb, uuid)
  to service_role;
notify pgrst, 'reload schema';
commit;
