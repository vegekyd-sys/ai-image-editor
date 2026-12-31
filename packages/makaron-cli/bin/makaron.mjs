#!/usr/bin/env node
/**
 * Makaron CLI — Talk to Makaron Agent from the terminal.
 *
 * Usage:
 *   npx makaron-cli login
 *   npx makaron-cli create --image photo.jpg
 *   npx makaron-cli chat --project <id> "make it look cinematic"
 *   npx makaron-cli chat --project <id> -b "message"       # background, returns runId
 *   npx makaron-cli responses get <runId> --wait            # poll until done
 *   npx makaron-cli list
 */

import {directorHelp,runDirector} from './director.mjs';
import fs from 'fs';
import { nanoMapPreset } from './nano-maps.mjs';
import { randomUUID } from 'node:crypto';
import path from 'path';
import { createInterface } from 'readline';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { printPriceHelp, runPrice } from './price.mjs';
import { selectAutoVideoModel } from './video-duration.mjs';
import { downloadImageOriginal } from './image-original.mjs';

// ─── Config ──────────────────────────────────────────────────────────────────

const AUTH_FILE = path.join(process.env.HOME || '~', '.makaron', 'auth.json');
const UPDATE_CHECK_FILE = path.join(process.env.HOME || '~', '.makaron', 'update-check.json');
const DEFAULT_URL = 'https://www.makaron.app';
const BASE_URL = process.env.MAKARON_URL || DEFAULT_URL;
const APP_URL = process.env.MAKARON_APP_URL || DEFAULT_URL;
const NPM_PACKAGE_NAME = 'makaron-cli';
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_CHECK_TIMEOUT_MS = 400;
const configuredAgentWait = Number(process.env.MAKARON_AGENT_WAIT_TIMEOUT_SECONDS);
const AGENT_WAIT_TIMEOUT_SECONDS = Number.isFinite(configuredAgentWait) && configuredAgentWait > 0
  ? Math.max(900, configuredAgentWait)
  : 10_800;
const CHAT_AGENT_MODELS = [
  'auto',
  'gpt-6-luna',
  'gpt-6.3-astra',
  'gpt-6-sol',
  'gpt-6.1-sol',
  'gpt-5.6-terra',
  'gpt-5.6-sol',
  'gpt-5.6-luna',
  'gpt-6-luna-codex-subscription',
  'gpt-6-sol-codex-subscription',
  'gpt-6.1-sol-codex-subscription',
  'gpt-5.6-terra-codex-subscription',
  'gpt-5.6-sol-codex-subscription',
  'gpt-5.6-luna-codex-subscription',
  'gpt-6.3-astra-codex-subscription',
  'grok-4.7',
  'grok-4.7-grok-subscription',
  'deepseek-v4-pro',
  'deepseek-flash',
];

// Public anon key (safe to embed — only enables auth, not data access)
const SUPABASE_URL = 'https://sdyrtztrjgmmpnirswxt.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_FJFN2YYaWaQjABUKLqxQcA_fhxPLFDY';

const MAX_VIDEO_UPLOAD_FILE_SIZE_MB = 500;
const MAX_VIDEO_UPLOAD_FILE_SIZE = MAX_VIDEO_UPLOAD_FILE_SIZE_MB * 1024 * 1024;
const MAX_VIDEO_UPLOAD_DURATION = 900;
const MAX_VIDEO_UPLOAD_DURATION_TOLERANCE = 1;
const MAX_VIDEO_PROVIDER_REFERENCE_DURATION = 15;
const MAX_VIDEO_PROVIDER_REFERENCE_DURATION_TOLERANCE = 0.5;
const MAX_VIDEO_PROVIDER_REFERENCE_FILE_SIZE = 50 * 1024 * 1024;
const MIN_AUDIO_REFERENCE_DURATION = 2;
const MAX_AUDIO_REFERENCE_DURATION = 15;
const MAX_AUDIO_REFERENCE_DURATION_TOLERANCE = 0.5;
const MAX_AUDIO_REFERENCE_FILE_SIZE_MB = 15;
const MAX_AUDIO_REFERENCE_FILE_SIZE = MAX_AUDIO_REFERENCE_FILE_SIZE_MB * 1024 * 1024;
const MAX_VIDEO_FRAME_PIXELS = 2_086_876;
const SEEDANCE25_MAX_VIDEO_REFERENCE_DURATION = 30;
const SEEDANCE25_MAX_VIDEO_FRAME_PIXELS = 8_295_044;
const SEEDANCE_MIN_VIDEO_FRAME_PIXELS = 409_600;
const SEEDANCE_MIN_VIDEO_SIDE = 300;
const SEEDANCE_MAX_VIDEO_SIDE = 6000;
const SEEDANCE_MIN_VIDEO_ASPECT = 0.4;
const SEEDANCE_MAX_VIDEO_ASPECT = 2.5;
const MINIMAX_H3_MIN_VIDEO_SIDE = 256;
const MINIMAX_H3_MAX_VIDEO_SIDE = 5760;
const MULEROUTER_WAN_MAX_VIDEO_SIDE = 4096;
const MULEROUTER_WAN_MAX_VIDEO_FILE_SIZE = 100 * 1024 * 1024;

// Provider version shown next to a model id, so users know which release runs.
const VIDEO_MODEL_LABELS = {
  'google-omni': 'Gemini Omni 1.2 Flash',
  'seedance-2.6': 'Seedance 2.6',
  'seedance-2.6-flash': 'Seedance 2.6 Flash',
  'muse-video-2': 'Muse Video 2',
  'kling-4.5': 'Kling 4.5 Preview',
  'kling-4': 'Kling 4.0',
  'kling-4-flash': 'Kling 4.0 Flash',
  'magi-2.5': 'MAGI-2.5 (EvoLink)',
  'magi-2': 'MAGI-2 (EvoLink)',
  'redberry-1.0': 'Redberry 1.0 (MioRouter)',
  'redberry-1.0-turbo': 'Redberry 1.0 Turbo (MioRouter)',
  happywan: 'HappyWan Standard (Alibaba Model Studio)',
  'fal-h3-max': 'FAL H3 Max',
  'minimax-h3-max': 'H3 Max Turbo',
  'grok': 'Grok Imagine Video 1.5',
};
function describeVideoModel(id) {
  const label = VIDEO_MODEL_LABELS[String(id)];
  return label ? `${id} (${label})` : String(id);
}

function warnLegacyModelFlag(replacement) {
  process.stderr.write(`⚠️  --model is deprecated here; use ${replacement}.\n`);
}

function validateChatAgentModel(value) {
  if (value === 'grok-4.6' || value === 'grok-4.6-grok-subscription') return value;
  if (!value || !CHAT_AGENT_MODELS.includes(value)) {
    process.stderr.write(`❌ Unknown Agent LLM: ${value || '(missing value)'}\n`);
    process.stderr.write(`Choose one of: ${CHAT_AGENT_MODELS.join(', ')}\n`);
    process.stderr.write('--agent-model selects only the Agent LLM. Put image/video model preferences in the chat prompt, or use the explicit edit/video commands.\n');
    process.exit(1);
  }
  return value;
}

function getCliVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function compareVersions(a, b) {
  const parse = (version) => String(version || '')
    .split('-')[0]
    .split('.')
    .map(part => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function readUpdateCache() {
  try {
    return JSON.parse(fs.readFileSync(UPDATE_CHECK_FILE, 'utf-8'));
  } catch {
    return null;
  }
}

function writeUpdateCache(data) {
  try {
    const dir = path.dirname(UPDATE_CHECK_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(UPDATE_CHECK_FILE, JSON.stringify(data, null, 2));
  } catch { /* best effort */ }
}

function shouldCheckForUpdates(command, args) {
  if (!command || command === '--version' || command === '-v' || command === 'version') return false;
  if (args.includes('--help') || args.includes('-h')) return false;
  if (args.includes('--json') || args.includes('--jsonl') || args.includes('--pick')) return false;
  if (process.env.CI || process.env.NO_UPDATE_NOTIFIER || process.env.MAKARON_DISABLE_UPDATE_CHECK) return false;
  return true;
}

async function maybeNotifyUpdate(command, args) {
  if (!shouldCheckForUpdates(command, args)) return;
  const currentVersion = getCliVersion();
  const now = Date.now();
  const cache = readUpdateCache();
  if (cache?.checkedAt && now - cache.checkedAt < UPDATE_CHECK_INTERVAL_MS) {
    if (cache.latestVersion && compareVersions(cache.latestVersion, currentVersion) > 0) {
      printUpdateNotice(currentVersion, cache.latestVersion);
    }
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(`https://registry.npmjs.org/${NPM_PACKAGE_NAME}/latest`, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json' },
    });
    if (!res.ok) return;
    const data = await res.json();
    const latestVersion = data?.version;
    if (!latestVersion) return;
    writeUpdateCache({ checkedAt: now, latestVersion });
    if (compareVersions(latestVersion, currentVersion) > 0) {
      printUpdateNotice(currentVersion, latestVersion);
    }
  } catch {
    writeUpdateCache({ checkedAt: now, latestVersion: cache?.latestVersion || currentVersion });
  } finally {
    clearTimeout(timer);
  }
}

function printUpdateNotice(currentVersion, latestVersion) {
  process.stderr.write(`\nUpdate available: makaron-cli ${currentVersion} -> ${latestVersion}\n`);
  process.stderr.write('Run: npm install -g makaron-cli@latest\n');
  process.stderr.write('Or:  npx makaron-cli@latest ...\n\n');
}

function formatSeconds(seconds) {
  if (!Number.isFinite(seconds)) return String(seconds);
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1).replace(/\.0$/, '');
}

function readJsonInput(filePath) {
  const raw = filePath === '-' ? fs.readFileSync(0, 'utf-8') : fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw);
}

const MAX_MEDIA_MANIFEST_ITEMS = 20;

function normalizeMediaManifest(input) {
  const manifest = Array.isArray(input) ? { clips: input } : input;
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Media manifest must be a JSON object or an array of media items.');
  }
  const rawRanges = Array.isArray(manifest.clips) ? manifest.clips : null;
  if (!rawRanges?.length) {
    throw new Error('Media manifest must contain a non-empty clips array.');
  }
  if (rawRanges.length > MAX_MEDIA_MANIFEST_ITEMS) {
    throw new Error(`Media manifest supports at most ${MAX_MEDIA_MANIFEST_ITEMS} media items per Makaron task.`);
  }

  const sourceRanges = rawRanges.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new Error(`clips[${index}] must be an object.`);
    const sourceUrl = typeof raw.source_url === 'string' ? raw.source_url.trim() : '';
    let parsed;
    try {
      parsed = new URL(sourceUrl);
    } catch {
      throw new Error(`clips[${index}].source_url must be a valid HTTP(S) URL.`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`clips[${index}].source_url must use HTTP or HTTPS.`);
    }
    const declaredType = raw.type;
    if (declaredType !== 'image' && declaredType !== 'video') {
      throw new Error(`clips[${index}].type must be image or video.`);
    }
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    if (declaredType === 'image') {
      if (raw.start !== undefined || raw.end !== undefined || raw.start_sec !== undefined || raw.end_sec !== undefined) {
        throw new Error(`clips[${index}] image items must not include start or end.`);
      }
      return { source_url: sourceUrl, type: 'image', description };
    }
    const start = Number(raw.start);
    const end = Number(raw.end);
    if (!Number.isFinite(start) || start < 0) {
      throw new Error(`clips[${index}].start must be a finite number >= 0.`);
    }
    if (!Number.isFinite(end) || end <= start) {
      throw new Error(`clips[${index}].end must be greater than start.`);
    }
    return {
      source_url: sourceUrl,
      type: declaredType,
      start,
      end,
      description,
    };
  });

  return {
    sourceRanges,
    title: typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title.trim() : undefined,
  };
}

function readMediaManifest(filePath) {
  try {
    return normalizeMediaManifest(readJsonInput(filePath));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid media manifest: ${message}`);
  }
}

// ─── Auth ────────────────────────────────────────────────────────────────────

function loadAuth() {
  try {
    return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8'));
  } catch {
    return null;
  }
}

function saveAuth(data) {
  const dir = path.dirname(AUTH_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(data, null, 2));
}

function buildCookie(tokenJson) {
  const url = tokenJson._supabaseUrl || SUPABASE_URL;
  const ref = url.match(/\/\/([^.]+)\./)?.[1] || '';
  const encoded = encodeURIComponent(JSON.stringify(tokenJson));
  return `sb-${ref}-auth-token=${encoded}`;
}

async function login() {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const ask = (q) => new Promise(r => rl.question(q, r));

  const email = await ask('Email: ');
  const password = await ask('Password: ');
  rl.close();

  const supabaseUrl = process.env.SUPABASE_URL || SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || SUPABASE_ANON_KEY;

  const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'apikey': anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    console.error('Login failed:', await res.text());
    process.exit(1);
  }

  const tokenJson = await res.json();
  tokenJson._supabaseUrl = supabaseUrl;
  tokenJson._baseUrl = BASE_URL;
  saveAuth(tokenJson);
  console.error(`✅ Logged in as ${email}`);
  console.error(`   Token saved to ${AUTH_FILE}`);
}

// Identifies makaron-cli to the API so credit usage is recorded with source=cli.
const CLIENT_HEADER = { 'X-Makaron-Client': `makaron-cli/${getCliVersion()}` };

function getAuth() {
  const apiKey = process.env.MAKARON_API_KEY;
  if (apiKey) {
    return {
      headers: { ...CLIENT_HEADER, 'Authorization': `Bearer ${apiKey}` },
      baseUrl: process.env.MAKARON_URL || DEFAULT_URL,
    };
  }
  const auth = loadAuth();
  if (!auth) {
    console.error('No API key found. Set MAKARON_API_KEY or run:');
    console.error('  npx makaron-cli register --json   (agent self-registration)');
    console.error('  npx makaron-cli login             (human interactive login)');
    process.exit(1);
  }
  // Registered via `register --verify` (saved as _apiKey)
  if (auth._apiKey) {
    return {
      headers: { ...CLIENT_HEADER, 'Authorization': `Bearer ${auth._apiKey}` },
      baseUrl: process.env.MAKARON_URL || auth._baseUrl || BASE_URL,
    };
  }
  return {
    headers: { ...CLIENT_HEADER, 'Cookie': buildCookie(auth) },
    baseUrl: process.env.MAKARON_URL || auth._baseUrl || BASE_URL,
  };
}

// ─── Credit usage ───────────────────────────────────────────────────────────

/** One-line credit summary for a run's `usage` object (null when nothing was charged). */
function formatRunUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const entries = Array.isArray(usage.entries) ? usage.entries : [];
  const net = Number(usage.credits_net ?? 0);
  const refunded = Number(usage.credits_refunded ?? 0);
  if (net === 0 && refunded === 0 && entries.length === 0) return null;
  const parts = entries.filter(e => Number(e.credits) !== 0).map(e => `${e.tool_name} ${e.credits}`);
  let line = `${net} credits used`;
  if (parts.length) line += ` (${parts.join(' · ')})`;
  if (refunded > 0) line += ` · ${refunded} refunded`;
  if (typeof usage.balance === 'number') line += ` · balance ${usage.balance}`;
  return line;
}

function printRunUsage(usage) {
  const line = formatRunUsage(usage);
  if (line) process.stderr.write(`💳  ${line}\n`);
}

/** Fetch the usage summary of a run (used after legacy --stream chats). */
async function fetchRunUsage(baseUrl, headers, runId) {
  if (!runId) return null;
  try {
    const res = await fetch(`${baseUrl}/api/agent/run/${runId}?usage=true`, { headers });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.usage || null;
  } catch {
    return null;
  }
}

/** Print credits charged by a direct MCP tool call (edit / video / music / analyze). */
function printMcpCharge(res) {
  const charged = Number(res.headers.get('X-Credits-Charged'));
  if (!Number.isFinite(charged) || charged <= 0) return;
  const remaining = Number(res.headers.get('X-Credits-Remaining'));
  process.stderr.write(`💳  ${charged} credits used${Number.isFinite(remaining) ? ` · balance ${remaining}` : ''}\n`);
}

function normalizeRunResponse(data) {
  const projectId = data.projectId || data.project_id;
  if (projectId) {
    data.projectId = projectId;
    data.projectUrl = data.project_url || `${APP_URL}/projects/${projectId}`;
  }
  return data;
}

function projectMediaIdentity(item) {
  const snapshotId = item?.snapshot_id || item?.snapshotId;
  const taskId = item?.task_id || item?.taskId;
  return {
    snapshotId: typeof snapshotId === 'string' && snapshotId ? snapshotId : null,
    taskId: typeof taskId === 'string' && taskId ? taskId : null,
  };
}

function findMatchingCompletedProjectVideo(item, media) {
  const identity = projectMediaIdentity(item);
  if (!identity.snapshotId && !identity.taskId) return null;
  return (media || []).find(candidate => {
    if (candidate?.type !== 'video' || candidate?.status !== 'completed' || !candidate?.url) return false;
    const candidateIdentity = projectMediaIdentity(candidate);
    return (identity.snapshotId && candidateIdentity.snapshotId === identity.snapshotId)
      || (identity.taskId && candidateIdentity.taskId === identity.taskId);
  }) || null;
}

async function reconcileRunWithProjectMedia(baseUrl, headers, data) {
  normalizeRunResponse(data);
  const output = Array.isArray(data.output) ? data.output : [];
  const pendingVideos = output.filter(item =>
    item?.type === 'video' && (item.status === 'queued' || item.status === 'rendering')
  );
  const agentDone = data.agent_status === 'completed'
    || (data.status === 'in_progress' && data.incomplete === true);
  if (!agentDone || pendingVideos.length === 0 || !data.projectId) return data;

  let projectMedia;
  try {
    const res = await fetch(`${baseUrl}/api/projects/${data.projectId}/media`, { headers });
    if (!res.ok) return data;
    projectMedia = await res.json();
  } catch {
    return data;
  }

  let reconciled = false;
  for (const item of pendingVideos) {
    const completed = findMatchingCompletedProjectVideo(item, projectMedia.media);
    if (!completed) continue;
    const identity = projectMediaIdentity(completed);
    item.status = 'completed';
    item.url = completed.url;
    if (identity.snapshotId) item.snapshot_id = identity.snapshotId;
    if (identity.taskId) item.task_id = identity.taskId;
    if (completed.posterUrl) item.poster_url = completed.posterUrl;
    for (const field of ['duration', 'width', 'height']) {
      if (typeof completed[field] === 'number') item[field] = completed[field];
    }

    const legacyVideos = Array.isArray(data.result?.videos) ? data.result.videos : [];
    const legacy = legacyVideos.find(video => {
      const legacyIdentity = projectMediaIdentity(video);
      return (identity.snapshotId && legacyIdentity.snapshotId === identity.snapshotId)
        || (identity.taskId && legacyIdentity.taskId === identity.taskId);
    });
    if (legacy) {
      legacy.status = 'completed';
      legacy.videoUrl = completed.url;
      if (identity.snapshotId && !legacy.snapshotId) legacy.snapshotId = identity.snapshotId;
    }
    reconciled = true;
  }

  if (!reconciled) return data;
  const pendingArtifacts = output.some(item =>
    (item?.type === 'video' || item?.type === 'music')
    && (item.status === 'queued' || item.status === 'rendering')
  );
  if (!pendingArtifacts) {
    data.status = 'completed';
    data.incomplete = false;
    delete data.next_poll_after_ms;
  }
  return data;
}

function collectCompletionActions(data) {
  const items = [];
  const add = (action, source) => {
    if (!action?.label || !action?.prompt) return;
    const key = `${action.label}\n${action.prompt}`;
    if (items.some(i => i.key === key)) return;
    items.push({ key, label: action.label, prompt: action.prompt, description: action.description, source });
  };
  for (const out of data.output || []) {
    for (const action of out.completion_actions || out.completionActions || []) add(action, out.id || out.task_id);
  }
  for (const video of data.result?.videos || []) {
    for (const action of video.completion_actions || video.completionActions || []) add(action, video.taskId);
  }
  return items;
}

function printCompletionActions(data) {
  const projectId = data.projectId || data.project_id;
  const actions = collectCompletionActions(data);
  if (!projectId || actions.length === 0) return;
  process.stderr.write('\nNext steps:\n');
  for (const action of actions) {
    process.stderr.write(`• ${action.label}${action.description ? ` — ${action.description}` : ''}\n`);
    process.stderr.write(`  makaron chat --project ${projectId} ${JSON.stringify(action.prompt)}\n`);
  }
}

function printChatHelp() {
  console.log(`Makaron chat — create and edit with Makaron Agent

Usage:
  makaron chat --project <id|auto> [options] [--skill <id|label|name>] "your message"

Options:
  --project <id|auto>       Project to work in. Use "auto" to create one.
  --image <file|url>        Attach a reference image or screenshot. Repeatable.
  --video <file|url>        Attach a video to the project timeline. Repeatable.
  --audio <file|url>        Attach a song, beat, or voice reference. MP3/WAV, repeatable.
  --media-manifest <file|-> Import typed image/video media before this run.
  --skill <id|label|name>   Select a built-in/installed skill or auto-install a marketplace skill.
  --agent-model <id>        Agent LLM only: auto, gpt-6-luna, gpt-6.3-astra, gpt-6.1-sol, gpt-6-sol, gpt-5.6-terra, gpt-5.6-sol,
                            gpt-5.6-luna, grok-4.7, deepseek-v4-pro, deepseek-flash, or a
                            gpt-6.3-astra-codex-subscription, gpt-6.1-sol-codex-subscription, gpt-6-*-codex-subscription, gpt-5.6-*-codex-subscription or
                            grok-4.7-grok-subscription personal-plan route.
  --background, -b          Submit and print a runId.
  --json                    Output structured JSON (includes per-run "usage" credits).
  --stream                  Live SSE; follows the same run after handoff.
  --help, -h                Show this help.

Local video uploads: MP4/MOV/WebM, max ${MAX_VIDEO_UPLOAD_FILE_SIZE_MB}MB,
max ${MAX_VIDEO_UPLOAD_DURATION}s (15 minutes, with 1s metadata tolerance), <=1080p.
Direct video model reference limits remain provider-specific.

Agent LLM defaults to auto, following the server-configured Agent model.
When that default is a GPT model, eligible accounts can use the Codex plan.
GPT-5.6 and GPT-6 base ids select Azure API; append -codex-subscription to
select the personal plan explicitly. Base grok-4.7 selects OpenRouter API;
grok-4.7-grok-subscription selects the personal SuperGrok plan. Image/video
model routing stays automatic in chat.

New GIF artwork and animated memes use GPT Image 2.6 Flare by default.
Use animated-gif only for existing-frame assembly or explicit timing/export controls.

What you can ask:
  Image edit
    makaron chat --project <id> --image photo.jpg "remove the person in the background"

  Image generation
    makaron chat --project auto "generate a cinematic poster of a rainy Tokyo alley"

  Animated GIF from a reference
    makaron chat --project auto --image mascot.png "Use GPT Image 2.6 Flare to make a looping GIF of this mascot waving; return the original GIF."

  Video from image or timeline
    makaron chat --project <id> "make this into a 5 second cinematic video"

  Marketplace skill
    makaron chat --project auto --image selfie.jpg --skill "Football Captain" "make this cinematic"

  Natural-language workflow routing
    makaron chat --project auto "make a 30s Chinese product explainer"
    makaron chat --project auto "identify the Skill and outline a plan; stop before media generation"

  Explicit internal video workflows (use the current discovered name)
    makaron chat --project auto --skill long-video-director "<full narrative brief>"
    makaron chat --project auto --video reference.mp4 --skill video-edit "<replication brief>"
    makaron chat --project auto --skill explainer-video "<full explainer brief>"

  Built-in production skill
    makaron skills list --built-in
    makaron skills show talking-head --built-in
    makaron chat --project auto --video talk.mp4 --skill talking-head "make a tight captioned edit"

  Fix one video moment from a screenshot
    makaron chat --project <id> --image screenshot.png "@4 this frame should be Paris; only fix this moment"

  Video cuts and assembly
    makaron chat --project <id> --video clip.mp4 "cut out the dead air and keep the best 20 seconds"

  Agent-to-agent source-range handoff
    makaron chat --project auto --media-manifest set-01.json -b --json "make a 30s vertical video"

  Compare Agent LLMs with identical inputs
    makaron chat --project auto --agent-model deepseek-v4-pro -b --json "make a 20s badminton video"

  Force the personal Codex plan
    makaron chat --project auto --agent-model gpt-6-luna-codex-subscription -b --json "reply with the active model"

  Force the personal SuperGrok plan
    makaron chat --project auto --agent-model grok-4.7-grok-subscription -b --json "reply with the active model"

  Music
    makaron chat --project <id> "add calm piano background music"

  Reference audio / beat sync
    makaron chat --project auto --audio beat.mp3 "用 Seedance Mini 480p 做卡点视频"
    makaron chat --project <id> --audio https://example.com/beat.mp3 "add this as the soundtrack"

  Motion design
    makaron chat --project <id> "make an animated Instagram story with this image"

After async generation:
  The CLI waits for video/music tasks. If the result has a natural next step, it prints:
    Next steps:
      makaron chat --project <id> "..."
`);
}

// ─── SSE Consumer ────────────────────────────────────────────────────────────

async function abortRun(baseUrl, headers, runId) {
  try {
    await fetch(`${baseUrl}/api/agent/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ runId }),
    });
  } catch { /* best effort */ }
}

async function streamAgent(baseUrl, headers, projectId, prompt, opts = {}) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/agent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({
      projectId,
      prompt,
      headless: true,
      ...(opts.agentModel ? { agentModel: opts.agentModel } : {}),
      ...(opts.uploadedVideoCount ? { uploadedVideoCount: opts.uploadedVideoCount } : {}),
      ...(opts.turnMediaCount ? { turnMediaCount: opts.turnMediaCount } : {}),
    }),
    signal: controller.signal,
  });

  if (!res.ok) {
    console.error(`Error ${res.status}:`, await res.text());
    process.exit(1);
  }

  const runId = res.headers.get('X-Agent-Run-Id');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // Ctrl+C → abort agent on server, then exit
  const sigintHandler = async () => {
    process.stderr.write('\n⏹️  Aborting...\n');
    controller.abort();
    if (runId) await abortRun(baseUrl, headers, runId);
    process.exit(0);
  };
  process.on('SIGINT', sigintHandler);

  const results = { images: [], designs: [], animationTasks: [], musicTasks: [], text: '' };
  let completed = false;

  while (true) {
    let chunk;
    try { chunk = await reader.read(); } catch (error) {
      if (controller.signal.aborted) throw error;
      break; // The durable run can continue after the SSE connection closes.
    }
    const { done, value } = chunk;
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      let event;
      try { event = JSON.parse(line.slice(6)); } catch { continue; }

      switch (event.type) {
        case 'content':
          process.stdout.write(event.text);
          results.text += event.text;
          break;

        case 'status':
          process.stderr.write(`\r⏳ ${event.text}`);
          break;

        case 'tool_call':
          process.stderr.write(`\n🔧 ${event.tool}`);
          if (event.input?.editPrompt) process.stderr.write(`\n   editPrompt: ${event.input.editPrompt}`);
          if (event.input?.model) process.stderr.write(`\n   model: ${describeVideoModel(event.input.model)}`);
          if (event.input?.skill) process.stderr.write(`\n   skill: ${event.input.skill}`);
          if (event.input?.description) process.stderr.write(`: ${event.input.description.substring(0, 80)}`);
          process.stderr.write('\n');
          break;

        case 'image':
          results.images.push({ snapshotId: event.snapshotId, imageUrl: event.imageUrl });
          process.stderr.write(`\n🖼️  Image: ${event.imageUrl || '(uploading...)'}\n`);
          break;

        case 'render':
          if (event.published) {
            const desc = event.animation
              ? `${event.animation.durationInSeconds}s video (${event.width}x${event.height})`
              : `still design (${event.width}x${event.height})`;
            results.designs.push({ snapshotId: event.snapshotId, desc });
            process.stderr.write(`\n🎨 Design published: ${desc}\n`);
          }
          break;

        case 'animation_task':
          results.animationTasks.push({ taskId: event.taskId, prompt: event.prompt });
          process.stderr.write(`\n🎬 Video submitted: ${event.taskId}\n`);
          break;

        case 'video_snapshot':
          results.animationTasks.push({ taskId: event.taskId, snapshotId: event.snapshotId });
          process.stderr.write(`\n🎬 Video submitted: ${event.taskId} (snapshot: ${event.snapshotId})\n`);
          break;

        case 'music_task':
          results.musicTasks.push({ taskId: event.taskId });
          process.stderr.write(`\n🎵 Music submitted: ${event.taskId}\n`);
          break;

        case 'error':
          process.stderr.write(`\n❌ Error: ${event.message}\n`);
          break;

        case 'done':
          completed = true;
          break;
      }
    }
  }

  process.removeListener('SIGINT', sigintHandler);
  if (completed && results.text) process.stdout.write('\n');
  return { runId, results, completed };
}

