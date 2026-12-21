import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getValidXaiOAuthCredential } from './xai-oauth.mjs';

const XAI_BASE_URL = process.env.XAI_API_BASE?.trim() || 'https://api.x.ai';
const GROK_CLI_PROXY_BASE_URL = process.env.GROK_CLI_PROXY_BASE_URL?.trim()
  || 'https://cli-chat-proxy.grok.com';
const GROK_BUILD_CLIENT_VERSION = process.env.GROK_BUILD_CLIENT_VERSION?.trim() || '1.0.40';
const GROK_AGENT_MODELS = new Set(['grok-4.6', 'grok-4.7']);
const PORT = Number.parseInt(process.env.PORT || '25985', 10);
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const RELAY_SECRET = process.env.GROK_SUBSCRIPTION_RELAY_SECRET?.trim();
const OWNER_USER_ID = process.env.GROK_SUBSCRIPTION_OWNER_USER_ID?.trim();
const SIGNATURE_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const legacyAllowedUserIds = new Set(
  (process.env.GROK_SUBSCRIPTION_ALLOWED_USER_IDS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean),
);
const ALLOWLIST_PATH = process.env.GROK_SUBSCRIPTION_ALLOWLIST_PATH?.trim()
  || (process.env.GROK_SUBSCRIPTION_OAUTH_PATH?.trim()
    ? resolve(dirname(process.env.GROK_SUBSCRIPTION_OAUTH_PATH), 'allowed-users.json')
    : undefined);

function normalizeAllowedUserIds(value) {
  const ids = new Set(Array.isArray(value)
    ? value.filter(id => typeof id === 'string').map(id => id.trim()).filter(Boolean)
    : []);
  if (OWNER_USER_ID) ids.add(OWNER_USER_ID);
  return ids;
}

function loadAllowedUserIds() {
  if (ALLOWLIST_PATH) {
    try {
      const stored = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
      if (!Array.isArray(stored?.userIds)) throw new Error('invalid persisted allowlist');
      return normalizeAllowedUserIds(stored.userIds);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.error('[makaron-grok-relay] persisted allowlist unreadable; allowing owner only');
        return normalizeAllowedUserIds([]);
      }
    }
  }
  return normalizeAllowedUserIds([...legacyAllowedUserIds]);
}

let allowedUserIds = loadAllowedUserIds();

export function replaceRelayAllowedUserIds(userIds, options = {}) {
  const next = normalizeAllowedUserIds(userIds);
  if (next.size > 100) throw Object.assign(new Error('allowlist too large'), { statusCode: 400 });
  if (options.persist !== false) {
    if (!ALLOWLIST_PATH) throw Object.assign(new Error('allowlist persistence is not configured'), { statusCode: 503 });
    const temporaryPath = resolve(dirname(ALLOWLIST_PATH), `.allowed-users-${randomUUID()}.tmp`);
    writeFileSync(temporaryPath, `${JSON.stringify({ userIds: [...next] })}\n`, { mode: 0o600 });
    renameSync(temporaryPath, ALLOWLIST_PATH);
  }
  allowedUserIds = next;
  return [...next];
}

const HEADER = {
  timestamp: 'x-makaron-relay-timestamp',
  requestId: 'x-makaron-relay-request-id',
  userId: 'x-makaron-relay-user-id',
  signature: 'x-makaron-relay-signature',
};

const replayCache = new Map();

function safeError(error) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/(?:xai-|Bearer\s+)[A-Za-z0-9._-]{20,}/gi, '[redacted]')
    .slice(0, 500);
}

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createRelaySignature(input) {
  const bodyHash = createHash('sha256').update(input.body).digest('hex');
  const canonical = [
    input.method.toUpperCase(),
    input.pathname,
    input.timestamp,
    input.requestId,
    input.userId,
    bodyHash,
  ].join('\n');
  return createHmac('sha256', input.secret).update(canonical).digest('hex');
}

