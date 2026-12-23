// Run with PostgreSQL 16's bin directory on PATH. The socket and database
// are private to this test. Do not use a shared project or a connection URL.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const root = mkdtempSync(join(tmpdir(), 'media-wake-'));
const db = join(root, 'db');
const env = { PATH: process.env.PATH, HOME: root, PGHOST: root, PGPORT: '55789', PGUSER: 'postgres', LC_ALL: 'C' };
const run = (bin, ...args) => execFileSync(bin, args, { env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] });
const sql = query => run('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', query).trim();
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const worker = "set role service_role; select * from wake_failed_agent_media('local')";
const wake = () => sql(worker);
let started = false;
try {
  run('initdb', '-D', db, '-U', 'postgres', '--no-locale', '-A', 'trust', '-E', 'UTF8');
  run('pg_ctl', '-D', db, '-l', join(root,'postgres.log'), '-o', "-h '' -k " + root + ' -p ' + env.PGPORT, 'start');
  started = true;
  sql(`
create role service_role bypassrls;
create role anon;
create role authenticated;
create table agent_runs(id uuid primary key, user_id uuid, project_id uuid, prompt text, started_at timestamptz default now(), ended_at timestamptz, status text default 'completed', metadata jsonb default '{"executionOwnerOrigin":"local"}', execution_policy jsonb default '{"durable":true}', input_version bigint default 0, attempt_count int default 1, lease_token uuid, lease_expires_at timestamptz, lease_owner text, current_work_unit text, next_attempt_at timestamptz);
create table agent_operations(id uuid primary key, user_id uuid,run_id uuid,tool_name text,status text,result jsonb,external_task_id text,started_at timestamptz default now());
create table agent_events(run_id uuid, type text, data jsonb);
create table remotion_export_jobs(id uuid primary key,user_id uuid,project_id uuid,metadata jsonb,output_type text,status text);
create table snapshots(id text primary key,project_id uuid,type text,video_meta jsonb);
grant all on all tables in schema public to service_role,authenticated;
create table projects(id uuid primary key,user_id uuid);
create table refunds(amount int);
create function refund_credits_and_log(uuid,int,text,text) returns int language sql as $$ insert into refunds values ($2) returning amount $$;
grant all on projects,refunds to service_role;
`);
  const lifecycle = readFileSync('supabase/migrations/20260817101334_ios_direct_trial_credits.sql','utf8');
  const refund = lifecycle.slice(lifecycle.indexOf('CREATE OR REPLACE FUNCTION fail_video_snapshot_and_refund('));
  sql(refund.slice(0,refund.indexOf('TO service_role;') + 'TO service_role;'.length));
  sql(readFileSync('supabase/migrations/20261223140000_async_media_wakeup.sql','utf8'));
  const receipt = `update agent_operations set status='completed', result='{"asyncEpoch":0,"fingerprint":"v2","jobId":"${id(5)}","status":"queued","publishSnapshotId":"card"}' where id='${id(4)}'`;
  sql(`
    insert into projects values ('${id(2)}','${id(3)}');
    insert into agent_runs(id,project_id,user_id) values('${id(1)}','${id(2)}','${id(3)}');
    insert into agent_operations(id,user_id,run_id,tool_name,external_task_id) values ('${id(4)}','${id(3)}','${id(1)}','materialize_media','remotion-export-${id(5)}');
    insert into remotion_export_jobs values ('${id(5)}','${id(3)}','${id(2)}','{"fingerprint":"v2"}','video','queued');
    set role authenticated; ${receipt}`);
  assert.equal(sql('select count(*) from agent_media_wakes'),'0');
  assert.throws(() => sql("set role authenticated; select * from wake_failed_agent_media('local')"));
  sql('set role service_role; ' + receipt);
  for (const status of ['queued','rendering','completed']) {
    sql(`update remotion_export_jobs set status='${status}'`);
    assert.equal(wake(),'');
  }
  sql("update remotion_export_jobs set status='failed'");
  for (const change of ["status='aborted'","status='running'","input_version=1","attempt_count=40","lease_token=gen_random_uuid()"]) {
    sql('update agent_runs set '+change);
    assert.equal(wake(),'');
    sql("update agent_runs set status='completed',input_version=0,lease_token=null,attempt_count=1");
  }
  assert.equal(sql("set role service_role; select * from wake_failed_agent_media('other')"),'');
  sql(`update remotion_export_jobs set user_id=gen_random_uuid()`);
  assert.equal(wake(),'');
  sql(`update remotion_export_jobs set user_id='${id(3)}';
    insert into agent_runs(id,project_id,user_id,prompt) values('${id(6)}','${id(2)}','${id(3)}','停止');
    insert into agent_events values('${id(6)}','tool_call')`);
  assert.equal(wake(),'');
  sql('delete from agent_events');
  assert.equal(wake(),'');
  sql(`update agent_runs set prompt='How long is it?' where id='${id(6)}';
    insert into agent_events values('${id(6)}','tool_call',null)`);
  assert.equal(wake(),''); // Missing/unknown tool metadata is not proof of a read.
  sql(`update agent_events set data='{"tool":"write_code_file"}'`);
  assert.equal(wake(),'');
  sql(`update agent_events set data='{"tool":"list_files"}';
    insert into agent_events values('${id(6)}','tool_call','{"tool":"read_file"}');
    insert into snapshots values ('card','${id(2)}','video','{"taskId":"remotion-export-pending-${id(5)}","status":"failed"}');
    update agent_runs set status='running' where id='${id(6)}'`);
  const card = () => sql(`set role service_role; select * from pending_agent_media_repairs('${id(2)}',ARRAY['card'])`);
  assert.equal(wake(),''); // Let the newer chat finish before waking.
  assert.equal(card(),'card'); // Keep polling during that gap.
  sql(`update agent_runs set status='completed' where id='${id(6)}'`);
  assert.equal(card(),'card');
  // Hold the winning transaction open while another worker scans.
  const first = spawn('psql',['-XqAt','-v','ON_ERROR_STOP=1','-c','begin; '+worker+';','-c','select pg_sleep(0.5); commit;'],{env});
  const done = once(first,'exit');
  const [row] = await once(first.stdout,'data');
  assert.equal(row.toString().trim(),id(1));
  assert.equal(wake(),'');
  assert.equal((await done)[0],0);
  assert.equal(sql("select count(*) from agent_runs where current_work_unit='media_repair' and status='running' and next_attempt_at is not null"),'1');
  sql("update agent_runs set status='completed'");
  assert.equal(wake(),'');
  sql(`set role service_role;
    insert into snapshots values ('video','${id(2)}','video','{"taskId":"t","creditsCharged":9,"status":"processing"}');
    insert into agent_operations(id,user_id,run_id,tool_name,external_task_id) values ('${id(8)}','${id(3)}','${id(6)}','generate_animation','t');
    update agent_operations set status='completed',result='{"success":true,"snapshotId":"video","asyncEpoch":0}' where id='${id(8)}'`);
  assert.equal(wake(),'');
  const fail = "set role service_role; select processed from fail_video_snapshot_and_refund('video','timeout')";
  assert.equal(sql(fail),'t');
  assert.equal(sql(fail),'f');
  const pending = () => sql(`set role service_role; select * from pending_agent_media_repairs('${id(2)}',ARRAY['video'])`);
  assert.equal(pending(),'video');
  assert.equal(wake(),id(6));
  assert.equal(pending(),'video');
  assert.equal(sql("select video_meta->>'status' from snapshots where id='video'"),'failed');
  sql("update agent_runs set status='completed'");
  assert.equal(wake(),'');
  assert.equal(pending(),'');
  assert.equal(sql('select sum(amount) from refunds'),'9');
  assert.equal(sql('select count(*) from agent_media_wakes where woken_at is not null'),'2');
  console.log('Verified export + video dispatch, chat, stop, ownership, concurrency, one refund and one wake per operation.');
} finally {
  if (started) run('pg_ctl','-D',db,'-m','fast','stop');
  rmSync(root,{recursive:true,force:true});
}