// ─── Run + Poll (non-blocking) ──────────────────────────────────────────────

async function submitRun(baseUrl, headers, projectId, prompt, opts = {}) {
  const body = { projectId, prompt };
  if (opts.agentModel) body.agentModel = opts.agentModel;
  if (opts.currentSnapshotIndex != null) body.currentSnapshotIndex = opts.currentSnapshotIndex;
  if (opts.isNsfw) body.isNsfw = opts.isNsfw;
  if (opts.audioAttachments?.length) body.audioAttachments = opts.audioAttachments;
  if (opts.uploadedVideoCount) body.uploadedVideoCount = opts.uploadedVideoCount;
  if (opts.turnMediaCount) body.turnMediaCount = opts.turnMediaCount;

  const res = await fetch(`${baseUrl}/api/agent/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    console.error(`Error ${res.status}: ${text}`);
    process.exit(1);
  }

  return await res.json();
}

async function pollRun(baseUrl, headers, runId, opts = {}) {
  const {
    json = false,
    waitForArtifacts = false,
    background = false,
    exportCompositions = false,
    publishExports = false,
    returnDataOnly = false,
  } = opts;
  if (background) return;

  let lastSeq = -1;
  let printedText = opts.alreadyPrintedText || '';
  let replayPrefix = printedText;
  let replayBuffer = '';
  const start = Date.now();

  while (true) {
    await new Promise(r => setTimeout(r, 3000));
    const elapsed = Math.round((Date.now() - start) / 1000);
    if (elapsed >= AGENT_WAIT_TIMEOUT_SECONDS) {
      process.stderr.write(`\nStopped waiting after ${elapsed}s. Check the same run with makaron responses get ${runId} --wait.\n`);
      const result = { id: runId, status: 'unknown', incomplete: true,
        error: { code: 'wait_timeout', message: 'The original run may still be active.' } };
      if (json && !returnDataOnly) console.log(JSON.stringify(result, null, 2));
      process.exitCode = 1;
      return result;
    }

    const params = new URLSearchParams({ events: 'true' });
    if (lastSeq >= 0) params.set('after', String(lastSeq));
    if (waitForArtifacts) params.set('wait_for_artifacts', 'true');

    let data;
    try {
      const res = await fetch(`${baseUrl}/api/agent/run/${runId}?${params}`, {
        headers, signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        if (res.status !== 401 && res.status !== 403 && res.status !== 404) continue;
        const message = `Could not read run ${runId} (HTTP ${res.status}). Check the same run ID with the correct account.`;
        const result = { id: runId, status: 'unknown', incomplete: true, error: { code: 'run_lookup_failed', message } };
        process.stderr.write(`\n${message}\n`);
        if (json && !returnDataOnly) console.log(JSON.stringify(result, null, 2));
        process.exitCode = 1;
        return result;
      }
      data = await res.json();
      data = await reconcileRunWithProjectMedia(baseUrl, headers, data);
    } catch {
      continue;
    }

    // Process incremental events
    if (data.events?.length) {
      for (const ev of data.events) {
        if (ev.seq > lastSeq) lastSeq = ev.seq;
        if (json) continue; // skip printing in json mode
        switch (ev.type) {
          case 'content': {
            let newText = ev.data?.text || '';
            if (replayPrefix) {
              replayBuffer += newText;
              if (replayPrefix.startsWith(replayBuffer)) break;
              newText = replayBuffer.startsWith(replayPrefix)
                ? replayBuffer.slice(replayPrefix.length) : replayBuffer;
              replayPrefix = '';
              replayBuffer = '';
            }
            process.stdout.write(newText);
            printedText += newText;
            break;
          }
          case 'status':
            process.stderr.write(`\r⏳ ${ev.data?.text || ''}`);
            break;
          case 'tool_call':
            process.stderr.write(`\n🔧 ${ev.data?.tool || ''}`);
            if (ev.data?.input?.editPrompt) process.stderr.write(`\n   editPrompt: ${ev.data.input.editPrompt}`);
            if (ev.data?.input?.model) process.stderr.write(`\n   model: ${describeVideoModel(ev.data.input.model)}`);
            if (ev.data?.input?.description) process.stderr.write(`: ${ev.data.input.description.substring(0, 80)}`);
            process.stderr.write('\n');
            break;
          case 'image':
            process.stderr.write(`\n🖼️  Image: ${ev.data?.imageUrl || '(uploading...)'}\n`);
            break;
          case 'render':
            if (ev.data?.published) {
              const desc = ev.data.animation
                ? `${ev.data.animation.durationInSeconds}s video (${ev.data.width}x${ev.data.height})`
                : `still design (${ev.data.width}x${ev.data.height})`;
              process.stderr.write(`\n🎨 Design published: ${desc}\n`);
            }
            break;
          case 'animation_task':
            process.stderr.write(`\n🎬 Video submitted: ${ev.data?.taskId}\n`);
            break;
          case 'video_snapshot':
            process.stderr.write(`\n🎬 Video submitted: ${ev.data?.taskId} (snapshot: ${ev.data?.snapshotId})\n`);
            break;
          case 'music_task':
            process.stderr.write(`\n🎵 Music submitted: ${ev.data?.taskId}\n`);
            break;
          case 'studio_run': {
            const stage = ev.data?.currentStage || ev.data?.current_stage || 'complete';
            const recipe = ev.data?.recipe || 'studio';
            const status = ev.data?.status || 'running';
            process.stderr.write(`\nStudio Run: ${recipe} / ${stage} / ${status}\n`);
            break;
          }
          case 'error':
            process.stderr.write(`\n❌ Error: ${ev.data?.message}\n`);
            break;
        }
      }
    } else if (!json) {
      process.stderr.write(`\r⏳ Working... ${elapsed}s (${data.eventCount || 0} events)`);
    }

    // Check terminal status
    if (data.status === 'completed' || data.status === 'failed' || data.status === 'aborted') {
      normalizeRunResponse(data);
      if (printedText && !json) process.stdout.write('\n');
      if (data.status === 'completed' && exportCompositions) {
        data = await exportAnimatedCompositionsFromRun(baseUrl, headers, data, {
          publish: publishExports,
          quiet: json || returnDataOnly,
        });
      }

      if (json && !returnDataOnly) {
        // Structured JSON output — add projectUrl
        console.log(JSON.stringify(normalizeRunResponse(data), null, 2));
      } else if (!returnDataOnly) {
        process.stderr.write('\n━━━ Results ━━━\n');
        if (data.result) {
          for (const img of data.result.images || []) process.stderr.write(`🖼️  Image: ${img.imageUrl}\n`);
          for (const d of data.result.designs || []) process.stderr.write(`🎨  Design (${d.width}x${d.height})\n`);
          for (const v of data.result.videos || []) {
            if (v.videoUrl) process.stderr.write(`🎬  Video: ${v.videoUrl}\n`);
            else if (v.status === 'failed') process.stderr.write(`🎬  Video ${v.taskId}: failed${v.error ? ` — ${v.error}` : ''}\n`);
            else process.stderr.write(`🎬  Video ${v.taskId}: ${v.status || 'submitted'}\n`);
          }
          printCompletionActions(data);
          for (const m of data.result.music || []) {
            if (m.audioUrl) process.stderr.write(`🎵  Music: ${m.audioUrl}\n`);
            else process.stderr.write(`🎵  Music ${m.taskId}: ${m.status || 'submitted'}\n`);
          }
          if (data.result.error) process.stderr.write(`❌  ${data.result.error}\n`);
        }
        process.stderr.write(`🔗  ${data.projectUrl}\n`);
        printRunUsage(data.usage);
      }

      // Let piped JSON drain before exiting; immediate exit truncates long traces.
      if (data.status === 'failed' || data.status === 'aborted') process.exitCode = 1;
      return data;
    }
  }
}

// ─── Pick Helper ────────────────────────────────────────────────────────────

function applyPick(data, field) {
  const videoUrls = [...new Set([
    ...(data.output || []).filter(o => o.type === 'video' && o.url).map(o => o.url),
    ...(data.result?.videos || []).filter(v => v.videoUrl).map(v => v.videoUrl),
  ])];
  switch (field) {
    case 'first_image_url': return data.output?.find(o => o.type === 'image')?.url || null;
    case 'image_urls': return (data.output || []).filter(o => o.type === 'image' && o.url).map(o => o.url);
    case 'first_video_url': return videoUrls[0] || null;
    case 'video_urls': return videoUrls;
    case 'first_design_url': return data.output?.find(o => o.type === 'design')?.url || null;
    case 'design_urls': return (data.output || []).filter(o => o.type === 'design' && o.url).map(o => o.url);
    case 'first_music_url': return data.output?.find(o => o.type === 'music' && o.url)?.url || null;
    case 'music_urls': return (data.output || []).filter(o => o.type === 'music' && o.url).map(o => o.url);
    case 'next_steps': return collectCompletionActions(data).map(action => ({
      label: action.label,
      prompt: action.prompt,
      description: action.description,
      source: action.source,
    }));
    case 'studio_run': return [...(data.output || [])].reverse().find(o => o.type === 'studio_run') || null;
    case 'studio_recipe': return [...(data.output || [])].reverse().find(o => o.type === 'studio_run')?.recipe || null;
    case 'project_url': return data.project_url || data.projectUrl || null;
    case 'usage': return data.usage || null;
    case 'credits_used': return typeof data.usage?.credits_net === 'number' ? data.usage.credits_net : null;
    case 'output': return data.output || [];
    case 'text': return data.output?.find(o => o.type === 'text')?.content || null;
    case 'status': return data.status;
    default: return data[field] !== undefined ? data[field] : null;
  }
}

// ─── Watch (incremental event stream) ───────────────────────────────────────

async function watchRun(baseUrl, headers, runId, opts = {}) {
  const { interval = 5000, jsonl = true } = opts;
  let lastOutput = [];
  const start = Date.now();

  while (true) {
    const elapsed = Math.round((Date.now() - start) / 1000);
    let data;
    try {
      const res = await fetch(`${baseUrl}/api/agent/run/${runId}`, { headers });
      if (!res.ok) {
        if (elapsed > AGENT_WAIT_TIMEOUT_SECONDS) { process.stderr.write(`Timeout after ${elapsed}s\n`); process.exit(2); }
        await new Promise(r => setTimeout(r, interval));
        continue;
      }
      data = await res.json();
      data = await reconcileRunWithProjectMedia(baseUrl, headers, data);
    } catch {
      await new Promise(r => setTimeout(r, interval));
      continue;
    }

    const currentOutput = data.output || [];

    // Diff: find new or updated items
    for (const item of currentOutput) {
      const prev = lastOutput.find(o => o.id === item.id);
      if (!prev) {
        // New item
        if (jsonl) console.log(JSON.stringify({ event: 'output.added', item }));
        else process.stderr.write(`+ [${item.type}] ${item.url || item.content?.slice(0, 60) || item.status}\n`);
      } else if (JSON.stringify(prev) !== JSON.stringify(item)) {
        // Updated item (e.g. video status changed)
        if (jsonl) console.log(JSON.stringify({ event: 'output.updated', item }));
        else process.stderr.write(`~ [${item.type}] ${item.status} ${item.url || item.error || ''}\n`);
      }
    }

    lastOutput = currentOutput;

    // Check terminal status
    if (!data.incomplete && (data.status === 'completed' || data.status === 'failed' || data.status === 'aborted')) {
      if (jsonl) console.log(JSON.stringify({ event: 'done', status: data.status, ...(data.usage ? { usage: data.usage } : {}) }));
      else printRunUsage(data.usage);
      if (data.status === 'failed' || data.status === 'aborted') process.exit(1);
      process.exit(0);
    }

    const waitMs = data.next_poll_after_ms || interval;
    await new Promise(r => setTimeout(r, waitMs));
  }
}

// ─── Async Task Polling ──────────────────────────────────────────────────────

async function pollVideo(baseUrl, headers, taskId, snapshotId) {
  const label = snapshotId ? (taskId ? `${taskId} (snapshot)` : snapshotId) : taskId;
  process.stderr.write(`🎬 Waiting for video ${label}...\n`);
  const start = Date.now();
  // v2: poll /api/video-snapshot/[snapshotId]; v1: poll /api/animate/[taskId]
  const endpoint = snapshotId
    ? `${baseUrl}/api/video-snapshot/${snapshotId}`
    : `${baseUrl}/api/animate/${taskId}`;
  while (true) {
    await new Promise(r => setTimeout(r, 10_000));
    const elapsed = Math.round((Date.now() - start) / 1000);
    try {
      const res = await fetch(endpoint, { headers });
      if (!res.ok) continue;
      const data = await res.json();
      if (data.videoUrl) { process.stderr.write(`\r🎬 Video done (${elapsed}s): ${data.videoUrl}\n`); return data.videoUrl; }
      if (data.status === 'failed' || data.status === 'abandoned') { process.stderr.write(`\r🎬 Video ${data.status} (${elapsed}s)${data.error ? `: ${data.error}` : ''}\n`); return null; }
      process.stderr.write(`\r🎬 Video rendering... ${elapsed}s`);
    } catch { /* retry */ }
    if (elapsed > 600) { process.stderr.write(`\r🎬 Video timeout (${elapsed}s)\n`); return null; }
  }
}

async function pollMusic(baseUrl, headers, taskId) {
  process.stderr.write(`🎵 Waiting for music ${taskId}...\n`);
  const start = Date.now();
  while (true) {
    await new Promise(r => setTimeout(r, 5_000));
    const elapsed = Math.round((Date.now() - start) / 1000);
    try {
      const res = await fetch(`${baseUrl}/api/music/${taskId}`, { headers });
      if (!res.ok) continue;
      const data = await res.json();
      const trackUrl = data.audioUrl || data.tracks?.[0]?.audioUrl;
      const streamUrl = data.streamAudioUrl || data.tracks?.[0]?.streamAudioUrl;
      if (data.status === 'completed' || trackUrl) {
        const tracks = data.tracks || [];
        if (tracks.length > 1) {
          process.stderr.write(`\r🎵 Music done (${elapsed}s): ${tracks.length} tracks\n`);
          tracks.forEach((t, i) => process.stderr.write(`   ${i + 1}. ${t.title} (${Math.round(t.duration)}s) — ${t.audioUrl}\n`));
        } else {
          process.stderr.write(`\r🎵 Music done (${elapsed}s): ${trackUrl}\n`);
        }
        return trackUrl;
      }
      if (streamUrl && elapsed > 20) process.stderr.write(`\r🎵 Music streaming: ${streamUrl}\n`);
      if (data.status === 'failed') { process.stderr.write(`\r🎵 Music failed (${elapsed}s)\n`); return null; }
      process.stderr.write(`\r🎵 Music generating... ${elapsed}s`);
    } catch { /* retry */ }
    if (elapsed > 300) { process.stderr.write(`\r🎵 Music timeout (${elapsed}s)\n`); return null; }
  }
}

// ─── Create Project ──────────────────────────────────────────────────────────

async function createProject(baseUrl, headers, opts) {
  const body = {};
  if (opts.imageUrls?.length) {
    body.imageUrls = opts.imageUrls;
  } else if (opts.images?.length) {
    body.imageBase64s = opts.images.map(f => readImageAsDataUrl(f));
  } else if (opts.imageUrl) {
    body.imageUrl = opts.imageUrl;
  } else if (opts.image) {
    body.imageBase64 = readImageAsDataUrl(opts.image);
  }
  if (opts.title) body.title = opts.title;

  const res = await fetch(`${baseUrl}/api/projects/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  if (!res.ok) { console.error('Create failed:', await res.text()); process.exit(1); }

  const data = await res.json();
  console.log(`✅ Project created`);
  console.log(`   ID: ${data.projectId}`);
  if (data.snapshots?.length) {
    console.log(`   Images: ${data.snapshots.length}`);
    data.snapshots.forEach((s, i) => console.log(`   [${i + 1}] ${s.imageUrl}`));
  }
  console.log(`   URL: ${data.projectUrl}`);
  return data;
}

async function createPrivateLayerProject(baseUrl, headers, title) {
  const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };
  const created = await fetch(`${baseUrl}/api/projects/create`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ title }),
  });
  if (!created.ok) throw new Error('Could not create a project; no image generation was submitted.');
  const { projectId } = await created.json();
  const shareUrl = `${baseUrl}/api/projects/${projectId}/share`;
  const privacy = await fetch(shareUrl, {
    method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ is_public: false }),
  });
  const saved = privacy.ok ? await fetch(shareUrl, { headers }) : null;
  if (!saved?.ok || (await saved.json()).is_public !== false) {
    throw new Error('Could not confirm private project; no image generation was submitted.');
  }
  return projectId;
}

// ─── List Projects ───────────────────────────────────────────────────────────

async function listProjects(baseUrl, headers) {
  const res = await fetch(`${baseUrl}/api/projects/list`, { headers });
  if (!res.ok) { console.error('List failed:', await res.text()); process.exit(1); }
  const { projects } = await res.json();
  if (!projects.length) { console.log('No projects yet. Create one with: makaron create --image <file>'); return; }
  console.log(`📁 ${projects.length} projects\n`);
  for (const p of projects) {
    const age = timeSince(new Date(p.updatedAt));
    console.log(`  ${p.id}  ${p.title.padEnd(30)} ${String(p.snapshotCount).padStart(2)} snaps  ${age}`);
  }
  console.log('');
}

async function listProjectMedia(baseUrl, headers, projectId, opts = {}) {
  const res = await fetch(`${baseUrl}/api/projects/${projectId}/media`, { headers });
  if (!res.ok) { console.error('Project media failed:', await res.text()); process.exit(1); }
  const data = await res.json();
  if (opts.json) {
    if (!opts.silent) console.log(JSON.stringify(data, null, 2));
    return data;
  }

  console.log(`🎞️  ${data.title || 'Untitled'}`);
  console.log(`   Project: ${data.projectUrl || `${APP_URL}/projects/${projectId}`}`);
  const media = data.media || [];
  if (!media.length) {
    console.log('   No timeline media yet.');
    return data;
  }
  for (const item of media) {
    const ref = item.ref || `<<<media_${item.index}>>>`;
    const status = item.status && item.status !== 'completed' ? ` ${item.status}` : '';
    const duration = typeof item.duration === 'number' ? ` ${item.duration}s` : '';
    const dimensions = item.width && item.height ? ` ${item.width}x${item.height}` : '';
    const description = item.description ? ` — ${String(item.description).replace(/\s*\n\s*/g, ' | ')}` : '';
    const sourceRange = item.source_range || item.sourceRange;
    const range = sourceRange
      ? ` source ${formatSeconds(sourceRange.start_sec)}-${formatSeconds(sourceRange.end_sec)}s`
      : '';
    const expires = new Date(item.draft_expires_at ?? NaN);
    const promotion = item.task_id?.startsWith('k45-') && Number.isFinite(expires.getTime())
      ? `\n      ${item.task_id} · 480p draft · ${expires.getTime() > Date.now() ? 'convert by' : 'expired'} ${expires.toISOString()}`
      : '';
    const url = item.url ? `\n      ${item.url}` : '';
    console.log(`  ${String(item.index).padStart(2)}. ${ref} [${item.type}${status}${duration}${dimensions}${range}]${description}${promotion}${url}`);
  }
  return data;
}

async function addProjectMediaSourceRanges(baseUrl, headers, projectId, ranges, opts = {}) {
  const res = await fetch(`${baseUrl}/api/projects/${projectId}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ clips: ranges }),
  });
  if (!res.ok) { console.error('Project media add failed:', await res.text()); process.exit(1); }
  const data = await res.json();
  if (opts.json && !opts.silent) {
    console.log(JSON.stringify(data, null, 2));
    return data;
  }
  if (!opts.silent) {
    for (const item of data.media || []) {
      const range = item.type === 'video' && Number.isFinite(item.start_sec) && Number.isFinite(item.end_sec)
        ? ` ${formatSeconds(item.start_sec)}-${formatSeconds(item.end_sec)}s`
        : '';
      console.log(`${item.ref} [${item.type || 'media'}] ${item.source_url}${range}${item.created ? '' : ' (existing)'}`);
    }
  }
  return data;
}

async function pollRemotionExport(baseUrl, headers, jobId, opts = {}) {
  const start = Date.now();
  while (true) {
    const res = await fetch(`${baseUrl}/api/remotion/export/${jobId}`, { headers });
    if (!res.ok) { process.stderr.write(`Export status failed ${res.status}: ${await res.text()}\n`); process.exit(1); }
    const data = await res.json();
    if (data.status === 'completed' || data.status === 'failed') {
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
      } else if (data.status === 'completed') {
        const duration = typeof data.duration_seconds === 'number' ? `${data.duration_seconds.toFixed(2)}s` : 'unknown';
        const render = typeof data.render_seconds === 'number' ? `${data.render_seconds.toFixed(2)}s` : 'unknown';
        const ratio = typeof data.realtime_ratio === 'number' ? data.realtime_ratio.toFixed(2) : 'unknown';
        if (!opts.quiet) {
          process.stderr.write(`✅ Export complete\n`);
          process.stderr.write(`   Video duration: ${duration}\n`);
          process.stderr.write(`   Export time: ${render}\n`);
          process.stderr.write(`   Duration/export ratio: ${ratio}:1\n`);
          console.log(data.url || data.storageUrl || '');
        }
      } else if (!opts.quiet) {
        process.stderr.write(`❌ Export failed: ${data.error || 'unknown error'}\n`);
      }
      if (data.status === 'failed') process.exit(1);
      return data;
    }

    const elapsed = Math.round((Date.now() - start) / 1000);
    const pct = typeof data.progress === 'number' ? ` ${(data.progress * 100).toFixed(0)}%` : '';
    if (!opts.quiet) process.stderr.write(`\r🎬 Export ${data.status}${pct} (${elapsed}s)`);
    await new Promise(r => setTimeout(r, data.next_poll_after_ms || 3000));
  }
}

async function exportComposition(baseUrl, headers, opts = {}) {
  const body = {
    projectId: opts.projectId,
    snapshotId: opts.snapshotId,
    designPath: opts.designPath,
    design: opts.design,
    outputType: opts.outputType || 'video',
    renderProfile: opts.renderProfile || 'source',
    publish: opts.publish === true,
    name: opts.name,
  };

  if (opts.mediaIndex) {
    if (!body.projectId) {
      process.stderr.write('Usage: makaron materialize --project <id> --media <N> [--wait] [--publish] [--name <slug>] [--json]\n');
      process.exit(1);
    }
    const mediaData = await listProjectMedia(baseUrl, headers, opts.projectId, { json: true, silent: true });
    const item = (mediaData.media || []).find(m => Number(m.index) === Number(opts.mediaIndex));
    if (!item) {
      process.stderr.write(`No media item at index ${opts.mediaIndex}\n`);
      process.exit(1);
    }
    if (item.type !== 'composition' && !item.codePath) {
      process.stderr.write(`Media ${opts.mediaIndex} is ${item.type}, not a Remotion composition.\n`);
      process.exit(1);
    }
    body.snapshotId = item.snapshotId || item.snapshot_id;
    body.designPath = item.codePath || item.designPath || body.designPath;
  }

  if (!body.projectId || (!body.snapshotId && !body.designPath && !body.design)) {
    process.stderr.write('Usage: makaron materialize --project <id> (--media <N> | --snapshot <snapshotId> | --design-path <path> | --design-json <file|->) [--wait] [--publish] [--name <slug>] [--json]\n');
    process.exit(1);
  }

  const res = await fetch(`${baseUrl}/api/remotion/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    process.stderr.write(`Export failed ${res.status}: ${JSON.stringify(data)}\n`);
    process.exit(1);
  }

  if (opts.wait) {
    if (!opts.quiet) process.stderr.write(`🎬 Export queued: ${data.jobId || data.id}\n`);
    return pollRemotionExport(baseUrl, headers, data.jobId || data.id, { json: opts.json, quiet: opts.quiet });
  }

  if (!opts.quiet) {
    if (opts.json) console.log(JSON.stringify(data, null, 2));
    else console.log(data.jobId || data.id);
  }
  return data;
}

function pickExportValue(data, pick) {
  if (!pick) return undefined;
  if (pick === 'url' || pick === 'video_url' || pick === 'first_video_url') return data.url || data.storageUrl || data.storage_url;
  if (pick === 'job_id' || pick === 'id') return data.jobId || data.id;
  if (pick === 'workspace_path') return data.workspacePath || data.workspace_path;
  if (pick === 'status') return data.status;
  if (pick === 'output') return data;
  return data[pick];
}

async function exportAnimatedCompositionsFromRun(baseUrl, headers, data, opts = {}) {
  const projectId = data.projectId || data.project_id;
  if (!projectId) return data;
  const designs = (data.output || []).filter(o => o.type === 'design' && o.animated && o.snapshot_id);
  if (!designs.length) return data;

  const exported = [];
  for (const design of designs) {
    if (!opts.quiet) process.stderr.write(`\n🎬 Exporting composition snapshot ${design.snapshot_id}...\n`);
    const job = await exportComposition(baseUrl, headers, {
      projectId,
      snapshotId: design.snapshot_id,
      wait: true,
      publish: opts.publish === true,
      name: `run-${data.id || 'composition'}-${design.snapshot_id}`,
      quiet: opts.quiet,
    });
    exported.push(job);
    if (job?.url || job?.storageUrl) {
      data.output = data.output || [];
      data.output.push({
        id: `export_${job.id}`,
        type: 'video',
        status: 'completed',
        url: job.url || job.storageUrl,
        export_job_id: job.id,
        source_snapshot_id: design.snapshot_id,
        duration: job.duration_seconds,
        render_seconds: job.render_seconds,
        realtime_ratio: job.realtime_ratio,
        width: job.width,
        height: job.height,
      });
      data.result = data.result || {};
      data.result.videos = data.result.videos || [];
      data.result.videos.push({
        taskId: `remotion-export-${job.id}`,
        status: 'completed',
        videoUrl: job.url || job.storageUrl,
        duration: job.duration_seconds,
        renderSeconds: job.render_seconds,
        realtimeRatio: job.realtime_ratio,
      });
    }
  }
  data.remotion_exports = exported;
  return data;
}