function secureEqual(left, right) {
  const leftBuffer = Buffer.from(left || '', 'utf8');
  const rightBuffer = Buffer.from(right || '', 'utf8');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export function verifyRelayRequest({ method, pathname, headers, body, now = Date.now() }) {
  if (!RELAY_SECRET || !OWNER_USER_ID) return { ok: false, status: 503, error: 'relay_not_configured' };
  const timestamp = headers[HEADER.timestamp];
  const requestId = headers[HEADER.requestId];
  const userId = headers[HEADER.userId];
  const signature = headers[HEADER.signature];
  if (![timestamp, requestId, userId, signature].every(value => typeof value === 'string' && value)) {
    return { ok: false, status: 401, error: 'missing_signature' };
  }
  if (!allowedUserIds.has(userId)) return { ok: false, status: 403, error: 'not_allowlisted' };
  if (pathname === '/v1/allowlist' && userId !== OWNER_USER_ID) {
    return { ok: false, status: 403, error: 'owner_required' };
  }
  const numericTimestamp = Number(timestamp);
  if (!Number.isFinite(numericTimestamp) || Math.abs(now - numericTimestamp) > SIGNATURE_WINDOW_MS) {
    return { ok: false, status: 401, error: 'stale_signature' };
  }
  for (const [seenId, expiresAt] of replayCache) {
    if (expiresAt <= now) replayCache.delete(seenId);
  }
  if (replayCache.has(requestId)) return { ok: false, status: 409, error: 'replayed_request' };
  const expected = createRelaySignature({ method, pathname, timestamp, requestId, userId, body, secret: RELAY_SECRET });
  if (!secureEqual(signature, expected)) return { ok: false, status: 401, error: 'invalid_signature' };
  replayCache.set(requestId, now + SIGNATURE_WINDOW_MS);
  return { ok: true, userId };
}

function isAllowedPath(method, pathname) {
  if (pathname === '/v1/allowlist') return method === 'GET' || method === 'POST';
  if (method === 'POST') {
    return [
      '/v1/chat/completions',
      '/v1/videos/generations',
      '/v1/videos/edits',
      '/v1/videos/extensions',
    ].includes(pathname);
  }
  return method === 'GET' && (
    pathname === '/v1/usage'
    || /^\/v1\/videos\/[A-Za-z0-9-]+$/.test(pathname)
  );
}

export function buildGrokAgentHeaders(accessToken, model) {
  return {
    authorization: `Bearer ${accessToken}`,
    accept: 'text/event-stream',
    'content-type': 'application/json',
    'user-agent': `grok-shell/${GROK_BUILD_CLIENT_VERSION}`,
    'x-grok-client-version': GROK_BUILD_CLIENT_VERSION,
    'x-grok-client-identifier': 'grok-shell',
    'x-grok-client-mode': 'headless',
    'x-authenticateresponse': 'authenticate-response',
    'x-xai-token-auth': 'xai-grok-cli',
    'x-grok-model-override': model,
  };
}

function toUnixSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 10_000_000_000 ? Math.round(value / 1_000) : Math.round(value);
  }
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    return numeric > 10_000_000_000 ? Math.round(numeric / 1_000) : Math.round(numeric);
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.round(parsed / 1_000) : undefined;
}

// Grok omits zero usage in a fresh unified week. Only recognize the complete
// weekly response verified against Settings > Usage, never a partial/error payload.
function isUnusedUnifiedWeek(config, period) {
  if (config.isUnifiedBillingUser !== true || period?.type !== 'USAGE_PERIOD_TYPE_WEEKLY'
      || typeof period.start !== 'string' || typeof period.end !== 'string'
      || period.start !== config.billingPeriodStart || period.end !== config.billingPeriodEnd
      || ['onDemandCap', 'onDemandUsed', 'prepaidBalance'].some(key => config[key]?.val !== 0)
      || ['creditUsagePercent', 'credit_usage_percent', 'used', 'monthlyLimit', 'monthly_limit',
          'productUsage', 'product_usage', 'includedUsed', 'totalUsed'].some(key => Object.hasOwn(config, key))) {
    return false;
  }
  const start = Date.parse(period.start);
  const end = Date.parse(period.end);
  const now = Date.now();
  return end - start === 7 * 86_400_000 && start <= now && now < end;
}

function clampPercent(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return undefined;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.min(100, numeric) : undefined;
}

