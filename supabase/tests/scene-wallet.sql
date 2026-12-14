-- psql -v scene_disposable_fixture=1 -v ON_ERROR_STOP=1 -f supabase/tests/scene-wallet.sql
-- Disposable *empty* local PG cluster only. The fixture creates mock roles/tables.
\set ON_ERROR_STOP on
\if :{?scene_disposable_fixture}
\else
  \echo 'Requires -v scene_disposable_fixture=1 on a new local test cluster.'
  \quit
\endif
do $$ begin
  if inet_server_addr() is not null or to_regnamespace('auth') is not null
    or exists (select 1 from pg_catalog.pg_tables where schemaname='public')
    or exists (select 1 from pg_roles where rolname in ('service_role','anon','authenticated'))
  then raise exception 'requires an empty disposable PostgreSQL cluster over a local Unix socket';
  end if;
end $$;
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create table auth.users(id uuid primary key);
create table public.credit_balances(
  user_id uuid primary key, balance int not null, trial_balance int default 0,
  trial_expires_at timestamptz, lifetime_used int default 0, updated_at timestamptz
);
create table public.usage_logs(
  id bigserial primary key, user_id uuid, api_key_id uuid, tool_name text, model_used text,
  credits_charged int, input_tokens int, output_tokens int, duration_ms int, source text,
  cache_read_tokens int, cache_write_tokens int, trial_credits_charged int default 0,
  refunded_credits int default 0, created_at timestamptz default now()
);
grant select, insert, update on credit_balances, usage_logs to service_role;
grant usage on sequence usage_logs_id_seq to service_role;
alter role service_role bypassrls;
\ir ../migrations/20260919000000_usage_logs_run_attribution.sql
\ir ../migrations/20261214163500_scene_billing.sql

begin;
insert into auth.users values ('11111111-1111-4111-8111-111111111111');
insert into credit_balances(user_id,balance,trial_balance,trial_expires_at)
values ('11111111-1111-4111-8111-111111111111', 8, 3, now()+interval '1 day');
set local role service_role;
do $$
declare
  u uuid := '11111111-1111-4111-8111-111111111111';
  r uuid := gen_random_uuid();
  item jsonb := '{"media":"video"}';
  res jsonb;
begin
  if has_function_privilege('authenticated', 'settle_scene_usage(uuid,uuid,text,text,bigint,text,jsonb,uuid)', 'execute')
    or has_table_privilege('anon','scene_credit_receipts','SELECT') then raise exception 'privilege leak'; end if;
  res := settle_scene_usage(u,r,'upload','prj_1',20000,'example',item);
  assert res->>'charged' = '1' and res->>'balance' = '7';
  res := settle_scene_usage(u,r,'upload','prj_1',20000,'example',item);
  assert res->>'replayed' = 'true';
  for i in 1..2 loop
    res := settle_scene_usage(u,gen_random_uuid(),'upload','prj_2',20000,'example',item);
    assert res->>'charged' = '0';
  end loop;
  res := settle_scene_usage(u,gen_random_uuid(),'agent',null,180000,'planner, ranker',
    '{"calls":[{"input":20,"cached":5,"output":8},{"input":3,"output":2}]}');
  assert (select input_tokens=23 and output_tokens=10 and cache_read_tokens=5
    from usage_logs where user_id=u and tool_name='scene_agent');
  assert res->>'balance' = '4';
  assert (select trial_balance = 0 and lifetime_used = 4 from credit_balances where user_id = u);
  begin
    perform settle_scene_usage(u,gen_random_uuid(),'upload',null,250000,'example',item);
    raise exception 'overdraft accepted';
  exception when raise_exception then
    if sqlerrm not like 'insufficient_credits%' then raise; end if;
  end;
  assert (select prepaid_units = 0 from scene_video_rounding where user_id=u);
  assert (select count(*) = 4 from scene_credit_receipts where user_id=u);
  assert (select count(*) = 4 and sum(credits_charged) = 4 from usage_logs where user_id=u);
  update credit_balances set trial_balance=3, trial_expires_at=now()-interval '5 minutes' where user_id=u;
  res := settle_scene_usage(u,gen_random_uuid(),'search',null,60000,'planner','{}');
  assert res->>'balance' = '0';
  assert (select trial_balance=0 and lifetime_used=5 from credit_balances where user_id=u);
end $$;
rollback;