function timeSince(date) {
  const s = Math.floor((Date.now() - date.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// ─── Skill Marketplace ──────────────────────────────────────────────────────

const MARKETPLACE_LOCALES = ['en', 'zh', 'zh-Hant', 'ja'];

function localizedValues(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.values(value).filter(item => typeof item === 'string' && item.trim());
}

function localizedCoverage(value) {
  return MARKETPLACE_LOCALES.filter(locale => typeof value?.[locale] === 'string' && value[locale].trim()).length;
}

function getSkillLabel(skill) {
  return skill.labels?.en || skill.labels?.zh || skill.label || skill.name || skill.id;
}

function slugifySkill(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeMarketplaceSkill(skill) {
  return {
    ...skill,
    label: getSkillLabel(skill),
    skillPath: skill.skillPath || skill.skill_path || null,
    hasSkill: Boolean(skill.skillPath || skill.skill_path),
  };
}

async function fetchMarketplaceSkills(baseUrl, opts = {}) {
  let res;
  try {
    res = await fetch(`${baseUrl}/api/home-skills`);
  } catch (err) {
    if (opts.optional) return null;
    process.stderr.write(`Failed to load marketplace skills: ${err.message || err}\n`);
    process.exit(1);
  }
  if (!res.ok) {
    if (opts.optional) return null;
    process.stderr.write(`Error ${res.status}: ${await res.text()}\n`);
    process.exit(1);
  }
  const data = await res.json();
  const skills = Array.isArray(data) ? data : (data.skills || []);
  return skills.map(normalizeMarketplaceSkill);
}

async function fetchBuiltInSkills(baseUrl) {
  const res = await fetch(`${baseUrl}/api/skills?include=internal`);
  if (!res.ok) {
    process.stderr.write(`Error ${res.status}: ${await res.text()}\n`);
    process.exit(1);
  }
  const data = await res.json();
  return (data.skills || []).filter(skill => skill.builtIn);
}

function isDiscoverableBuiltInSkill(skill) {
  return skill.userSelectable !== false || skill.manifestVisible === true;
}

function builtInSkillSearchText(skill) {
  return [
    skill.name,
    skill.label,
    skill.description,
    skill.studioRunRecipe,
    skill.studioRunProfile,
    skill.canonicalSkill,
    ...(Array.isArray(skill.tags) ? skill.tags : []),
  ].filter(Boolean).join(' ').toLowerCase();
}

function printBuiltInSkills(skills, opts = {}) {
  if (!skills.length) {
    console.log('No built-in skills found.');
    return;
  }
  const heading = opts.heading || 'Built-in skills';
  console.log(`${heading}: ${skills.length}\n`);
  for (const skill of skills) {
    const recipe = skill.studioRunRecipe ? `  [Studio Run: ${skill.studioRunRecipe}]` : '';
    const source = skill.sourceMediaRequired ? '  [source media required]' : '';
    const adapter = skill.sourceProject === 'openmontage'
      ? `  [OpenMontage: ${skill.supportLevel || 'adapted'}${skill.canonicalSkill && skill.canonicalSkill !== skill.name ? ` -> ${skill.canonicalSkill}` : ''}]`
      : '';
    console.log(`  ${skill.name}${recipe}${source}${adapter}`);
    if (skill.description) console.log(`    ${String(skill.description).replace(/\s+/g, ' ').trim()}`);
  }
  if (opts.hint !== false) {
    console.log('\nInspect and use a skill:');
    console.log('  makaron skills show <name> --built-in');
    console.log('  makaron chat --project auto --skill <name> "your request"');
  }
}

function printBuiltInSkill(skill) {
  const description = String(skill.description || '').replace(/\s+/g, ' ').trim();
  console.log(`${skill.label || skill.name} (${skill.name})`);
  if (description) console.log(`\nPurpose:\n  ${description}`);
  console.log('\nBest input:');
  console.log(`  ${skill.inputHint || (skill.sourceMediaRequired ? 'Source media is required. Attach it with --video, --image, or --audio as appropriate.' : 'Start from a clear brief; attach source media when the request depends on existing footage or assets.')}`);
  if (skill.studioRunRecipe || skill.studioRunProfile) {
    console.log('\nWorkflow:');
    if (skill.studioRunRecipe) console.log(`  Studio Run recipe: ${skill.studioRunRecipe}`);
    if (skill.studioRunProfile) console.log(`  Profile: ${skill.studioRunProfile}`);
  }
  if (Array.isArray(skill.tags) && skill.tags.length) {
    console.log(`\nKeywords:\n  ${skill.tags.join(', ')}`);
  }
  console.log('\nThis is a discovery summary; verify production artifacts after the run.');
  console.log('\nUse with chat:');
  const media = skill.sourceMediaRequired ? ' --video <file>' : '';
  console.log(`  makaron chat --project auto${media} --skill ${skill.name} "describe the result you want"`);
}

function marketplaceSearchText(skill) {
  const localized = [...localizedValues(skill.labels), ...localizedValues(skill.prompts)];
  return [
    skill.id,
    skill.label,
    ...localized,
    skill.prompt,
    ...(Array.isArray(skill.categories) ? skill.categories : []),
    slugifySkill(skill.label),
    ...localized.map(slugifySkill),
  ].filter(Boolean).join(' ').toLowerCase();
}

function marketplaceSkillTokens(skill) {
  return [
    skill.id,
    skill.label,
    ...localizedValues(skill.labels),
    ...localizedValues(skill.prompts),
    skill.prompt,
    ...(Array.isArray(skill.categories) ? skill.categories : []),
  ].filter(Boolean).map(value => String(value).toLowerCase());
}

function findMarketplaceSkill(skills, identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const slug = slugifySkill(raw);
  const exact = skills.filter(skill => {
    const labels = Object.values(skill.labels || {}).map(v => String(v).toLowerCase());
    const slugMatches = slug
      ? slugifySkill(getSkillLabel(skill)) === slug ||
        Object.values(skill.labels || {}).some(v => slugifySkill(v) === slug)
      : false;
    return skill.id === raw ||
      skill.id?.toLowerCase() === lower ||
      getSkillLabel(skill).toLowerCase() === lower ||
      labels.includes(lower) ||
      slugMatches;
  });
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    process.stderr.write(`Multiple marketplace skills match "${raw}". Use an id:\n`);
    exact.forEach(skill => process.stderr.write(`  ${skill.id}  ${skill.label}\n`));
    process.exit(1);
  }
  const prefix = skills.filter(skill => skill.id?.startsWith(raw));
  if (prefix.length === 1) return prefix[0];
  return null;
}

function printMarketplaceSkills(skills) {
  if (!skills.length) {
    console.log('No marketplace skills found.');
    return;
  }
  console.log(`📦 ${skills.length} marketplace skills\n`);
  for (const skill of skills) {
    const kind = skill.hasSkill ? 'skill' : 'prompt';
    console.log(`  ${skill.id}  ${skill.label}  [${kind}]`);
  }
}

function printMarketplaceSkill(skill) {
  console.log(`${skill.label}`);
  console.log(`ID: ${skill.id}`);
  console.log(`Type: ${skill.hasSkill ? 'installable skill' : 'prompt template'}`);
  for (const locale of MARKETPLACE_LOCALES) {
    const label = skill.labels?.[locale];
    if (label && label !== skill.label) console.log(`${locale}: ${label}`);
  }
  if (Array.isArray(skill.categories) && skill.categories.length) console.log(`Categories: ${skill.categories.join(', ')}`);
  console.log(`i18n: titles ${localizedCoverage(skill.labels)}/4 · prompts ${localizedCoverage(skill.prompts)}/4`);
  if (skill.prompts?.en || skill.prompt) console.log(`Prompt (en): ${skill.prompts?.en || skill.prompt}`);
  if (skill.image) console.log(`Cover: ${skill.image}`);
  if (skill.hasSkill) console.log(`Install: makaron skills install ${skill.id}`);
}

async function installMarketplaceSkill(baseUrl, headers, skill, opts = {}) {
  if (!skill.hasSkill) {
    process.stderr.write(`"${skill.label}" is a prompt-only marketplace item and has no installable skill package.\n`);
    process.exit(1);
  }
  if (!opts.quiet) process.stderr.write(`📦 Installing skill: ${skill.label}\n`);
  const res = await fetch(`${baseUrl}/api/skills`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ skillPath: skill.skillPath, homeSkillId: skill.id }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    process.stderr.write(`Install failed: ${data.error || res.status}\n`);
    process.exit(1);
  }
  if (!opts.quiet) {
    const suffix = data.alreadyInstalled ? 'already installed' : 'installed';
    process.stderr.write(`✅ Skill ${suffix}: ${data.skillName}\n`);
  }
  return data;
}

async function resolveChatSkill(baseUrl, headers, activeSkill) {
  if (!activeSkill) return undefined;
  const skills = await fetchMarketplaceSkills(baseUrl, { optional: true });
  if (!skills) return activeSkill;
  const marketplaceSkill = findMarketplaceSkill(skills, activeSkill);
  if (!marketplaceSkill) return activeSkill;
  const result = await installMarketplaceSkill(baseUrl, headers, marketplaceSkill);
  return result.skillName;
}

// ─── MCP Tool Caller ─────────────────────────────────────────────────────────

async function callMcpTool(baseUrl, headers, toolName, args, { jsonErrors = false } = {}) {
  const fail = message => {
    if (jsonErrors) console.log(JSON.stringify({ status: 'failed', requestId: args.imageRequestId, error: message }));
    console.error(message);
    process.exit(1);
  };
  let res, data;
  try {
    res = await fetch(`${baseUrl}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } }),
    });
    if (!res.ok) fail(`MCP error ${res.status}: ${await res.text()}`);
    data = await res.json();
  } catch (error) {
    if (args.model === 'gemini-3' && args.outputFormat === 'png' && !args.nanoBananaTask) {
      console.error(`Check the saved PNG without resubmitting: makaron edit --recover-png ${args.imageRequestId} --json`);
    }
    if (!jsonErrors) throw error;
    fail('The request result could not be verified. Retain the image request ID before taking another action.');
  }
  if (data.error) fail(`MCP error: ${data.error.message}`);
  if (data.result?.isError) {
    const message = data.result.content?.filter(c => c.type === 'text').map(c => c.text).join('\n') || 'Unknown tool error';
    fail(`MCP tool failed: ${message}`);
  }
  printMcpCharge(res);
  return data.result;
}

// ─── Image Validation ────────────────────────────────────────────────────────

function detectMime(buf) {
  if (buf[0]===0xFF && buf[1]===0xD8) return 'image/jpeg';
  if (buf[0]===0x89 && buf[1]===0x50 && buf[2]===0x4E && buf[3]===0x47) return 'image/png';
  if (buf[0]===0x52 && buf[1]===0x49 && buf[2]===0x46 && buf[3]===0x46 && buf[8]===0x57 && buf[9]===0x45 && buf[10]===0x42 && buf[11]===0x50) return 'image/webp';
  if (buf[0]===0x47 && buf[1]===0x49 && buf[2]===0x46) return 'image/gif';
  if (buf.length >= 8 && buf[4]===0x66 && buf[5]===0x74 && buf[6]===0x79 && buf[7]===0x70) return 'image/heic';
  return null;
}

function validateImage(filePath) {
  if (!fs.existsSync(filePath)) return { error: `File not found: ${filePath}` };
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return { error: `File is empty: ${filePath}` };
  if (stat.size > 10 * 1024 * 1024) return { error: `File too large: ${(stat.size/1024/1024).toFixed(1)}MB (max 10MB). Resize before uploading.` };
  const header = Buffer.alloc(12);
  const fd = fs.openSync(filePath, 'r');
  fs.readSync(fd, header, 0, 12, 0);
  fs.closeSync(fd);
  const mime = detectMime(header);
  if (!mime) return { error: `Unsupported format: ${path.extname(filePath)}. Supported: JPEG, PNG, WebP` };
  if (mime === 'image/heic') return { error: `HEIC format not supported via CLI. Convert first:\n   sips -s format jpeg "${filePath}" --out output.jpg` };
  if (mime === 'image/gif') return { error: `GIF format not supported. Convert to JPEG or PNG first.` };
  return { ok: true, mime };
}

function readImageAsDataUrl(filePath) {
  const v = validateImage(filePath);
  if (!v.ok) { console.error(`❌ Cannot upload: ${path.basename(filePath)}\n   ${v.error}`); process.exit(1); }
  const buf = fs.readFileSync(filePath);
  return `data:${v.mime};base64,${buf.toString('base64')}`;
}

async function uploadFileResumable(uploadUrl, token, storagePath, filePath, contentType) {
  const chunkSize = 6 * 1024 * 1024;
  const size = fs.statSync(filePath).size;
  const bucket = new URL(uploadUrl).pathname.match(/\/object\/upload\/sign\/([^/]+)\//)?.[1];
  if (!bucket || !storagePath) {
    process.stderr.write('⚠️ Missing resumable upload metadata. Update the Makaron service and retry.\n');
    return null;
  }
  const headers = { 'Tus-Resumable': '1.0.0', 'x-signature': token, apikey: SUPABASE_ANON_KEY };
  const metadata = Object.entries({ bucketName: decodeURIComponent(bucket), objectName: storagePath, contentType, cacheControl: '3600' })
    .map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');
  let file;
  try {
    const created = await fetch(new URL('/storage/v1/upload/resumable/sign', uploadUrl), {
      method: 'POST',
      headers: { ...headers, 'Upload-Length': String(size), 'Upload-Metadata': metadata },
      signal: AbortSignal.timeout(60_000),
    });
    if (!created.ok || !created.headers.get('location')) {
      process.stderr.write(`⚠️ Failed to start resumable upload (HTTP ${created.status}).\n`);
      return null;
    }
    const location = new URL(created.headers.get('location'), uploadUrl);
    const offsetFrom = response => {
      const raw = response.headers.get('upload-offset');
      const value = raw === null ? NaN : Number(raw);
      return Number.isSafeInteger(value) && value >= 0 && value <= size ? value : null;
    };
    let offset = 0;
    let retries = 0;
    let progress = 0;
    file = await fs.promises.open(filePath, 'r');
    const buffer = Buffer.alloc(chunkSize);
    while (offset < size) {
      const length = Math.min(chunkSize, size - offset);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await file.read(buffer, read, length - read, offset + read);
        if (!bytesRead) throw new Error('Unexpected end of upload file');
        read += bytesRead;
      }
      let response;
      try {
        response = await fetch(location, {
          method: 'PATCH',
          headers: { ...headers, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
          body: buffer.subarray(0, length),
          signal: AbortSignal.timeout(60_000),
        });
      } catch {
        // A lost response may still mean the chunk committed. HEAD reconciles it.
      }
      const next = response?.ok ? offsetFrom(response) : null;
      if (next === offset + length) {
        offset = next;
        retries = 0;
      } else {
        if (response && !response.ok && response.status < 500 && ![408, 409, 429].includes(response.status)) {
          process.stderr.write(`⚠️ Failed to upload file (HTTP ${response.status}).\n`);
          return null;
        }
        if (++retries > 3) throw new Error('Resumable upload retries exhausted');
        await new Promise(resolve => setTimeout(resolve, 1000 * retries));
        const head = await fetch(location, { method: 'HEAD', headers, signal: AbortSignal.timeout(60_000) }).catch(() => null);
        const committed = head?.ok ? offsetFrom(head) : null;
        if (committed !== null) {
          if (committed < offset || committed > offset + length) throw new Error('Invalid resumable upload offset');
          if (committed > offset) { offset = committed; retries = 0; }
        }
        continue;
      }
      const percent = Math.floor(offset / size * 10) * 10;
      if (percent > progress) {
        progress = percent;
        process.stderr.write(`📤 Upload ${percent}%\n`);
      }
    }
    return true;
  } catch {
    process.stderr.write('⚠️ Resumable upload failed. Retry the upload.\n');
    return null;
  } finally {
    await file?.close();
  }
}

/**
 * Upload a local file via signed URL (works for both images and videos).
 * 1. POST /api/storage/upload-url → get signed URL + public URL
 * 2. Upload directly to Storage; files over 6MB use signed TUS chunks.
 * Returns public URL on success, null on failure.
 */
async function uploadFileViaSignedUrl(baseUrl, headers, projectId, filePath, contentType, options = {}) {
  const filename = path.basename(filePath);
  // Step 1: get signed upload URL
  const urlRes = await fetch(`${baseUrl}/api/storage/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ projectId, filename, contentType, uploadKind: options.uploadKind }),
  });
  if (!urlRes.ok) {
    process.stderr.write(`⚠️ Failed to get upload URL: ${await urlRes.text()}\n`);
    return null;
  }
  const { uploadUrl, token, publicUrl, path: storagePath } = await urlRes.json();

  if (fs.statSync(filePath).size > 6 * 1024 * 1024) {
    return await uploadFileResumable(uploadUrl, token, storagePath, filePath, contentType) ? publicUrl : null;
  }

  // Step 2: PUT file directly to Supabase Storage
  const file = fs.createReadStream(filePath);
  try {
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(fs.statSync(filePath).size),
        'Authorization': `Bearer ${token}`,
      },
      body: file,
      duplex: 'half',
    });
    if (!putRes.ok) {
      process.stderr.write(`⚠️ Failed to upload file: ${await putRes.text()}\n`);
      return null;
    }
    return publicUrl;
  } finally {
    file.destroy();
  }
}

async function uploadImageFilesViaSignedUrl(baseUrl, headers, projectId, imagePaths) {
  const urls = [];
  for (const imagePath of imagePaths) {
    const valid = validateImage(imagePath);
    if (!valid.ok) {
      process.stderr.write(`❌ Cannot upload: ${path.basename(imagePath)}\n   ${valid.error}\n`);
      process.exit(1);
    }
    process.stderr.write(`📤 Uploading ${path.basename(imagePath)}...\n`);
    const url = await uploadFileViaSignedUrl(baseUrl, headers, projectId, imagePath, valid.mime);
    if (!url) {
      process.stderr.write(`❌ Failed to upload image: ${imagePath}\n`);
      process.exit(1);
    }
    urls.push(url);
  }
  return urls;
}

function imageToArg(imgPath) {
  if (imgPath.startsWith('http://') || imgPath.startsWith('https://')) return imgPath;
  return readImageAsDataUrl(imgPath);
}

function isHttpUrl(value) {
  return value?.startsWith('http://') || value?.startsWith('https://');
}

function probeVideoWithFfprobe(videoPath) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height:format=duration',
      '-of', 'json',
      videoPath,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const data = JSON.parse(out);
    const stream = data.streams?.[0] || {};
    const duration = Number(data.format?.duration);
    const width = Number(stream.width);
    const height = Number(stream.height);
    if (Number.isFinite(duration) && width > 0 && height > 0) {
      return { duration, width, height };
    }
  } catch { /* ffprobe unavailable or file unsupported */ }
  return null;
}

function probeVideoWithFfmpeg(videoPath) {
  try {
    const out = execFileSync('ffmpeg', ['-i', videoPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return parseFfmpegProbe(out);
  } catch (e) {
    const text = `${e.stdout || ''}\n${e.stderr || ''}`;
    return parseFfmpegProbe(text);
  }
}

function parseFfmpegProbe(text) {
  const durationMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const sizeMatch = text.match(/Video:.*?(\d{2,5})x(\d{2,5})/);
  if (!durationMatch || !sizeMatch) return null;
  const duration = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
  const width = Number(sizeMatch[1]);
  const height = Number(sizeMatch[2]);
  if (!Number.isFinite(duration) || width <= 0 || height <= 0) return null;
  return { duration, width, height };
}

function probeLocalVideo(videoPath) {
  return probeVideoWithFfprobe(videoPath) || probeVideoWithFfmpeg(videoPath);
}

function probeAudioDurationWithFfprobe(audioPath) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'json',
      audioPath,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const data = JSON.parse(out);
    const duration = Number(data.format?.duration);
    if (Number.isFinite(duration) && duration > 0) return duration;
  } catch { /* ffprobe unavailable or file unsupported */ }
  return null;
}

function getAudioMimeFromExt(ext) {
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'wav') return 'audio/wav';
  return null;
}

function validateAudioReferenceFile(audioPath, { maxDuration = MAX_AUDIO_REFERENCE_DURATION } = {}) {
  if (!fs.existsSync(audioPath)) {
    return { ok: false, error: `Audio file not found: ${audioPath}` };
  }
  const stat = fs.statSync(audioPath);
  if (stat.size === 0) {
    return { ok: false, error: `Audio file is empty: ${audioPath}` };
  }
  if (stat.size > MAX_AUDIO_REFERENCE_FILE_SIZE) {
    return { ok: false, error: `Audio too large: ${(stat.size / 1024 / 1024).toFixed(1)}MB (max ${MAX_AUDIO_REFERENCE_FILE_SIZE_MB}MB).` };
  }
  const ext = path.extname(audioPath).slice(1).toLowerCase();
  const mime = getAudioMimeFromExt(ext);
  if (!mime) {
    return { ok: false, error: `Unsupported audio format: .${ext || 'unknown'}. Use MP3 or WAV.` };
  }
  const duration = probeAudioDurationWithFfprobe(audioPath);
  if (duration == null) {
    return { ok: false, error: 'Cannot read audio duration. Install ffprobe or use a public MP3/WAV URL.' };
  }
  if (duration < MIN_AUDIO_REFERENCE_DURATION) {
    return { ok: false, error: `Audio too short: ${formatSeconds(duration)}s (min ${MIN_AUDIO_REFERENCE_DURATION}s).` };
  }
  if (maxDuration != null && duration > maxDuration + MAX_AUDIO_REFERENCE_DURATION_TOLERANCE) {
    return { ok: false, error: `Audio too long: ${formatSeconds(duration)}s (max ${maxDuration}s, with ${MAX_AUDIO_REFERENCE_DURATION_TOLERANCE}s metadata tolerance).` };
  }
  return { ok: true, mime, meta: { duration, fileSizeBytes: stat.size } };
}

function validateAudioReferenceUrl(audioUrl) {
  let parsed;
  try {
    parsed = new URL(audioUrl);
  } catch {
    return { ok: false, error: `Invalid audio URL: ${audioUrl}` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `Invalid audio URL protocol: ${parsed.protocol}` };
  }
  const ext = path.extname(parsed.pathname).slice(1).toLowerCase();
  const mime = getAudioMimeFromExt(ext);
  if (!mime) {
    return { ok: false, error: `Unsupported audio URL format: .${ext || 'unknown'}. Use an MP3 or WAV URL.` };
  }
  return { ok: true, mime };
}

async function probeAudioReferenceUrl(audioUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(audioUrl, {
      method: 'HEAD',
      signal: controller.signal,
      headers: { Accept: 'audio/mpeg,audio/wav,audio/wave,audio/x-wav,*/*' },
    });
    if (!res.ok) return { ok: true, warning: `Could not HEAD probe audio URL (${res.status}); storing external URL as-is.` };
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_AUDIO_REFERENCE_FILE_SIZE) {
      return { ok: false, error: `Audio URL appears too large: ${(contentLength / 1024 / 1024).toFixed(1)}MB (max ${MAX_AUDIO_REFERENCE_FILE_SIZE_MB}MB).` };
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('audio/') && !contentType.includes('octet-stream')) {
      return { ok: false, error: `Audio URL content-type is not audio: ${contentType}` };
    }
    return { ok: true, fileSizeBytes: contentLength || undefined };
  } catch {
    return { ok: true, warning: 'Could not HEAD probe audio URL; storing external URL as-is.' };
  } finally {
    clearTimeout(timer);
  }
}

function titleFromAudioInput(value) {
  if (isHttpUrl(value)) {
    try {
      const name = decodeURIComponent(new URL(value).pathname.split('/').filter(Boolean).pop() || '');
      return name || 'Reference audio';
    } catch {
      return 'Reference audio';
    }
  }
  return path.basename(value);
}