export function normalizeGrokUsage(value) {
  const config = value?.config && typeof value.config === 'object' ? value.config : {};
  let usedPercent = clampPercent(config.creditUsagePercent);
  if (usedPercent === undefined) {
    const used = Number(config.used);
    const monthlyLimit = Number(config.monthlyLimit);
    if (Number.isFinite(used) && Number.isFinite(monthlyLimit) && monthlyLimit > 0) {
      usedPercent = clampPercent((used / monthlyLimit) * 100);
    }
  }
  const period = config.currentPeriod && typeof config.currentPeriod === 'object'
    ? config.currentPeriod
    : {};
  if (usedPercent === undefined && isUnusedUnifiedWeek(config, period)) usedPercent = 0;
  const startsAt = toUnixSeconds(period.start ?? config.billingPeriodStart);
  const resetsAt = toUnixSeconds(period.end ?? config.billingPeriodEnd);
  const windowDurationMins = startsAt && resetsAt && resetsAt > startsAt
    ? Math.round((resetsAt - startsAt) / 60)
    : undefined;
  const usage = usedPercent === undefined
    ? null
    : {
        usedPercent,
        remainingPercent: 100 - usedPercent,
        ...(windowDurationMins ? { windowDurationMins } : {}),
        ...(resetsAt ? { resetsAt } : {}),
        ...(typeof period.type === 'string' && period.type ? { periodType: period.type } : {}),
      };
  return {
    available: true,
    planType: typeof value?.subscriptionTier === 'string' && value.subscriptionTier
      ? value.subscriptionTier
      : null,
    usage,
  };
}

function validateGrokAgentBody(body) {
  let payload;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'invalid_payload' };
  }
  if (!GROK_AGENT_MODELS.has(payload.model)) return { ok: false, error: 'unsupported_model' };
  if (payload.stream !== true) return { ok: false, error: 'stream_required' };
  return { ok: true, model: payload.model };
}

async function forwardGrokAgent(res, body, model) {
  const send = async credential => fetch(`${GROK_CLI_PROXY_BASE_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: buildGrokAgentHeaders(credential.access, model),
    body,
  });
  let upstream = await send(await getValidXaiOAuthCredential());
  if (upstream.status === 401) {
    await upstream.body?.cancel().catch(() => undefined);
    upstream = await send(await getValidXaiOAuthCredential({ forceRefresh: true }));
  }
  const headers = {
    'content-type': upstream.headers.get('content-type') || 'text/event-stream',
    'cache-control': 'no-store',
  };
  if ([401, 403, 429].includes(upstream.status)) {
    headers['x-makaron-relay-outcome'] = 'upstream-rejected-before-task';
  }
  res.writeHead(upstream.status, headers);
  if (!upstream.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
}

async function forwardGrokUsage(res) {
  const send = async credential => fetch(`${GROK_CLI_PROXY_BASE_URL}/v1/billing?format=credits`, {
    headers: {
      authorization: `Bearer ${credential.access}`,
      accept: 'application/json',
      'user-agent': `grok-shell/${GROK_BUILD_CLIENT_VERSION}`,
      'x-grok-client-version': GROK_BUILD_CLIENT_VERSION,
      'x-grok-client-mode': 'headless',
      'x-xai-token-auth': 'xai-grok-cli',
      ...(credential.accountId ? { 'x-userid': credential.accountId } : {}),
    },
  });
  let upstream = await send(await getValidXaiOAuthCredential());
  if (upstream.status === 401) {
    await upstream.body?.cancel().catch(() => undefined);
    upstream = await send(await getValidXaiOAuthCredential({ forceRefresh: true }));
  }
  if (!upstream.ok) {
    sendJson(
      res,
      upstream.status,
      { error: 'grok_usage_unavailable' },
      { 'x-makaron-relay-outcome': 'upstream-rejected-before-task' },
    );
    await upstream.body?.cancel().catch(() => undefined);
    return;
  }
  const payload = await upstream.json();
  sendJson(res, 200, normalizeGrokUsage(payload));
}

async function forwardXai(req, res, url, body) {
  const send = async credential => fetch(`${XAI_BASE_URL}${url.pathname}`, {
    method: req.method,
    headers: {
      authorization: `Bearer ${credential.access}`,
      'user-agent': 'makaron-grok-relay/0.1',
      ...(req.method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(req.method === 'POST' ? { body } : {}),
  });
  let upstream = await send(await getValidXaiOAuthCredential());
  if (upstream.status === 401) {
    await upstream.body?.cancel().catch(() => undefined);
    upstream = await send(await getValidXaiOAuthCredential({ forceRefresh: true }));
  }
  const headers = {
    'content-type': upstream.headers.get('content-type') || 'application/json',
    'cache-control': 'no-store',
  };
  // xAI documents synchronous auth/rate-limit rejection before a video job is
  // created. Only those responses may safely trigger Makaron's API fallback.
  if ([401, 403, 429].includes(upstream.status)) {
    headers['x-makaron-relay-outcome'] = 'upstream-rejected-before-task';
  }
  res.writeHead(upstream.status, headers);
  if (!upstream.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
}

export function createRelayServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/healthz') {
      try {
        await getValidXaiOAuthCredential();
        sendJson(res, 200, { ok: true, auth: 'xai-oauth' });
      } catch {
        sendJson(res, 503, { ok: false, auth: 'missing' });
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/preflight') {
      try {
        const body = await readBody(req);
        const verified = verifyRelayRequest({ method: req.method, pathname: url.pathname, headers: req.headers, body });
        if (!verified.ok) {
          sendJson(res, verified.status, { error: verified.error }, { 'x-makaron-relay-outcome': 'rejected-before-upstream' });
          return;
        }
        await getValidXaiOAuthCredential();
        sendJson(res, 200, { ok: true });
      } catch (error) {
        if (error?.code === 'ENOENT' || /OAuth credential/i.test(safeError(error))) {
          sendJson(res, 503, { error: 'xai_oauth_missing' }, { 'x-makaron-relay-outcome': 'rejected-before-upstream' });
          return;
        }
        sendJson(res, Number.isInteger(error?.statusCode) ? error.statusCode : 400, { error: 'invalid_request' }, { 'x-makaron-relay-outcome': 'rejected-before-upstream' });
      }
      return;
    }
    if (!isAllowedPath(req.method, url.pathname)) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    try {
      const body = req.method === 'POST' ? await readBody(req) : Buffer.alloc(0);
      const verified = verifyRelayRequest({ method: req.method, pathname: url.pathname, headers: req.headers, body });
      if (!verified.ok) {
        sendJson(res, verified.status, { error: verified.error }, { 'x-makaron-relay-outcome': 'rejected-before-upstream' });
        return;
      }
      if (url.pathname === '/v1/allowlist') {
        if (req.method === 'POST') {
          let payload;
          try { payload = JSON.parse(body.toString('utf8')); } catch {}
          if (!Array.isArray(payload?.userIds) || !payload.userIds.every(id => typeof id === 'string')) {
            sendJson(res, 400, { error: 'invalid_allowlist' });
            return;
          }
          replaceRelayAllowedUserIds(payload.userIds);
        }
        sendJson(res, 200, { userIds: [...allowedUserIds] });
      } else if (url.pathname === '/v1/usage') {
        await forwardGrokUsage(res);
      } else if (url.pathname === '/v1/chat/completions') {
        const validation = validateGrokAgentBody(body);
        if (!validation.ok) {
          sendJson(res, 400, { error: validation.error }, { 'x-makaron-relay-outcome': 'rejected-before-upstream' });
          return;
        }
        await forwardGrokAgent(res, body, validation.model);
      } else {
        await forwardXai(req, res, url, body);
      }
    } catch (error) {
      console.error(`[makaron-grok-relay] request failed: ${safeError(error)}`);
      if (url.pathname === '/v1/allowlist' && !res.headersSent) {
        sendJson(res, Number.isInteger(error?.statusCode) ? error.statusCode : 503, { error: 'allowlist_update_failed' });
        return;
      }
      if (!res.headersSent) sendJson(res, 502, { error: 'unknown_upstream_outcome' });
      else res.destroy();
    }
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (!RELAY_SECRET || !OWNER_USER_ID) {
    console.error('[makaron-grok-relay] GROK_SUBSCRIPTION_RELAY_SECRET and GROK_SUBSCRIPTION_OWNER_USER_ID are required');
    process.exit(1);
  }
  const server = createRelayServer();
  server.listen(PORT, HOST, () => console.log(`[makaron-grok-relay] listening on ${HOST}:${PORT}`));
}