async function importAudioTracks(baseUrl, headers, projectId, audios) {
  const res = await fetch(`${baseUrl}/api/music/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ projectId, audios }),
  });
  if (!res.ok) {
    process.stderr.write(`❌ Failed to import audio: ${await res.text()}\n`);
    process.exit(1);
  }
  return await res.json();
}

function validateVideoFile(videoPath, options = {}) {
  const maxDuration = options.maxDuration ?? MAX_VIDEO_UPLOAD_DURATION;
  const durationTolerance = options.durationTolerance ?? MAX_VIDEO_UPLOAD_DURATION_TOLERANCE;
  const minFramePixels = options.minFramePixels ?? 0;
  const minSide = options.minSide ?? 0;
  const maxSide = options.maxSide ?? Infinity;
  const minAspect = options.minAspect ?? 0;
  const maxAspect = options.maxAspect ?? Infinity;
  const allowedExtensions = options.allowedExtensions ?? ['mp4', 'mov', 'webm'];
  const maxFramePixels = options.maxFramePixels ?? MAX_VIDEO_FRAME_PIXELS;
  const maxFileSize = options.maxFileSize ?? MAX_VIDEO_UPLOAD_FILE_SIZE;
  if (!fs.existsSync(videoPath)) {
    return { ok: false, error: `Video file not found: ${videoPath}` };
  }
  const stat = fs.statSync(videoPath);
  if (stat.size > maxFileSize) {
    return { ok: false, error: `Video too large: ${(stat.size / 1024 / 1024).toFixed(1)}MB (max ${(maxFileSize / 1024 / 1024).toFixed(0)}MB).` };
  }
  const ext = path.extname(videoPath).slice(1).toLowerCase();
  if (!allowedExtensions.includes(ext)) {
    return { ok: false, error: `Unsupported video format: .${ext}. Use ${allowedExtensions.map(value => value.toUpperCase()).join(' or ')}.` };
  }
  const meta = probeLocalVideo(videoPath);
  if (!meta) {
    return { ok: false, error: 'Cannot read video duration/resolution. Install ffmpeg/ffprobe or use the normal frontend upload flow.' };
  }
  if (meta.duration > maxDuration + durationTolerance) {
    return { ok: false, error: `Video too long: ${formatSeconds(meta.duration)}s (max ${maxDuration}s, with ${durationTolerance}s metadata tolerance)` };
  }
  if (meta.width * meta.height > maxFramePixels) {
    return { ok: false, error: `Video resolution too high: ${meta.width}x${meta.height} (${meta.width * meta.height} px). Max is ${maxFramePixels} pixels.` };
  }
  const framePixels = meta.width * meta.height;
  const aspect = meta.width / meta.height;
  if (
    framePixels < minFramePixels ||
    meta.width < minSide ||
    meta.height < minSide ||
    meta.width > maxSide ||
    meta.height > maxSide ||
    aspect < minAspect ||
    aspect > maxAspect
  ) {
    return { ok: false, error: `Video size does not meet provider limits: ${meta.width}x${meta.height} (${framePixels} px, aspect ${aspect.toFixed(2)}). Required: frame pixels >=${minFramePixels}, sides ${minSide}-${Number.isFinite(maxSide) ? maxSide : '∞'}px, aspect ${minAspect}-${Number.isFinite(maxAspect) ? maxAspect : '∞'}. Resize/pad with FFmpeg before submitting.` };
  }
  const mime = ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4';
  return { ok: true, mime, meta };
}

function validateVideoFileForAnalysis(videoPath) {
  if (!fs.existsSync(videoPath)) {
    return { ok: false, error: `Video file not found: ${videoPath}` };
  }
  const stat = fs.statSync(videoPath);
  if (stat.size === 0) {
    return { ok: false, error: `Video file is empty: ${videoPath}` };
  }
  if (stat.size > MAX_VIDEO_UPLOAD_FILE_SIZE) {
    return { ok: false, error: `Video too large: ${(stat.size / 1024 / 1024).toFixed(1)}MB (max ${MAX_VIDEO_UPLOAD_FILE_SIZE_MB}MB). Compress or split the video before uploading.` };
  }
  const ext = path.extname(videoPath).slice(1).toLowerCase();
  if (!['mp4', 'mov', 'webm'].includes(ext)) {
    return { ok: false, error: `Unsupported video format: .${ext}. Use MP4, MOV, or WebM.` };
  }
  const mime = ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4';
  return { ok: true, mime };
}

async function saveMcpImage(result, outputPath, { json = false } = {}) {
  const content = result?.content || [];
  const texts = content.filter(c => c.type === 'text');
  const images = content.filter(c => c.type === 'image' || (c.type === 'resource_link' && c.mimeType?.startsWith('image/')));
  for (const text of texts) process.stderr.write(`${text.text}\n`);
  if (result?.isError) { process.exitCode = 1; return null; }
  const saved = [];
  const stamp = Date.now();
  for (const [index, image] of images.entries()) {
    const extension = ({ 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg' })[image.mimeType];
    if (!extension) throw new Error(`Unsupported generated MIME type: ${image.mimeType}`);
    const requestedExtension = outputPath ? path.extname(outputPath).slice(1).toLowerCase() : '';
    const compatible = extension === 'jpg' ? ['jpg', 'jpeg'].includes(requestedExtension) : requestedExtension === extension;
    const stem = outputPath ? outputPath.slice(0, outputPath.length - path.extname(outputPath).length) : `makaron-output-${stamp}`;
    const suffix = images.length > 1 ? `-${index + 1}` : '';
    const out = `${stem}${suffix}.${compatible ? requestedExtension : extension}`;
    if (outputPath && !compatible) process.stderr.write(`Output is ${image.mimeType}; saving as ${out} so bytes and filename agree.\n`);
    if (image.type === 'resource_link') {
      fs.writeFileSync(out, await downloadImageOriginal(image.uri));
    } else fs.writeFileSync(out, Buffer.from(image.data, 'base64'));
    if (!json) console.log(out);
    saved.push(out);
  }
  if (!json && !images.length) for (const text of texts) console.log(text.text);
  return saved.length === 1 ? saved[0] : saved;
}

async function analyzeVideoCli(baseUrl, headers, rawVideo, questionParts) {
  if (!rawVideo) {
    console.error('Usage: makaron analyze --video <file|url> ["question"]');
    process.exit(1);
  }
  let videoUrl = isHttpUrl(rawVideo) ? rawVideo : null;
  if (videoUrl) {
    process.stderr.write('📹 Using public video URL for analysis; provider limits apply.\n');
  } else {
    const valid = validateVideoFileForAnalysis(rawVideo);
    if (!valid.ok) { console.error(`❌ ${valid.error}`); process.exit(1); }
    process.stderr.write(`📹 Uploading ${path.basename(rawVideo)} (${(fs.statSync(rawVideo).size/1024/1024).toFixed(1)}MB)...\n`);
    videoUrl = await uploadFileViaSignedUrl(baseUrl, headers, undefined, rawVideo, valid.mime);
    if (!videoUrl) process.exit(1);
    process.stderr.write(`📹 Uploaded: ${path.basename(rawVideo)}\n`);
  }
  process.stderr.write('🔎 Analyzing video...\n');
  const question = questionParts.join(' ').trim() || undefined;
  const result = await callMcpTool(baseUrl, headers, 'makaron_analyze_video', { videoUrl, question });
  const text = result?.content?.find(c => c.type === 'text')?.text;
  if (text) console.log(text);
}

// ─── Help ───────────────────────────────────────────────────────────────────

function hasHelpFlag(values) {
  return values.includes('--help') || values.includes('-h');
}

function printEditHelp() {
  console.log(`Makaron edit — generate or edit an image directly

Usage:
  makaron edit [options] "prompt"

Options:
  --image <file|url>        Base image to edit. Omit for text-to-image.
  --ref <file|url>          Additional reference image. Repeatable; model-specific limit (Nano Banana 2.1: 14 total inputs).
  --image-request-id <uuid> Stable generation ID for Nano Banana 3, Kling Image 4.0 or FLUX 3.1 Image. Generated when omitted.
  --recover-png <uuid>      Retrieve a published Nano Banana 3 PNG by image request ID. Only --out and --json allowed.
  --mask <file|url>         Nano Banana 3 binary PNG matching the opaque base. White edits, black preserves.
  --nano-task <task>        Nano Banana 3: upscale, layers, depth or normal. Supply one --image.
                            depth = estimated metric rainbow PNG. normal = camera-space RGB PNG.
                            Maps default to 2K, high reasoning. Optional prompt steers geometry.
  --project <id|auto>       Save Nano Banana 3 layer output to an owned project or create a private one.
  --svg-part <id[=label]>   Repeat for parts that must move independently within their SVG group.
  --json                   Return machine-readable assets, layer structure, and project link. Use --out to download.
  --bounding-boxes <path>   FLUX 3.1 Image layout as a JSON file (or - for stdin).
  --image-model <id>        gemini, gemini-3, gemini-2.1, gemini-lite, qwen-spicy, openai, gpt-image-2.6-flare, gpt-image-2.6-sunburst, wan2.7-image, mj-v8.2, seedream-5.5, kling-image-4.0, or flux-3.1-image. gemini selects classic Nano Banana 2 (Gemini 3.1 Flash Image GA). nano-banana selects Nano Banana 3; legacy qwen maps to qwen-spicy.
  --skill <id>              enhance, creative, wild, or captions.
  --image-resolution <id>  Nano Banana 3: 1K/2K/4K/8K or WIDTHxHEIGHT; Kling Image 4.0: 2K/4K/8K; Seedream 5.5 supports 1K, 1.5K, 2K and 3K. FLUX 3.1 Image defaults to 1K. Auto remains Flare-first.
  --nsfw                  Route NSFW directly to Qwen Spicy.
  --aspect <ratio>          Output aspect ratio, for example 1:1, 16:9, or 9:16.
  --background <mode>       auto, opaque, or transparent.
  --quality <tier>          GPT Image 2.6: auto, low, medium, high (default low). FLUX 3.1: low or omitted = Fast, high = Quality.
  --image-reasoning <tier>  low, medium, high (GPT Image 2.6 or Nano Banana 3).
  --output-format <format> png, jpeg, webp, gif, svg. Nano Banana 3 accepts png, jpeg and layered svg.
  --frame-count <n>         GIF frames 2-16, default 9; 960px frames up to 9, 816px for 10-12, 720px for 13-16.
  --frame-duration-ms <n>  GIF frame delay, default 200; multiples of 10.
  --gif-size <size>         sticker (~512px frames, about half cost) or full (default, largest frames).
  --out <file>              Save images; batches use name-1.ext, name-2.ext, etc.
  --mj-speed <mode>         fast (up to 4 images) or draft (up to 24).
  --mj-quality <mode>       standard or hd; HD regenerates, not lossless upscaling.
  --style-ref <url|code>    Repeatable Midjourney public HTTPS style URL or numeric sref code.
  --mj-style-weight <n>    Style reference weight, integer 0–1000.
  --mj-stylize <n>         Stylization, integer 0–1000.
  --mj-chaos <n>           Variety, integer 0–100.
  --mj-seed <n>            Seed, integer 0–4294967295.
  --mj-raw                 Use Raw mode.
  --help, -h                Show this help.

Notes:
  FLUX 3.1 Image supports fast text-to-image and reference editing with up to ten
  input images. Default 1K JPEG. For a region edit, pass --bounding-boxes and
  refer to the object's label in your prompt.
  GPT Image 2.6 defaults to low rendering quality + high reasoning.
  New GIF art and animated memes: use makaron chat with GPT Image 2.6 Flare.
  animated-gif is for existing-frame assembly or explicit timing/export controls.
  PNG/JPEG/WebP and animated GIF originals are preserved in the returned file.
  Nano Banana 3 SVG supports source edits with nested groups and editable lettering. GPT Image 2.6 SVG is text-to-image only.
  GIF frames share the pixel budget. No format substitution.
  MJ options require --image-model mj-v8.2; Draft + HD is invalid. Describe the scene
  naturally; the server prepares the English prompt. MJ is generation, not precise editing.
  Model selection is optional. Transparent output defaults to GPT Image 2.6 Flare; explicit Seedream 5.5 retains native PNG alpha
  and fails instead of returning an opaque fallback.

Examples:
  makaron edit --image photo.jpg --nano-task depth --out depth.png
  makaron edit --image photo.jpg --nano-task normal --out normal.png "Follow the fabric folds"
  makaron edit --image photo.jpg --nano-task layers --json --out layer.png "Separate the cup and its shadow"
  makaron edit --image card.jpg --image-model gemini-3 --output-format svg --svg-part layer-logo=Logo --project auto --json "Keep the card text editable"
  makaron edit --image-model flux-3.1-image --out poster.jpg "a ceramic studio poster"
  makaron edit --image portrait.jpg --image-model qwen-spicy --out result.jpg "cinematic warm light"
  makaron edit --image product.jpg --ref style.png --aspect 1:1 "use this visual style"
  makaron edit --image-model gpt-image-2.6-flare --background transparent --out sticker.png "a magenta star sticker"
`);
}

function printVideoCreateHelp() {
  console.log(`Makaron video create — call a video model directly

Usage:
  makaron video create --script "..." [media options] [generation options]

Inputs:
  --script <text>           Video prompt or shot script.
  --script-file <file>      Read the script from a UTF-8 file.
  --image <file|url>        Image input. Repeatable where the model supports it.
  --video <file|url>        Video input. Repeatable where the model supports it.
  --audio <file|url>        Audio input. Repeatable where the model supports it.
  --voice <preset-id>       Grok preset voice. Repeatable, up to 3.

Generation options:
  --video-model <id>        seedance-fast, seedance-mini, seedance, seedance-2.5-flash, seedance-2.5,
                            seedance-2.5-eco (upscaled), seedance-2.5-native (high-cost native 4k: quote before submission),
                            wan-3.0, wan-3.0-prime, redberry-1.0, redberry-1.0-turbo, kling-4, kling-4-flash, seedance-2.6, seedance-2.6-flash, muse-video-2, happywan, magi-2.5, magi-2, grok, google-omni,
                            minimax-h3, minimax-h3-max, fal-h3-max, or sync-lipsync-v3.
  --duration <seconds>      Output duration supported by the selected model.
                            Auto generation uses Kling 4 Flash through 20s,
                            Seedance 2.5 Eco at 21–30s and HappyWan at 31–45s.
  --video-resolution <res> auto, 480p, 720p, 768p, 1080p, 2k, or 4k.
  --aspect <ratio>          9:16, 16:9, 1:1, or another supported ratio.
  --video-operation <mode> generate, edit, or extend (Seedance 2.6 / Muse Video 2 / HappyWan / Seedance 2.5 / Grok / Gemini Omni 1.2); Kling 4 / Kling 4 Flash support generate/edit.
  --extend-direction <dir> forward or backward.
  --output-format <format>  mp4 or mov.
  --generated-audio        Ask the provider to generate audio.
  --no-generated-audio     Disable provider-generated audio.
  --keep-original-sound    Preserve source-video sound where supported.
  --web-search             Enable Seedance 2.5 web search.
  --relaxed-content-filter Opt into Mature Mode (+10%) on Seedance 2.5 or 2.6 Standard. Excludes Flash.
  --help, -h                Show this help.

Recent model choices:
  seedance-2.6-flash  Default for unversioned Seedance in chat, 720p. Use 1080p only when requested or required.
                      EvoLink, 10 images, 5 videos and 5 audios. Edit one video, extend one video alone.
  seedance-2.6  4–30s, 720p/1080p/4k, optional native audio. Up to 30 images, 10 MP4s
                and 10 MP3/WAV clips (≤30s per modality). Use image-to-video for one
                or two boundary frames alone. Edit follows source, extend adds footage.
  muse-video-2  4–30s, 720p with sound. Up to 20 images, 5 audio clips (first 30s each),
                5 MP4s (each >=4s, <=30s combined). @Image1, @Audio1, @Video1.
                --image-workflow image-to-video locks one image alone as first frame.
                edit uses video input. extend continues one clip and returns new footage only.
  kling-4.5     Kling 4.5 Preview, 3–45s, 480p draft (default) or 1080p. Text, --image start,
                or two ordered --image frames (JPG/PNG). For 1–9 references use
                --image-workflow reference-to-video and @Image1, @Image2 in --image order.
                With multiple references, an opening collage may take up part of the video duration.
                To promote on the original channel
                before the reported expiry, use --draft-task-id k45-... (separate 1080p charge).
  kling-4       Kling 4.0 standard: native text/image/video references, 3–30s, 720p/1080p.
                 Native edit preserves source audio; default for video retake.
  kling-4-flash  Kling 4.0 Flash (default): faster Kling 4.0 with the same inputs and edit route;
                 3–20s, 720p only, video inputs <=20s total, script <=2500 characters.
  redberry-1.0  MioRouter, 2–15 whole seconds, 720p (default) or 1080p. Text, first/last frames
                or up to 7 images, 10 videos and 10 audio clips (45s total per type).
  redberry-1.0-turbo  Also native 4k (SDR) and 4k-hdr. Quote first without --max-credits.
  happywan      Alibaba Model Studio Standard, 480p/720p/1080p, whole 2–45s, native audio,
                multimodal references, source-length edit and forward extension.
  magi-2.5      EvoLink 1080p, 4–30s (default 5s). Text only or up to 50 images,
                10 videos and 10 WAV/MP3 clips. Each clip 2–30s, ≤30s per kind.
                Video seconds add credits. For a first and optional last frame use
                --image-workflow image-to-video and 1–2 images alone. Generate only.
                For a new follow-up shot use --video. Use --no-generated-audio for silence.
  magi-2        Sand AI MAGI-2 via EvoLink: 1080p, 4–30s; text-to-video or up to
                 10 images, 5 videos and 5 WAV/MP3 audio references in one request.
                 Video and audio: 2–30s each, 30s total per kind. Non-blank script required.
  google-omni    Gemini Omni 1.2 Flash: 3–15s text/image/video with native audio, multi-speaker
                 dialogue and lip-sync; edit (source <=15s) or extend (+3–10s, up to 30s);
                 360p/720p, upscaled 1080p/4k.
  fal-h3-max     FAL H3 Max (768p) reference-to-video: images, videos and audio;
                 integer 5–15s, 480p/768p/1080p, default 768p. Reference inputs cost extra.
  minimax-h3-max  fal H3 Turbo faster-than-real-time T2V or one-start-image I2V;
                  5/10/15s; native 768p default or 480p; no video/audio/multi-image references.
  wan-3.0-prime   Faster Wan 3.0 tier; 2-30s; 480p through 4k; multimodal refs.
  wan-3.0         Wan standard tier with the same public duration/resolution range.
  seedance-2.5-flash  4-30s; 480p/720p;10 images/5 videos/5 audios; edit follows source.
  --image-workflow <id> Muse Video 2 uses references by default or image-to-video for one first frame.
                        Seedance 2.5 Flash: reference-to-video (default) or image-to-video (1-2 first/last frames).
  --request-id <uuid> Reuse this ID with identical arguments to recover the original billed task.
  --max-credits <integer> Optional spending ceiling for MAGI-2.5, Seedance 2.6, Muse Video 2 and HappyWan. Native 4K quotes first when omitted.
  seedance-2.5-native Native 480p/720p/1080p/4k; 4k is high-cost, explicit opt-in only.
  seedance-2.5    Defaults to Eco; 4-30s; 1080p default, 720p/2k/4k; multimodal refs.
  seedance-2.5-eco  480p generation → ByteDance Fast; 1080p default, 2k/4k.
  minimax-h3      4-15s; 768p default or 2k; image/video/audio feature refs.
  grok            T2V/reference generation plus typed edit/extend.
  sync-lipsync-v3 Exactly one video plus one MP3/WAV replacement track.

Examples:
  makaron video create --script "A tiny robot runs through a sunlit studio" --duration 5 --video-model minimax-h3-max
  makaron video create --script "The subject turns toward camera" --image start.jpg --duration 5 --video-model minimax-h3-max --video-resolution 768p
  makaron video create --script "A crystal city wakes at dawn" --duration 5 --video-model wan-3.0-prime --video-resolution 4k
  makaron video create --script "Continue the camera move" --video clip.mp4 --duration 4 --video-model grok --video-operation extend
  makaron video create --script "Use the supplied audio" --video talk.mp4 --audio voice.wav --video-model sync-lipsync-v3

This command returns a provider task ID and does not write to a project timeline.
Use "makaron chat --project <id|auto> ..." for Agent-routed project work, then
"makaron responses get <runId> --wait" to collect the result.
`);
}

function printVideoHelp() {
  console.log(`Video commands:
  video script --image <file> [--image <file>] "direction"   Write video script
  video create --script "..." --video-model minimax-h3-max   H3 Max Turbo (native 768p default)
  video create --script "..." --video-model wan-3.0-prime    Fast Wan tier, up to 4k
  video create --script "..." --video-model seedance-2.5     4-30s multimodal generation/edit/extend
  video create --script "..." --video-model kling-4          Kling 4.0, 3-30s, 720p/1080p
  video create --script "..." --video-model kling-4-flash    Kling 4.0 Flash (default), 3-20s 720p
  video create --script "..." --video-model google-omni      Gemini Omni 1.2 Flash, 3-15s with dialogue
  video create --script "..." --video <file|url> --video-model grok --video-operation extend
                                                               Edit or extend one MP4 with Grok
  video create --script "..." --video <url> --audio <url> --video-model sync-lipsync-v3
                                                               Lip-sync exact replacement audio
  video status <taskId>                                      Check video status
  video status --snapshot <snapshotId> [--wait]              Check v2 video snapshot

Run "makaron video create --help" for every model, option, example, and limit.
`);
}

function printLayerizeHelp() {
  console.log(`Usage: makaron layerize --image <file|https-url> [--project <id>] [--json]
       makaron layerize status <jobId> --project <id> [--json]

  --max-outputs <2..100>   Maximum images including background (default 8)
  --quality <id>          auto, 1K, 1.5K, 2K (default 1K)
  --editable-text         Opt in to native editable text only when explicitly requested (default off)
  --prompt <text>         Elements or regions to separate
  --request-id <uuid>     Reuse the original request after interruption
  --no-wait               Return the job and Makaron editing URL immediately

Returns a normal Makaron design. Open projectUrl to move/scale, reorder or delete/restore image layers.
By default, lettering stays in image layers to preserve its appearance. Prefer image-model edits for
wording changes that should retain the original lettering style. Native text uses approximate fonts
and may change the typography or styling; enable --editable-text only for an explicit native text request.
Charges actual output images once; query the same job to recover.
Nano Banana 3: use makaron edit --nano-task layers for ordered PNGs, or --image-model gemini-3 --output-format svg for SVG. Add --json and optional --project auto.
Chat alternative: makaron chat --project auto --image poster.png "拆成图层，文字保留图片样式，返回 Makaron 编辑链接"
`);
}

async function runLayerize(args) {
  const { baseUrl, headers } = getAuth();
  const options = {};
  const flags = new Set(['--json', '--editable-text', '--no-wait']);
  const valued = new Set(['--image', '--project', '--max-outputs', '--quality', '--prompt', '--request-id']);
  const statusOnly = args[1] === 'status';
  for (let i = statusOnly ? 3 : 1; i < args.length; i++) {
    const arg = args[i];
    if (flags.has(arg)) options[arg] = true;
    else if (valued.has(arg) && args[i + 1] && !args[i + 1].startsWith('--')) options[arg] = args[++i];
    else throw new Error(`Unknown or incomplete layerize option: ${arg}`);
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let projectId = options['--project'];
  const jobId = statusOnly ? args[2] : options['--request-id'] || randomUUID();
  const n = Number(options['--max-outputs'] || 8), quality = options['--quality'] || '1K';
  if (!uuid.test(jobId || '') || (projectId && !uuid.test(projectId))) throw new Error('Use valid project/request UUIDs.');
  if (!statusOnly && (!options['--image'] || !Number.isSafeInteger(n) || n < 2 || n > 100 || !['auto', '1K', '1.5K', '2K'].includes(quality))) throw new Error('Provide --image and valid layerize options; see layerize --help.');
  if (statusOnly && !projectId) throw new Error('status requires --project <id>.');
  const request = async (route, body) => {
    const response = await fetch(`${baseUrl}${route}`, { headers: { ...headers, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Layerize HTTP ${response.status}`);
    return data;
  };
  let result;
  if (!statusOnly) {
    if (!projectId) {
      projectId = await createPrivateLayerProject(baseUrl, headers, 'Layerized image');
    }
    let imageUrl = options['--image'];
    if (!isHttpUrl(imageUrl)) [imageUrl] = await uploadImageFilesViaSignedUrl(baseUrl, headers, projectId, [imageUrl]);
    if (!imageUrl.startsWith('https://')) throw new Error('Layerize requires an uploaded HTTPS original.');
    // Attach the source once, only for a new job. A resumed request uses status instead.
    if (!options['--request-id']) await request('/api/projects/create', { _addToProject: projectId, imageUrls: [imageUrl] });
    process.stderr.write(`Layerize job: ${jobId}\nProject: ${projectId}\nRecovery: makaron layerize status ${jobId} --project ${projectId}\n`);
    // A paid submission is deliberately never retried on a transport error.
    result = await request('/api/layerize', { projectId, requestId: jobId, imageUrl, maxOutputs: n, quality, prompt: options['--prompt'], editableText: options['--editable-text'] === true });
  } else result = await request(`/api/layerize?projectId=${projectId}&jobId=${jobId}`);
  process.stderr.write(`Edit in Makaron: ${result.projectUrl}\n`);
  const deadline = Date.now() + 8 * 60_000;
  while (!options['--no-wait'] && ['preparing', 'processing'].includes(result.status) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    result = await request(`/api/layerize?projectId=${projectId}&jobId=${jobId}`);
  }
  if (options['--json']) console.log(JSON.stringify(result));
  else {
    console.log(`${result.status === 'completed' ? 'Layers ready. Edit in Makaron' : result.status}: ${result.projectUrl}`);
    if (result.status !== 'completed') console.log(`Job: ${result.jobId}`);
    if (result.message) console.log(result.message);
    if (result.status !== 'completed') console.log(`Resume: makaron layerize status ${jobId} --project ${projectId}`);
  }
  if (['failed', 'uncertain'].includes(result.status)) process.exitCode = 1;
}

function printRootHelp() {
  console.log(`Makaron CLI — Talk to Makaron Agent from the terminal

Commands:
  setup                              Install makaron-cli globally and add the Agent Skill
  install-skill                     Install Makaron Agent Skill into your coding agent
  register --json                    Get challenge for agent self-registration
  register --verify --challenge-id <id> --answer <n>  Verify and save API key
  claim                              Get claim URL for human to link account
  login                              Log in to Makaron (human interactive)
  credits                            Show current credit balance
  price list|image|video|audio       Estimate generation credits and compare models
  usage [--run <id>] [--project <id>] Credit usage history (chat prints per-run usage)
  list (ls)                          List all projects
  project media <projectId> --json    List timeline media for a project
  project media add <projectId> --type image --source-url <url>
                                     Add an external image without uploading it
  project media add <projectId> --type video --source-url <url> --start <n> --end <n>
                                     Add an external video range without uploading it
  director --help                    Start, steer, watch and record a live show
  create --image <file>              Create project from local image
  create --image-url <url>           Create project from URL
  create --title "name"              Create empty project (text-to-image)

  layerize --image <file|url>        Split into editable design layers; returns Makaron edit URL
  layerize status <jobId> --project <id>  Recover the same layer task

  chat --project <id> "message"      Chat (non-blocking, polls for result)
  chat --project <id> --image <file> Attach an image or visual reference
  chat --project <id> --skill <id>   Use a built-in or marketplace skill
  chat --project <id> --agent-model <id> "message"
                                     Select only the Agent LLM (strict allowlist)
  chat --project <id> --video <file> Attach video to conversation
  chat --project <id> --audio <file> Attach song/beat/voice reference
  chat --project auto --media-manifest <file> "message"
                                     Create, import typed external media, and run Agent
  chat --project <id> -b "message"   Background: submit and print runId
  chat --project <id> --stream "msg" Legacy: stream SSE in real-time
  chat --project <id> --json "msg"   Output structured JSON result

  responses get <runId>              Get run status and results
  responses get <runId> --wait       Poll until completed
  responses get <runId> --materialize --wait --pick first_video_url
                                     Export and publish Remotion compositions as MP4
  materialize --project <id> --media <N> --pick url
                                     Convert editable composition/JSON to MP4
  composition export --project <id> --media <N> --wait
                                     Export editable Remotion composition to MP4
  responses list --project <id>      List runs for a project
  abort <runId>                      Abort a running Agent
  skills list|search|show|install    Browse built-in and marketplace skills

  edit [--image <file>] "prompt"     Image edit, text-to-image, or transparent PNG
  analyze --video <file|url>         Analyze video content
  video script|create|retake|status  H3 Max, Wan, Seedance, Grok, lip-sync, Kling 4 / Flash; interval retake
  music create|status                Music generation

  admin                              Admin commands (skills, credits, upload, set-admin)

Examples:
  makaron chat --project auto --image product.jpg "plan a launch poster"
  makaron chat --project <id> --skill "Football Captain" "make this cinematic"
  makaron chat --project <id> "use H3 Max Turbo to make a 5-second 768p video"
  makaron edit --background transparent --out sticker.png "a magenta star sticker"

Run makaron <command> --help for command-specific options.
Chat defaults the Agent LLM automatically; --agent-model can select an exact
Agent LLM. Image and video model routing remains automatic in chat.

Environment:
  MAKARON_API_KEY       API key (mk_live_xxx) — recommended for agents
  MAKARON_URL           API base (default: ${DEFAULT_URL})
`);
}

function installAgentSkill(values = []) {
  if (hasHelpFlag(values)) {
    console.log('Usage: makaron install-skill [--global] [--agent <agent>] [--yes]');
    return;
  }

  const skillDir = fileURLToPath(new URL('../skills/makaron', import.meta.url));
  const skillFile = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    console.error(`Makaron Agent Skill not found at ${skillFile}`);
    process.exit(1);
  }

  execFileSync('npx', [
    '-y',
    'skills',
    'add',
    skillDir,
    '--skill',
    'makaron',
    '--copy',
    ...values,
  ], { stdio: 'inherit' });
}

function setupMakaron(values = []) {
  if (hasHelpFlag(values)) {
    console.log('Usage: makaron setup [--agent <agent>]');
    return;
  }

  const version = getCliVersion();
  console.error(`Installing ${NPM_PACKAGE_NAME}@${version} globally...`);
  execFileSync('npm', ['install', '-g', `${NPM_PACKAGE_NAME}@${version}`], { stdio: 'inherit' });

  const skillArgs = [...values];
  if (!skillArgs.includes('--global') && !skillArgs.includes('-g')) skillArgs.unshift('--global');
  if (!skillArgs.includes('--yes') && !skillArgs.includes('-y')) skillArgs.push('--yes');

  console.error('Installing Makaron Agent Skill globally...');
  installAgentSkill(skillArgs);
}

function printHelp(topic, subtopic) {
  if (topic === 'director') { console.log(directorHelp); return; }
  if (topic === 'price') { printPriceHelp(); return; }
  if (topic === 'layerize') { printLayerizeHelp(); return; }
  if (topic === 'login') {
    console.log('Usage: makaron login');
  } else if (topic === 'create') {
    console.log('Usage: makaron create --image <file> [--image <file2>] | --image-url <url> | --title "name"');
  } else if (topic === 'chat') {
    printChatHelp();
  } else if (topic === 'responses' || topic === 'run') {
    if (subtopic === 'get') console.log('Usage: makaron responses get <runId> [--wait] [--json] [--events] [--after <seq>] [--pick <field>] [--materialize|--export-compositions] [--publish-exports]');
    else if (subtopic === 'watch') console.log('Usage: makaron responses watch <runId> [--jsonl] [--interval <ms>]');
    else if (subtopic === 'list') console.log('Usage: makaron responses list --project <id>');
    else console.log(`Responses commands:
  responses get <runId>                  Get status and output (JSON)
  responses get <runId> --wait           Poll until completed
  responses get <runId> --pick <field>   Extract: first_image_url, first_video_url, project_url, output, usage, credits_used
  responses get <runId> --export-compositions --wait --pick first_video_url
                                            Export animated compositions before picking video URL
  responses get <runId> --materialize --wait --pick first_video_url
                                            Export and publish animated compositions as MP4
  responses watch <runId> --jsonl        Watch until done (incremental events)
  responses list --project <id>          List runs for a project
`);
  } else if (topic === 'list' || topic === 'ls') {
    console.log('Usage: makaron list');
  } else if (topic === 'credits' || topic === 'credit' || topic === 'balance') {
    console.log('Usage: makaron credits [--json]');
  } else if (topic === 'usage') {
    console.log(`Usage: makaron usage [--run <runId>] [--project <projectId>] [--limit <n>] [--offset <n>] [--json]

Lists credit usage rows for the current account (newest first).
  --run <runId>        Only rows charged by one Agent run, with a summary total
  --project <id>       Only rows charged inside one project
  --json               Raw rows plus summary

Every makaron chat prints its own credit usage when it finishes; the same data
is available as responses get <runId> --pick usage (or --pick credits_used).`);
  } else if (topic === 'project' || topic === 'projects') {
    if (subtopic === 'media') console.log(`Usage: makaron project media <projectId> [--json]
  makaron project media add <projectId> --type image --source-url <url> [--description <text>] [--json]
  makaron project media add <projectId> --type video --source-url <url> --start <n> --end <n> [--description <text>] [--json]
  makaron project media add <projectId> --input <media.json> [--json]`);
    else console.log(`Project commands:
  project media <projectId> --json      List timeline media for a project
  project media add <projectId> ...     Add typed external image/video media
`);
  } else if (topic === 'abort') {
    console.log('Usage: makaron abort <runId>');
  } else if (topic === 'setup') {
    console.log('Usage: makaron setup [--agent <agent>]');
  } else if (topic === 'install-skill') {
    console.log('Usage: makaron install-skill [--global] [--agent <agent>] [--yes]');
  } else if (topic === 'skills') {
    if (subtopic === 'list') console.log('Usage: makaron skills list [--built-in] [--all] [--json]');
    else if (subtopic === 'search') console.log('Usage: makaron skills search <query> [--built-in] [--all] [--json]');
    else if (subtopic === 'show') console.log('Usage: makaron skills show <id|label|name> [--built-in] [--json]');
    else if (subtopic === 'install') console.log('Usage: makaron skills install <marketplace-id|label> [--json]');
    else console.log(`Skill commands:
  skills list --built-in              List user-facing built-in skills and what they do
  skills list --built-in --all        Include internal/adapted helper skills
  skills list                         List marketplace skills
  skills search <query>               Search marketplace skills
  skills search <query> --built-in    Find a built-in skill by task or keyword
  skills show <id|label> --built-in   Show a built-in skill
  skills show <id|label>              Show a marketplace skill
  skills install <id|label>           Install a marketplace skill to your workspace

Use with chat:
  makaron chat --project auto --skill <id|label> "your request"

Not sure which built-in skill to use? Start with:
  makaron skills list --built-in
`);
  } else if (topic === 'materialize') {
    console.log(`Usage: makaron materialize --project <id> (--media <N> | --snapshot <snapshotId> | --design-path <path> | --design-json <file|->) [--wait] [--publish|--no-publish] [--profile fast_720p|source] [--pick url|job_id|status]`);
  } else if (topic === 'composition' || topic === 'compositions') {
    console.log(`Composition commands:
  composition export --project <id> --media <N> --wait
  composition export --project <id> --snapshot <snapshotId> --wait
  composition export --project <id> --design-path <path> --wait
  composition export --project <id> --design-json composition.json --wait
  composition status <jobId> [--wait] [--json]
`);
  } else if (topic === 'edit') {
    printEditHelp();
  } else if (topic === 'analyze') {
    console.log(`Usage: makaron analyze --video <file|url> ["question"]\nLocal video uploads: MP4/MOV/WebM, max ${MAX_VIDEO_UPLOAD_FILE_SIZE_MB}MB. Analysis provider limits apply.`);
  } else if (topic === 'video') {
    if (subtopic === 'script') console.log('Usage: makaron video script --image <file> [--image <file>] [--lang en|zh] "direction"');
    else if (subtopic === 'create') printVideoCreateHelp();
    else if (subtopic === 'retake') console.log('Usage: makaron video retake --video <url|file> --start <seconds> --end <seconds> --prompt "change" [--model seedance-2.6|seedance-2.6-flash|seedance-2.5-eco|seedance-2.5|seedance-2.5-flash|fal-h3-max|kling-4|kling-4-flash|happywan|wan-3.0|wan-3.0-prime|grok|google-omni|minimax-h3] [--project <id>] [--wait] [--json] [--request-id <uuid>] [--audio-mode original|generated] [--reference-image <url|file>] [--video-resolution <resolution>] [--max-credits <N>]\nSeedance 2.6 Standard only: --relaxed-content-filter enables Mature Mode (+10%).\nSeedance 2.6 / Flash: source >=4s, 720p or 1080p, standard also 4k. Repeat --reference-image up to six times (@image1, @image2, ...).\nDefault: kling-4 at 720p; source >=3s, original audio only. Select another compatible model explicitly for generated audio.');
    else if (subtopic === 'status') console.log('Usage: makaron video status <taskId> | --snapshot <snapshotId> [--wait]');
    else printVideoHelp();
  } else if (topic === 'music') {
    if (subtopic === 'create') console.log('Usage: makaron music create [--duration <10-360>] [--vocals] [--style "genre"] "description"\n  Instrumental music uses Suno V6 and returns 2 takes (the first is the default). --vocals uses Seed Audio (max 120s).');
    else if (subtopic === 'status') console.log('Usage: makaron music status <taskId>');
    else console.log(`Music commands:
  music create [--duration N] [--vocals] [--style "genre"] "description"    Generate music
  music status <taskId>                                      Check music status
`);
  } else if (topic === 'admin') {
    if (subtopic === 'skills') console.log('Usage: makaron admin skills [--json|add|update|delete] ...');
    else if (subtopic === 'skill-categories') console.log('Usage: makaron admin skill-categories [--json|add|update|delete] ...');
    else if (subtopic === 'upload') console.log('Usage: makaron admin upload <local-file> <storage-path>');
    else if (subtopic === 'fetch-skill') console.log('Usage: makaron admin fetch-skill <share-code|url>');
    else if (subtopic === 'add-credits') console.log('Usage: makaron admin add-credits <email-or-user-id-or-api-key> <credits> [--json]');
    else if (subtopic === 'set-admin') console.log('Usage: makaron admin set-admin <email>');
    else console.log(`Admin commands:
  admin skills                         List all marketplace skills
  admin skills add '<json>'            Add a new skill
  admin skills update <id> '<json>'    Update a skill
  admin skills delete <id>             Delete a skill
  admin skill-categories               List marketplace categories
  admin skill-categories add '<json>'  Add a category
  admin skill-categories update <id> '<json>'
  admin skill-categories delete <id>   Delete a category
  admin upload <file> <storage-path>   Upload file to Storage
  admin fetch-skill <code|url>         Download skill from share link
  admin add-credits <user> <credits>   Add credits by email, user ID or API key
  admin set-admin <email>              Grant admin access to a user
`);
  } else if (topic === 'register') {
    if (subtopic === '--verify') console.log('Usage: makaron register --verify --challenge-id <id> --answer <number>');
    else console.log('Usage: makaron register --json | makaron register --verify --challenge-id <id> --answer <number>');
  } else if (topic === 'claim') {
    console.log('Usage: makaron claim');
  } else {
    printRootHelp();
  }
}

// ─── Main ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const command = args[0];

await maybeNotifyUpdate(command, args);

if (!command || command === '--help' || command === '-h' || command === 'help') {
  printRootHelp();
} else if (hasHelpFlag(args)) {
  printHelp(command, args[1]);
} else if (command === '--version' || command === '-v' || command === 'version') {
  console.log(getCliVersion());
} else if (command === 'setup') {
  setupMakaron(args.slice(1));
} else if (command === 'install-skill') {
  installAgentSkill(args.slice(1));
} else if (command === 'login') {
  await login();
} else if (command === 'credits' || command === 'credit' || command === 'balance') {
  const { headers, baseUrl } = getAuth();
  const res = await fetch(`${baseUrl}/api/billing/credits`, { headers });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    const message = data?.error || data?.message || (res.ok ? 'Invalid response' : `HTTP ${res.status}`);
    process.stderr.write(`Failed to get credits: ${message}\n`);
    process.exit(1);
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(data));
  } else {
    console.log(`Credits: ${data.balance ?? 0}`);
    console.log(`Lifetime purchased: ${data.lifetimePurchased ?? 0}`);
    console.log(`Lifetime used: ${data.lifetimeUsed ?? 0}`);
    if (data.subscription) {
      const plan = data.subscription.planId || 'unknown';
      const status = data.subscription.status ? ` (${data.subscription.status})` : '';
      console.log(`Subscription: ${plan}${status}`);
    } else {
      console.log('Subscription: none');
    }
  }
} else if (command === 'price') {
  try {
    await runPrice(args.slice(1), getAuth);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (command === 'usage') {
  const { headers, baseUrl } = getAuth();
  const params = new URLSearchParams();
  let jsonOutput = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--json') jsonOutput = true;
    else if (args[i] === '--run' && args[i + 1]) params.set('run_id', args[++i]);
    else if (args[i] === '--project' && args[i + 1]) params.set('project_id', args[++i]);
    else if (args[i] === '--limit' && args[i + 1]) params.set('limit', args[++i]);
    else if (args[i] === '--offset' && args[i + 1]) params.set('offset', args[++i]);
    else {
      process.stderr.write(`Unknown option: ${args[i]}\n`);
      printHelp('usage');
      process.exit(1);
    }
  }
  const res = await fetch(`${baseUrl}/api/billing/usage${params.size ? `?${params}` : ''}`, { headers });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    const message = data?.error || data?.message || (res.ok ? 'Invalid response' : `HTTP ${res.status}`);
    process.stderr.write(`Failed to get usage: ${message}\n`);
    process.exit(1);
  }
  if (jsonOutput) {
    console.log(JSON.stringify(data));
  } else {
    const rows = data.usage || [];
    if (!rows.length) {
      console.log('No usage yet.');
    } else {
      const pad = (v, n, right = false) => { const t = String(v ?? ''); return right ? t.padStart(n) : t.padEnd(n); };
      console.log(`${pad('Date', 16)} ${pad('Credits', 8, true)}  ${pad('Tool', 24)} ${pad('Model', 28)} ${pad('Source', 6)} Run`);
      for (const row of rows) {
        const when = row.created_at ? new Date(row.created_at).toISOString().slice(0, 16).replace('T', ' ') : '';
        const run = row.run_id ? String(row.run_id).slice(0, 8) : '';
        console.log(`${pad(when, 16)} ${pad(row.credits_charged, 8, true)}  ${pad(row.tool_name, 24)} ${pad(row.model_used || '', 28)} ${pad(row.source || '', 6)} ${run}`);
      }
    }
    const total = formatRunUsage(data.summary);
    if (total) console.log(`\nTotal: ${total}`);
    if (data.attribution_available === false) {
      process.stderr.write('Per-run attribution is not enabled on this server yet.\n');
    }
  }
} else if (command === 'create') {
  const { headers, baseUrl } = getAuth();
  const opts = { images: [], imageUrls: [] };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--image' && args[i + 1]) opts.images.push(args[++i]);
    else if (args[i] === '--image-url' && args[i + 1]) opts.imageUrls.push(args[++i]);
    else if (args[i] === '--title' && args[i + 1]) opts.title = args[++i];
  }
  if (opts.images.length === 1) { opts.image = opts.images[0]; opts.images = []; }
  if (opts.imageUrls.length === 1) { opts.imageUrl = opts.imageUrls[0]; opts.imageUrls = []; }
  if (!opts.image && !opts.imageUrl && !opts.images.length && !opts.imageUrls.length && !opts.title) {
    console.error('Usage: makaron create --image <file> [--image <file2>] or --title "name"');
    process.exit(1);
  }
  await createProject(baseUrl, headers, opts);
} else if (command === 'layerize') {
  try { await runLayerize(args); } catch (error) { console.error(error.message + '\nRetain the printed job ID; query status before any new submission.'); process.exitCode = 1; }
} else if (command === 'chat') {
  if (args.includes('--help') || args.includes('-h')) {
    printChatHelp();
    process.exit(0);
  }
  let projectId = null;
  const chatImages = [];
  const chatVideos = [];
  const chatAudios = [];
  const promptParts = [];
  let useStream = false;
  let background = false;
  let jsonOutput = false;
  let activeSkill = undefined;
  let mediaManifestPath = undefined;
  let agentModel = undefined;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--project' && args[i + 1]) projectId = args[++i];
    else if (args[i] === '--image' && args[i + 1]) chatImages.push(args[++i]);
    else if (args[i] === '--video' && args[i + 1]) chatVideos.push(args[++i]);
    else if (args[i] === '--audio' && args[i + 1]) chatAudios.push(args[++i]);
    else if (args[i] === '--media-manifest') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) {
        process.stderr.write('❌ --media-manifest requires a JSON file path or -.\n');
        process.exit(1);
      }
      mediaManifestPath = args[++i];
    }
    else if (args[i].startsWith('--media-manifest=')) mediaManifestPath = args[i].slice('--media-manifest='.length);
    else if (args[i] === '--skill' && args[i + 1]) activeSkill = args[++i];
    else if (args[i].startsWith('--skill=')) activeSkill = args[i].slice('--skill='.length);
    else if (args[i] === '--agent-model') {
      if (agentModel !== undefined) {
        process.stderr.write('❌ Pass --agent-model only once per chat run.\n');
        process.exit(1);
      }
      if (!args[i + 1] || args[i + 1].startsWith('--')) validateChatAgentModel('');
      agentModel = validateChatAgentModel(args[++i]);
    }
    else if (args[i].startsWith('--agent-model=')) {
      if (agentModel !== undefined) {
        process.stderr.write('❌ Pass --agent-model only once per chat run.\n');
        process.exit(1);
      }
      agentModel = validateChatAgentModel(args[i].slice('--agent-model='.length));
    }
    else if (args[i] === '--stream') useStream = true;
    else if (args[i] === '--background' || args[i] === '-b') background = true;
    else if (args[i] === '--json') jsonOutput = true;
    else if (args[i] === '--video-resolution' || args[i].startsWith('--video-resolution=')) {
      process.stderr.write('❌ makaron chat chooses video model and resolution together. Put the requested resolution in your chat message, for example: "use MiniMax H3 at 2K".\n');
      process.exit(1);
    }
    else if (
      ['--image-model', '--video-model', '--model'].includes(args[i])
      || ['--image-model=', '--video-model=', '--model='].some(prefix => args[i].startsWith(prefix))
    ) {
      const flag = args[i].split('=')[0];
      process.stderr.write(`❌ ${flag} is not valid for makaron chat. Only --agent-model may select the Agent LLM; image/video routing stays automatic. Remove ${flag} and retry.\n`);
      process.exit(1);
    }
    else promptParts.push(args[i]);
  }
  const prompt = promptParts.join(' ');
  if (!prompt) {
    console.error('Usage: makaron chat --project <id|auto> [options] "your message"');
    console.error('Run: makaron chat --help');
    process.exit(1);
  }
  let mediaManifest;
  if (mediaManifestPath) {
    try {
      mediaManifest = readMediaManifest(mediaManifestPath);
    } catch (error) {
      process.stderr.write(`❌ ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }
  const { headers, baseUrl } = getAuth();
  // Split images into URLs vs local files
  const imageUrlList = chatImages.filter(p => p.startsWith('http://') || p.startsWith('https://'));
  const imageFileList = chatImages.filter(p => !p.startsWith('http://') && !p.startsWith('https://'));
  const prevalidatedVideoUrlList = chatVideos.filter(p => p.startsWith('http://') || p.startsWith('https://'));
  const prevalidatedVideoFileList = chatVideos.filter(p => !p.startsWith('http://') && !p.startsWith('https://'));
  const prevalidatedAudioUrlList = chatAudios.filter(p => p.startsWith('http://') || p.startsWith('https://'));
  const prevalidatedAudioFileList = chatAudios.filter(p => !p.startsWith('http://') && !p.startsWith('https://'));
  const prevalidatedVideoMetas = new Map();
  for (const videoPath of prevalidatedVideoFileList) {
    const valid = validateVideoFile(videoPath);
    if (!valid.ok) {
      process.stderr.write(`❌ ${valid.error}\n`);
      process.exit(1);
    }
    prevalidatedVideoMetas.set(videoPath, valid.meta);
  }
  const prevalidatedAudioMetas = new Map();
  for (const audioUrl of prevalidatedAudioUrlList) {
    const valid = validateAudioReferenceUrl(audioUrl);
    if (!valid.ok) {
      process.stderr.write(`❌ ${valid.error}\n`);
      process.exit(1);
    }
    const probed = await probeAudioReferenceUrl(audioUrl);
    if (!probed.ok) {
      process.stderr.write(`❌ ${probed.error}\n`);
      process.exit(1);
    }
    if (probed.warning) process.stderr.write(`⚠️ ${probed.warning}\n`);
    prevalidatedAudioMetas.set(audioUrl, { ...valid, ...probed });
  }
  for (const audioPath of prevalidatedAudioFileList) {
    // Chat imports a project track. Provider reference limits apply at generation.
    const valid = validateAudioReferenceFile(audioPath, { maxDuration: null });
    if (!valid.ok) {
      process.stderr.write(`❌ ${valid.error}\n`);
      process.exit(1);
    }
    prevalidatedAudioMetas.set(audioPath, valid);
  }
  if (useStream && chatAudios.length > 0) {
    process.stderr.write('❌ --audio is supported in the default async chat path. Remove --stream and retry.\n');
    process.exit(1);
  }

  let uploadedTurnMediaCount = 0;
  let uploadedTurnVideoCount = 0;

  // --project auto: create a new project (with images/videos if provided)
  if (!projectId || projectId === 'auto') {
    // Create an empty project first, then attach media by URL. Local images use
    // signed upload URLs so the agent never depends on the caller's filesystem.
    process.stderr.write(`📦 Creating new project...\n`);
    const res = await fetch(`${baseUrl}/api/projects/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ title: mediaManifest?.title || prompt.slice(0, 50) }),
    });
    if (!res.ok) { process.stderr.write(`❌ Failed to create project: ${await res.text()}\n`); process.exit(1); }
    const data = await res.json();
    projectId = data.projectId;
    process.stderr.write(`📦 Project created: ${projectId}\n`);
  }
  let importedManifestMedia = [];
  if (mediaManifest) {
    const imported = await addProjectMediaSourceRanges(
      baseUrl,
      headers,
      projectId,
      mediaManifest.sourceRanges,
      { silent: true },
    );
    importedManifestMedia = imported.media || [];
    if (importedManifestMedia.length !== mediaManifest.sourceRanges.length) {
      process.stderr.write(`❌ Imported ${importedManifestMedia.length}/${mediaManifest.sourceRanges.length} media item(s); aborting run.\n`);
      process.exit(1);
    }
    uploadedTurnMediaCount += importedManifestMedia.length;
    uploadedTurnVideoCount += importedManifestMedia.filter(item => item.type === 'video').length;
    process.stderr.write(`📎 Imported ${importedManifestMedia.length} typed external media item(s) from media manifest\n`);
  }
  // Upload additional images to existing project
  if (imageFileList.length > 0 || imageUrlList.length > 0) {
    const uploadedImageUrls = imageFileList.length
      ? await uploadImageFilesViaSignedUrl(baseUrl, headers, projectId, imageFileList)
      : [];
    const allImageUrls = [...uploadedImageUrls, ...imageUrlList];
    if (imageUrlList.length) process.stderr.write(`📤 Attaching ${imageUrlList.length} URL image(s)...\n`);
    const body = { _addToProject: projectId };
    if (allImageUrls.length) body.imageUrls = allImageUrls;
    const res = await fetch(`${baseUrl}/api/projects/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const data = await res.json();
      const addedCount = data.snapshots?.length || 0;
      if (addedCount < allImageUrls.length) {
        process.stderr.write(`❌ Added only ${addedCount}/${allImageUrls.length} image(s) to project; aborting run.\n`);
        process.exit(1);
      }
      process.stderr.write(`📤 Added ${addedCount} image(s) to project\n`);
      uploadedTurnMediaCount += addedCount;
    } else {
      process.stderr.write(`❌ Failed to add images: ${await res.text()}\n`);
      process.exit(1);
    }
    chatImages.length = 0;
    imageUrlList.length = 0;
    imageFileList.length = 0;
  }

  const resolvedSkill = await resolveChatSkill(baseUrl, headers, activeSkill);

  // Upload videos to project timeline (via /api/projects/create with videoUrls)
  const finalPrompt = resolvedSkill ? `[Active skill: ${resolvedSkill}]\n${prompt}` : prompt;
  let audioAttachments = [];
  if (chatAudios.length > 0) {
    const audioImports = [];
    for (const audioUrl of prevalidatedAudioUrlList) {
      const valid = prevalidatedAudioMetas.get(audioUrl);
      audioImports.push({
        audioUrl,
        title: titleFromAudioInput(audioUrl),
        mimeType: valid.mime,
        fileSizeBytes: valid.fileSizeBytes,
        source: 'cli_url',
      });
    }
    for (const audioPath of prevalidatedAudioFileList) {
      const valid = prevalidatedAudioMetas.get(audioPath);
      process.stderr.write(`🎵 Uploading ${path.basename(audioPath)} (${(fs.statSync(audioPath).size / 1024 / 1024).toFixed(1)}MB)...\n`);
      const url = await uploadFileViaSignedUrl(baseUrl, headers, projectId, audioPath, valid.mime, { uploadKind: 'audio' });
      if (!url) {
        process.stderr.write(`❌ Failed to upload audio: ${audioPath}\n`);
        process.exit(1);
      }
      audioImports.push({
        audioUrl: url,
        title: titleFromAudioInput(audioPath),
        duration: valid.meta.duration,
        mimeType: valid.mime,
        fileSizeBytes: valid.meta.fileSizeBytes,
        source: 'cli_upload',
      });
      process.stderr.write(`🎵 Uploaded: ${path.basename(audioPath)}\n`);
    }

    const imported = await importAudioTracks(baseUrl, headers, projectId, audioImports);
    audioAttachments = (imported.tracks || []).map(track => ({
      audioUrl: track.audioUrl,
      title: track.title,
      duration: track.duration,
      trackIndex: track.trackIndex,
    }));
    process.stderr.write(`🎵 Imported ${audioAttachments.length} reference audio track(s)\n`);
  }

  if (chatVideos.length > 0) {
    // Stream prevalidated local files via signed URL (works with API key auth).
    const uploadedVideoUrls = [...prevalidatedVideoUrlList];
    const uploadedVideoMetas = prevalidatedVideoUrlList.map(() => null);
    if (prevalidatedVideoUrlList.length) {
      process.stderr.write(`📹 Assuming public video URL(s) already match Makaron upload limits: ≤${MAX_VIDEO_UPLOAD_DURATION}s, ≤${MAX_VIDEO_UPLOAD_FILE_SIZE_MB}MB, ≤1080p.\n`);
    }
    for (const videoPath of prevalidatedVideoFileList) {
      process.stderr.write(`📹 Uploading ${path.basename(videoPath)} (${(fs.statSync(videoPath).size/1024/1024).toFixed(1)}MB)...\n`);
      const ext = path.extname(videoPath).slice(1).toLowerCase();
      const mime = ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4';
      const url = await uploadFileViaSignedUrl(baseUrl, headers, projectId, videoPath, mime);
      if (url) {
        uploadedVideoUrls.push(url);
        uploadedVideoMetas.push(prevalidatedVideoMetas.get(videoPath) || null);
        process.stderr.write(`📹 Uploaded: ${path.basename(videoPath)}\n`);
      }
    }

    // Add videos to project via projects/create (same as images)
    if (uploadedVideoUrls.length === 0) {
      process.stderr.write(`❌ No valid videos were uploaded. Local videos must be MP4/MOV/WebM, ≤${MAX_VIDEO_UPLOAD_DURATION}s, ≤${MAX_VIDEO_UPLOAD_FILE_SIZE_MB}MB, and ≤1080p.\n`);
      process.exit(1);
    }

    if (uploadedVideoUrls.length > 0) {
      if (prevalidatedVideoUrlList.length) process.stderr.write(`📹 Adding ${uploadedVideoUrls.length} video(s) to timeline...\n`);
      const res = await fetch(`${baseUrl}/api/projects/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ _addToProject: projectId, videoUrls: uploadedVideoUrls, videoMetas: uploadedVideoMetas }),
      });
      if (res.ok) {
        const data = await res.json();
        const videoSnaps = (data.snapshots || []).filter(s => s.type === 'video');
        process.stderr.write(`📹 Added ${videoSnaps.length} video(s) to timeline\n`);
        uploadedTurnVideoCount += videoSnaps.length;
        uploadedTurnMediaCount += videoSnaps.length;
      } else {
        process.stderr.write(`❌ Failed to add videos to the project timeline: ${await res.text()}\n`);
        process.exit(1);
      }
    }

  }

  if (useStream) {
    // Legacy SSE mode
    const { runId: streamRunId, results, completed } = await streamAgent(baseUrl, headers, projectId, finalPrompt, {
      agentModel,
      uploadedVideoCount: uploadedTurnVideoCount,
      turnMediaCount: uploadedTurnMediaCount,
    });
    if (!completed) {
      if (!streamRunId) {
        console.error('Stream ended without completion or a run ID; unable to follow the original run.');
        process.exit(1);
      }
      process.stderr.write(`\n↪ Following the same run after stream handoff: ${streamRunId}\n`);
      await pollRun(baseUrl, headers, streamRunId, { alreadyPrintedText: results.text });
    } else {
      process.stderr.write('\n━━━ Results ━━━\n');
      for (const img of results.images) process.stderr.write(`🖼️  Image: ${img.imageUrl}\n`);
      for (const d of results.designs) process.stderr.write(`🎨  ${d.desc}\n`);
      process.stderr.write(`🔗  ${APP_URL}/projects/${projectId}\n`);
      printRunUsage(await fetchRunUsage(baseUrl, headers, streamRunId));
      for (const task of results.animationTasks) await pollVideo(baseUrl, headers, task.taskId, task.snapshotId);
      for (const task of results.musicTasks) await pollMusic(baseUrl, headers, task.taskId);
    }
  } else {
    // Default: fire-and-forget + poll
    const { runId } = await submitRun(baseUrl, headers, projectId, finalPrompt, {
      agentModel,
      audioAttachments,
      uploadedVideoCount: uploadedTurnVideoCount,
      turnMediaCount: uploadedTurnMediaCount,
    });
    if (background) {
      // Just print runId and exit
      if (jsonOutput) {
        console.log(JSON.stringify({
          runId,
          projectId,
          projectUrl: `${APP_URL}/projects/${projectId}`,
          status: 'running',
          ...(importedManifestMedia.length ? {
            importedMedia: importedManifestMedia.map(item => ({
              ref: item.ref,
              type: item.type,
              source_url: item.source_url,
              ...(item.type === 'video' ? {
                start_sec: item.start_sec,
                end_sec: item.end_sec,
              } : {}),
            })),
          } : {}),
        }));
      } else {
        console.log(runId);
      }
    } else {
      process.stderr.write(`🚀 Run started: ${runId}\n`);
      await pollRun(baseUrl, headers, runId, { json: jsonOutput });
    }
  }
} else if (command === 'responses' || command === 'run') {
  const { headers, baseUrl } = getAuth();
  const sub = args[1];

  if (sub === 'get') {
    const runId = args[2];
    if (!runId) { console.error('Usage: makaron responses get <runId> [--wait] [--json] [--pick <field>] [--materialize|--export-compositions]'); process.exit(1); }
    let wait = false, jsonOutput = false, pick = null, exportCompositions = false, publishExports = false, includeEvents = false, afterSeq = null;
    for (let i = 3; i < args.length; i++) {
      if (args[i] === '--wait') wait = true;
      if (args[i] === '--json') jsonOutput = true;
      if (args[i] === '--events') includeEvents = true;
      if (args[i] === '--after' && args[i + 1]) {
        afterSeq = Number(args[++i]);
        if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new Error('--after requires a non-negative integer sequence');
        includeEvents = true;
      }
      if (args[i] === '--export-compositions') exportCompositions = true;
      if (args[i] === '--materialize') {
        exportCompositions = true;
        publishExports = true;
      }
      if (args[i] === '--publish-exports') publishExports = true;
      if (args[i] === '--pick' && args[i + 1]) pick = args[++i];
    }

    if (wait) {
      const data = await pollRun(baseUrl, headers, runId, {
        json: true,
        exportCompositions,
        publishExports,
        returnDataOnly: !!pick || !jsonOutput,
      });
      if (pick) {
        const picked = applyPick(data, pick);
        if (picked !== undefined) console.log(typeof picked === 'string' ? picked : JSON.stringify(picked));
      } else if (!jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      }
    } else {
      const eventQuery = includeEvents ? `?events=true${afterSeq !== null ? `&after=${afterSeq}` : ''}` : '';
      const res = await fetch(`${baseUrl}/api/agent/run/${runId}${eventQuery}`, { headers });
      if (!res.ok) { process.stderr.write(`Error ${res.status}: ${await res.text()}\n`); process.exit(1); }
      let data = await res.json();
      data = await reconcileRunWithProjectMedia(baseUrl, headers, data);
      if (exportCompositions && data.status === 'completed') {
        data = await exportAnimatedCompositionsFromRun(baseUrl, headers, data, { publish: publishExports, quiet: jsonOutput || !!pick });
      }
      if (pick) {
        const picked = applyPick(data, pick);
        if (picked !== undefined) console.log(typeof picked === 'string' ? picked : JSON.stringify(picked));
      } else {
        console.log(JSON.stringify(data, null, 2));
      }
      if (data.status === 'failed' || data.status === 'aborted') process.exitCode = 1;
    }

  } else if (sub === 'watch') {
    const runId = args[2];
    if (!runId) { console.error('Usage: makaron responses watch <runId> [--jsonl] [--interval <ms>]'); process.exit(1); }
    let interval = 5000, jsonl = false;
    for (let i = 3; i < args.length; i++) {
      if (args[i] === '--jsonl') jsonl = true;
      if (args[i] === '--interval' && args[i + 1]) interval = parseInt(args[++i]);
    }
    await watchRun(baseUrl, headers, runId, { interval, jsonl });

  } else if (sub === 'list') {
    let projectId = null;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--project' && args[i + 1]) projectId = args[++i];
    }
    if (!projectId) { console.error('Usage: makaron responses list --project <id>'); process.exit(1); }
    const res = await fetch(`${baseUrl}/api/agent/run?projectId=${projectId}`, { headers });
    if (!res.ok) { process.stderr.write(`Error ${res.status}: ${await res.text()}\n`); process.exit(1); }
    const data = await res.json();
    if (data.runs?.length) {
      for (const r of data.runs) {
        const age = timeSince(new Date(r.started_at));
        console.log(`  ${r.id}  ${r.status.padEnd(10)} ${age}  ${(r.prompt || '').slice(0, 50)}`);
      }
    } else {
      console.log('No runs found for this project.');
    }

  } else {
    console.log(`Responses commands:
  responses get <runId>                  Get status and output (JSON)
  responses get <runId> --wait           Poll until completed
  responses get <runId> --pick <field>   Extract: first_image_url, first_video_url, project_url, output, usage, credits_used
  responses get <runId> --export-compositions --wait --pick first_video_url
                                            Export animated compositions before picking video URL
  responses get <runId> --materialize --wait --pick first_video_url
                                            Export and publish animated compositions as MP4
  responses watch <runId> --jsonl        Watch until done (incremental events)
  responses list --project <id>          List runs for a project
`);
  }
} else if (command === 'list' || command === 'ls') {
  const { headers, baseUrl } = getAuth();
  await listProjects(baseUrl, headers);
} else if (command === 'materialize') {
  const { headers, baseUrl } = getAuth();
  const opts = { wait: true, publish: true, json: false, outputType: 'video', renderProfile: 'source', pick: null, quiet: false };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--project' && args[i + 1]) opts.projectId = args[++i];
    else if (args[i] === '--media' && args[i + 1]) opts.mediaIndex = Number(args[++i]);
    else if (args[i] === '--snapshot' && args[i + 1]) opts.snapshotId = args[++i];
    else if (args[i] === '--design-path' && args[i + 1]) opts.designPath = args[++i];
    else if (args[i] === '--design-json' && args[i + 1]) opts.design = readJsonInput(args[++i]);
    else if (args[i] === '--name' && args[i + 1]) opts.name = args[++i];
    else if (args[i] === '--type' && args[i + 1]) opts.outputType = args[++i];
    else if (args[i] === '--profile' && args[i + 1]) opts.renderProfile = args[++i];
    else if (args[i] === '--render-profile' && args[i + 1]) opts.renderProfile = args[++i];
    else if (args[i] === '--no-publish') opts.publish = false;
    else if (args[i] === '--publish') opts.publish = true;
    else if (args[i] === '--no-wait') opts.wait = false;
    else if (args[i] === '--wait') opts.wait = true;
    else if (args[i] === '--json') opts.json = true;
    else if (args[i] === '--pick' && args[i + 1]) opts.pick = args[++i];
  }
  if (opts.pick) opts.quiet = true;
  const data = await exportComposition(baseUrl, headers, opts);
  if (opts.pick) {
    const picked = pickExportValue(data, opts.pick);
    if (picked !== undefined) console.log(typeof picked === 'string' ? picked : JSON.stringify(picked));
  }
} else if (command === 'composition' || command === 'compositions') {
  const { headers, baseUrl } = getAuth();
  const sub = args[1];
  if (sub === 'export') {
    const opts = { wait: false, publish: false, json: false, outputType: 'video', renderProfile: 'source', pick: null, quiet: false };
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--project' && args[i + 1]) opts.projectId = args[++i];
      else if (args[i] === '--media' && args[i + 1]) opts.mediaIndex = Number(args[++i]);
      else if (args[i] === '--snapshot' && args[i + 1]) opts.snapshotId = args[++i];
      else if (args[i] === '--design-path' && args[i + 1]) opts.designPath = args[++i];
      else if (args[i] === '--design-json' && args[i + 1]) opts.design = readJsonInput(args[++i]);
      else if (args[i] === '--name' && args[i + 1]) opts.name = args[++i];
      else if (args[i] === '--type' && args[i + 1]) opts.outputType = args[++i];
      else if (args[i] === '--profile' && args[i + 1]) opts.renderProfile = args[++i];
      else if (args[i] === '--render-profile' && args[i + 1]) opts.renderProfile = args[++i];
      else if (args[i] === '--publish') opts.publish = true;
      else if (args[i] === '--wait') opts.wait = true;
      else if (args[i] === '--json') opts.json = true;
      else if (args[i] === '--pick' && args[i + 1]) opts.pick = args[++i];
    }
    if (opts.pick) opts.quiet = true;
    const data = await exportComposition(baseUrl, headers, opts);
    if (opts.pick) {
      const picked = pickExportValue(data, opts.pick);
      if (picked !== undefined) console.log(typeof picked === 'string' ? picked : JSON.stringify(picked));
    }
  } else if (sub === 'status') {
    const jobId = args[2];
    if (!jobId) { console.error('Usage: makaron composition status <jobId> [--wait] [--json]'); process.exit(1); }
    const wait = args.includes('--wait');
    const json = args.includes('--json');
    if (wait) await pollRemotionExport(baseUrl, headers, jobId, { json });
    else {
      const res = await fetch(`${baseUrl}/api/remotion/export/${jobId}`, { headers });
      if (!res.ok) { process.stderr.write(`Export status failed ${res.status}: ${await res.text()}\n`); process.exit(1); }
      const data = await res.json();
      if (json) console.log(JSON.stringify(data, null, 2));
      else console.log(`${data.id}  ${data.status}  ${data.url || ''}`);
      if (data.status === 'failed') process.exit(1);
    }
  } else {
    console.log(`Composition commands:
  composition export --project <id> --media <N> --wait
  composition export --project <id> --snapshot <snapshotId> --wait
  composition export --project <id> --design-path <path> --wait
  composition export --project <id> --design-json composition.json --wait
  composition status <jobId> [--wait] [--json]
`);
  }
} else if (command === 'skills') {
  const sub = args[1] || 'list';
  const baseUrl = process.env.MAKARON_URL || DEFAULT_URL;
  const jsonOutput = args.includes('--json');

  if (sub === 'list') {
    const builtIn = args.includes('--built-in');
    const allBuiltIn = args.includes('--all');
    const fetchedSkills = builtIn ? await fetchBuiltInSkills(baseUrl) : await fetchMarketplaceSkills(baseUrl);
    const skills = builtIn && !allBuiltIn
      ? fetchedSkills.filter(isDiscoverableBuiltInSkill)
      : fetchedSkills;
    if (jsonOutput) console.log(JSON.stringify({ skills }, null, 2));
    else if (builtIn) printBuiltInSkills(skills, {
      heading: allBuiltIn ? 'All built-in skills' : 'Built-in skills available to use',
    });
    else printMarketplaceSkills(skills);
  } else if (sub === 'search') {
    const builtIn = args.includes('--built-in');
    const allBuiltIn = args.includes('--all');
    const query = args.filter((arg, index) => index > 1 && !['--json', '--built-in', '--all'].includes(arg)).join(' ').trim();
    if (!query) { console.error('Usage: makaron skills search <query> [--built-in] [--all] [--json]'); process.exit(1); }
    const lowerQuery = query.toLowerCase();
    const slugQuery = slugifySkill(query);
    const builtInQueryTokens = slugQuery.split('-').filter(Boolean);
    const skills = builtIn
      ? (await fetchBuiltInSkills(baseUrl))
        .filter(skill => allBuiltIn || isDiscoverableBuiltInSkill(skill))
        .filter(skill => {
          const searchText = builtInSkillSearchText(skill);
          const slugText = slugifySkill(searchText);
          return searchText.includes(lowerQuery)
            || (builtInQueryTokens.length > 0 && builtInQueryTokens.every(token => slugText.includes(token)));
        })
      : (await fetchMarketplaceSkills(baseUrl))
        .filter(skill => {
          const rawMatch = marketplaceSkillTokens(skill).some(token => token.includes(lowerQuery));
          const slugMatch = slugQuery ? marketplaceSearchText(skill).includes(slugQuery) : false;
          return rawMatch || slugMatch;
        });
    if (jsonOutput) console.log(JSON.stringify({ skills }, null, 2));
    else if (builtIn) printBuiltInSkills(skills, { heading: `Built-in skill matches for "${query}"` });
    else printMarketplaceSkills(skills);
  } else if (sub === 'show') {
    const identifier = args[2];
    if (!identifier) { console.error('Usage: makaron skills show <id|label> [--built-in] [--json]'); process.exit(1); }
    const builtIn = args.includes('--built-in');
    const skills = builtIn ? await fetchBuiltInSkills(baseUrl) : await fetchMarketplaceSkills(baseUrl);
    const skill = builtIn
      ? skills.find(candidate => candidate.name === identifier || candidate.label?.toLowerCase() === identifier.toLowerCase())
      : findMarketplaceSkill(skills, identifier);
    if (!skill) { console.error(`Skill not found: ${identifier}`); process.exit(1); }
    if (jsonOutput) console.log(JSON.stringify(skill, null, 2));
    else if (builtIn) printBuiltInSkill(skill);
    else printMarketplaceSkill(skill);
  } else if (sub === 'install') {
    const identifier = args[2];
    if (!identifier) { console.error('Usage: makaron skills install <marketplace-id|label> [--json]'); process.exit(1); }
    const { headers, baseUrl: authedBaseUrl } = getAuth();
    const skills = await fetchMarketplaceSkills(authedBaseUrl);
    const skill = findMarketplaceSkill(skills, identifier);
    if (!skill) { console.error(`Skill not found: ${identifier}`); process.exit(1); }
    const data = await installMarketplaceSkill(authedBaseUrl, headers, skill, { quiet: jsonOutput });
    if (jsonOutput) console.log(JSON.stringify({ ...data, marketplaceId: skill.id, label: skill.label }, null, 2));
    else console.log(data.skillName);
  } else {
    console.log(`Skill commands:
  skills list --built-in              List user-facing built-in skills and what they do
  skills list --built-in --all        Include internal/adapted helper skills
  skills list                         List marketplace skills
  skills search <query>               Search marketplace skills
  skills search <query> --built-in    Find a built-in skill by task or keyword
  skills show <id|label> --built-in   Show a built-in skill
  skills show <id|label>              Show a marketplace skill
  skills install <id|label>           Install a marketplace skill to your workspace
`);
  }
} else if (command === 'project' || command === 'projects') {
  const { headers, baseUrl } = getAuth();
  const sub = args[1];
  if (sub === 'media') {
    const jsonOutput = args.includes('--json');
    if (args[2] === 'add') {
      const projectId = args[3];
      if (!projectId) { console.error('Usage: makaron project media add <projectId> --type <image|video> --source-url <url> [--start <n> --end <n>]'); process.exit(1); }
      const readOption = (name) => {
        const index = args.indexOf(name);
        return index >= 0 ? args[index + 1] : undefined;
      };
      const inputPath = readOption('--input');
      let ranges;
      if (inputPath) {
        const normalized = normalizeMediaManifest(readJsonInput(inputPath));
        ranges = normalized.sourceRanges;
      } else {
        const sourceUrl = readOption('--source-url');
        const type = readOption('--type');
        const start = readOption('--start');
        const end = readOption('--end');
        if (!sourceUrl || (type !== 'image' && type !== 'video')) {
          console.error('Provide --type <image|video> and --source-url <url>, or --input <manifest.json>.');
          process.exit(1);
        }
        const normalized = normalizeMediaManifest([{
          source_url: sourceUrl,
          type,
          ...(start !== undefined ? { start } : {}),
          ...(end !== undefined ? { end } : {}),
          ...(readOption('--description') ? { description: readOption('--description') } : {}),
        }]);
        ranges = normalized.sourceRanges;
      }
      await addProjectMediaSourceRanges(baseUrl, headers, projectId, ranges, { json: jsonOutput });
    } else {
      const projectId = args[2];
      if (!projectId) { console.error('Usage: makaron project media <projectId> [--json]'); process.exit(1); }
      await listProjectMedia(baseUrl, headers, projectId, { json: jsonOutput });
    }
  } else {
    console.log(`Project commands:
  project media <projectId> --json      List timeline media for a project
  project media add <projectId> ...     Add typed external image/video media
`);
  }
} else if (command === 'abort') {
  const { headers, baseUrl } = getAuth();
  const runId = args[1];
  if (!runId) {
    console.error('Usage: makaron abort <runId>');
    process.exit(1);
  }
  const res = await fetch(`${baseUrl}/api/agent/abort`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ runId }),
  });
  if (res.ok) {
    console.log(`✅ Run ${runId} aborted`);
  } else {
    console.error(`❌ Abort failed:`, await res.text());
  }
} else if (command === 'edit' && args.includes('--recover-png')) {
  const { headers, baseUrl } = getAuth();
  let requestId, outputPath, json = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--recover-png' && !requestId) requestId = args[++i];
    else if (args[i] === '--out' && args[i + 1] && !args[i + 1].startsWith('--')) outputPath = args[++i];
    else { console.error('Use edit --recover-png <uuid> [--out file.png] [--json] without generation options.'); process.exit(1); }
  }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
    console.error('Expected the original image request ID.'); process.exit(1);
  }
  try {
    const response = await fetch(`${baseUrl}/api/mcp/nano-png?requestId=${requestId}`, { headers, redirect: 'error' });
    const result = response.ok && await response.json();
    if (!result || result.status !== 'completed' || result.requestId !== requestId || !result.url?.startsWith('https://')) {
      throw new Error(`No published PNG verified (HTTP ${response.status}).`);
    }
    const files = json && !outputPath ? [] : [await saveMcpImage({
      content: [{ type: 'resource_link', mimeType: 'image/png', uri: result.url }],
    }, outputPath, { json })];
    if (json) console.log(JSON.stringify({ status: 'completed', requestId, taskId: result.taskId,
      assets: [{ mimeType: 'image/png', url: result.url }], files }));
  } catch (error) {
    const message = `${error.message} Recovery only. No new generation submitted. Keep ${requestId} and do not regenerate.`;
    if (json) console.log(JSON.stringify({ status: 'unverified', requestId, error: message }));
    console.error(message); process.exitCode = 1;
  }

} else if (command === 'edit') {
  const { headers, baseUrl } = getAuth();
  const editArgs = {};
  let editSourceFile;
  let sourceCount = 0;
  let maskFile;
  let jsonOutput = false;
  let layerProject;
  const editReferenceFiles = [];
  const mjArgs = {};
  const promptParts = [];
  let outputPath = null;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--image' && args[i + 1]) {
      sourceCount++;
      editSourceFile = args[++i];
      editArgs.image = imageToArg(editSourceFile);
    }
    else if (args[i] === '--json') jsonOutput = true;
    else if (args[i] === '--project' || args[i] === '--svg-part') {
      const flag = args[i], value = args[++i];
      if (!value || value.startsWith('--')) { console.error(`Missing value for ${flag}.`); process.exit(1); }
      if (flag === '--project') layerProject = value;
      else {
        const [id, ...labelParts] = value.split('=');
        const label = labelParts.join('=').trim() || id.slice(6).replace(/-/g, ' ');
        if (!/^layer-[a-z][a-z0-9-]{0,49}$/.test(id) || label.length > 100 || (editArgs.independentSvgParts?.length ?? 0) >= 8) {
          console.error('--svg-part expects layer-name[=Label], at most eight parts.');
          process.exit(1);
        }
        (editArgs.independentSvgParts ||= []).push({ id, label });
      }
    }
    else if (args[i] === '--mask' || args[i] === '--nano-task') {
      const flag = args[i], value = args[++i];
      if (!value || value.startsWith('--')) { console.error(`Missing value for ${flag}.`); process.exit(1); }
      if (flag === '--mask') maskFile = value;
      else {
        if (editArgs.nanoBananaTask) { console.error('Choose one --nano-task per image request.'); process.exit(1); }
        if (!['upscale', 'layers', 'depth', 'normal'].includes(value)) { console.error('--nano-task must be upscale, layers, depth or normal.'); process.exit(1); }
        editArgs.nanoBananaTask = value;
      }
    }
    else if (args[i] === '--bounding-boxes') {
      const path = args[++i];
      if (!path || path.startsWith('--')) { console.error('--bounding-boxes requires a JSON file or - for stdin.'); process.exit(1); }
      try {
        const boxes = readJsonInput(path);
        if (!Array.isArray(boxes) || !boxes.length || boxes.length > 32) throw new Error('expected an array of 1–32 boxes');
        editArgs.flux31BoundingBoxes = boxes;
      } catch (error) { console.error(`Invalid --bounding-boxes: ${error.message}`); process.exit(1); }
    }
    else if (args[i] === '--image-request-id' && args[i + 1]) editArgs.imageRequestId = args[++i];
    else if (args[i] === '--image-model' && args[i + 1]) editArgs.model = args[++i];
    else if (args[i] === '--model' && args[i + 1]) {
      warnLegacyModelFlag('--image-model');
      editArgs.model = args[++i];
    }
    else if (args[i] === '--skill' && args[i + 1]) editArgs.skill = args[++i];
    else if (args[i] === '--ref' && args[i + 1]) {
      editArgs.referenceImages = editArgs.referenceImages || [];
      const reference = args[++i];
      editReferenceFiles.push(reference);
      editArgs.referenceImages.push(imageToArg(reference));
    }
    else if (args[i] === '--image-resolution' && args[i + 1]) {
      const resolution = args[++i];
      editArgs.imageResolution = resolution;
    }
    else if (args[i] === '--aspect' && args[i + 1]) editArgs.aspectRatio = args[++i];
    else if (args[i] === '--nsfw') editArgs.isNsfw = true;
    else if (args[i] === '--background' && args[i + 1]) {
      const background = args[++i];
      if (!['auto', 'opaque', 'transparent'].includes(background)) {
        console.error('Invalid --background. Use auto, opaque, or transparent.');
        process.exit(1);
      }
      editArgs.background = background;
    }
    else if (['--quality', '--image-reasoning', '--output-format', '--gif-size', '--frame-count', '--frame-duration-ms'].includes(args[i])) {
      const flag = args[i], value = args[++i];
      const fields = { '--quality': ['imageQuality', ['auto', 'low', 'medium', 'high']], '--image-reasoning': ['imageReasoningEffort', ['low', 'medium', 'high']], '--output-format': ['outputFormat', ['png', 'jpeg', 'webp', 'gif', 'svg']], '--gif-size': ['gifFrameSize', ['sticker', 'full']] };
      if (fields[flag]) {
        const [key, allowed] = fields[flag];
        if (!allowed.includes(value)) { console.error(`Invalid ${flag}: use ${allowed.join(', ')}.`); process.exit(1); }
        editArgs[key] = value;
      } else {
        const number = Number(value), frames = flag === '--frame-count';
        if (!Number.isInteger(number) || number < (frames ? 2 : 20) || number > (frames ? 16 : 2000) || (!frames && number % 10)) { console.error(`Invalid ${flag}.`); process.exit(1); }
        editArgs[frames ? 'frameCount' : 'frameDurationMs'] = number;
      }
    }
    else if (args[i] === '--out' && args[i + 1]) outputPath = args[++i];
    else if (['--mj-speed', '--mj-quality', '--style-ref', '--mj-style-weight', '--mj-stylize', '--mj-chaos', '--mj-seed'].includes(args[i])) {
      const flag = args[i], value = args[++i];
      if (!value || value.startsWith('--')) { console.error(`Missing value for ${flag}.`); process.exit(1); }
      if (flag === '--style-ref') {
        if (!/^\d{1,12}$/.test(value) && !/^https:\/\//.test(value)) { console.error('Style references require public HTTPS URLs or numeric sref codes.'); process.exit(1); }
        (mjArgs.styleReferences ||= []).push(value);
      } else if (flag === '--mj-speed' || flag === '--mj-quality') {
        const allowed = flag === '--mj-speed' ? ['fast', 'draft'] : ['standard', 'hd'];
        if (!allowed.includes(value)) { console.error(`Invalid ${flag}: use ${allowed.join(' or ')}.`); process.exit(1); }
        mjArgs[flag === '--mj-speed' ? 'speed' : 'quality'] = value;
      } else {
        const fields = { '--mj-style-weight': ['styleWeight', 1000], '--mj-stylize': ['stylize', 1000], '--mj-chaos': ['chaos', 100], '--mj-seed': ['seed', 4294967295] };
        const [key, max] = fields[flag], number = Number(value);
        if (!Number.isInteger(number) || number < 0 || number > max) { console.error(`${flag} must be an integer from 0 to ${max}.`); process.exit(1); }
        mjArgs[key] = number;
      }
    }
    else if (args[i] === '--mj-raw') mjArgs.raw = true;
    else if (args[i].startsWith('--mj-')) { console.error(`Unknown Midjourney option: ${args[i]}`); process.exit(1); }
    else promptParts.push(args[i]);
  }
  if (Object.keys(mjArgs).length) {
    if (editArgs.model !== 'mj-v8.2') { console.error('Midjourney options require --image-model mj-v8.2.'); process.exit(1); }
    if (mjArgs.speed === 'draft' && mjArgs.quality === 'hd') { console.error('Midjourney Draft cannot be combined with HD.'); process.exit(1); }
    if (mjArgs.styleWeight !== undefined && !mjArgs.styleReferences?.length) { console.error('--mj-style-weight requires --style-ref.'); process.exit(1); }
    if ((mjArgs.styleReferences?.length || 0) > 20) { console.error('Midjourney accepts at most 20 style references.'); process.exit(1); }
    editArgs.midjourney = mjArgs;
  }
  const imageModelAlias = editArgs.model?.trim().toLowerCase().replace(/\s+/g, '-');
  if (['nano-banana', 'nano-banana-3', 'gemini-nano-banana-3', 'google/gemini-nano-banana-3'].includes(imageModelAlias)) editArgs.model = 'gemini-3';
  if ((maskFile || editArgs.nanoBananaTask || editArgs.independentSvgParts) && !editArgs.model) editArgs.model = 'gemini-3';
  const nanoSvg = editArgs.model === 'gemini-3' && editArgs.outputFormat === 'svg';
  const nanoStack = editArgs.model === 'gemini-3' && editArgs.nanoBananaTask === 'layers';
  if (nanoStack && editArgs.outputFormat && editArgs.outputFormat !== 'png') {
    console.error('--nano-task layers returns PNGs. To get SVG, use --output-format svg and omit --nano-task.');
    process.exit(1);
  }
  if (editArgs.independentSvgParts && !nanoSvg) {
    console.error('--svg-part requires Nano Banana 3 SVG output.');
    process.exit(1);
  }
  if (layerProject && ((!nanoSvg && !nanoStack) || (layerProject !== 'auto'
    && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(layerProject)))) {
    console.error('--project requires Nano Banana 3 PNG layers or SVG and an owned project UUID or auto.');
    process.exit(1);
  }
  if ((maskFile || editArgs.nanoBananaTask) && (editArgs.model !== 'gemini-3' || !editSourceFile)) {
    console.error('--mask and --nano-task require --image and the Nano Banana 3 model.');
    process.exit(1);
  }
  editArgs.editPrompt = promptParts.join(' ') || (editArgs.nanoBananaTask === 'upscale' ? 'Upscale the source.' : editArgs.nanoBananaTask === 'layers' ? 'Separate the image into aligned layers.' : '');
  const mapTask = editArgs.nanoBananaTask;
  const map = nanoMapPreset(mapTask, editArgs.editPrompt);
  if (map) {
    if (sourceCount !== 1 || maskFile || editReferenceFiles.length || editArgs.isNsfw || editArgs.skill ||
        (editArgs.aspectRatio && editArgs.aspectRatio !== 'auto') || editArgs.background === 'transparent' ||
        (editArgs.outputFormat && editArgs.outputFormat !== 'png') ||
        (editArgs.imageResolution && !['1K', '2K'].includes(editArgs.imageResolution))) {
      console.error('Depth and normal maps use a single source, 1K or 2K PNG. Omit references, masks, aspect, transparency, --skill and --nsfw.');
      process.exit(1);
    }
    // Expand locally so these presets also work with hosts predating the new task names.
    delete editArgs.nanoBananaTask;
    editArgs.editPrompt = map.prompt;
    editArgs.imageResolution ??= map.imageResolution;
    editArgs.imageReasoningEffort ??= map.imageReasoningEffort;
    editArgs.outputFormat = map.outputFormat;
  }
  if (!editArgs.editPrompt) { console.error('Usage: makaron edit [--image <file|url>] [--image-model gemini|gemini-3|gemini-2.1|gemini-lite|qwen-spicy|openai|wan2.7-image|mj-v8.2|seedream-5.5|kling-image-4.0|flux-3.1-image] [--ref <file>] [--aspect <ratio>] [--image-resolution <tier>] [--background auto|opaque|transparent] [--out <file>] "prompt"'); process.exit(1); }
  if (editArgs.model === 'z-image-turbo') {
    console.error('Z-Image Turbo was retired. Select --image-model flux-3.1-image for Fast generation.');
    process.exit(1);
  }
  if (editArgs.flux31BoundingBoxes && editArgs.model !== 'flux-3.1-image') {
    console.error('--bounding-boxes requires --image-model flux-3.1-image.');
    process.exit(1);
  }
  // Auto can select Nano Banana 3 and needs a stable submission ID too.
  editArgs.imageRequestId ||= randomUUID();
  const autoNanoCanvas = (!editArgs.model || editArgs.model === 'auto')
    && /^(?:8K|\d{2,5}x\d{2,5})$/i.test(editArgs.imageResolution || '');
  if (autoNanoCanvas || ['gemini-3', 'kling-image-4.0', 'flux-3.1-image'].includes(editArgs.model)) {
    process.stderr.write(`Image request ID: ${editArgs.imageRequestId} (retain it; never repeat an uncertain paid submission with a new ID)\n`);
  }
  if (autoNanoCanvas || ['gemini-3', 'seedream-5.5', 'kling-image-4.0', 'flux-3.1-image'].includes(editArgs.model)) {
    const sources = [...(editSourceFile ? [editSourceFile] : []), ...editReferenceFiles, ...(maskFile ? [maskFile] : [])];
    const limit = autoNanoCanvas || editArgs.model === 'gemini-3' ? 14 : 10;
    if (sources.length > limit) { console.error(`This model accepts at most ${limit} image inputs.`); process.exit(1); }
    const localFiles = sources.filter(source => !isHttpUrl(source));
    const uploaded = localFiles.length ? await uploadImageFilesViaSignedUrl(baseUrl, headers, undefined, localFiles) : [];
    const byPath = new Map(localFiles.map((source, index) => [source, uploaded[index]]));
    const publicSource = source => isHttpUrl(source) ? source : byPath.get(source);
    if (editSourceFile) editArgs.image = publicSource(editSourceFile);
    if (editReferenceFiles.length) editArgs.referenceImages = editReferenceFiles.map(publicSource);
    if (maskFile) editArgs.maskImage = publicSource(maskFile);
  }
  if (layerProject) {
    editArgs.projectId = layerProject === 'auto'
      ? await createPrivateLayerProject(baseUrl, headers, 'Nano Banana 3 layers')
      : layerProject;
    process.stderr.write(`Project: ${editArgs.projectId}\n`);
  }
  process.stderr.write('🎨 Generating...\n');
  const result = await callMcpTool(baseUrl, headers, 'makaron_edit_image', editArgs, { jsonErrors: jsonOutput });
  const projectUnverified = !!layerProject && result.structuredContent?.project?.status !== 'published';
  if (projectUnverified && !result.structuredContent?.project) {
    process.stderr.write('The server returned the original assets without confirming project publication.\n');
  }
  if (!jsonOutput) {
    await saveMcpImage(result, outputPath);
  } else {
    const delivery = { ...result.structuredContent, ...(map ? { mapTask, requestId: editArgs.imageRequestId } : {}) };
    const messages = (result.content ?? []).filter(item => item.type === 'text').map(item => item.text);
    const resources = (result.content ?? []).filter(item => item.type === 'resource_link' && item.mimeType?.startsWith('image/'));
    try {
      const hasRemoteAssets = !!delivery.assets?.length || resources.length > 0;
      const saved = outputPath || !hasRemoteAssets ? await saveMcpImage(result, outputPath, { json: true }) : [];
      console.log(JSON.stringify({ status: 'completed', ...delivery, ...(projectUnverified && !delivery.project
        ? { project: { status: 'unverified', id: editArgs.projectId } } : {}), assets: delivery.assets ?? resources.map(
        ({ name, uri, mimeType }) => ({ name, url: uri, mimeType }),
      ), files: Array.isArray(saved) ? saved : saved ? [saved] : [], messages }));
    } catch (error) {
      console.log(JSON.stringify({ status: 'completed', ...delivery, messages, downloadError: error.message }));
      process.exitCode = 1;
    }
  }
  if (projectUnverified) process.exitCode = 1;

} else if (command === 'analyze') {
  const { headers, baseUrl } = getAuth();
  let video = null;
  const questionParts = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--video' && args[i + 1]) video = args[++i];
    else questionParts.push(args[i]);
  }
  await analyzeVideoCli(baseUrl, headers, video, questionParts);

} else if (command === 'director') {
  try {
    await runDirector(args.slice(1),getAuth,(base,headers,file)=>{
      const image=validateImage(file);if(!image.ok)throw Error(image.error);
      return uploadFileViaSignedUrl(base,headers,undefined,file,image.mime);
    });
  } catch(error) {console.error(error.message);process.exitCode=1;}
} else if (command === 'video') {
  const { headers, baseUrl } = getAuth();
  const sub = args[1];

  if (sub === 'script') {
    const images = [];
    const promptParts = [];
    let language = 'en';
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--image' && args[i + 1]) images.push(imageToArg(args[++i]));
      else if (args[i] === '--lang' && args[i + 1]) language = args[++i];
      else promptParts.push(args[i]);
    }
    if (!images.length) { console.error('Usage: makaron video script --image <file> [--image <file>] [--lang en|zh] "direction"'); process.exit(1); }
    process.stderr.write('🎬 Writing script...\n');
    const result = await callMcpTool(baseUrl, headers, 'makaron_write_video_script', { images, userRequest: promptParts.join(' ') || undefined, language });
    const text = result?.content?.find(c => c.type === 'text')?.text;
    if (text) console.log(text);

  } else if (sub === 'retake') {
    const params = { model: 'kling-4' };
    let wait = false, json = false;
    for (let i = 2; i < args.length; i++) {
      const flag = args[i];
      if (flag === '--wait') wait = true;
      else if (flag === '--json') json = true;
      else if (flag === '--video' && args[i + 1]) params.video_url = args[++i];
      else if (flag === '--start' && args[i + 1]) params.start = Number(args[++i]);
      else if (flag === '--end' && args[i + 1]) params.end = Number(args[++i]);
      else if (flag === '--audio-mode' && args[i + 1]) params.audio_mode = args[++i];
      else if (flag === '--relaxed-content-filter') params.content_filter = false;
      else if (flag === '--reference-image' && args[i + 1]) (params.reference_images ??= []).push(args[++i]);
      else if (flag === '--prompt' && args[i + 1]) params.prompt = args[++i];
      else if ((flag === '--model' || flag === '--video-model') && args[i + 1]) params.model = args[++i];
      else if (flag === '--project' && args[i + 1]) params.project_id = args[++i];
      else if (flag === '--request-id' && args[i + 1]) params.request_id = args[++i];
      else if (flag === '--video-resolution' && args[i + 1]) params.video_resolution = args[++i];
      else if (flag === '--max-credits' && args[i + 1]) params.max_credits = Number(args[++i]);
      else { console.error('Usage: makaron video retake --video <url|file> --start <seconds> --end <seconds> --prompt "change" [--model seedance-2.6|seedance-2.6-flash|seedance-2.5-eco|seedance-2.5|seedance-2.5-flash|fal-h3-max|kling-4|kling-4-flash|happywan|wan-3.0|wan-3.0-prime|grok|google-omni|minimax-h3] [--project <id>] [--wait] [--json] [--request-id <uuid>] [--audio-mode original|generated] [--reference-image <url|file>] [--video-resolution <resolution>] [--max-credits <N>]\nSeedance 2.6 Standard only: --relaxed-content-filter enables Mature Mode (+10%).\nSeedance 2.6 / Flash: source >=4s, 720p or 1080p, standard also 4k. Repeat --reference-image up to six times (@image1, @image2, ...).\nDefault: kling-4 at 720p; source >=3s, original audio only. Select another compatible model explicitly for generated audio.'); process.exit(1); }
    }
    if (!params.video_url || !params.prompt || !Number.isFinite(params.start) || !Number.isFinite(params.end)
      || params.start < 0 || params.end - params.start < .1 || params.end - params.start > 15
      || (params.audio_mode && !['original','generated'].includes(params.audio_mode))
      || !['seedance-2.6', 'seedance-2.6-flash', 'seedance-2.5-eco', 'seedance-2.5', 'seedance-2.5-flash', 'fal-h3-max', 'kling-4', 'kling-4-flash', 'happywan', 'wan-3.0', 'wan-3.0-prime', 'grok', 'google-omni', 'minimax-h3'].includes(params.model)) {
      console.error('Retake needs one video, a prompt, a valid 0.1–15 second interval, and a supported model.'); process.exit(1);
    }
    if (params.content_filter === false && params.model !== 'seedance-2.6') {
      console.error('Retake --relaxed-content-filter requires Seedance 2.6 Standard (+10%).'); process.exit(1);
    }
    const retake26 = ['seedance-2.6', 'seedance-2.6-flash'].includes(params.model);
    if (params.reference_images && (!retake26 || params.reference_images.length > 6)) {
      console.error('Use up to six Retake reference images with Seedance 2.6 or Flash.'); process.exit(1);
    }
    if (params.max_credits != null && ((!retake26 && params.model !== 'happywan') || !Number.isSafeInteger(params.max_credits) || params.max_credits <= 0)) {
      console.error('Retake --max-credits requires HappyWan or Seedance 2.6 and a positive integer.'); process.exit(1);
    }
    if (params.model === 'happywan' && params.video_resolution === '768p') {
      console.error('HappyWan Retake supports 480p, 720p and 1080p.'); process.exit(1);
    }
    if (retake26 && params.video_resolution && !['720p','1080p'].includes(params.video_resolution) && !(params.video_resolution === '4k' && params.model === 'seedance-2.6')) {
      console.error('Seedance 2.6 Retake supports 720p and 1080p, plus 4k on standard only.'); process.exit(1);
    }
    if (!retake26 && params.video_resolution && (!['480p','720p','768p','1080p'].includes(params.video_resolution) || (params.model === 'seedance-2.5-flash' && !['480p','720p'].includes(params.video_resolution)))) { console.error('Choose a supported Retake resolution; Flash supports 480p/720p only.'); process.exit(1); }
    if (!isHttpUrl(params.video_url)) {
      if (!params.project_id) { console.error('Local video upload requires --project <id>.'); process.exit(1); }
      const valid = validateVideoFileForAnalysis(params.video_url);
      if (!valid.ok) { console.error(valid.error); process.exit(1); }
      params.video_url = await uploadFileViaSignedUrl(baseUrl, headers, params.project_id, params.video_url, valid.mime);
      if (!params.video_url) process.exit(1);
    }
    for (const [i, image] of (params.reference_images ?? []).entries()) {
      if (isHttpUrl(image)) continue;
      if (!params.project_id) { console.error('Local image upload requires --project <id>.'); process.exit(1); }
      [params.reference_images[i]] = await uploadImageFilesViaSignedUrl(baseUrl, headers, params.project_id, [image]);
    }
    const receipt = await callMcpTool(baseUrl, headers, 'makaron_retake_video', params);
    const raw = receipt?.content?.find(c => c.type === 'text')?.text;
    let result;
    try { result = JSON.parse(raw); } catch { throw new Error(raw || 'Retake returned no receipt.'); }
    if (wait && result.success && result.taskId && !result.videoUrl) {
      const url = await pollVideo(baseUrl, headers, result.taskId, result.snapshotId);
      result = { ...result, status: url ? 'completed' : 'processing', videoUrl: url || undefined };
    }
    console.log(json ? JSON.stringify(result) : [result.message, result.taskId && `Task: ${result.taskId}`, result.videoUrl && `Video: ${result.videoUrl}`].filter(Boolean).join('\n'));
    if (!result.success) process.exitCode = 1;

  } else if (sub === 'create') {
    let images = [];
    const videos = [];
    const audios = [];
    const referenceVoices = [];
    let draftTaskId, endFrameOnly;
    let script = '', duration = undefined, aspectRatio = undefined, videoModel = undefined, videoResolution = undefined, imageWorkflow = undefined, wait = false;
    let keepOriginalSound = false, videoOperation = undefined, extendDirection = undefined, outputFormat = undefined;
    let generateAudio = undefined, legacySeed = undefined, contentFilter = undefined, webSearch = false, billingRequestId = undefined, maxCredits = undefined;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--image' && args[i + 1]) images.push(args[++i]);
      else if (args[i] === '--video' && args[i + 1]) videos.push(args[++i]);
      else if (args[i] === '--audio' && args[i + 1]) audios.push(args[++i]);
      else if (args[i] === '--voice' && args[i + 1]) referenceVoices.push(args[++i]);
      else if (args[i] === '--script' && args[i + 1]) script = args[++i];
      else if (args[i] === '--script-file' && args[i + 1]) script = fs.readFileSync(args[++i], 'utf-8');
      else if (args[i] === '--duration' && args[i + 1]) duration = Number(args[++i]);
      else if (args[i] === '--aspect' && args[i + 1]) aspectRatio = args[++i];
      else if (args[i] === '--video-model' && args[i + 1]) videoModel = args[++i];
      else if (args[i] === '--model' && args[i + 1]) {
        warnLegacyModelFlag('--video-model');
        videoModel = args[++i];
      }
      else if (args[i] === '--video-resolution' && args[i + 1]) videoResolution = args[++i];
      else if (args[i] === '--resolution' && args[i + 1]) videoResolution = args[++i];
      else if (args[i] === '--keep-original-sound') keepOriginalSound = true;
      else if (args[i] === '--draft-task-id') draftTaskId = args[++i] || '';
      else if (args[i] === '--end-frame-only') endFrameOnly = true;
      else if (args[i] === '--image-workflow' && args[i + 1]) imageWorkflow = args[++i];
      else if (args[i] === '--request-id' && args[i + 1]) billingRequestId = args[++i];
      else if (args[i] === '--max-credits' && args[i + 1]) maxCredits = Number(args[++i]);
      else if (args[i] === '--video-operation' && args[i + 1]) videoOperation = args[++i];
      else if (args[i] === '--extend-direction' && args[i + 1]) extendDirection = args[++i];
      else if (args[i] === '--output-format' && args[i + 1]) outputFormat = args[++i];
      else if (args[i] === '--seed') legacySeed = args[i + 1] != null && !args[i + 1].startsWith('--') ? args[++i] : '';
      else if (args[i] === '--no-generated-audio') generateAudio = false;
      else if (args[i] === '--generated-audio') generateAudio = true;
      else if (args[i] === '--relaxed-content-filter') contentFilter = false;
      else if (args[i] === '--web-search') webSearch = true;
      else if (args[i] === '--project') {
        console.error('Usage: video create no longer supports --project. Use: makaron chat --project <id> --video <file|url> "your request"');
        process.exit(1);
      }
      else if (args[i] === '--wait') wait = true;
    }
    const autoModel = !videoModel || videoModel === 'auto'
      ? videoOperation && videoOperation !== 'generate'
        ? { model: duration != null && duration > 20 ? 'seedance-2.5' : 'kling-4-flash' }
        : selectAutoVideoModel({ duration, operation: videoOperation })
      : undefined;
    if (autoModel?.error) { console.error(autoModel.error); process.exit(1); }
    const selectedVideoModel = ['fal h3 turbo', 'h3 max', 'h3-max', 'h3max', 'h3 max turbo', 'h3-max-turbo', 'h3maxturbo', 'minimax-h3max', 'minimax-h3-max-turbo'].includes(videoModel)
      ? 'minimax-h3-max'
      : ['happywan', 'happy wan', 'happy-wan', 'happywan-1.0'].includes(String(videoModel).toLowerCase()) ? 'happywan'
      : ['fal h3 max'].includes(videoModel) ? 'fal-h3-max'
      : ['wan3', 'wan3.0', 'wan30', 'wan-3', 'wan3-pro', 'wan3.0-pro', 'wan30-pro', 'wan-3-pro', 'berry-1.0-pro', 'w3.0-video-pro'].includes(videoModel)
      ? 'wan-3.0'
      : ['wan3-prime', 'wan3.0-prime', 'wan30-prime', 'wan-3-prime', 'w3.0-video-prime', 'w3.0-video-prime-pro', 'wan-3.0-prime-pro', 'prime'].includes(videoModel)
        ? 'wan-3.0-prime'
      : ['kling4', 'kling-4.0', 'kling 4.0', 'kling 4'].includes(String(videoModel).toLowerCase()) ? 'kling-4'
      : ['kling4-flash', 'kling-4.0-flash', 'kling 4.0 flash', 'kling 4 flash'].includes(String(videoModel).toLowerCase()) ? 'kling-4-flash'
      : ['omni', 'gemini-omni', 'gemini-omni-1.2', 'gemini-omni-1.2-flash', 'omni-1.2', 'gemini omni', 'gemini omni 1.2'].includes(String(videoModel).toLowerCase()) ? 'google-omni'
        : (autoModel?.model ?? videoModel);
    if (billingRequestId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(billingRequestId)) {
      console.error('--request-id must be a UUID. Reuse it only for the identical submission.'); process.exit(1);
    }
    if (maxCredits != null && (!Number.isSafeInteger(maxCredits) || maxCredits <= 0)) { console.error('--max-credits must be a positive integer.'); process.exit(1); }
    const isFlash = selectedVideoModel === 'seedance-2.5-flash';
    const isMagi25 = selectedVideoModel === 'magi-2.5';
    const isMagi2 = isMagi25 || selectedVideoModel === 'magi-2';
    const magiLabel = isMagi25 ? 'MAGI-2.5' : 'MAGI-2';
    const isSeed26 = (selectedVideoModel === 'seedance-2.6' || selectedVideoModel === 'seedance-2.6-flash');
    const isMuse = selectedVideoModel === 'muse-video-2';
    const kling45 = selectedVideoModel === 'kling-4.5';
    if ((draftTaskId != null || endFrameOnly) && !kling45 || kling45 && (
      draftTaskId != null && (!/^k45-(evo|preview|root)-[a-zA-Z0-9_-]+$/.test(draftTaskId) || images.length || videoResolution && videoResolution !== '1080p') ||
      draftTaskId && imageWorkflow ||
      (imageWorkflow === 'reference-to-video'
        ? !images.length || images.length > 9 || Array.from(script.matchAll(/@image_?(\d+)/gi)).some(([, n]) => !/^[1-9]$/.test(n) || Number(n) > images.length)
        : images.length > 2 || imageWorkflow === 'image-to-video' && !images.length) ||
      endFrameOnly || videos.length || audios.length ||
      duration != null && (!Number.isInteger(duration) || duration < 3 || duration > 45) ||
      videoResolution && !['auto', '480p', '1080p'].includes(videoResolution) ||
      videoOperation && videoOperation !== 'generate' || generateAudio === false || webSearch || extendDirection || outputFormat === 'mov'
    )) { console.error('Kling 4.5 requires 3–45s, 480p/1080p, text, a first frame with optional last frame, 1–9 references using --image-workflow reference-to-video and valid @ImageN indices, or an owned draft for 1080p.'); process.exit(1); }
    if (draftTaskId) { videoResolution = '1080p'; script ||= 'Kling 4.5 Preview → 1080p'; }
    const isHappyWan = selectedVideoModel === 'happywan';
    const redberry = ['redberry-1.0', 'redberry-1.0-turbo'].includes(selectedVideoModel);
    const redberry4k = selectedVideoModel === 'redberry-1.0-turbo' && ['4k', '4k-hdr'].includes(videoResolution);
    if (redberry && (!script?.trim() || Array.from(script.trim()).length > 25_000 ||
        images.length > 7 || videos.length > 10 || audios.length > 10 || referenceVoices.length ||
        (videoOperation && videoOperation !== 'generate') || extendDirection || keepOriginalSound || webSearch || outputFormat === 'mov' ||
        (duration != null && (!Number.isInteger(duration) || duration < 2 || duration > 15)) ||
        (videoResolution && !redberry4k && !['auto', '720p', '1080p'].includes(videoResolution)) ||
        (imageWorkflow && !['reference-to-video', 'image-to-video'].includes(imageWorkflow)) ||
        (imageWorkflow === 'image-to-video' && (!images.length || images.length > 2 || videos.length || audios.length)))) {
      console.error('Redberry requires 2–15 whole seconds, 720p/1080p or Turbo 4k/4k-hdr. Use text, 1–2 keyframes alone or up to 7 images, 10 videos and 10 audio references.');
      process.exit(1);
    }
    const isSeedance25 = ['seedance-2.5', 'seedance-2.5-eco', 'seedance-2.5-native'].includes(selectedVideoModel);
    const isWan30 = selectedVideoModel === 'wan-3.0' || selectedVideoModel === 'wan-3.0-prime';
    const isSeedanceModel = selectedVideoModel === 'seedance-fast' || selectedVideoModel === 'seedance-mini' || selectedVideoModel === 'seedance' || isSeedance25 || isFlash;
    const isMinimaxH3 = selectedVideoModel === 'minimax-h3';
    const isFalH3Max = selectedVideoModel === 'minimax-h3-max';
    const isFalReference = selectedVideoModel === 'fal-h3-max';
    const isGrok = selectedVideoModel === 'grok';
    const isGoogleOmni = selectedVideoModel === 'google-omni';
    const isSyncLipsync = selectedVideoModel === 'sync-lipsync-v3';
    if (['kling', 'kling-o3', 'kling-o3-video', 'kling-v3-omni', 'kling-3', 'kling-3.0'].includes(selectedVideoModel)) { console.error('Kling O3 has been retired. Historical videos remain available. Select an available model explicitly; no task submitted.'); process.exit(1); }
    const isKling4Flash = selectedVideoModel === 'kling-4-flash';
    const isKling4 = selectedVideoModel === 'kling-4' || isKling4Flash;
    const kling4Label = isKling4Flash ? 'Kling 4.0 Flash' : 'Kling 4.0';
    const kling4MaxSeconds = isKling4Flash ? 20 : 30;
    const supportsNativeTextToVideo = redberry || isSeed26 || isMuse || kling45 || isHappyWan || isMagi2 || isKling4 || isSeedanceModel || isWan30 || isMinimaxH3 || isFalH3Max || isFalReference || isGrok || isGoogleOmni;
    if ((!isMagi2 && !script) || (!images.length && !videos.length && !audios.length && !referenceVoices.length && !supportsNativeTextToVideo)) {
      console.error('Usage: makaron video create --script "..." [--image <url>] [--video <file|url>] [--audio <file|url>] [--duration 30] [--video-model seedance-2.5|wan-3.0|wan-3.0-prime|kling-4|kling-4-flash|magi-2.5|magi-2|minimax-h3|minimax-h3-max]');
      process.exit(1);
    }
    if (legacySeed != null && (!isMagi2 || !legacySeed)) { console.error('--seed is unavailable.'); process.exit(1); }
    if (isSeed26) {
      if (selectedVideoModel === 'seedance-2.6-flash' && (videoResolution === '4k' || images.length > 10 ||
        videos.length > 5 || audios.length > 5 || (['edit','extend'].includes(videoOperation) && videos.length !== 1) ||
        (videoOperation === 'extend' && (images.length || audios.length)))) {
        console.error('Seedance 2.6 Flash supports up to 1080p, 10 images, 5 videos and 5 audios. Edit one video or extend one video alone.'); process.exit(1);
      }
      const frame = imageWorkflow === 'image-to-video';
      const source = videoOperation === 'edit' || videoOperation === 'extend';
      if (!script.trim() || Array.from(script.trim()).length > 10000 ||
        duration != null && (!Number.isInteger(duration) || duration < 4 || duration > 30) ||
        videoResolution && !['auto', '720p', '1080p', '4k'].includes(videoResolution) ||
        images.length > 30 || videos.length > 10 || audios.length > 10 ||
        frame && (!images.length || images.length > 2 || videos.length || audios.length) ||
        (frame || source) && aspectRatio && aspectRatio !== 'auto' ||
        source && !videos.length || keepOriginalSound || extendDirection === 'backward' ||
        webSearch) {
        console.error('Seedance 2.6 needs 4–30s at 720p/1080p/4k. Use auto aspect for boundary frames, edit and forward extension.'); process.exit(1);
      }
    }
    if (isMuse) {
      const frame = imageWorkflow === 'image-to-video';
      if (!script.trim() || Array.from(script.trim()).length > (frame ? 9964 : 10000) ||
        duration != null && (!Number.isInteger(duration) || duration < 4 || duration > 30) ||
        videoResolution && !['auto', '720p'].includes(videoResolution) ||
        images.length > 20 || videos.length > 5 || audios.length > 5 ||
        frame && (images.length !== 1 || videos.length || audios.length) ||
        videoOperation === 'edit' && !videos.length || videoOperation === 'extend' && videos.length !== 1 ||
        generateAudio === false || keepOriginalSound || extendDirection === 'backward' || webSearch || outputFormat === 'mov') {
        console.error('Muse Video 2 requires 4–30 whole seconds at 720p with audio. Use a single first frame alone or up to 20 images, 5 videos and 5 audio references. Edit needs video, forward extend needs exactly one video.'); process.exit(1);
      }
    }
    if (isHappyWan) {
      const operation = videoOperation ?? 'generate';
      if (!script.trim() || Array.from(script.trim()).length > 20_000 ||
        images.length > 50 || videos.length > 10 || audios.length > 10 ||
        (operation !== 'generate' && !videos.length) ||
        (operation === 'extend' && (images.length > 0 || audios.length > 0)) ||
        (duration != null && (!Number.isInteger(duration) || duration < 2 || duration > 45)) ||
        (videoResolution && !['auto', '480p', '720p', '1080p'].includes(videoResolution)) ||
        (aspectRatio && (operation === 'generate' ? !['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].includes(aspectRatio) : aspectRatio !== 'auto')) ||
        (imageWorkflow && imageWorkflow !== 'reference-to-video') ||
        (extendDirection && (operation !== 'extend' || extendDirection !== 'forward')) ||
        outputFormat === 'mov' || keepOriginalSound || webSearch) {
        console.error('HappyWan requires a script up to 20,000 characters, 480p/720p/1080p, integer 2–45s and up to 50 images, 10 videos and 10 audios. Edit follows the source and forward extend accepts video only and returns the new segment. Use Auto aspect for edit/extend, subject references and MP4.');
        process.exit(1);
      }
    }
    if (isMagi2) {
      script = script.trim();
      if (isMagi25 && (!script || Array.from(script).length > 20_000 || Buffer.byteLength(script) > 60_000)) { console.error('MAGI-2.5 requires a non-blank script up to 20,000 characters and 60,000 bytes.'); process.exit(1); }
      if (!isMagi25 && (!script || Array.from(script).length > 15_000)) { console.error('MAGI-2 requires a non-blank --script or --script-file of at most 15,000 characters.'); process.exit(1); }
      if (legacySeed != null) console.error(`Warning: EvoLink ${magiLabel} ignores --seed.`);
      const ratios = ['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
      if (aspectRatio && !ratios.includes(aspectRatio)) { console.error(`${magiLabel} supports these --aspect values: ` + ratios.join(', ') + '.'); process.exit(1); }
      if (isMagi25) {
        if (imageWorkflow && !['reference-to-video', 'image-to-video'].includes(imageWorkflow)
          || imageWorkflow === 'image-to-video' && (!images.length || images.length > 2 || videos.length || audios.length)
          || imageWorkflow === 'reference-to-video' && !images.length && !videos.length && !audios.length) {
          console.error('MAGI-2.5 needs one or two images alone for keyframes, or at least one input for references.'); process.exit(1);
        }
        if (images.length > 50 || videos.length > 10 || audios.length > 10) { console.error('MAGI-2.5 accepts up to 50 images, 10 videos and 10 audio clips.'); process.exit(1); }
      }
      if (!isMagi25 && imageWorkflow && imageWorkflow !== 'reference-to-video') { console.error('MAGI-2 accepts text or multimodal references. Pass reference media directly.'); process.exit(1); }
      if (!isMagi25 && (images.length > 10 || videos.length > 5 || audios.length > 5)) { console.error('MAGI-2 accepts up to 10 images, 5 videos and 5 audio references.'); process.exit(1); }
      if (duration != null && (!Number.isInteger(duration) || duration < 4 || duration > 30)) { console.error(`${magiLabel} duration must be an integer from 4 to 30 seconds.`); process.exit(1); }
      if (videoResolution && !['auto', '1080p'].includes(videoResolution)) { console.error(`${magiLabel} supports 1080p only.`); process.exit(1); }
      if ((videoOperation && videoOperation !== 'generate') || extendDirection || outputFormat === 'mov' || keepOriginalSound || webSearch) { console.error(`${magiLabel} supports generate with feature references and optional native audio.`); process.exit(1); }
    }
    if (isKling4 && (images.length > 10 || videos.length > 5 || audios.length)) { console.error(`${kling4Label} accepts at most 10 images and 5 videos, with no audio references.`); process.exit(1); }
    if (isKling4 && duration != null && (!Number.isInteger(duration) || duration < 3 || duration > kling4MaxSeconds)) { console.error(`${kling4Label} output duration must be an integer from 3 to ${kling4MaxSeconds} seconds.`); process.exit(1); }
    if (isKling4Flash && videoResolution && !['auto', '720p'].includes(videoResolution.toLowerCase())) { console.error('Kling 4.0 Flash supports 720p only.'); process.exit(1); }
    if (isKling4 && script.length > 2500) { console.error(`${kling4Label} scripts are limited to 2500 characters (this one has ${script.length}). Shorten the script, or choose another model with --video-model.`); process.exit(1); }
    if (isFalReference && (images.length > 9 || videos.length > 3 || audios.length > 3 || images.length + videos.length + audios.length > 12)) { console.error('FAL H3 Max accepts at most 9 images, 3 videos, 3 audios, 12 total.'); process.exit(1); }
    if (isFalReference && duration != null && (!Number.isInteger(duration) || duration < 5 || duration > 15)) { console.error('FAL H3 Max output duration must be an integer from 5 to 15 seconds.'); process.exit(1); }
    if (isFlash && (images.length > 10 || videos.length > 5 || audios.length > 5)) { console.error('Seedance 2.5 Flash accepts at most 10 images,5 videos and5 audios.'); process.exit(1); }
    if (isFlash && duration != null && (!Number.isInteger(duration) || duration < 4 || duration > 30)) { console.error('Seedance 2.5 Flash duration must be an integer 4–30 seconds.'); process.exit(1); }
    if (isFlash && videoResolution && !['auto', '480p', '720p'].includes(videoResolution)) { console.error('Seedance 2.5 Flash supports only 480p/720p.'); process.exit(1); }
    if (isFlash && (videoOperation === 'extend' || extendDirection || outputFormat === 'mov' || webSearch || contentFilter === false)) { console.error('Flash has no extend, draft, MOV, web search or relaxed-filter mode.'); process.exit(1); }
    if (imageWorkflow && !redberry && !isMagi2 && !isHappyWan && (!kling45 && !isFlash && !isSeed26 && !isMuse || !['reference-to-video', 'image-to-video'].includes(imageWorkflow))) { console.error('--image-workflow is supported for Kling 4.5, Seedance 2.6, Muse Video 2 and Seedance 2.5 Flash.'); process.exit(1); }
    if (isFlash && imageWorkflow === 'image-to-video' && (!images.length || images.length > 2 || videos.length || audios.length)) { console.error('First/last frames need one or two images only.'); process.exit(1); }
    if (isSeedance25 && images.length > 30) { console.error('Seedance 2.5 supports at most 30 image references.'); process.exit(1); }
    if (isSeedance25 && videos.length > 10) { console.error('Seedance 2.5 supports at most 10 video references.'); process.exit(1); }
    if (isSeedance25 && audios.length > 10) { console.error('Seedance 2.5 supports at most 10 audio references.'); process.exit(1); }
    if (isWan30 && images.length > 10) { console.error('Wan 3.0 supports at most 10 image references.'); process.exit(1); }
    if (isWan30 && videos.length > 5) { console.error('Wan 3.0 supports at most 5 video references.'); process.exit(1); }
    if (isWan30 && audios.length > 5) { console.error('Wan 3.0 supports at most 5 audio references.'); process.exit(1); }
    if (isMinimaxH3 && images.length > 9) { console.error('MiniMax H3 supports at most 9 image references.'); process.exit(1); }
    if (isMinimaxH3 && videos.length > 3) { console.error('MiniMax H3 supports at most 3 video references.'); process.exit(1); }
    if (isMinimaxH3 && audios.length > 3) { console.error('MiniMax H3 supports at most 3 audio references.'); process.exit(1); }
    if (isFalH3Max && images.length > 1) { console.error('MiniMax H3 Max Turbo supports at most one start image.'); process.exit(1); }
    if (isFalH3Max && (videos.length || audios.length)) { console.error('MiniMax H3 Max Turbo currently supports only text-to-video or one-image-to-video; remove video/audio references.'); process.exit(1); }
    if (isFalH3Max && duration != null && ![5, 10, 15].includes(duration)) { console.error('MiniMax H3 Max Turbo duration must be 5, 10, or 15 seconds.'); process.exit(1); }
    if (isFalH3Max && videoResolution && !['auto', '480p', '768p'].includes(videoResolution.toLowerCase())) { console.error('MiniMax H3 Max Turbo resolution must be auto, 480p, or 768p.'); process.exit(1); }
    if (isGrok && images.length > 7) { console.error('Grok Imagine Video 1.5 supports at most 7 image references.'); process.exit(1); }
    if (isGrok && videos.length > 1) { console.error('Grok video edit/extend accepts exactly one source video.'); process.exit(1); }
    if (isGrok && referenceVoices.length > 3) { console.error('Grok Imagine Video 1.5 supports at most 3 preset voices.'); process.exit(1); }
    if (!isGrok && referenceVoices.length) { console.error('--voice is currently supported only with --video-model grok.'); process.exit(1); }
    if (isSyncLipsync && (images.length !== 0 || videos.length !== 1 || audios.length !== 1)) { console.error('Sync Lipsync v3 requires exactly one --video and one --audio, with no --image.'); process.exit(1); }
    if (isSyncLipsync && !/<<<audio_1>>>/i.test(script)) {
      script += '\nUse <<<audio_1>>> as the exact replacement soundtrack.';
    }
    if (videoOperation && !['generate', 'edit', 'extend'].includes(videoOperation)) { console.error('--video-operation must be generate, edit, or extend.'); process.exit(1); }
    if (isWan30 && videoOperation && videoOperation !== 'generate') { console.error('Wan 3.0 supports generation with feature references, not typed edit or extend.'); process.exit(1); }
    if (!isSeedance25 && selectedVideoModel !== 'seedance-2.6' && contentFilter === false) { console.error('--relaxed-content-filter requires Seedance 2.5 or 2.6 Standard. Flash does not support Mature Mode.'); process.exit(1); }
    if (extendDirection && !['forward', 'backward'].includes(extendDirection)) { console.error('--extend-direction must be forward or backward.'); process.exit(1); }
    if (outputFormat && !['mp4', 'mov'].includes(outputFormat)) { console.error('--output-format must be mp4 or mov.'); process.exit(1); }

    if (wait) {
      console.error('Usage: --wait is only supported for project timeline tasks. Use chat --project for project video generation, or poll the returned taskId with video status.');
      process.exit(1);
    }

    const inferredOperation = videoOperation || ((isSeedance25 || isFlash || isGrok) && videos.length ? 'edit' : 'generate');
    let providerMaxDuration = isSeed26 ? 30 : isMuse ? (inferredOperation === 'extend' ? Infinity : 30) : (redberry || isHappyWan) ? 45 : isMagi2 ? 30 : isSeedance25 || isFlash ? SEEDANCE25_MAX_VIDEO_REFERENCE_DURATION : MAX_VIDEO_PROVIDER_REFERENCE_DURATION;
    if (isGrok) providerMaxDuration = inferredOperation === 'edit' ? 8.7 : 15;
    if (isSyncLipsync) providerMaxDuration = 60;
    if (isKling4) providerMaxDuration = kling4MaxSeconds;
    const providerMaxPixels = isSeed26 ? 8295044 : isMuse || redberry || isHappyWan || isMagi2 || isSyncLipsync || isMinimaxH3 || isWan30 || isKling4 ? Infinity : isSeedance25 || isFlash ? SEEDANCE25_MAX_VIDEO_FRAME_PIXELS : MAX_VIDEO_FRAME_PIXELS;
    const localImages = images.filter(image => !isHttpUrl(image));
    if (localImages.length) {
      const uploadedImages = await uploadImageFilesViaSignedUrl(baseUrl, headers, undefined, localImages);
      const uploadedByPath = new Map(localImages.map((image, index) => [image, uploadedImages[index]]));
      images = images.map(image => isHttpUrl(image) ? image : uploadedByPath.get(image)).filter(Boolean);
    }
    let magiVideoSeconds = 0, magiAudioSeconds = 0;
    const videoUrls = [];
    let inputVideoMeta = null;
    for (const video of videos) {
      if (isHttpUrl(video)) { videoUrls.push(video); continue; }
      const valid = validateVideoFile(video, {
        maxDuration: providerMaxDuration,
        durationTolerance: isSeed26 || isMuse || redberry || isHappyWan || isMagi2 ? 0 : MAX_VIDEO_PROVIDER_REFERENCE_DURATION_TOLERANCE,
        maxFramePixels: providerMaxPixels,
        maxFileSize: isSeed26 || redberry ? 200_000_000 : isMuse || isHappyWan ? 100_000_000 : isMagi2 ? 200_000_000 : isWan30 ? MULEROUTER_WAN_MAX_VIDEO_FILE_SIZE : isSeedance25 || isFlash || isSyncLipsync || isKling4 ? 200 * 1024 * 1024 : MAX_VIDEO_PROVIDER_REFERENCE_FILE_SIZE,
        ...(isKling4 ? {
          allowedExtensions: ['mp4', 'mov'], minSide: 720, maxSide: 2160,
        } : isMagi2 || redberry || isHappyWan ? {
          allowedExtensions: ['mp4', 'mov'],
        } : isSeed26 ? {
          allowedExtensions: ['mp4', 'mov'], minSide: 300, maxSide: 6000, minAspect: 0.4, maxAspect: 2.5,
        } : isMuse || isGrok ? {
          allowedExtensions: ['mp4'],
        } : selectedVideoModel === 'minimax-h3' ? {
          allowedExtensions: ['mp4', 'mov'],
          minSide: MINIMAX_H3_MIN_VIDEO_SIDE,
          maxSide: MINIMAX_H3_MAX_VIDEO_SIDE,
          minAspect: SEEDANCE_MIN_VIDEO_ASPECT,
          maxAspect: SEEDANCE_MAX_VIDEO_ASPECT,
        } : isWan30 ? {
          minSide: 240,
          maxSide: MULEROUTER_WAN_MAX_VIDEO_SIDE,
          minAspect: 0.125,
          maxAspect: 8,
          allowedExtensions: ['mp4', 'mov'],
        } : isSeedanceModel ? {
          minFramePixels: SEEDANCE_MIN_VIDEO_FRAME_PIXELS,
          minSide: SEEDANCE_MIN_VIDEO_SIDE,
          maxSide: SEEDANCE_MAX_VIDEO_SIDE,
          minAspect: SEEDANCE_MIN_VIDEO_ASPECT,
          maxAspect: SEEDANCE_MAX_VIDEO_ASPECT,
        } : {}),
      });
      if (!valid.ok) { console.error(`❌ ${valid.error}`); process.exit(1); }
      if (isSeed26 && valid.meta.duration < 2) { console.error('Seedance 2.6 needs at least 2s per video.'); process.exit(1); }
      if (isMuse && valid.meta.duration < 4) { console.error('Muse needs at least 4 seconds per input video.'); process.exit(1); }
      if (isMagi25 && (magiVideoSeconds += valid.meta.duration) > 30) { console.error('MAGI-2.5 reference videos exceed 30 seconds total.'); process.exit(1); }
      if (isMagi2 && valid.meta.duration < 2) { console.error(`${magiLabel} reference videos must each be at least 2 seconds.`); process.exit(1); }
      inputVideoMeta ||= valid.meta;
      process.stderr.write(`📹 Uploading ${path.basename(video)} (${(fs.statSync(video).size/1024/1024).toFixed(1)}MB)...\n`);
      const uploaded = await uploadFileViaSignedUrl(baseUrl, headers, undefined, video, valid.mime);
      if (!uploaded) process.exit(1);
      videoUrls.push(uploaded);
      process.stderr.write(`📹 Uploaded: ${path.basename(video)}\n`);
    }
    const audioUrls = [];
    for (const audio of audios) {
      if (isHttpUrl(audio)) { audioUrls.push(audio); continue; }
      const valid = validateAudioReferenceFile(audio, { maxDuration: isSeed26 ? 30 : isMuse ? Infinity : (redberry || isHappyWan) ? 45 : isSyncLipsync ? 60 : isMagi2 || isSeedance25 || isFlash ? 30 : MAX_AUDIO_REFERENCE_DURATION });
      if (!valid.ok) { console.error(`❌ ${valid.error}`); process.exit(1); }
      if (isMagi25 && ((magiAudioSeconds += valid.meta.duration) > 30 || !/\.(wav|mp3)$/i.test(audio))) { console.error('MAGI-2.5 accepts WAV/MP3 up to 30 seconds total.'); process.exit(1); }
      if (isMagi2 && (valid.meta.duration < 2 || valid.meta.duration > 30 || valid.meta.fileSizeBytes > 15_000_000)) { console.error(`${magiLabel} audio references must be 2–30 seconds and at most 15 MB each.`); process.exit(1); }
      process.stderr.write(`🎵 Uploading ${path.basename(audio)}...\n`);
      const uploaded = await uploadFileViaSignedUrl(baseUrl, headers, undefined, audio, valid.mime, { uploadKind: 'audio' });
      if (!uploaded) process.exit(1);
      audioUrls.push(uploaded);
    }
    // Standalone MCP tool (no project timeline write)
    process.stderr.write(`🎬 Submitting video (${describeVideoModel(selectedVideoModel)})...\n`);
    const resolvedOperation = inferredOperation;
    const vArgs = isSyncLipsync
      ? { script, images, videoUrls, audioUrls, videoModel: selectedVideoModel, videoResolution }
      : isSeed26 || isMuse || redberry || isHappyWan || isMagi2 || isSeedance25 || isFlash || isWan30 || isGrok
      ? { script, images, videoUrls, audioUrls, referenceVoiceIds: referenceVoices, videoModel: selectedVideoModel, videoResolution, operation: resolvedOperation, extendDirection, outputFormat, generateAudio, contentFilter, webSearch }
      : isMinimaxH3 || isFalReference
        ? { script, images, videoUrls, audioUrls, videoModel: selectedVideoModel, videoResolution }
      : isFalH3Max
        ? { script, images, videoModel: selectedVideoModel, videoResolution }
      : videoUrls[0]
        ? { videoUrl: videoUrls[0], editPrompt: script, images, videoModel: selectedVideoModel, videoResolution, referType: isSeedanceModel ? 'feature' : 'base' }
        : { script, images, videoModel: selectedVideoModel, videoResolution };
    if (maxCredits != null) vArgs.maxCredits = maxCredits;
    if (imageWorkflow) vArgs.imageWorkflow = imageWorkflow;
    if (kling45) Object.assign(vArgs, { draftTaskId, endFrameOnly });
    if (redberry || isSeed26 || isMuse || kling45 || isMagi2 || isHappyWan) {
      vArgs.billingRequestId = billingRequestId || randomUUID();
      process.stderr.write(`Billing request: ${vArgs.billingRequestId}\n`);
    } else if (billingRequestId) vArgs.billingRequestId = billingRequestId;
    if (!isMagi25 && inputVideoMeta?.duration) vArgs.referenceVideoDuration = inputVideoMeta.duration;
    const effectiveDuration = redberry || isSeed26 || isMuse ? duration : resolvedOperation === 'edit' ? undefined : duration || (!isMagi2 && !isHappyWan && inputVideoMeta?.duration ? Math.min(providerMaxDuration, Math.round(inputVideoMeta.duration)) : undefined);
    if (effectiveDuration) vArgs.duration = effectiveDuration;
    if (aspectRatio) vArgs.aspectRatio = aspectRatio;
    if (keepOriginalSound && videoUrls.length && !isSeedance25) vArgs.keepOriginalSound = true;
    if (redberry4k || (selectedVideoModel === 'seedance-2.5-native' && videoResolution === '4k')) {
      vArgs.billingRequestId ||= randomUUID();
      const previewArgs = { ...vArgs };
      delete previewArgs.maxCredits;
      const preview = await callMcpTool(baseUrl, headers, 'makaron_create_video', previewArgs);
      const previewText = preview?.content?.find(c => c.type === 'text')?.text;
      let quote;
      try { quote = JSON.parse(previewText); } catch { /* Existing receipt or pricing error. */ }
      if (!quote?.costQuote) {
        // Replays return their original receipt; never turn an unknown response into a new paid call.
        if (previewText) console.log(previewText);
        process.exit(previewText?.includes('Task ID:') ? 0 : 1);
      }
      process.stderr.write(`Native 4K is high cost. Estimated total: ${quote.costQuote.credits} Makaron credits (${quote.costQuote.durationSec}s output, ${quote.costQuote.referenceVideoDurationSec}s video input).\n`);
      if (maxCredits == null) {
        console.log(JSON.stringify({ ...quote, billingRequestId: vArgs.billingRequestId }, null, 2));
        process.exit(0);
      }
      if (quote.costQuote.credits > maxCredits) {
        console.error(`Quote exceeds --max-credits ${maxCredits}. No generation submitted.`);
        process.exit(1);
      }
    }
    const result = await callMcpTool(baseUrl, headers, videoUrls.length && !redberry && !isSeed26 && !isMuse && !isHappyWan && !isMagi2 && !isSeedance25 && !isFlash && !isWan30 && !isGrok && !isMinimaxH3 && !isFalReference && !isSyncLipsync ? 'makaron_edit_video' : 'makaron_create_video', vArgs);
    const text = result?.content?.find(c => c.type === 'text')?.text;
    if (text) {
      console.log(text);
      if (!text.includes('Task ID:')) process.exit(1);
    }

  } else if (sub === 'status') {
    let taskId = null, snapshotId = null, wait = false;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--snapshot' && args[i + 1]) snapshotId = args[++i];
      else if (args[i] === '--wait') wait = true;
      else if (!taskId) taskId = args[i];
    }
    if (!taskId && !snapshotId) { console.error('Usage: makaron video status <taskId> | --snapshot <snapshotId> [--wait]'); process.exit(1); }

    if (snapshotId || (taskId && taskId.length === 36 && taskId.includes('-'))) {
      // v2: poll /api/video-snapshot/[snapshotId]
      const id = snapshotId || taskId;
      if (wait) {
        const url = await pollVideo(baseUrl, headers, null, id);
        if (url) console.log(url);
      } else {
        const res = await fetch(`${baseUrl}/api/video-snapshot/${id}`, { headers });
        if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
        const data = await res.json();
        console.log(JSON.stringify(data, null, 2));
      }
    } else {
      // v1: MCP get_video_status
      if (wait) {
        const url = await pollVideo(baseUrl, headers, taskId);
        if (url) console.log(url);
      } else {
        const result = await callMcpTool(baseUrl, headers, 'makaron_get_video_status', { taskId });
        const text = result?.content?.find(c => c.type === 'text')?.text;
        if (text) console.log(text);
      }
    }

  } else {
    printVideoHelp();
  }

} else if (command === 'music') {
  const { headers, baseUrl } = getAuth();
  const sub = args[1];

  if (sub === 'create') {
    const promptParts = [];
    let instrumental = true, style = undefined, duration = undefined;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === '--vocals') instrumental = false;
      else if (args[i] === '--style' && args[i + 1]) style = args[++i];
      else if (args[i] === '--duration' && args[i + 1]) duration = Number(args[++i]);
      else promptParts.push(args[i]);
    }
    const prompt = promptParts.join(' ');
    if (!prompt) { console.error('Usage: makaron music create [--duration 30] [--vocals] [--style "lo-fi"] "gentle piano"'); process.exit(1); }
    if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) { console.error('--duration must be a positive number of seconds'); process.exit(1); }
    process.stderr.write('🎵 Generating music...\n');
    const mArgs = { prompt, instrumental };
    if (style) mArgs.style = style;
    if (duration !== undefined) mArgs.duration_seconds = duration;
    const result = await callMcpTool(baseUrl, headers, 'makaron_create_music', mArgs);
    const text = result?.content?.find(c => c.type === 'text')?.text;
    if (text) console.log(text);

  } else if (sub === 'status') {
    const taskId = args[2];
    if (!taskId) { console.error('Usage: makaron music status <taskId>'); process.exit(1); }
    const result = await callMcpTool(baseUrl, headers, 'makaron_get_music_status', { taskId });
    const text = result?.content?.find(c => c.type === 'text')?.text;
    if (text) console.log(text);

  } else {
    console.log(`Music commands:
  music create [--duration N] [--vocals] [--style "genre"] "description"    Generate music
  music status <taskId>                                      Check music status
`);
  }

} else if (command === 'admin') {
  const { headers, baseUrl } = getAuth();
  const sub = args[1];

  if (sub === 'skills') {
    const action = args[2] === '--json' ? null : args[2]; // add, update, delete, or none (list)
    if (!action) {
      // List all skills
      const res = await fetch(`${baseUrl}/api/admin/home-skills`, { headers });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      const skills = await res.json();
      if (args.includes('--json')) {
        console.log(JSON.stringify(skills, null, 2));
        process.exit(0);
      }
      console.log(`📋 ${skills.length} skills\n`);
      for (const s of skills) {
        const label = s.labels?.en || s.labels?.zh || '(no label)';
        const active = s.is_active ? '✅' : '❌';
        const hasZip = s.skill_path ? '📦' : '  ';
        const categories = Array.isArray(s.categories) && s.categories.length ? s.categories.join(',') : 'uncategorized';
        console.log(`  ${active} ${hasZip} ${String(s.sort_order).padStart(3)}  ${s.id}  ${label}  [${categories}]  title ${localizedCoverage(s.labels)}/4 · prompt ${localizedCoverage(s.prompts)}/4`);
      }
    } else if (action === 'add') {
      const json = args.slice(3).join(' ');
      if (!json) { console.error('Usage: makaron admin skills add \'{"labels":...,"image":"..."}\''); process.exit(1); }
      let body;
      try { body = JSON.parse(json); } catch { console.error('Invalid JSON'); process.exit(1); }
      const res = await fetch(`${baseUrl}/api/admin/home-skills`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      const data = await res.json();
      console.log(`✅ Skill created: ${data.id}`);
    } else if (action === 'update') {
      const id = args[3];
      const json = args.slice(4).join(' ');
      if (!id || !json) { console.error('Usage: makaron admin skills update <id> \'{"field":"value"}\''); process.exit(1); }
      let body;
      try { body = JSON.parse(json); } catch { console.error('Invalid JSON'); process.exit(1); }
      body.id = id;
      const res = await fetch(`${baseUrl}/api/admin/home-skills`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      console.log(`✅ Skill ${id} updated`);
    } else if (action === 'delete') {
      const id = args[3];
      if (!id) { console.error('Usage: makaron admin skills delete <id>'); process.exit(1); }
      const res = await fetch(`${baseUrl}/api/admin/home-skills`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ id }),
      });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      console.log(`✅ Skill ${id} deleted`);
    } else {
      console.error(`Unknown action: ${action}. Use: add, update, delete, or omit to list.`);
      process.exit(1);
    }

  } else if (sub === 'skill-categories') {
    const action = args[2] === '--json' ? null : args[2];
    if (!action) {
      const res = await fetch(`${baseUrl}/api/admin/skill-categories`, { headers });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      const categories = await res.json();
      if (args.includes('--json')) {
        console.log(JSON.stringify(categories, null, 2));
        process.exit(0);
      }
      console.log(`📂 ${categories.length} skill categories\n`);
      for (const category of categories) {
        const label = category.labels?.en || category.labels?.zh || category.id;
        const active = category.is_active ? '✅' : '❌';
        const icon = category.icon || ' ';
        console.log(`  ${active} ${icon} ${String(category.sort_order).padStart(3)}  ${category.id}  ${label}  title ${localizedCoverage(category.labels)}/4`);
      }
    } else if (action === 'add') {
      const json = args.slice(3).join(' ');
      if (!json) { console.error('Usage: makaron admin skill-categories add \'{"id":"...","labels":{...}}\''); process.exit(1); }
      let body;
      try { body = JSON.parse(json); } catch { console.error('Invalid JSON'); process.exit(1); }
      const res = await fetch(`${baseUrl}/api/admin/skill-categories`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      const data = await res.json();
      console.log(`✅ Skill category created: ${data.id}`);
    } else if (action === 'update') {
      const id = args[3];
      const json = args.slice(4).join(' ');
      if (!id || !json) { console.error('Usage: makaron admin skill-categories update <id> \'{"field":"value"}\''); process.exit(1); }
      let body;
      try { body = JSON.parse(json); } catch { console.error('Invalid JSON'); process.exit(1); }
      body.id = id;
      const res = await fetch(`${baseUrl}/api/admin/skill-categories`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      console.log(`✅ Skill category ${id} updated`);
    } else if (action === 'delete') {
      const id = args[3];
      if (!id) { console.error('Usage: makaron admin skill-categories delete <id>'); process.exit(1); }
      const res = await fetch(`${baseUrl}/api/admin/skill-categories`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ id }),
      });
      if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
      console.log(`✅ Skill category ${id} deleted`);
    } else {
      console.error(`Unknown action: ${action}. Use: add, update, delete, or omit to list.`);
      process.exit(1);
    }

  } else if (sub === 'upload') {
    const filePath = args[2];
    const storagePath = args[3];
    if (!filePath || !storagePath) { console.error('Usage: makaron admin upload <local-file> <storage-path>'); process.exit(1); }
    if (!fs.existsSync(filePath)) { console.error(`File not found: ${filePath}`); process.exit(1); }

    const buf = fs.readFileSync(filePath);
    const ext = filePath.split('.').pop()?.toLowerCase();
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', zip: 'application/zip' };
    const mime = mimeMap[ext] || 'application/octet-stream';

    const formData = new FormData();
    formData.append('file', new Blob([buf], { type: mime }), path.basename(filePath));
    formData.append('path', storagePath);

    const res = await fetch(`${baseUrl}/api/admin/upload`, { method: 'POST', headers, body: formData });
    if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
    const { url } = await res.json();
    console.log(`✅ Uploaded: ${url}`);

  } else if (sub === 'fetch-skill') {
    const code = args[2];
    if (!code) { console.error('Usage: makaron admin fetch-skill <share-code>'); process.exit(1); }
    // Extract code from full URL if given (e.g., https://www.makaron.app/s/4c4cbd57)
    const shareCode = code.includes('/s/') ? code.split('/s/').pop() : code;

    const res = await fetch(`${baseUrl}/api/skills/share/${shareCode}/download?format=json`, { headers });
    if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
    const { skillName, files } = await res.json();

    // Create output directory
    const outDir = path.resolve(skillName);
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

    for (const f of files) {
      const filePath = path.join(outDir, f.path);
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, Buffer.from(f.data, 'base64'));
    }

    console.log(`✅ Skill "${skillName}" downloaded to ./${skillName}/`);
    console.log(`   Files: ${files.map(f => f.path).join(', ')}`);

  } else if (sub === 'set-admin') {
    const email = args[2];
    if (!email) { console.error('Usage: makaron admin set-admin <email>'); process.exit(1); }
    const res = await fetch(`${baseUrl}/api/admin/set-admin`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ email }),
    });
    if (!res.ok) { console.error(`Error ${res.status}:`, await res.text()); process.exit(1); }
    console.log(`✅ ${email} is now admin`);

  } else if (sub === 'add-credits') {
    const user = args[2]?.trim();
    const credits = Number(args[3]);
    if (!user || !Number.isSafeInteger(credits) || credits <= 0) {
      console.error('Usage: makaron admin add-credits <email-or-user-id-or-api-key> <credits> [--json]');
      console.error('Credits must be a positive integer.');
      process.exit(1);
    }

    const isApiKey = user.startsWith('mk_live_');
    const res = await fetch(`${baseUrl}/api/admin/add-credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ ...(isApiKey ? { apiKey: user } : { email: user }), credits }),
    });
    const responseText = await res.text();
    // Never echo the target credential, even if an older server includes it in an error.
    let data;
    try {
      data = JSON.parse(responseText, (_key, value) =>
        isApiKey && typeof value === 'string' ? value.replaceAll(user, '[redacted API key]') : value);
    }
    catch { data = null; }
    if (!res.ok) {
      console.error(`Error ${res.status}:`, data?.error || 'Failed to add credits');
      process.exit(1);
    }
    if (args.includes('--json')) {
      console.log(JSON.stringify(data));
    } else {
      console.log(`✅ Added ${credits} credits to ${isApiKey ? data.userId : user}. New balance: ${data.newBalance}`);
    }

  } else {
    console.log(`Admin commands:
  admin skills                         List all marketplace skills
  admin skills add '<json>'            Add a new skill
  admin skills update <id> '<json>'    Update a skill
  admin skills delete <id>             Delete a skill
  admin skill-categories               List marketplace categories
  admin skill-categories add '<json>'  Add a category
  admin skill-categories update <id> '<json>'
  admin skill-categories delete <id>   Delete a category
  admin upload <file> <storage-path>   Upload file to Storage
  admin fetch-skill <code|url>         Download skill from share link
  admin add-credits <user> <credits>   Add credits by email, user ID or API key
  admin set-admin <email>              Grant admin access to a user
`);
  }
} else if (command === 'register') {
  const baseUrl = process.env.MAKARON_URL || DEFAULT_URL;
  const isVerify = args.includes('--verify');

  if (isVerify) {
    let challengeId = null, answer = null;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--challenge-id' && args[i + 1]) challengeId = args[++i];
      else if (args[i] === '--answer' && args[i + 1]) answer = args[++i];
    }
    if (!challengeId || !answer) {
      console.error('Usage: makaron register --verify --challenge-id <id> --answer <number>');
      process.exit(1);
    }
    const res = await fetch(`${baseUrl}/api/agent/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id: challengeId, answer }),
    });
    const data = await res.json();
    if (!res.ok) {
      console.error(`Registration failed: ${data.error || data.message || res.status}`);
      process.exit(1);
    }
    // Save key to auth file
    saveAuth({ _apiKey: data.api_key, _baseUrl: baseUrl });
    // Request claim URL
    let claimUrl = null;
    try {
      const claimRes = await fetch(`${baseUrl}/api/agent/claim`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${data.api_key}`, 'Content-Type': 'application/json' },
      });
      const claimData = await claimRes.json();
      if (claimRes.ok) claimUrl = claimData.claim_url;
    } catch { /* non-fatal */ }
    const result = { api_key: data.api_key, credits: data.credits, claim_url: claimUrl };
    console.log(JSON.stringify(result));
    console.error(`✅ Registered! Key saved to ${AUTH_FILE}`);
    if (claimUrl) console.error(`🔗 Claim URL (share with human): ${claimUrl}`);
  } else {
    // Check if already has a key
    const existingKey = process.env.MAKARON_API_KEY;
    const existingAuth = loadAuth();
    if (existingKey) {
      console.error(`Already have API key: ${existingKey.slice(0, 16)}...`);
      process.exit(0);
    }
    if (existingAuth?._apiKey) {
      console.error(`Already registered: ${existingAuth._apiKey.slice(0, 16)}...`);
      process.exit(0);
    }
    // Request challenge
    const res = await fetch(`${baseUrl}/api/agent/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await res.json();
    if (!res.ok) {
      console.error(`Registration failed: ${data.error || data.message || res.status}`);
      process.exit(1);
    }
    if (args.includes('--json')) {
      console.log(JSON.stringify(data));
    } else {
      console.log(JSON.stringify(data));
      console.error(`\nChallenge received. Solve and run:`);
      console.error(`  npx makaron-cli register --verify --challenge-id ${data.challenge_id} --answer <your_answer>`);
    }
  }
} else if (command === 'claim') {
  const auth = getAuth();
  const res = await fetch(`${auth.baseUrl}/api/agent/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth.headers },
  });
  const data = await res.json();
  if (!res.ok) {
    console.error(`Claim failed: ${data.error || data.message || res.status}`);
    process.exit(1);
  }
  console.log(JSON.stringify(data));
  console.error(`🔗 Share this link with a human: ${data.claim_url}`);
} else {
  printRootHelp();
}
