import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const cliPath = new URL('../bin/makaron.mjs', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));

function extractQuotedValues(source, pattern, label) {
  const match = source.match(pattern);
  assert.ok(match, `Could not find ${label}`);
  return [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
}

const requests = [];

const marketplaceSkills = [
  {
    id: 'skill_market_1',
    labels: { en: 'Diamond Bling', zh: '夜店钻石风', 'zh-Hant': '夜店鑽石風', ja: 'ダイヤモンドの輝き' },
    prompts: { en: 'Nightclub diamond bling portrait', zh: '夜店钻石肖像', 'zh-Hant': '夜店鑽石肖像', ja: '夜景のきらめくポートレート' },
    categories: ['portrait-effects'],
    image: 'https://cdn.example/diamond.jpg',
    prompt: 'Nightclub diamond bling portrait',
    skill_path: 'https://cdn.example/diamond.zip',
    image_count: 1,
    sort_order: 1,
    is_active: true,
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'prompt_market_1',
    labels: { en: 'Prompt Only' },
    image: 'https://cdn.example/prompt.jpg',
    prompt: 'A prompt-only marketplace item',
    skill_path: null,
    image_count: 1,
    sort_order: 2,
    is_active: true,
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

const marketplaceCategories = [{
  id: 'portrait-effects',
  labels: { en: 'Portrait Effects', zh: '人像特效', 'zh-Hant': '人像特效', ja: 'ポートレート効果' },
  icon: '✨',
  sort_order: 1,
  is_active: true,
}];

const runUsageFixture = {
  credits_charged: 43,
  credits_refunded: 0,
  credits_net: 43,
  input_tokens: 20500,
  output_tokens: 1800,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  entries: [
    { tool_name: 'agent', model: 'gpt-5.6-terra', calls: 2, credits: 24, input_tokens: 20000, output_tokens: 500 },
    { tool_name: 'generate_image', model: 'gemini-3.1-flash-image-preview', calls: 1, credits: 19, input_tokens: 500, output_tokens: 1300 },
  ],
  sources: ['cli'],
  balance: 1157,
};

const usageRowsFixture = [
  { tool_name: 'generate_image', model_used: 'gemini-3.1-flash-image-preview', credits_charged: 19, input_tokens: 500, output_tokens: 1300, source: 'cli', run_id: '11111111-2222-4333-8444-555555555555', project_id: 'project-auto-1', created_at: '2026-09-19T01:00:00.000Z' },
  { tool_name: 'agent', model_used: 'gpt-5.6-terra', credits_charged: 24, input_tokens: 20000, output_tokens: 500, source: 'cli', run_id: '11111111-2222-4333-8444-555555555555', project_id: 'project-auto-1', created_at: '2026-09-19T00:59:00.000Z' },
];

const server = http.createServer(async (req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  await new Promise(resolve => req.on('end', resolve));
  const rawBody = Buffer.concat(chunks).toString('utf-8');
  const contentType = req.headers['content-type'] || '';
  const body = rawBody && String(contentType).includes('application/json') ? JSON.parse(rawBody) : null;
  const url = new URL(req.url, 'http://127.0.0.1');
  requests.push({ method: req.method, pathname: url.pathname, search: url.search, body, client: req.headers['x-makaron-client'] });

  const sendJson = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };

  if (req.method === 'GET' && url.pathname === '/api/mcp/nano-png') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    sendJson(200, { status: 'completed', requestId: url.searchParams.get('requestId'), url: 'https://example.com/map.png' });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/billing/model-prices') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    const observedAt = '2026-11-18T00:00:00.000Z';
    if (!body.requests.length) {
      sendJson(200, { currency: 'credits', observedAt, catalog: { video: [{ model: 'kling-4-flash', resolutions: ['720p'] }] } });
      return;
    }
    const estimates = body.requests.map(request => request.model === 'not-available'
      ? { request, status: 'unknown', reason: 'A configured Makaron price is unavailable.' }
      : { request, status: request.model === 'gpt-image-2.6-flare' ? 'preflight_only' : 'estimated',
        credits: { 'kling-4-flash': 94, 'seedance-2.5-native': 325, 'gpt-image-2.6-flare': 12 }[request.model] });
    sendJson(200, { currency: 'credits', observedAt, estimates });
    return;
  }

  if (url.pathname === '/api/layerize') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    const jobId = body?.requestId || url.searchParams.get('jobId');
    const projectId = body?.projectId || url.searchParams.get('projectId');
    sendJson(200, { jobId, projectId, status: 'completed', credits: 18, projectUrl: `https://candidate.example/projects/${projectId}`, snapshotId: jobId });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/home-skills') {
    sendJson(200, marketplaceSkills);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/billing/credits') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    sendJson(200, {
      balance: 321,
      lifetimePurchased: 500,
      lifetimeUsed: 179,
      subscription: {
        provider: 'stripe',
        planId: 'pro',
        status: 'active',
        billingInterval: 'month',
        currentPeriodEnd: '2026-08-19T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
    return;
  }

  if (url.pathname === '/api/admin/home-skills') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    if (req.method === 'GET') sendJson(200, marketplaceSkills);
    else if (req.method === 'POST') sendJson(200, { success: true, id: 'skill_created' });
    else if (req.method === 'PUT' || req.method === 'DELETE') sendJson(200, { success: true });
    else sendJson(405, { error: 'Method not allowed' });
    return;
  }

  if (url.pathname === '/api/admin/skill-categories') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    if (req.method === 'GET') sendJson(200, marketplaceCategories);
    else if (req.method === 'POST') sendJson(201, body);
    else if (req.method === 'PUT') sendJson(200, body);
    else if (req.method === 'DELETE') sendJson(200, { success: true });
    else sendJson(405, { error: 'Method not allowed' });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/add-credits') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    if (body.apiKey === 'mk_live_missing_fixture') {
      sendJson(404, { error: `Active API key not found: ${body.apiKey}` });
      return;
    }
    sendJson(200, {
      success: true,
      userId: 'user_credit_test',
      // Deliberately echo the synthetic key to verify client-side output redaction.
      email: body.email || body.apiKey,
      credits: body.credits,
      newBalance: 1321,
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/skills') {
    sendJson(200, {
      skills: [
        {
          name: 'cinematic-video',
          label: 'Cinematic Video',
          builtIn: true,
          description: 'Produce an authored cinematic short.',
          studioRunRecipe: 'cinematic-video',
          studioRunProfile: 'generated-or-hybrid',
          sourceMediaRequired: false,
          userSelectable: true,
          manifestVisible: true,
        },
        {
          name: 'source-video-studio',
          label: 'Source Video Studio',
          builtIn: true,
          description: 'Edit real uploaded footage.',
          studioRunRecipe: 'source-video-studio',
          studioRunProfile: 'source-led',
          sourceMediaRequired: true,
          userSelectable: true,
          manifestVisible: true,
        },
        {
          name: 'talking-head',
          label: 'Talking Head',
          builtIn: true,
          description: 'Edit talking-head footage with transcript-led cuts, synced captions, B-roll, and highlights.',
          studioRunRecipe: 'talking-head',
          studioRunProfile: 'source-led',
          sourceMediaRequired: true,
          inputHint: 'A talking-head video with clear, audible speech',
          tags: ['video', 'talking-head', 'captions', 'b-roll'],
          userSelectable: false,
          manifestVisible: true,
        },
        {
          name: 'speech-clock-internal',
          label: 'Speech Clock Internal',
          builtIn: true,
          description: 'Internal timing helper.',
          sourceMediaRequired: true,
          userSelectable: false,
          manifestVisible: false,
        },
      ],
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/skills') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    assert.equal(body.skillPath, 'https://cdn.example/diamond.zip');
    assert.equal(body.homeSkillId, 'skill_market_1');
    sendJson(200, { success: true, skillName: 'diamond-bling', assetsUploaded: 1 });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/storage/upload-url') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    sendJson(200, {
      uploadUrl: `${baseUrl}/upload/mock-image`,
      token: 'signed_upload_token',
      path: 'mock/upload.jpg',
      publicUrl: 'https://cdn.example/uploaded-image.jpg',
      contentType: body.contentType,
    });
    return;
  }

  if (req.method === 'PUT' && url.pathname === '/upload/mock-image') {
    assert.equal(req.headers.authorization, 'Bearer signed_upload_token');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/projects/create') {
    if (body?.videoUrls?.includes('https://cdn.example/fail.mp4')) {
      sendJson(413, { error: 'Payload Too Large' });
      return;
    }
    const snapshots = (body?.imageUrls || []).map((imageUrl, index) => ({
      snapshotId: `snap_uploaded_${index + 1}`,
      imageUrl,
    }));
    sendJson(200, { projectId: body?._addToProject || 'project-auto-1', snapshots });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/run') {
    sendJson(200, { runId: 'run_mock_1' });
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/agent/run/run_stream_handoff')) {
    const partial = url.pathname.endsWith('_partial');
    sendJson(200, { status: 'completed', projectId: 'project-models-1',
      events: (partial ? ['Al', 'ready ', 'continued reply'] : ['Recovered reply'])
        .map((text, seq) => ({ seq, type: 'content', data: { text } })), result: {} });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent' && body.prompt.startsWith('stream handoff')) {
    const partial = body.prompt.endsWith('partial');
    res.writeHead(200, { 'Content-Type': 'text/event-stream',
      'X-Agent-Run-Id': `run_stream_handoff${partial ? '_partial' : ''}` });
    res.end(partial ? 'data: {"type":"content","text":"Already "}\n\n' : '');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'X-Agent-Run-Id': 'run_stream_mock_1',
    });
    res.end('data: {"type":"done"}\n\n');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/mcp') {
    if (body.params?.name === 'makaron_retake_video') {
      sendJson(200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({
        success: true, taskId: 'video-retake-00000000-0000-4000-8000-000000000001', status: 'processing', message: 'Retake submitted.',
      }) }] } });
      return;
    }
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    if (body?.params?.name === 'makaron_edit_image' && body.params.arguments.model === 'gemini-3') {
      const { outputFormat, imageRequestId, projectId } = body.params.arguments;
      if (!body.params.arguments.nanoBananaTask && outputFormat === 'png') {
        sendJson(200, { jsonrpc: '2.0', id: body.id, result: { content: [
          { type: 'resource_link', uri: 'https://example.com/map.png', mimeType: 'image/png' },
        ] } });
        return;
      }
      const format = outputFormat === 'svg' ? 'svg' : 'png';
      const assets = (format === 'png' ? ['layer_0', 'layer_1'] : ['svg']).map(id => ({
        id, name: `${id}.${format}`, url: `https://example.com/${id}.${format}`, mimeType: format === 'svg' ? 'image/svg+xml' : 'image/png',
      }));
      sendJson(200, { jsonrpc: '2.0', id: body.id, result: {
        structuredContent: {
          kind: 'image_layers', format, requestId: imageRequestId, assets, canvas: { width: 80, height: 80 },
          ...(format === 'png' ? { layers: [{ id: 'layer_0', z: 0 }, { id: 'layer_1', z: 1 }] } :
            { svg: { groups: [{ id: 'layer-logo', parentId: 'layer-card' }] } }),
          ...(projectId ? { project: { id: projectId, status: 'published', url: `https://candidate.example/projects/${projectId}?snapshot=one` } } : {}),
        },
        content: assets.map(asset => ({ type: 'resource_link', name: asset.name, uri: asset.url, mimeType: asset.mimeType })),
      } });
      return;
    }
    if (body?.params?.name === 'makaron_edit_image' && ['gif','svg'].includes(body.params.arguments.outputFormat)) {
      const format = body.params.arguments.outputFormat;
      const mimeType = format === 'svg' ? 'image/svg+xml' : 'image/gif';
      sendJson(200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'image', mimeType, data: Buffer.from(format === 'svg' ? '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>' : 'GIF89a-format-transport-fixture').toString('base64') }] } });
      return;
    }
    if (body?.params?.name === 'makaron_edit_image' && body.params.arguments.model === 'mj-v8.2') {
      const prompt = body.params.arguments.editPrompt;
      const count = prompt === 'partial-mj' ? 3 : 4;
      sendJson(200, { jsonrpc: '2.0', id: body.id, result: prompt === 'reject-mj'
        ? { isError: true, content: [{ type: 'text', text: 'Provider failed (content_policy_violation). Task: mj-accepted. No automatic retry.' }] }
        : { content: [{ type: 'text', text: 'Midjourney batch complete.' }, ...Array.from({ length: count }, (_, index) => ({ type: 'image', mimeType: 'image/png', data: Buffer.from(`mj-candidate-${index + 1}`).toString('base64') }))] } });
      return;
    }
    if (body?.params?.name === 'makaron_edit_image' && body.params.arguments.model === 'wan2.7-image') {
      const rejected = body.params.arguments.editPrompt === 'reject-wan-test';
      sendJson(200, {
        jsonrpc: '2.0', id: body.id,
        result: rejected
          ? { isError: true, content: [{ type: 'text', text: 'Wan 2.7 request failed. No automatic retry.' }] }
          : { content: [{ type: 'text', text: 'Image generated successfully. (model: wan2.7-image)' }, { type: 'image', mimeType: 'image/jpeg', data: Buffer.from('image-transport-fixture').toString('base64') }] },
      });
      return;
    }
    if (body?.params?.name === 'makaron_create_video' && body.params.arguments.videoModel === 'seedance-2.5-native' && body.params.arguments.videoResolution === '4k' && body.params.arguments.maxCredits == null) {
      sendJson(200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ success: false, errorCode: 'NATIVE_4K_COST_DISCLOSURE_REQUIRED', costQuote: { credits: 946, durationSec: 4, referenceVideoDurationSec: 0 } }) }] } });
      return;
    }
    // Direct MCP tool calls report what they charged through response headers.
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Credits-Charged': '4', 'X-Credits-Remaining': '300' });
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: body?.id ?? 1,
      result: {
        content: [{ type: 'text', text: 'Video rendering task created.\n\nTask ID: task-unified-text-smoke' }],
      },
    }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent/run/run_mock_1') {
    sendJson(200, {
      id: 'run_mock_1',
      project_id: 'project-auto-1',
      status: 'completed',
      incomplete: false,
      output: [{ id: 'out_1', type: 'image', url: 'https://cdn.example/image.png' }],
      result: { images: [{ imageUrl: 'https://cdn.example/image.png' }] },
      usage: runUsageFixture,
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/billing/usage') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    const filtered = url.searchParams.get('run_id');
    sendJson(200, {
      usage: usageRowsFixture,
      offset: 0,
      limit: 50,
      attribution_available: true,
      ...(filtered ? { summary: runUsageFixture, filter: { run_id: filtered, project_id: null } } : {}),
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent/run/run_studio_1') {
    sendJson(200, {
      id: 'run_studio_1',
      project_id: 'project-auto-1',
      status: 'completed',
      incomplete: false,
      output: [{
        id: 'out_studio_1',
        type: 'studio_run',
        status: 'awaiting_approval',
        run_id: 'studio_1',
        recipe: 'cinematic-video',
        current_stage: 'proposal',
      }],
      result: {},
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent/run/run_legacy_video') {
    sendJson(200, {
      id: 'run_legacy_video',
      project_id: 'project-auto-1',
      status: 'completed',
      incomplete: false,
      output: [],
      result: {
        videos: [{
          taskId: 'studio-delivery-run_legacy_video',
          status: 'completed',
          videoUrl: 'https://cdn.example/legacy-delivery.mp4',
        }],
      },
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent/run/run_project_media_reconcile') {
    sendJson(200, {
      id: 'run_project_media_reconcile',
      project_id: 'project-reconcile-1',
      status: 'in_progress',
      agent_status: 'completed',
      incomplete: true,
      next_poll_after_ms: 10_000,
      output: [{
        id: 'out_video_reconcile',
        type: 'video',
        status: 'rendering',
        task_id: 'task-unified-reconcile',
      }],
      result: {
        videos: [{
          taskId: 'task-unified-reconcile',
          status: 'rendering',
        }],
      },
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent/run/run_failed_video') {
    sendJson(200, {
      id: 'run_failed_video',
      project_id: 'project-auto-1',
      status: 'failed',
      incomplete: false,
      ...(url.searchParams.get('events') === 'true' ? {
        events: [{ type: 'status', seq: 1, data: { detail: 'x'.repeat(256000) } }],
      } : {}),
      output: [{
        id: 'out_video_failed',
        type: 'video',
        status: 'failed',
        task_id: 'task-unified-blocked',
        error: 'Content policy blocked the request',
        completion_actions: [{
          label: '改安全点重试',
          description: '换成更容易通过审核的版本',
          prompt: '刚才这个视频生成失败了，帮我改安全一点再试。',
          policy: 'confirm',
        }],
      }],
      result: {
        videos: [{
          taskId: 'task-unified-blocked',
          status: 'failed',
          completionActions: [{
            label: '改安全点重试',
            description: '换成更容易通过审核的版本',
            prompt: '刚才这个视频生成失败了，帮我改安全一点再试。',
          }],
        }],
      },
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent/run/run_comp_1') {
    sendJson(200, {
      id: 'run_comp_1',
      project_id: 'project-auto-1',
      status: 'completed',
      incomplete: false,
      output: [{
        id: 'design_comp_1',
        type: 'design',
        animated: true,
        snapshot_id: 'snap_comp_1',
        width: 720,
        height: 1280,
      }],
      result: { designs: [{ width: 720, height: 1280 }] },
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/projects/project-auto-1/media') {
    sendJson(200, {
      projectId: 'project-auto-1',
      projectUrl: 'https://app.example/projects/project-auto-1',
      title: 'Mock Project',
      media: [
        {
          id: 'media_1',
          index: 1,
          ref: '<<<media_1>>>',
          type: 'image',
          status: 'completed',
          snapshot_id: 'snap_image_1',
          snapshotId: 'snap_image_1',
          url: 'https://cdn.example/source.jpg',
          description: 'Original upload',
        },
        {
          id: 'media_2',
          index: 2,
          ref: '<<<media_2>>>',
          type: 'video',
          status: 'completed',
          snapshot_id: 'snap_video_1',
          snapshotId: 'snap_video_1',
          url: 'https://cdn.example/video.mp4',
          posterUrl: 'https://cdn.example/poster.jpg',
          duration: 12.4,
          width: 720,
          height: 1280,
        },
        {
          id: 'media_3',
          index: 3,
          ref: '<<<media_3>>>',
          type: 'composition',
          status: 'completed',
          snapshot_id: 'snap_comp_1',
          snapshotId: 'snap_comp_1',
          codePath: 'code/snap_comp_1.json',
          description: 'Editable Remotion composition',
        },
      ],
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/projects/project-reconcile-1/media') {
    sendJson(200, {
      projectId: 'project-reconcile-1',
      media: [
        {
          id: 'media_old_video',
          type: 'video',
          status: 'completed',
          snapshot_id: 'snap_old_video',
          task_id: 'task-unified-other-run',
          url: 'https://cdn.example/other-run.mp4',
        },
        {
          id: 'media_reconciled_video',
          type: 'video',
          status: 'completed',
          snapshot_id: 'snap_reconciled_video',
          task_id: 'task-unified-reconcile',
          url: 'https://cdn.example/reconciled.mp4',
          posterUrl: 'https://cdn.example/reconciled-poster.jpg',
          duration: 30.08,
          width: 720,
          height: 1280,
        },
      ],
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/projects/project-auto-1/media') {
    assert.equal(req.headers.authorization, 'Bearer mk_test_smoke');
    const ranges = body?.clips || [];
    sendJson(201, {
      projectId: 'project-auto-1',
      project_id: 'project-auto-1',
      published: [],
      media: ranges.map((range, index) => {
        const type = range.type === 'image' ? 'image' : 'video';
        return {
          ref: `<<<media_${index + 4}>>>`,
          index: index + 4,
          type,
          status: 'completed',
          snapshot_id: `snap_external_${index + 1}`,
          url: range.source_url,
          source_url: range.source_url,
          ...(type === 'video' ? {
            source_range: { source_url: range.source_url, start_sec: range.start, end_sec: range.end },
            start_sec: range.start,
            end_sec: range.end,
          } : {}),
          created: true,
        };
      }),
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/remotion/export') {
    sendJson(200, { jobId: 'export_job_1', id: 'export_job_1', status: 'queued', projectId: body.projectId });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/remotion/export/export_job_1') {
    sendJson(200, {
      id: 'export_job_1',
      status: 'completed',
      projectId: 'project-auto-1',
      url: 'https://cdn.example/remotion-export.mp4',
      storageUrl: 'https://cdn.example/remotion-export.mp4',
      workspacePath: 'project-auto-1/media/remotion-export.mp4',
      duration_seconds: 4,
      render_seconds: 5,
      realtime_ratio: 0.8,
      width: 720,
      height: 1280,
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/video-snapshot/123e4567-e89b-12d3-a456-426614174000') {
    sendJson(200, { id: '123e4567-e89b-12d3-a456-426614174000', status: 'completed', videoUrl: 'https://cdn.example/video.mp4' });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/register') {
    sendJson(200, { challenge_id: 'challenge_1', question: '1 + 1', expires_at: '2099-01-01T00:00:00.000Z' });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/register/verify') {
    sendJson(200, { api_key: 'mk_test_key', credits: 10 });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/claim') {
    sendJson(200, { claim_url: 'https://www.makaron.app/claim/mock' });
    return;
  }

  sendJson(404, { error: `unmocked ${req.method} ${url.pathname}` });
});

const baseUrl = await new Promise(resolve => {
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    resolve(`http://127.0.0.1:${port}`);
  });
});

const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'makaron-cli-smoke-'));
const tinyImagePath = path.join(tmpHome, 'tiny.jpg');
writeFileSync(tinyImagePath, Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0xff, 0xd9,
]));

function runCli(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath.pathname, ...args], {
      env: {
        ...process.env,
        HOME: tmpHome,
        MAKARON_URL: baseUrl,
        MAKARON_APP_URL: 'https://app.example',
        MAKARON_API_KEY: options.apiKey === false ? '' : 'mk_test_smoke',
        MAKARON_DISABLE_UPDATE_CHECK: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

async function expectSuccess(args, options) {
  const result = await runCli(args, options);
  assert.equal(result.code, 0, `${args.join(' ')} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  return result;
}

async function expectHelp(args, expectedText) {
  const requestCount = requests.length;
  const result = await expectSuccess(args, { apiKey: false });
  assert.match(result.stdout, expectedText, `${args.join(' ')} did not print expected help\nstdout:\n${result.stdout}`);
  assert.equal(result.stderr, '', `${args.join(' ')} should not print auth or execution errors\nstderr:\n${result.stderr}`);
  assert.equal(requests.length, requestCount, `${args.join(' ')} should not make HTTP requests`);
  return result;
}

async function expectFailure(args, options) {
  const result = await runCli(args, options);
  assert.notEqual(result.code, 0, `${args.join(' ')} unexpectedly succeeded\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  return result;
}

try {
  {
    await expectHelp(['price', '--help'], /check media credits on demand/);
    const list = await expectSuccess(['price', 'list', '--json']);
    assert.equal(JSON.parse(list.stdout).catalog.video[0].model, 'kling-4-flash');
    const firstRequest = requests.length;
    const comparison = await expectSuccess(['price', 'video', '--model', 'kling-4-flash', '--model', 'seedance-2.5-native', '--duration', '5', '--resolution', '720p', '--json']);
    assert.deepEqual(JSON.parse(comparison.stdout).estimates.map(row => row.credits), [94, 325]);
    assert.equal(comparison.stderr, '');
    assert.deepEqual(requests.slice(firstRequest).map(r => r.pathname), ['/api/billing/model-prices']);
    assert.deepEqual(requests.at(-1).body.requests[1], { kind: 'video', image_count: 0, model: 'seedance-2.5-native', duration_seconds: 5, resolution: '720p' });

    await expectSuccess(['price', 'video', '--model', 'kling-4.5', '--duration', '3', '--image-workflow', 'reference-to-video', '--image-count', '3', '--json']);
    assert.equal(requests.at(-1).body.requests[0].image_workflow, 'reference-to-video');
    assert.equal(requests.at(-1).body.requests[0].image_count, 3);

    const quoteFile = path.join(tmpHome, 'quotes.json');
    writeFileSync(quoteFile, JSON.stringify({ requests: [
      { kind: 'image', model: 'gpt-image-2.6-flare', image_count: 2 },
      { kind: 'video', model: 'not-available', duration_seconds: 5, image_count: 0 },
    ] }));
    const partial = await runCli(['price', '--input', quoteFile]);
    assert.equal(partial.code, 2);
    assert.match(partial.stdout, /12 credits \(preflight estimate/);
    assert.match(partial.stdout, /Price unavailable/);
    const beforeInvalid = requests.length;
    const invalid = await runCli(['price', 'video', '--model', 'kling-4-flash', '--duration', 'NaN']);
    assert.equal(invalid.code, 1);
    assert.equal(requests.length, beforeInvalid);
  }

  {
    await expectHelp(['layerize', '--help'], /Split|standard Makaron design|normal Makaron design/);
    const project = '11111111-1111-4111-8111-111111111111';
    const job = '22222222-2222-4222-8222-222222222222';
    const before = requests.length;
    const result = await expectSuccess(['layerize', '--image', 'https://example.com/source.png', '--project', project, '--request-id', job, '--max-outputs', '6', '--editable-text', '--json']);
    assert.equal(JSON.parse(result.stdout).projectUrl, `https://candidate.example/projects/${project}`);
    const submitted = requests.slice(before).filter(req => req.pathname === '/api/layerize' && req.method === 'POST');
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0].body, { projectId: project, requestId: job, imageUrl: 'https://example.com/source.png', maxOutputs: 6, quality: '1K', editableText: true });
    assert.match(submitted[0].client, /^makaron-cli\//);
    await expectSuccess(['layerize', '--image', 'https://example.com/source.png', '--project', project, '--request-id', '33333333-3333-4333-8333-333333333333', '--quality', '2K', '--json']);
    assert.equal(requests.at(-1).body.quality, '2K');
    const count = requests.length;
    const resumed = await expectSuccess(['layerize', 'status', job, '--project', project, '--json']);
    assert.equal(JSON.parse(resumed.stdout).jobId, job);
    assert.equal(requests.slice(count).some(req => req.method === 'POST'), false);
    const invalid = requests.length;
    await expectFailure(['layerize', '--image', 'https://example.com/source.png', '--max-outputs', '101']);
    assert.equal(requests.length, invalid);
  }
  {
    const project = '11111111-1111-4111-8111-111111111111';
    const requestId = '22222222-2222-4222-8222-222222222222';
    const before = requests.length;
    const png = JSON.parse((await expectSuccess(['edit', '--image', 'https://example.com/input.png',
      '--nano-task', 'layers', '--image-request-id', requestId, '--json'])).stdout);
    assert.deepEqual(png.layers.map(layer => [layer.id, layer.z]), [['layer_0', 0], ['layer_1', 1]]);
    assert.deepEqual(png.files, []);
    assert.equal(png.requestId, requestId);
    const svg = JSON.parse((await expectSuccess(['edit', '--image', 'https://example.com/input.png',
      '--image-model', 'gemini-3', '--output-format', 'svg', '--svg-part', 'layer-logo=Logo', '--project', project, '--json', 'Keep the title editable'])).stdout);
    assert.equal(svg.project.id, project);
    assert.equal(svg.svg.groups[0].parentId, 'layer-card');
    assert.deepEqual(svg.files, []);
    const calls = requests.slice(before).filter(r => r.pathname === '/api/mcp');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].body.params.arguments.independentSvgParts, [{ id: 'layer-logo', label: 'Logo' }]);
    assert.equal(calls[1].body.params.arguments.projectId, project);
    await expectFailure(['edit', '--image', 'https://example.com/input.png', '--nano-task', 'layers', '--output-format', 'svg']);
    assert.equal(requests.slice(before).filter(r => r.pathname === '/api/mcp').length, 2);
  }
  {
    const source = ['edit', '--image', 'https://example.com/input.png', '--nano-task'];
    for (const task of ['depth', 'normal']) {
      const before = requests.length;
      const result = JSON.parse((await expectSuccess([...source, task, '--json', 'Through glass'])).stdout);
      const calls = requests.slice(before).filter(r => r.pathname === '/api/mcp');
      assert.equal(calls.length, 1);
      const sent = calls[0].body.params.arguments;
      assert.equal(sent.model, 'gemini-3');
      assert.equal(sent.nanoBananaTask, undefined);
      assert.equal(sent.imageResolution, '2K');
      assert.equal(sent.outputFormat, 'png');
      assert.equal(sent.imageReasoningEffort, 'high');
      assert.match(sent.editPrompt, task === 'depth' ? /metric depth/ : /camera-space surface normals/);
      assert.match(sent.editPrompt, /Through glass/);
      assert.equal(result.mapTask, task);
      assert.equal(result.requestId, sent.imageRequestId);
      assert.equal(result.assets[0].mimeType, 'image/png');
    }
    const id = '22222222-2222-4222-8222-222222222222';
    const before = requests.length;
    await expectFailure(['edit', '--nano-task', 'depth']);
    for (const args of [['--output-format','jpeg'], ['--ref','https://example.com/ref.jpg'], ['--aspect','1:1'],
      ['--nano-task','depth'], ['--image','https://example.com/extra.jpg'], ['--image-model','gemini-2.1'], ['--mask','https://example.com/mask.png'],
      ['--image-resolution','8K'], ['--background','transparent'], ['--recover-png',id]]) {
      await expectFailure([...source, 'normal', ...args]);
    }
    assert.equal(requests.length, before);
    const recovered = JSON.parse((await expectSuccess(['edit','--recover-png',id,'--json'])).stdout);
    assert.equal(recovered.requestId, id);
    assert.deepEqual(requests.slice(before).map(r => r.method), ['GET']);
  }
  {
    const result = await expectSuccess(['--version']);
    assert.equal(result.stdout.trim(), pkg.version);
  }

  for (const [helpArgs, expectedText] of [
    [[], /Makaron CLI/],
    [['--help'], /Chat defaults the Agent LLM automatically/],
    [['login', '--help'], /Usage: makaron login/],
    [['create', '--help'], /Usage: makaron create/],
    [['chat', '--help'], /Agent LLM defaults to auto/],
    [['responses', '--help'], /Responses commands:/],
    [['responses', 'get', '--help'], /Usage: makaron responses get/],
    [['usage', '--help'], /Usage: makaron usage/],
    [['responses', 'watch', '--help'], /Usage: makaron responses watch/],
    [['responses', 'list', '--help'], /Usage: makaron responses list/],
    [['materialize', '--help'], /Usage: makaron materialize/],
    [['composition', '--help'], /Composition commands:/],
    [['credits', '--help'], /Usage: makaron credits/],
    [['list', '--help'], /Usage: makaron list/],
    [['setup', '--help'], /Usage: makaron setup/],
    [['install-skill', '--help'], /Usage: makaron install-skill/],
    [['project', '--help'], /Project commands:/],
    [['project', 'media', '--help'], /Usage: makaron project media/],
    [['abort', '--help'], /Usage: makaron abort/],
    [['skills', '--help'], /Skill commands:/],
    [['skills', 'list', '--help'], /Usage: makaron skills list/],
    [['skills', 'search', '--help'], /Usage: makaron skills search/],
    [['skills', 'show', '--help'], /Usage: makaron skills show/],
    [['skills', 'install', '--help'], /Usage: makaron skills install/],
    [['edit', '--help'], /Makaron edit — generate or edit an image directly/],
    [['analyze', '--help'], /Usage: makaron analyze/],
    [['video', '--help'], /Video commands:/],
    [['video', 'script', '--help'], /Usage: makaron video script/],
    [['video', 'create', '--help'], /Makaron video create — call a video model directly/],
    [['video', 'status', '--help'], /Usage: makaron video status/],
    [['music', '--help'], /Music commands:/],
    [['music', 'create', '--help'], /Usage: makaron music create/],
    [['music', 'status', '--help'], /Usage: makaron music status/],
    [['admin', '--help'], /Admin commands:/],
    [['admin', 'skills', '--help'], /Usage: makaron admin skills/],
    [['admin', 'skill-categories', '--help'], /Usage: makaron admin skill-categories/],
    [['admin', 'upload', '--help'], /Usage: makaron admin upload/],
    [['admin', 'fetch-skill', '--help'], /Usage: makaron admin fetch-skill/],
    [['admin', 'add-credits', '--help'], /Usage: makaron admin add-credits/],
    [['admin', 'set-admin', '--help'], /Usage: makaron admin set-admin/],
    [['register', '--help'], /Usage: makaron register/],
    [['register', '--verify', '--help'], /Usage: makaron register --verify/],
    [['claim', '--help'], /Usage: makaron claim/],
  ]) {
    await expectHelp(helpArgs, expectedText);
  }

  {
    const result = await expectHelp(['skills', '--help'], /Skill commands:/);
    assert.doesNotMatch(result.stdout, /--openmontage/);
  }

  {
    const result = await expectHelp(['--help'], /--agent-model <id>/);
    assert.match(result.stdout, /Select only the Agent LLM \(strict allowlist\)/);
    assert.match(result.stdout, /--image <file> Attach an image or visual reference/);
    assert.match(result.stdout, /H3 Max, Wan, Seedance, Grok, lip-sync/);
    assert.match(result.stdout, /--background transparent/);
    assert.doesNotMatch(result.stdout, /--image-model/);
    assert.doesNotMatch(result.stdout, /--video-model/);
    assert.doesNotMatch(result.stdout, /MAKARON_AGENT_MODEL/);
  }

  {
    const result = await expectHelp(['chat', '--help'], /Agent LLM defaults to auto/);
    assert.match(result.stdout, /^\s+--agent-model <id>/m);
    assert.match(result.stdout, /deepseek-v4-pro/);
    assert.match(result.stdout, /auto, following the server-configured Agent model/);
    assert.match(result.stdout, /When that default is a GPT model, eligible accounts can use the Codex plan/);
    assert.match(result.stdout, /gpt-5\.6-\*-codex-subscription/);
    assert.doesNotMatch(result.stdout, /^\s+--image-model/m);
    assert.doesNotMatch(result.stdout, /^\s+--video-model/m);
    assert.doesNotMatch(result.stdout, /^\s+--video-resolution/m);
    assert.match(result.stdout, /Image\/video\s+model routing\s+stays automatic in chat/);
    assert.match(result.stdout, /grok-4\.7-grok-subscription/);
    assert.match(result.stdout, /--media-manifest <file\|->/);
    assert.match(result.stdout, /typed image\/video media/);
    assert.doesNotMatch(result.stdout, /asset_id|asset-id|source_uri|source-uri/);
  }

  {
    const cliSource = readFileSync(cliPath, 'utf-8');
    const appCatalogSource = readFileSync(new URL('../../../src/lib/agent-models.ts', import.meta.url), 'utf-8');
    const cliModels = extractQuotedValues(
      cliSource,
      /const CHAT_AGENT_MODELS = \[([\s\S]*?)\];/,
      'CLI Agent LLM allowlist',
    );
    const appModels = extractQuotedValues(
      appCatalogSource,
      /export const AGENT_MODEL_IDS = \[([\s\S]*?)\] as const;/,
      'app Agent model catalog',
    );
    const subscriptionModels = [
      'gpt-6-luna-codex-subscription',
      ...extractQuotedValues(
      appCatalogSource,
      /export const CODEX_SUBSCRIPTION_AGENT_MODEL_PREFERENCES = \[([\s\S]*?)\] as const;/,
      'app Codex subscription Agent model catalog',
      ),
    ];
    const grokSubscriptionModel = extractQuotedValues(
      appCatalogSource,
      /export const GROK_SUBSCRIPTION_AGENT_MODEL_PREFERENCE = ([^;]+);/,
      'app Grok subscription Agent model catalog',
    );
    assert.deepEqual(
      cliModels,
      [
        'auto',
        ...appModels.filter(id => id.startsWith('gpt-')),
        ...subscriptionModels,
        'grok-4.7',
        ...grokSubscriptionModel,
        ...appModels.filter(id => !id.startsWith('gpt-') && id !== 'grok-4.7'),
      ],
      'CLI Agent LLM allowlist must stay in sync with the app catalog',
    );
  }

  {
    const skill = readFileSync(new URL('../skills/makaron/SKILL.md', import.meta.url), 'utf-8');
    const mediaSection = skill.split('Publish typed external images and video intervals')[1].split('### With video input')[0];
    assert.match(mediaSection, /Images have `source_url \+ type \+ description` and no time range/);
    assert.match(mediaSection, /Videos have `source_url \+ type \+ start \+ end \+ description`/);
    assert.doesNotMatch(mediaSection, /source_uri|asset_id|start_sec|end_sec|source-uri|asset-id|start-sec|end-sec/);
  }

  {
    const result = await expectHelp(['edit', '--help'], /--image-model/);
    assert.match(result.stdout, /wan2\.7-image/);
    assert.match(result.stdout, /--image-model/);
    assert.match(result.stdout, /Transparent output defaults to GPT Image 2/);
    assert.match(result.stdout, /explicit Seedream 5\.5 retains native PNG alpha/);
    assert.match(result.stdout, /--ref <file\|url>\s+Additional reference image/);
    const videoResult = await expectHelp(['video', 'create', '--help'], /--video-model/);
    assert.match(videoResult.stdout, /--video-model/);
    assert.match(videoResult.stdout, /--video-resolution/);
    assert.match(videoResult.stdout, /--video-operation <mode>/);
    assert.match(videoResult.stdout, /minimax-h3/);
    assert.match(videoResult.stdout, /minimax-h3-max/);
    assert.match(videoResult.stdout, /fal H3 Turbo faster-than-real-time T2V or one-start-image I2V/);
    assert.match(videoResult.stdout, /native 768p default/);
    assert.match(videoResult.stdout, /wan-3\.0-prime\s+Faster Wan 3\.0 tier/);
    assert.match(videoResult.stdout, /sync-lipsync-v3 Exactly one video plus one MP3\/WAV/);
    assert.match(videoResult.stdout, /google-omni\s+Gemini Omni 1\.2 Flash: 3–15s/);
    assert.doesNotMatch(videoResult.stdout, /--operation <mode>/);
    assert.match(videoResult.stdout, /2k/);
  }

  {
    const result = await expectSuccess(['credits', '--json']);
    assert.deepEqual(JSON.parse(result.stdout), {
      balance: 321,
      lifetimePurchased: 500,
      lifetimeUsed: 179,
      subscription: {
        provider: 'stripe',
        planId: 'pro',
        status: 'active',
        billingInterval: 'month',
        currentPeriodEnd: '2026-08-19T00:00:00.000Z',
        cancelAtPeriodEnd: false,
      },
    });
  }

  {
    const result = await expectSuccess(['credits']);
    assert.match(result.stdout, /^Credits: 321$/m);
    assert.match(result.stdout, /^Lifetime purchased: 500$/m);
    assert.match(result.stdout, /^Lifetime used: 179$/m);
    assert.match(result.stdout, /^Subscription: pro \(active\)$/m);
  }

  {
    const result = await expectSuccess(['chat', '--project', 'auto', '--json', '-b', 'make a compact image']);
    const data = JSON.parse(result.stdout);
    assert.deepEqual(data, {
      runId: 'run_mock_1',
      projectId: 'project-auto-1',
      projectUrl: 'https://app.example/projects/project-auto-1',
      status: 'running',
    });
    const createRequest = requests.find(req => req.pathname === '/api/projects/create');
    assert.equal(createRequest?.body?.title, 'make a compact image');
    const runRequest = requests.find(req => req.pathname === '/api/agent/run');
    assert.equal(runRequest?.body?.projectId, 'project-auto-1');
    assert.equal(runRequest?.body?.prompt, 'make a compact image');
    assert.equal(runRequest?.body?.agentModel, undefined);
    assert.equal(runRequest?.body?.preferredModel, undefined);
    assert.equal(runRequest?.body?.videoModel, undefined);
  }

  for (const route of ['gpt-6.3-astra', 'gpt-6.3-astra-codex-subscription', 'grok-4.7', 'grok-4.6', 'grok-4.7-grok-subscription', 'grok-4.6-grok-subscription']) {
    const requestStart = requests.length;
    const result = await expectSuccess([
      'chat', '--project', 'project-models-1', '--agent-model', route,
      '--json', '-b', 'What is 2 + 3?',
    ]);
    assert.equal(JSON.parse(result.stdout).runId, 'run_mock_1');
    const flow = requests.slice(requestStart);
    assert.deepEqual(flow.map(request => `${request.method} ${request.pathname}`), ['POST /api/agent/run']);
    assert.equal(flow[0].body.agentModel, route);
  }

  {
    const requestStart = requests.length;
    const result = await expectSuccess([
      'chat', '--project', 'project-models-1', '--agent-model', 'deepseek-v4-pro',
      '--json', '-b', 'make a low-cost comparison run',
    ]);
    assert.equal(JSON.parse(result.stdout).runId, 'run_mock_1');
    const flow = requests.slice(requestStart);
    assert.deepEqual(flow.map(request => `${request.method} ${request.pathname}`), [
      'POST /api/agent/run',
    ]);
    assert.deepEqual(flow[0].body, {
      projectId: 'project-models-1',
      prompt: 'make a low-cost comparison run',
      agentModel: 'deepseek-v4-pro',
    });
  }

  {
    const requestStart = requests.length;
    const result = await expectSuccess([
      'chat', '--project', 'project-models-1', '--agent-model', 'deepseek-flash',
      '--json', '-b', 'make a low-cost comparison run',
    ]);
    assert.equal(JSON.parse(result.stdout).runId, 'run_mock_1');
    const flow = requests.slice(requestStart);
    assert.deepEqual(flow.map(request => `${request.method} ${request.pathname}`), [
      'POST /api/agent/run',
    ]);
    assert.deepEqual(flow[0].body, {
      projectId: 'project-models-1',
      prompt: 'make a low-cost comparison run',
      agentModel: 'deepseek-flash',
    });
  }

  {
    const requestStart = requests.length;
    await expectSuccess([
      'chat', '--project', 'project-models-1', '--agent-model=auto',
      '--json', '-b', 'use automatic Agent LLM routing',
    ]);
    const runRequest = requests.slice(requestStart)
      .find(request => request.pathname === '/api/agent/run');
    assert.equal(runRequest?.body?.agentModel, 'auto');
    assert.equal(runRequest?.body?.preferredModel, undefined);
    assert.equal(runRequest?.body?.videoModel, undefined);
  }

  {
    const requestStart = requests.length;
    await expectSuccess([
      'chat', '--project', 'project-models-1', '--stream',
      '--agent-model', 'gpt-5.6-terra', 'stream with an explicit Agent LLM',
    ]);
    const streamRequest = requests.slice(requestStart)
      .find(request => request.pathname === '/api/agent');
    assert.equal(streamRequest?.body?.agentModel, 'gpt-5.6-terra');
    assert.equal(streamRequest?.body?.preferredModel, undefined);
    assert.equal(streamRequest?.body?.videoModel, undefined);
  }

  {
    const requestStart = requests.length;
    await expectSuccess([
      'chat', '--project', 'project-models-1', '--agent-model',
      'gpt-6.1-sol-codex-subscription', '--json', '-b',
      'use the personal Codex plan explicitly',
    ]);
    const runRequest = requests.slice(requestStart)
      .find(request => request.pathname === '/api/agent/run');
    assert.equal(runRequest?.body?.agentModel, 'gpt-6.1-sol-codex-subscription');
  }

  for (const partial of [false, true]) {
    const requestStart = requests.length;
    const result = await expectSuccess(['chat', '--project', 'project-models-1', '--stream',
      `stream handoff${partial ? ' partial' : ''}`]);
    assert.equal(result.stdout.trim(), partial ? 'Already continued reply' : 'Recovered reply');
    const newRequests = requests.slice(requestStart);
    assert.equal(newRequests.filter(r => r.method === 'POST' && r.pathname === '/api/agent').length, 1);
    assert.equal(newRequests.filter(r => r.method === 'POST' && r.pathname === '/api/agent/run').length, 0);
    assert.ok(newRequests.some(r => r.pathname === `/api/agent/run/run_stream_handoff${partial ? '_partial' : ''}`));
  }

  {
    const manifestPath = path.join(tmpHome, 'racket-set-01.json');
    writeFileSync(manifestPath, JSON.stringify({
      title: 'Racket Process · Chinese',
      clips: [
        {
          source_url: 'https://media.example/racket-a.mp4',
          type: 'video',
          start: 4,
          end: 9.5,
          description: 'Carbon frame molding close-up',
        },
        {
          source_url: 'https://media.example/racket-b.mp4',
          type: 'video',
          start: 12,
          end: 18,
          description: 'Worker wraps the racket handle',
        },
      ],
    }));
    const requestStart = requests.length;
    const result = await expectSuccess([
      'chat', '--project', 'auto', '--media-manifest', manifestPath,
      '--json', '-b', '制作30秒中文VO竖屏视频',
    ]);
    const data = JSON.parse(result.stdout);
    assert.equal(data.projectId, 'project-auto-1');
    assert.equal(data.importedMedia.length, 2);
    assert.deepEqual(data.importedMedia.map(item => item.ref), ['<<<media_4>>>', '<<<media_5>>>']);

    const flow = requests.slice(requestStart);
    assert.deepEqual(flow.map(request => `${request.method} ${request.pathname}`), [
      'POST /api/projects/create',
      'POST /api/projects/project-auto-1/media',
      'POST /api/agent/run',
    ]);
    assert.equal(flow[0].body.title, 'Racket Process · Chinese');
    assert.equal(flow[1].body.clips.length, 2);
    assert.deepEqual(Object.keys(flow[1].body.clips[0]), ['source_url', 'type', 'start', 'end', 'description']);
    assert.equal(flow[1].body.clips[0].description, 'Carbon frame molding close-up');
    assert.equal(flow[2].body.prompt, '制作30秒中文VO竖屏视频');
    assert.equal(flow[2].body.uploadedVideoCount, 2);
    assert.equal(flow[2].body.turnMediaCount, 2);
  }

  {
    const manifestPath = path.join(tmpHome, 'typed-mixed-media.json');
    writeFileSync(manifestPath, JSON.stringify({
      title: 'Typed mixed media',
      clips: [
        {
          source_url: 'https://media.example/product.jpg',
          type: 'image',
          description: 'Hero product image',
        },
        {
          source_url: 'https://media.example/demo.mp4',
          type: 'video',
          start: 3,
          end: 8.5,
          description: 'Product demo range',
        },
      ],
    }));
    const requestStart = requests.length;
    const result = await expectSuccess([
      'chat', '--project', 'auto', '--media-manifest', manifestPath,
      '--json', '-b', 'make a mixed-media video',
    ]);
    const data = JSON.parse(result.stdout);
    assert.deepEqual(data.importedMedia, [
      {
        ref: '<<<media_4>>>',
        type: 'image',
        source_url: 'https://media.example/product.jpg',
      },
      {
        ref: '<<<media_5>>>',
        type: 'video',
        source_url: 'https://media.example/demo.mp4',
        start_sec: 3,
        end_sec: 8.5,
      },
    ]);
    const flow = requests.slice(requestStart);
    assert.deepEqual(flow[1].body.clips, [
      {
        source_url: 'https://media.example/product.jpg',
        type: 'image',
        description: 'Hero product image',
      },
      {
        source_url: 'https://media.example/demo.mp4',
        type: 'video',
        start: 3,
        end: 8.5,
        description: 'Product demo range',
      },
    ]);
    assert.equal(flow[2].body.uploadedVideoCount, 1);
    assert.equal(flow[2].body.turnMediaCount, 2);
  }

  {
    const manifestPath = path.join(tmpHome, 'legacy-range-manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      clips: [{
        source_url: 'https://media.example/legacy.mp4',
        start_sec: 2,
        end_sec: 5,
        source_uri: 'legacy://provider/item',
        asset_id: 'legacy-item',
        description: 'Legacy range',
      }],
    }));
    const requestCount = requests.length;
    const result = await expectFailure([
      'chat', '--project', 'auto', '--media-manifest', manifestPath,
      '--json', '-b', 'legacy compatibility check',
    ]);
    assert.match(result.stderr, /Invalid media manifest/);
    assert.match(result.stderr, /type must be image or video/);
    assert.equal(requests.length, requestCount);
  }

  {
    const invalidManifestPath = path.join(tmpHome, 'typed-image-with-range.json');
    writeFileSync(invalidManifestPath, JSON.stringify({
      clips: [{
        source_url: 'https://media.example/product.jpg',
        type: 'image',
        start: 0,
        end: 1,
      }],
    }));
    const requestCount = requests.length;
    const result = await expectFailure([
      'chat', '--project', 'auto', '--media-manifest', invalidManifestPath,
      '--json', '-b', 'must reject image time ranges',
    ]);
    assert.match(result.stderr, /Invalid media manifest/);
    assert.match(result.stderr, /image items must not include start or end/);
    assert.equal(requests.length, requestCount);
  }

  {
    const invalidManifestPath = path.join(tmpHome, 'invalid-media-manifest.json');
    writeFileSync(invalidManifestPath, JSON.stringify({
      clips: [{ source_url: 'file:///private/video.mp4', type: 'video', start: 2, end: 1 }],
    }));
    const requestCount = requests.length;
    const result = await expectFailure([
      'chat', '--project', 'auto', '--media-manifest', invalidManifestPath,
      '--json', '-b', 'must fail before project creation',
    ]);
    assert.match(result.stderr, /Invalid media manifest/);
    assert.match(result.stderr, /must use HTTP or HTTPS/);
    assert.equal(requests.length, requestCount);
  }

  {
    const invalidManifestPath = path.join(tmpHome, 'typed-video-without-range.json');
    writeFileSync(invalidManifestPath, JSON.stringify({
      clips: [{ source_url: 'https://media.example/video.mp4', type: 'video' }],
    }));
    const requestCount = requests.length;
    const result = await expectFailure([
      'chat', '--project', 'auto', '--media-manifest', invalidManifestPath,
      '--json', '-b', 'must reject incomplete typed video',
    ]);
    assert.match(result.stderr, /Invalid media manifest/);
    assert.match(result.stderr, /start must be a finite number/);
    assert.equal(requests.length, requestCount);
  }

  for (const args of [
    ['--image-model', 'qwen'],
    ['--video-model', 'seedance pro'],
    ['--video-model=seedance-pro'],
    ['--model', 'qwen'],
  ]) {
    const requestCount = requests.length;
    const result = await expectFailure(['chat', '--project', 'project-models-1', ...args, 'must fail fast']);
    assert.match(result.stderr, /Only --agent-model may select the Agent LLM/);
    assert.match(result.stderr, new RegExp(`Remove ${args[0].split('=')[0]}`));
    assert.equal(requests.length, requestCount, `${args[0]} should fail before making HTTP requests`);
  }

  for (const args of [
    ['--agent-model', 'deepseek-pro'],
    ['--agent-model=seedance-2.5'],
    ['--agent-model='],
    ['--agent-model'],
  ]) {
    const requestCount = requests.length;
    const result = await expectFailure(['chat', '--project', 'project-models-1', ...args, ...(args.at(-1) === '--agent-model' ? [] : ['must fail fast'])]);
    assert.match(result.stderr, /Unknown Agent LLM/);
    assert.match(result.stderr, /deepseek-v4-pro/);
    assert.match(result.stderr, /--agent-model selects only the Agent LLM/);
    assert.equal(requests.length, requestCount, `${args[0]} should fail before making HTTP requests`);
  }

  {
    const requestCount = requests.length;
    const result = await expectFailure([
      'chat', '--project', 'project-models-1',
      '--agent-model', 'deepseek-v4-pro', '--agent-model=gpt-5.6-terra',
      'duplicate selection must fail',
    ]);
    assert.match(result.stderr, /Pass --agent-model only once/);
    assert.equal(requests.length, requestCount);
  }

  for (const resolutionArgs of [
    ['--video-resolution', '2k'],
    ['--video-resolution=2k'],
  ]) {
    const requestCount = requests.length;
    const result = await expectFailure(['chat', '--project', 'project-stream-1', ...resolutionArgs, 'use MiniMax H3 at 2K']);
    assert.match(result.stderr, /chat chooses video model and resolution together/);
    assert.match(result.stderr, /Put the requested resolution in your chat message/);
    assert.equal(requests.length, requestCount, `${resolutionArgs[0]} should fail before making HTTP requests`);
  }

  {
    const result = await expectSuccess(['chat', '--project', 'project-existing-1', '--image', tinyImagePath, '--json', '-b', 'use this reference']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.projectId, 'project-existing-1');

    const uploadUrlRequest = requests.filter(req => req.pathname === '/api/storage/upload-url').at(-1);
    assert.equal(uploadUrlRequest?.body?.projectId, 'project-existing-1');
    assert.equal(uploadUrlRequest?.body?.filename, 'tiny.jpg');
    assert.equal(uploadUrlRequest?.body?.contentType, 'image/jpeg');

    const signedPutRequest = requests.filter(req => req.pathname === '/upload/mock-image').at(-1);
    assert.equal(signedPutRequest?.method, 'PUT');

    const createRequest = requests.filter(req => req.pathname === '/api/projects/create').at(-1);
    assert.deepEqual(createRequest?.body, {
      _addToProject: 'project-existing-1',
      imageUrls: ['https://cdn.example/uploaded-image.jpg'],
    });

    const runRequest = requests.filter(req => req.pathname === '/api/agent/run').at(-1);
    assert.equal(runRequest?.body?.projectId, 'project-existing-1');
    assert.equal(runRequest?.body?.prompt, 'use this reference');
  }

  {
    await expectSuccess(['edit', '--image-model', 'seedream-5.5', '--image-resolution', '1.5K', '--background', 'transparent', '--output-format', 'png', '--out', path.join(tmpHome, 'seedream55.png'), 'native alpha fixture']);
    const request = requests.filter(r => r.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.model, 'seedream-5.5');
    assert.equal(request.body.params.arguments.imageResolution, '1.5K');
    assert.equal(request.body.params.arguments.background, 'transparent');
    assert.equal(request.body.params.arguments.outputFormat, 'png');
    await expectSuccess(['edit', '--image-model', 'seedream-5.5', '--image-resolution', '3K', '--aspect', '16:9', '--out', path.join(tmpHome, 'seedream55-3k.png'), 'native 3K fixture']);
    const wide = requests.filter(r => r.pathname === '/api/mcp').at(-1);
    assert.equal(wide.body.params.arguments.model, 'seedream-5.5');
    assert.equal(wide.body.params.arguments.imageResolution, '3K');
    assert.equal(wide.body.params.arguments.aspectRatio, '16:9');
  }
  {
    const before = requests.filter(r => r.pathname === '/api/storage/upload-url').length;
    await expectSuccess(['edit', '--image-model', 'seedream-5.5', '--image', tinyImagePath, '--ref', tinyImagePath, '--out', path.join(tmpHome, 'seedream-local.png'), 'preserve both originals']);
    const request = requests.filter(r => r.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.image, 'https://cdn.example/uploaded-image.jpg');
    assert.deepEqual(request.body.params.arguments.referenceImages, ['https://cdn.example/uploaded-image.jpg']);
    assert.equal(requests.filter(r => r.pathname === '/api/storage/upload-url').length - before, 2);
  }
  for (const format of ['gif', 'svg']) {
    const out = path.join(tmpHome, `format-${format}.png`);
    await expectSuccess(['edit', '--image-model', 'gpt-image-2.6-flare', '--quality', 'medium', '--image-reasoning', 'high', '--output-format', format, '--out', out, 'format transport fixture']);
    const request = requests.filter(r => r.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.imageQuality, 'medium');
    assert.equal(request.body.params.arguments.imageReasoningEffort, 'high');
    assert.equal(request.body.params.arguments.outputFormat, format);
    const saved = readFileSync(path.join(tmpHome, `format-${format}.${format}`), 'utf8');
    assert.ok(format === 'svg' ? saved.startsWith('<svg') : saved.startsWith('GIF89a'));
    assert.ok(!existsSync(out));
  }
  for (const flags of [['--quality','max'],['--image-reasoning','xhigh'],['--frame-count','1'],['--frame-duration-ms','25']]) { const count=requests.length;await expectFailure(['edit', ...flags, 'invalid image controls']);assert.equal(requests.length,count); }

  {
    const out = path.join(tmpHome, 'mj-batch.jpg');
    const result = await expectSuccess(['edit', '--image-model', 'mj-v8.2', '--mj-quality', 'hd', '--mj-speed', 'fast', '--style-ref', '2231018166', '--style-ref', 'https://cdn.example/style.png', '--mj-style-weight', '350', '--mj-stylize', '400', '--mj-chaos', '10', '--mj-seed', '0', '--mj-raw', '--aspect', '16:9', '--out', out, '星空走廊']);
    const actual = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
    assert.equal(actual.editPrompt, '星空走廊');
    assert.deepEqual(actual.midjourney, { quality: 'hd', speed: 'fast', styleReferences: ['2231018166', 'https://cdn.example/style.png'], styleWeight: 350, stylize: 400, chaos: 10, seed: 0, raw: true });
    const paths = result.stdout.trim().split('\n');
    assert.equal(paths.length, 4);
    for (let index = 0; index < 4; index++) {
      assert.equal(paths[index], path.join(tmpHome, `mj-batch-${index + 1}.png`));
      assert.equal(readFileSync(paths[index], 'utf8'), `mj-candidate-${index + 1}`);
    }
    const partial = await expectSuccess(['edit', '--image-model', 'mj-v8.2', '--out', path.join(tmpHome, 'partial.png'), 'partial-mj']);
    assert.equal(partial.stdout.trim().split('\n').length, 3);
    const before = requests.length;
    for (const flags of [['--mj-speed', 'draft', '--mj-quality', 'hd'], ['--mj-chaos', '101'], ['--mj-seed', '-1'], ['--mj-style-weight', '200'], ['--style-ref', 'local.png'], ['--mj-stylize']]) {
      await expectFailure(['edit', '--image-model', 'mj-v8.2', 'scene', ...flags]);
    }
    await expectFailure(['edit', '--mj-speed', 'draft', 'scene']);
    assert.equal(requests.length, before, 'invalid MJ options must fail before any paid call');
    const failure = await expectFailure(['edit', '--image-model', 'mj-v8.2', 'reject-mj']);
    assert.match(failure.stderr, /mj-accepted/);
    assert.equal(requests.length, before + 1, 'a failed batch must never submit twice');
  }

  {
    const out = path.join(tmpHome, 'nano21-result.jpg');
    await expectSuccess(['edit', '--image-model', 'gemini-2.1', '--image-resolution', '4K', '--aspect', '4:1', '--out', out, 'A product banner.']);
    const request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.model, 'gemini-2.1');
    assert.equal(request.body.params.arguments.imageResolution, '4K');
    assert.equal(request.body.params.arguments.aspectRatio, '4:1');
    const before = requests.length;
    await expectSuccess(['edit', '--image-model', 'gemini-2.1', '--image-resolution', '8K', 'A product.']);
    await expectSuccess(['edit', '--image-model', 'gemini-lite', '--image-resolution', '2K', 'A product.']);
    assert.equal(requests.length, before + 2);
  }

  {
    await expectSuccess(['edit', '--image-resolution', '2K', '--aspect', '8:1', 'A panoramic banner.']);
    let request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.model, undefined);
    assert.equal(request.body.params.arguments.imageResolution, '2K');
    assert.equal(request.body.params.arguments.aspectRatio, '8:1');
    await expectSuccess(['edit', '--nsfw', 'Sensitive artwork.']);
    request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.isNsfw, true);
    await expectSuccess(['edit', '--image-model', 'future-image-id', '--background', 'transparent', '--aspect', '8:1', 'A banner.']);
    request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.model, 'future-image-id');
    assert.equal(request.body.params.arguments.background, 'transparent');
  }

  {
    const out = path.join(tmpHome, 'wan-result.jpg');
    const result = await expectSuccess(['edit', '--image-model', 'wan2.7-image', '--aspect', '16:9', '--out', out, 'A red mug.']);
    assert.equal(result.stdout.trim(), out);
    assert.equal(readFileSync(out, 'utf8'), 'image-transport-fixture');
    const request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.model, 'wan2.7-image');
    assert.equal(request.body.params.arguments.aspectRatio, '16:9');
    const before = requests.length;
    const failure = await expectFailure(['edit', '--image-model', 'wan2.7-image', 'reject-wan-test']);
    assert.match(failure.stderr, /No automatic retry/);
    assert.equal(requests.length, before + 1);
  }

  {
    const result = await expectSuccess(['video', 'retake', '--video', 'https://cdn.example/source.mp4', '--start', '2.5', '--end', '4.2', '--prompt', 'Make the umbrella red', '--model', 'fal-h3-max', '--json']);
    assert.match(JSON.parse(result.stdout).taskId, /^video-retake-/);
    const request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.name, 'makaron_retake_video');
    assert.deepEqual(request.body.params.arguments, { model: 'fal-h3-max', video_url: 'https://cdn.example/source.mp4', start: 2.5, end: 4.2, prompt: 'Make the umbrella red' });
    await expectSuccess(['video','retake','--video','https://cdn.example/source.mp4','--start','1','--end','2','--prompt','Flash retake','--model','seedance-2.5-flash','--video-resolution','480p','--json']);
    const flashRetake=requests.filter(r=>r.pathname==='/api/mcp').at(-1).body.params;
    assert.equal(flashRetake.arguments.model,'seedance-2.5-flash');
    assert.equal(flashRetake.arguments.video_resolution,'480p');
    for (const model of ['seedance-2.6', 'seedance-2.6-flash']) {
      const args = ['video','retake','--video','https://cdn.example/source.mp4','--start','2','--end','4.5','--prompt','Edit @video1 using @image1','--model',model,'--reference-image','https://cdn.example/mascot.jpg','--max-credits','700'];
      await expectSuccess([...args, '--video-resolution', model.endsWith('-flash') ? '1080p' : '4k']);
      const sent = requests.filter(r => r.pathname === '/api/mcp').at(-1).body.params;
      assert.equal(sent.name, 'makaron_retake_video');
      assert.equal(sent.arguments.model, model);
      assert.equal(sent.arguments.max_credits, 700);
      assert.deepEqual(sent.arguments.reference_images, ['https://cdn.example/mascot.jpg']);
      assert.equal(sent.arguments.content_filter, undefined);
      if (model.endsWith('flash')) await expectFailure([...args, '--relaxed-content-filter']);
      else {
        await expectSuccess([...args, '--relaxed-content-filter']);
        assert.equal(requests.filter(r => r.pathname === '/api/mcp').at(-1).body.params.arguments.content_filter, false);
      }
      const before = requests.length;
      await expectFailure([...args,'--video-resolution',model.endsWith('-flash') ? '4k' : '480p']);
      assert.equal(requests.length, before);
    }
    await expectSuccess(['video','create','--script','Flash full duration','--duration','30','--video-model','seedance-2.5-flash']);
    const beforeFlashReject=requests.length;
    await expectFailure(['video','retake','--video','https://cdn.example/source.mp4','--start','1','--end','2','--prompt','Flash retake','--model','seedance-2.5-flash','--video-resolution','1080p']);
    assert.equal(requests.length,beforeFlashReject);
    await expectFailure(['video','create','--script','Flash too long','--duration','31','--video-model','seedance-2.5-flash']);
    assert.equal(requests.length,beforeFlashReject);
    await expectSuccess(['video', 'retake', '--video', 'https://cdn.example/source.mp4', '--start', '2.5', '--end', '4.2', '--prompt', 'Use multiple camera angles', '--json']);
    assert.equal(requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments.model, 'kling-4');
    const count = requests.length;
    await expectFailure(['video', 'retake', '--video', 'https://cdn.example/source.mp4', '--start', '2', '--end', '3', '--prompt', 'Change it', '--model', 'ltx-2.3-retake']);
    assert.equal(requests.length, count);
    await expectFailure(['video', 'retake', '--video', 'https://cdn.example/source.mp4', '--start', '2', '--end', '1', '--prompt', 'Change it']);
    assert.equal(requests.length, count);
  }

  {
    const before = requests.length;
    for (const model of ['kling', 'kling-v3-omni', 'kling-o3']) {
      const result = await runCli(['video', 'create', '--script', 'Retired request', '--video-model', model, '--image', '/missing-image.png']);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /Kling O3 has been retired/);
    }
    assert.equal(requests.length, before, 'Retired models must fail before uploads or MCP calls');
    const result = await expectSuccess(['video', 'create', '--script', 'Shot 1 (30s): A continuous magical transformation', '--duration', '30', '--video-model', 'kling-4', '--video-resolution', '1080p']);
    const request = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(request.body.params.arguments.videoModel, 'kling-4');
    assert.equal(request.body.params.arguments.duration, 30);
    const afterValid = requests.length;
    const invalid = await runCli(['video', 'create', '--script', 'Too long', '--duration', '31', '--video-model', 'kling-4']);
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /3 to 30/);
    assert.equal(requests.length, afterValid);
    for (const model of ['redberry-1.0', 'redberry-1.0-turbo']) {
      await expectFailure(['video', 'create', '--video-model', model, '--video-resolution', '480p', '--script', 'Follow the river']);
    }
    assert.equal(requests.length, afterValid);
    const flash26 = ['video', 'create', '--video-model', 'seedance-2.6-flash', '--script', 'Follow the river'];
    await expectFailure([...flash26, '--resolution', '4k']);
    await expectFailure([...flash26, '--relaxed-content-filter']);
    const seed26 = ['video', 'create', '--video-model', 'seedance-2.6', '--script', 'Follow the river'];
    await expectFailure([...seed26, '--resolution', '480p']);
    await expectFailure([...seed26, '--duration', '31']);
    await expectFailure([...seed26, '--video-operation', 'edit']);
    await expectFailure([...seed26, '--image-workflow', 'image-to-video', '--video', 'https://cdn.example/source.mp4']);
    assert.equal(requests.length, afterValid);
    await expectSuccess([...seed26, '--video-operation', 'extend', '--video', 'https://cdn.example/source.mp4',
      '--resolution', '4k', '--duration', '7', '--audio', 'https://cdn.example/beat.wav']);
    const extension = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(extension.name, 'makaron_create_video');
    assert.equal(extension.arguments.videoModel, 'seedance-2.6');
    assert.equal(extension.arguments.videoResolution, '4k');
    assert.equal(extension.arguments.operation, 'extend');
    assert.equal(extension.arguments.duration, 7);
    assert.equal(extension.arguments.contentFilter, undefined);
    await expectSuccess([...seed26, '--relaxed-content-filter']);
    assert.equal(requests.filter(r => r.pathname === '/api/mcp').at(-1).body.params.arguments.contentFilter, false);
    assert.ok(extension.arguments.billingRequestId);
    assert.deepEqual(extension.arguments.audioUrls, ['https://cdn.example/beat.wav']);
    await expectSuccess([...flash26, '--resolution','1080p','--video','https://cdn.example/clip.mp4','--video-operation','generate']);
    const flashArgs = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
    assert.equal(flashArgs.videoModel, 'seedance-2.6-flash');
    assert.equal(flashArgs.operation, 'generate');
    const muse = ['video', 'create', '--video-model', 'muse-video-2', '--script', 'Edit @Video1 to @Audio1'];
    await expectFailure([...muse, '--duration', '31']);
    await expectFailure([...muse, '--video-operation', 'extend']);
    await expectFailure([...muse, '--resolution', '1080p']);
    await expectSuccess([...muse, '--video', 'https://cdn.example/clip.mp4', '--audio', 'https://cdn.example/beat.wav',
      '--video-operation', 'edit', '--duration', '7']);
    const editMuse = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(editMuse.name, 'makaron_create_video');
    assert.equal(editMuse.arguments.videoModel, 'muse-video-2');
    assert.equal(editMuse.arguments.operation, 'edit');
    assert.equal(editMuse.arguments.duration, 7);
    assert.ok(editMuse.arguments.billingRequestId);
    assert.deepEqual(editMuse.arguments.audioUrls, ['https://cdn.example/beat.wav']);
    const kling45 = ['video', 'create', '--video-model', 'kling-4.5'];
    await expectFailure([...kling45, '--script', 'Wave', '--image', 'https://cdn.example/end.png', '--end-frame-only']);
    await expectSuccess([...kling45, '--script', 'Wave', '--image', 'https://cdn.example/start.png', '--duration', '45']);
    const end = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
    assert.equal(end.endFrameOnly, undefined);
    await expectSuccess([...kling45, '--draft-task-id', 'k45-evo-task-unified-test']);
    assert.equal(end.videoModel, 'kling-4.5');
    await expectSuccess([...kling45, '--draft-task-id', 'k45-preview-test']);
    const promotion = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
    assert.equal(promotion.videoResolution, '1080p');
    assert.equal(promotion.draftTaskId, 'k45-preview-test');
    assert.ok(promotion.billingRequestId && promotion.billingRequestId !== end.billingRequestId);
    const references = [...kling45, '--image-workflow', 'reference-to-video', '--script', 'In @Image3, @Image1 lifts @Image2'];
    const ordered = Array.from({ length: 9 }, (_, i) => 'https://cdn.example/' + i + '.png');
    const flags = ordered.flatMap(url => ['--image', url]);
    await expectSuccess([...references, ...flags]);
    const reference = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
    assert.equal(reference.imageWorkflow, 'reference-to-video');
    assert.deepEqual(reference.images, ordered);
    await expectFailure([...references, ...flags, '--image', ordered[0]]);
    await expectFailure([...references, ...flags.slice(0, 4)]);
    await expectFailure([...references]);
    await expectFailure([...kling45, '--script', 'Wrong tier', '--resolution', '720p']);
    await expectFailure([...kling45, '--script', 'Too long', '--duration', '46']);
    for (const [duration, model] of [[20, 'kling-4-flash'], [21, 'seedance-2.5-eco'], [30, 'seedance-2.5-eco'], [31, 'happywan'], [45, 'happywan']]) {
      await expectSuccess(['video', 'create', '--script', 'A paper boat drifts at dawn', '--duration', String(duration)]);
      const args = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
      assert.equal(args.videoModel, model);
      assert.equal(args.duration, duration);
    }
    const beforeUnsupported = requests.length;
    const unsupported = await runCli(['video', 'create', '--script', 'A paper boat drifts', '--duration', '46']);
    assert.equal(unsupported.code, 1);
    assert.match(unsupported.stderr, /up to 45 seconds/);
    assert.equal(requests.length, beforeUnsupported);
    const beforeLong = requests.length;
    const longScript = await runCli(['video', 'create', '--script', 'x'.repeat(2501), '--duration', '5']);
    assert.equal(longScript.code, 1);
    assert.match(longScript.stderr, /limited to 2500 characters/);
    assert.equal(requests.length, beforeLong);
  }
  {
    const result = await expectSuccess(['video', 'create', '--script', 'A neon one-person studio wakes at dawn', '--duration', '5', '--video-model', 'seedance-fast']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    assert.match(result.stderr, /💳 {2}4 credits used · balance 300/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.deepEqual(mcpRequest?.body?.params?.arguments?.images, []);
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'seedance-fast');
    assert.equal(mcpRequest?.body?.params?.arguments?.duration, 5);
  }

  {
    const requestId = '2ec9ff1b-106c-486a-bb3e-d9c4e732f562';
    const referenceImage = 'https://cdn.example/robot.jpg';
    const magi25 = ['video', 'create', '--video-model', 'magi-2.5', '--script', 'Paper theatre'];
    await expectSuccess([...magi25, '--image', referenceImage, '--image', referenceImage, '--image-workflow', 'image-to-video', '--no-generated-audio']);
    const frames = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params.arguments;
    assert.equal(frames.imageWorkflow, 'image-to-video');
    assert.equal(frames.generateAudio, false);
    assert.equal(frames.images.length, 2);
    await expectSuccess([...magi25, '--request-id', requestId, '--video', 'https://cdn.example/a.mp4', '--video', 'https://cdn.example/b.mp4', '--audio', 'https://cdn.example/a.wav', '--max-credits', '140']);
    const mixed = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(mixed.name, 'makaron_create_video');
    assert.equal(mixed.arguments.videoModel, 'magi-2.5');
    assert.equal(mixed.arguments.maxCredits, 140);
    assert.equal(mixed.arguments.billingRequestId, requestId);
    assert.equal(mixed.arguments.videoUrls.length, 2);
    assert.equal(mixed.arguments.audioUrls.length, 1);
    const before = requests.length;
    for (const args of [['--image-workflow','image-to-video'], ['--image-workflow','reference-to-video'], ['--video-operation','extend'], ['--video-operation','edit'], ['--duration','3']])
      await expectFailure([...magi25, ...args]);
    assert.equal(requests.length, before);
    const text = await expectSuccess(['video', 'create', '--video-model', 'magi-2',
      '--script', 'A paper robot turns toward the camera.', '--duration', '4',
      '--aspect', 'auto', '--seed', '42', '--no-generated-audio', '--request-id', requestId]);
    assert.match(text.stderr, /MAGI-2 ignores --seed/);
    const mcp = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(mcp.name, 'makaron_create_video');
    assert.equal(mcp.arguments.videoModel, 'magi-2');
    assert.equal(mcp.arguments.imageWorkflow, undefined);
    assert.deepEqual(mcp.arguments.images, []);
    assert.equal(mcp.arguments.script, 'A paper robot turns toward the camera.');
    assert.equal(mcp.arguments.aspectRatio, 'auto');
    assert.equal(mcp.arguments.videoSeed, undefined);
    assert.equal(mcp.arguments.generateAudio, false);
    assert.equal(mcp.arguments.billingRequestId, requestId);

    await expectSuccess(['video', 'create', '--video-model', 'magi-2', '--script', 'Use <<<media_1>>>, <<<video_1>>> and <<<audio_1>>>.',
      '--image', referenceImage, '--video', 'https://cdn.example/ref.mp4', '--audio', 'https://cdn.example/voice.wav']);
    const references = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(references.name, 'makaron_create_video');
    assert.deepEqual(references.arguments.images, [referenceImage]);
    assert.deepEqual(references.arguments.videoUrls, ['https://cdn.example/ref.mp4']);
    assert.deepEqual(references.arguments.audioUrls, ['https://cdn.example/voice.wav']);

    const beforeInvalid = requests.length;
    await expectFailure(['video', 'create', '--video-model', 'magi-2', '--script', 'Invalid 720p', '--resolution', '720p']);
    await expectFailure(['video', 'create', '--video-model', 'magi-2', '--image-workflow', 'image-to-video',
      '--script', 'A shot', '--image', referenceImage]);
    await expectFailure(['video', 'create', '--video-model', 'magi-2', '--image-workflow', 'image-to-video',
      '--script', 'A shot']);
    await expectFailure(['video', 'create', '--video-model', 'magi-2', '--image', referenceImage, '--script', ' ']);
    assert.equal(requests.length, beforeInvalid, 'Invalid MAGI-2 input should stop before MCP');
  }

  {
    await expectSuccess(['video','create','--script','Native4K candidate','--duration','4','--video-model','seedance-2.5-native','--video-resolution','4k','--request-id','2ec9ff1b-106c-486a-bb3e-d9c4e732f561']);
    const native4kRequest=requests.filter(req=>req.pathname==='/api/mcp').at(-1).body.params.arguments;
    assert.equal(native4kRequest.videoModel,'seedance-2.5-native');
    assert.equal(native4kRequest.videoResolution,'4k');
    assert.equal(native4kRequest.maxCredits, undefined);
    const beforePaid = requests.filter(req => req.pathname === '/api/mcp').length;
    const paid = await expectSuccess(['video','create','--script','Native4K candidate','--duration','4','--video-model','seedance-2.5-native','--video-resolution','4k','--max-credits','946']);
    assert.match(paid.stderr, /Estimated total: 946 Makaron credits/);
    const pair = requests.filter(req => req.pathname === '/api/mcp').slice(beforePaid).map(req => req.body.params.arguments);
    assert.equal(pair.length, 2);
    assert.equal(pair[0].maxCredits, undefined);
    assert.equal(pair[1].maxCredits, 946);
    assert.equal(pair[0].billingRequestId, pair[1].billingRequestId);
    const beforeLow = requests.filter(req => req.pathname === '/api/mcp').length;
    const low = await runCli(['video','create','--script','Native4K candidate','--duration','4','--video-model','seedance-2.5-native','--video-resolution','4k','--max-credits','900']);
    assert.equal(low.code, 1);
    assert.match(low.stderr, /Quote exceeds/);
    assert.equal(requests.filter(req => req.pathname === '/api/mcp').length - beforeLow, 1);

    const result = await expectSuccess(['video', 'create', '--script', 'Makaron Launch\nShot 1 (30s): <<<media_1>>> becomes a living studio', '--image', 'https://cdn.example/home.png', '--duration', '30', '--video-model', 'seedance-2.5', '--video-resolution', '720p', '--output-format', 'mp4', '--web-search']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'seedance-2.5');
    assert.equal(mcpRequest?.body?.params?.arguments?.duration, 30);
    assert.equal(mcpRequest?.body?.params?.arguments?.outputFormat, 'mp4');
    assert.equal(mcpRequest?.body?.params?.arguments?.webSearch, true);
  }

  {
    await expectSuccess(['video', 'create', '--script', 'Flash first frame <<<media_1>>>', '--image', 'https://cdn.example/mascot.png', '--duration', '4', '--video-model', 'seedance-2.5-flash', '--image-workflow', 'image-to-video', '--video-resolution', '480p', '--request-id', 'a1c9dce2-4265-4c91-a3bb-8f930bc244ad']);
    const req = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(req.name, 'makaron_create_video');
    assert.equal(req.arguments.videoModel, 'seedance-2.5-flash');
    assert.equal(req.arguments.imageWorkflow, 'image-to-video');
    assert.equal(req.arguments.duration, 4);
    assert.equal(req.arguments.billingRequestId, 'a1c9dce2-4265-4c91-a3bb-8f930bc244ad');
    await expectSuccess(['video', 'create', '--script', 'Change only the background', '--video', 'https://cdn.example/source.mp4', '--video-model', 'seedance-2.5-flash', '--video-operation', 'edit']);
    const edit = requests.filter(req => req.pathname === '/api/mcp').at(-1).body.params;
    assert.equal(edit.name, 'makaron_create_video');
    assert.equal(edit.arguments.operation, 'edit');
    assert.equal(edit.arguments.duration, undefined);
    const count = requests.length;
    await expectFailure(['video', 'create', '--script', 'No unsupported mode', '--video-model', 'seedance-2.5-flash', '--video-operation', 'extend']);
    assert.equal(requests.length, count);
    await expectFailure(['video', 'create', '--script', 'Invalid request id', '--video-model', 'seedance-2.5-flash', '--request-id', 'invalid']);
    assert.equal(requests.length, count);
  }

  {
    const result = await expectSuccess(['video', 'create', '--script', 'Fast Turn\nShot 1 (5s): <<<media_1>>> turns toward camera', '--image', tinyImagePath, '--duration', '5', '--video-model', 'h3-max', '--video-resolution', '768p']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.deepEqual(mcpRequest?.body?.params?.arguments?.images, ['https://cdn.example/uploaded-image.jpg']);
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'minimax-h3-max');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoResolution, '768p');
    assert.equal(mcpRequest?.body?.params?.arguments?.duration, 5);
  }

  {
    const result = await expectSuccess(['video', 'create', '--script', 'Wan Value\nShot 1 (2s): A paper planet turns under soft studio light', '--duration', '2', '--video-model', 'wan3.0', '--video-resolution', '480p', '--no-generated-audio']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'wan-3.0');
    assert.equal(mcpRequest?.body?.params?.arguments?.duration, 2);
    assert.equal(mcpRequest?.body?.params?.arguments?.videoResolution, '480p');
    assert.equal(mcpRequest?.body?.params?.arguments?.generateAudio, false);
  }

  {
    const result = await expectSuccess(['video', 'create', '--script', 'Wan Reference\nShot 1 (2s): Preserve the uploaded character while it turns toward a neon pulse', '--image', tinyImagePath, '--duration', '2', '--video-model', 'wan-3.0', '--video-resolution', '480p', '--no-generated-audio']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.deepEqual(mcpRequest?.body?.params?.arguments?.images, ['https://cdn.example/uploaded-image.jpg']);
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'wan-3.0');
  }

  {
    const result = await expectSuccess(['video', 'create', '--script', 'Wan Prime\nShot 1 (2s): A neon windmill spins at dawn', '--duration', '2', '--video-model', 'w3.0-video-prime', '--video-resolution', '480p']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'wan-3.0-prime');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoResolution, '480p');
  }

  {
    const result = await expectSuccess(['video', 'create', '--script', 'Wan 4K\nShot 1 (3s): A crystal city glows at blue hour', '--duration', '3', '--video-model', 'wan-3.0', '--video-resolution', '4k']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.name, 'makaron_create_video');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'wan-3.0');
    assert.equal(mcpRequest?.body?.params?.arguments?.duration, 3);
    assert.equal(mcpRequest?.body?.params?.arguments?.videoResolution, '4k');
  }

  {
    const result = await expectSuccess(['video', 'create', '--script', 'Wan Prime Pro\nShot 1 (2s): A bright turbine rotates over the sea', '--duration', '2', '--video-model', 'w3.0-video-prime-pro', '--video-resolution', '2k']);
    assert.match(result.stdout, /Task ID: task-unified-text-smoke/);
    const mcpRequest = requests.filter(req => req.pathname === '/api/mcp').at(-1);
    assert.equal(mcpRequest?.body?.params?.arguments?.videoModel, 'wan-3.0-prime');
    assert.equal(mcpRequest?.body?.params?.arguments?.videoResolution, '2k');
  }

  {
    const result = await expectSuccess(['skills', 'list', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills.length, 2);
    assert.equal(data.skills[0].id, 'skill_market_1');
    assert.equal(data.skills[0].label, 'Diamond Bling');
    assert.equal(data.skills[0].hasSkill, true);
  }

  {
    const result = await expectSuccess(['skills', 'search', 'diamond', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills.length, 1);
    assert.equal(data.skills[0].id, 'skill_market_1');
  }

  {
    const result = await expectSuccess(['skills', 'search', '夜店钻石风', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills.length, 1);
    assert.equal(data.skills[0].id, 'skill_market_1');
  }

  {
    const result = await expectSuccess(['skills', 'search', '夜景のきらめくポートレート', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills[0].id, 'skill_market_1');
  }

  {
    const result = await expectSuccess(['skills', 'search', 'portrait-effects', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills[0].id, 'skill_market_1');
  }

  {
    const result = await expectSuccess(['admin', 'skills']);
    assert.match(result.stdout, /portrait-effects/);
    assert.match(result.stdout, /title 4\/4 · prompt 4\/4/);
  }

  {
    const result = await expectSuccess(['admin', 'skills', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data[0].prompts.ja, '夜景のきらめくポートレート');
  }

  {
    const result = await expectSuccess(['admin', 'skill-categories']);
    assert.match(result.stdout, /portrait-effects/);
    assert.match(result.stdout, /title 4\/4/);
  }

  {
    const category = { id: 'tools', labels: { en: 'Tools', zh: '工具', 'zh-Hant': '工具', ja: 'ツール' } };
    await expectSuccess(['admin', 'skill-categories', 'add', JSON.stringify(category)]);
    await expectSuccess(['admin', 'skill-categories', 'update', 'tools', JSON.stringify({ icon: '🛠️' })]);
    await expectSuccess(['admin', 'skill-categories', 'delete', 'tools']);
    const categoryRequests = requests.filter(req => req.pathname === '/api/admin/skill-categories');
    assert.equal(categoryRequests.at(-3)?.body?.labels?.ja, 'ツール');
    assert.equal(categoryRequests.at(-2)?.body?.id, 'tools');
    assert.deepEqual(categoryRequests.at(-1)?.body, { id: 'tools' });
  }

  {
    const result = await expectSuccess(['admin', 'add-credits', 'user@example.com', '1000']);
    assert.match(result.stdout, /Added 1000 credits to user@example\.com\. New balance: 1321/);
    const request = requests.filter(req => req.pathname === '/api/admin/add-credits').at(-1);
    assert.equal(request?.method, 'POST');
    assert.deepEqual(request?.body, { email: 'user@example.com', credits: 1000 });
  }

  {
    const result = await expectSuccess(['admin', 'add-credits', '77dffdcf-2e47-4f59-944a-84392885e4c9', '25', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.credits, 25);
    assert.equal(data.newBalance, 1321);
  }

  for (const json of [false, true]) {
    const targetKey = `mk_live_${'a'.repeat(64)}`;
    const result = await expectSuccess(['admin', 'add-credits', targetKey, '100', ...(json ? ['--json'] : [])]);
    const request = requests.filter(req => req.pathname === '/api/admin/add-credits').at(-1);
    assert.deepEqual(request?.body, { apiKey: targetKey, credits: 100 });
    assert.ok(!result.stdout.includes(targetKey));
    assert.ok(!result.stderr.includes(targetKey));
    if (json) assert.equal(JSON.parse(result.stdout).userId, 'user_credit_test');
    else assert.match(result.stdout, /Added 100 credits to user_credit_test/);
  }

  {
    const targetKey = 'mk_live_missing_fixture';
    const result = await expectFailure(['admin', 'add-credits', targetKey, '100']);
    assert.match(result.stderr, /Error 404/);
    assert.ok(!result.stderr.includes(targetKey));
    assert.ok(!result.stdout.includes(targetKey));
  }

  for (const invalidCredits of ['0', '-1', '1.5', 'not-a-number']) {
    const result = await expectFailure(['admin', 'add-credits', 'user@example.com', invalidCredits]);
    assert.match(result.stderr, /Credits must be a positive integer/);
  }

  {
    const result = await expectSuccess(['skills', 'show', 'Diamond Bling', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.id, 'skill_market_1');
    assert.equal(data.skillPath, 'https://cdn.example/diamond.zip');
  }

  {
    const result = await expectSuccess(['skills', 'install', 'skill_market_1', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.success, true);
    assert.equal(data.skillName, 'diamond-bling');
    assert.equal(data.marketplaceId, 'skill_market_1');
  }

  {
    const result = await expectSuccess(['skills', 'list', '--built-in', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills.length, 3);
    assert.equal(data.skills[0].studioRunRecipe, 'cinematic-video');
    assert.equal(data.skills[2].name, 'talking-head');
  }

  {
    const result = await expectSuccess(['skills', 'list', '--built-in', '--all', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.skills.length, 4);
    assert.equal(data.skills[3].name, 'speech-clock-internal');
  }

  {
    const result = await expectSuccess(['skills', 'search', 'talking head captions', '--built-in', '--json']);
    const data = JSON.parse(result.stdout);
    assert.deepEqual(data.skills.map(skill => skill.name), ['talking-head']);
  }

  {
    const result = await expectSuccess(['skills', 'show', 'source-video-studio', '--built-in', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.sourceMediaRequired, true);
    assert.equal(data.studioRunProfile, 'source-led');
  }

  {
    const result = await expectSuccess(['skills', 'show', 'talking-head', '--built-in']);
    assert.match(result.stdout, /Purpose:/);
    assert.match(result.stdout, /A talking-head video with clear, audible speech/);
    assert.match(result.stdout, /--skill talking-head/);
  }

  {
    const runCount = requests.filter(req => req.pathname === '/api/agent/run').length;
    const result = await expectFailure([
      'chat', '--project', 'project-existing-1', '--video', 'https://cdn.example/fail.mp4',
      'this must not start without the requested video',
    ]);
    assert.match(result.stderr, /Failed to add videos to the project timeline/);
    assert.equal(requests.filter(req => req.pathname === '/api/agent/run').length, runCount);
  }

  for (const skill of ['long-video-director', 'video-edit', 'explainer-video']) {
    const installsBefore = requests.filter(req => req.pathname === '/api/skills' && req.method === 'POST').length;
    const brief = 'Execute the complete workflow; self-review the required stages within the authorized budget and deliver a verified MP4.';
    await expectSuccess(['chat', '--project', 'project-existing-1', '--skill', skill, '--json', '-b', brief]);
    const submission = requests.filter(req => req.pathname === '/api/agent/run').at(-1);
    assert.equal(submission.body.projectId, 'project-existing-1');
    assert.equal(submission.body.prompt, `[Active skill: ${skill}]\n${brief}`);
    assert.equal(requests.filter(req => req.pathname === '/api/skills' && req.method === 'POST').length, installsBefore);
  }

  {
    await expectSuccess(['chat', '--project', 'auto', '--skill', '夜店钻石风', '--json', '-b', 'make me shine']);
    const runRequests = requests.filter(req => req.pathname === '/api/agent/run');
    const runRequest = runRequests.at(-1);
    assert.equal(runRequest?.body?.prompt, '[Active skill: diamond-bling]\nmake me shine');
    const installRequests = requests.filter(req => req.pathname === '/api/skills');
    assert.equal(installRequests.at(-1)?.body?.homeSkillId, 'skill_market_1');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_mock_1', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.projectId, 'project-auto-1');
    assert.equal(data.projectUrl, 'https://app.example/projects/project-auto-1');
    assert.equal(data.status, 'completed');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_mock_1', '--pick', 'project_url']);
    assert.equal(result.stdout.trim(), 'https://app.example/projects/project-auto-1');
  }

  // Per-run credit usage: run status carries `usage`, picks expose it, chat prints it.
  {
    const result = await expectSuccess(['responses', 'get', 'run_mock_1', '--pick', 'credits_used']);
    assert.equal(result.stdout.trim(), '43');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_mock_1', '--pick', 'usage']);
    const usage = JSON.parse(result.stdout);
    assert.equal(usage.credits_net, 43);
    assert.deepEqual(usage.entries.map(entry => entry.tool_name), ['agent', 'generate_image']);
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_mock_1', '--json']);
    assert.equal(JSON.parse(result.stdout).usage.balance, 1157);
  }

  {
    const requestStart = requests.length;
    const result = await expectSuccess(['chat', '--project', 'project-usage-1', 'make it pop']);
    assert.match(result.stderr, /💳 {2}43 credits used \(agent 24 · generate_image 19\) · balance 1157/);
    const flow = requests.slice(requestStart);
    assert.deepEqual(flow.map(request => `${request.method} ${request.pathname}`), [
      'POST /api/agent/run',
      'GET /api/agent/run/run_mock_1',
    ]);
    for (const request of flow) {
      assert.equal(request.client, `makaron-cli/${pkg.version}`, 'every API call identifies makaron-cli for source=cli attribution');
    }
  }

  {
    const requestStart = requests.length;
    const result = await expectSuccess(['usage', '--run', '11111111-2222-4333-8444-555555555555', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.summary.credits_net, 43);
    assert.equal(data.usage.length, 2);
    const usageRequest = requests.slice(requestStart).find(request => request.pathname === '/api/billing/usage');
    assert.equal(usageRequest?.search, '?run_id=11111111-2222-4333-8444-555555555555');
    assert.equal(usageRequest?.client, `makaron-cli/${pkg.version}`);
  }

  {
    const result = await expectSuccess(['usage']);
    assert.match(result.stdout, /generate_image/);
    assert.match(result.stdout, /gpt-5\.6-terra/);
    assert.match(result.stdout, /11111111/);
    assert.doesNotMatch(result.stdout, /Total:/);
    const filtered = await expectSuccess(['usage', '--run', '11111111-2222-4333-8444-555555555555']);
    assert.match(filtered.stdout, /Total: 43 credits used \(agent 24 · generate_image 19\) · balance 1157/);
  }

  {
    const result = await expectFailure(['usage', '--bogus']);
    assert.match(result.stderr, /Unknown option: --bogus/);
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_studio_1', '--pick', 'studio_recipe']);
    assert.equal(result.stdout.trim(), 'cinematic-video');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_studio_1', '--pick', 'studio_run']);
    const studioRun = JSON.parse(result.stdout);
    assert.equal(studioRun.current_stage, 'proposal');
    assert.equal(studioRun.status, 'awaiting_approval');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_legacy_video', '--pick', 'first_video_url']);
    assert.equal(result.stdout.trim(), 'https://cdn.example/legacy-delivery.mp4');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_legacy_video', '--pick', 'video_urls']);
    assert.deepEqual(JSON.parse(result.stdout), ['https://cdn.example/legacy-delivery.mp4']);
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_project_media_reconcile', '--wait', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.status, 'completed');
    assert.equal(data.incomplete, false);
    assert.equal(data.next_poll_after_ms, undefined);
    assert.equal(data.output[0].status, 'completed');
    assert.equal(data.output[0].url, 'https://cdn.example/reconciled.mp4');
    assert.equal(data.output[0].snapshot_id, 'snap_reconciled_video');
    assert.equal(data.output[0].duration, 30.08);
    assert.equal(data.output[0].width, 720);
    assert.equal(data.output[0].height, 1280);
    assert.equal(data.result.videos[0].status, 'completed');
    assert.equal(data.result.videos[0].videoUrl, 'https://cdn.example/reconciled.mp4');
    assert.ok(requests.some(req => req.pathname === '/api/projects/project-reconcile-1/media'));
  }

  {
    const result = await expectSuccess(['project', 'media', 'project-auto-1', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.projectId, 'project-auto-1');
    assert.equal(data.media.length, 3);
    assert.equal(data.media[0].ref, '<<<media_1>>>');
    assert.equal(data.media[1].type, 'video');
    assert.equal(data.media[1].duration, 12.4);
    assert.equal(data.media[2].type, 'composition');
    const mediaRequest = requests.find(req => req.pathname === '/api/projects/project-auto-1/media' && req.method === 'GET');
    assert.equal(mediaRequest?.method, 'GET');
  }

  {
    const result = await expectSuccess([
      'project', 'media', 'add', 'project-auto-1',
      '--type', 'video',
      '--source-url', 'https://cdn.example/source.mp4?signature=one',
      '--start', '12.5',
      '--end', '19',
      '--description', 'Racket frame molding',
      '--json',
    ]);
    const data = JSON.parse(result.stdout);
    assert.equal(data.media[0].ref, '<<<media_4>>>');
    assert.equal(data.media[0].start_sec, 12.5);
    assert.equal(data.media[0].end_sec, 19);
    const request = requests.filter(req => req.pathname === '/api/projects/project-auto-1/media' && req.method === 'POST').at(-1);
    assert.deepEqual(request?.body?.clips, [{
      source_url: 'https://cdn.example/source.mp4?signature=one',
      type: 'video',
      start: 12.5,
      end: 19,
      description: 'Racket frame molding',
    }]);
  }

  {
    const result = await expectSuccess([
      'project', 'media', 'add', 'project-auto-1',
      '--type', 'image',
      '--source-url', 'https://cdn.example/product.jpg',
      '--description', 'Hero product image',
      '--json',
    ]);
    const data = JSON.parse(result.stdout);
    assert.equal(data.media[0].type, 'image');
    assert.equal(data.media[0].start_sec, undefined);
    assert.equal(data.media[0].end_sec, undefined);
    const request = requests.filter(req => req.pathname === '/api/projects/project-auto-1/media' && req.method === 'POST').at(-1);
    assert.deepEqual(request?.body?.clips, [{
      source_url: 'https://cdn.example/product.jpg',
      type: 'image',
      description: 'Hero product image',
    }]);
  }

  {
    const requestCount = requests.length;
    const result = await expectFailure([
      'project', 'media', 'add', 'project-auto-1',
      '--source-url', 'https://cdn.example/untyped.mp4',
      '--start', '0',
      '--end', '5',
      '--json',
    ]);
    assert.match(result.stderr, /Provide --type <image\|video>/);
    assert.equal(requests.length, requestCount);
  }

  {
    const result = await expectSuccess(['composition', 'export', '--project', 'project-auto-1', '--media', '3', '--wait']);
    assert.equal(result.stdout.trim(), 'https://cdn.example/remotion-export.mp4');
    const exportRequest = requests.filter(req => req.pathname === '/api/remotion/export').at(-1);
    assert.equal(exportRequest?.method, 'POST');
    assert.equal(exportRequest?.body?.snapshotId, 'snap_comp_1');
    assert.equal(exportRequest?.body?.designPath, 'code/snap_comp_1.json');
    assert.equal(exportRequest?.body?.renderProfile, 'source');
    assert.equal(exportRequest?.body?.publish, false);
  }

  {
    const designPath = path.join(tmpHome, 'composition.json');
    writeFileSync(designPath, JSON.stringify({
      code: 'export default function Comp(){ return null; }',
      width: 1080,
      height: 1920,
      animation: { fps: 30, durationInSeconds: 1 },
    }));
    const result = await expectSuccess(['materialize', '--project', 'project-auto-1', '--design-json', designPath, '--pick', 'url']);
    assert.equal(result.stdout.trim(), 'https://cdn.example/remotion-export.mp4');
    const exportRequest = requests.filter(req => req.pathname === '/api/remotion/export').at(-1);
    assert.equal(exportRequest?.body?.publish, true);
    assert.equal(exportRequest?.body?.renderProfile, 'source');
    assert.equal(exportRequest?.body?.design?.width, 1080);
  }

  {
    await expectSuccess(['materialize', '--project', 'project-auto-1', '--snapshot', 'snap_comp_1', '--profile', 'fast_720p', '--no-wait']);
    const exportRequest = requests.filter(req => req.pathname === '/api/remotion/export').at(-1);
    assert.equal(exportRequest?.body?.renderProfile, 'fast_720p');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_comp_1', '--export-compositions', '--pick', 'first_video_url']);
    assert.equal(result.stdout.trim(), 'https://cdn.example/remotion-export.mp4');
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_comp_1', '--materialize', '--pick', 'first_video_url']);
    assert.equal(result.stdout.trim(), 'https://cdn.example/remotion-export.mp4');
    const exportRequest = requests.filter(req => req.pathname === '/api/remotion/export').at(-1);
    assert.equal(exportRequest?.body?.publish, true);
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_comp_1', '--materialize', '--wait', '--pick', 'first_video_url']);
    assert.equal(result.stdout.trim(), 'https://cdn.example/remotion-export.mp4');
    const exportRequest = requests.filter(req => req.pathname === '/api/remotion/export').at(-1);
    assert.equal(exportRequest?.body?.publish, true);
  }

  {
    const result = await expectSuccess(['responses', 'get', 'run_mock_1', '--wait', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.projectId, 'project-auto-1');
    assert.equal(data.projectUrl, 'https://app.example/projects/project-auto-1');
    assert.equal(data.status, 'completed');
  }

  {
    const result = await expectSuccess(['responses', 'watch', 'run_mock_1', '--jsonl', '--interval', '1']);
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines[0].event, 'output.added');
    assert.equal(lines.at(-1).event, 'done');
    assert.equal(lines.at(-1).status, 'completed');
  }

  {
    const result = await expectFailure(['responses', 'get', 'run_failed_video', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.status, 'failed');
    assert.equal(data.output[0].status, 'failed');
    assert.equal(data.output[0].completion_actions[0].label, '改安全点重试');
  }

  {
    const before = requests.length;
    const result = await expectFailure(['responses', 'get', 'run_missing', '--wait', '--json']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.id, 'run_missing');
    assert.equal(data.status, 'unknown');
    assert.equal(data.error.code, 'run_lookup_failed');
    assert.match(result.stderr, /Check the same run ID/);
    assert.deepEqual(requests.slice(before).map(request => request.method), ['GET']);
  }

  // Failure status must survive while the entire JSON trace drains to a pipe.
  for (const flags of [['--events', '--json'], ['--wait', '--json']]) {
    const result = await expectFailure(['responses', 'get', 'run_failed_video', ...flags]);
    const data = JSON.parse(result.stdout);
    assert.equal(data.status, 'failed');
    assert.equal(data.events[0].data.detail.length, 256000);
    assert.equal(requests.at(-1).search, '?events=true');
  }

  {
    await expectFailure(['responses', 'get', 'run_failed_video', '--events', '--after', '42', '--json']);
    assert.equal(requests.at(-1).search, '?events=true&after=42');
    const before = requests.length;
    await expectFailure(['responses', 'get', 'run_failed_video', '--after', 'invalid', '--json']);
    assert.equal(requests.length, before);
  }

  {
    const result = await expectFailure(['responses', 'get', 'run_failed_video', '--pick', 'next_steps']);
    const data = JSON.parse(result.stdout);
    assert.equal(data[0].label, '改安全点重试');
    assert.equal(data[0].source, 'out_video_failed');
  }

  {
    const result = await expectFailure(['responses', 'watch', 'run_failed_video', '--jsonl', '--interval', '1']);
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines[0].event, 'output.added');
    assert.equal(lines[0].item.status, 'failed');
    assert.equal(lines[0].item.completion_actions[0].label, '改安全点重试');
    assert.equal(lines.at(-1).event, 'done');
    assert.equal(lines.at(-1).status, 'failed');
  }

  {
    const result = await expectSuccess(['video', 'status', '123e4567-e89b-12d3-a456-426614174000']);
    const data = JSON.parse(result.stdout);
    assert.equal(data.status, 'completed');
    assert.equal(data.videoUrl, 'https://cdn.example/video.mp4');
  }

  {
    const result = await expectSuccess(['register', '--json'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.equal(data.challenge_id, 'challenge_1');
  }

  {
    const result = await expectSuccess(['register', '--verify', '--challenge-id', 'challenge_1', '--answer', '2'], { apiKey: false });
    const data = JSON.parse(result.stdout);
    assert.deepEqual(data, {
      api_key: 'mk_test_key',
      credits: 10,
      claim_url: 'https://www.makaron.app/claim/mock',
    });
  }
} finally {
  server.close();
  rmSync(tmpHome, { recursive: true, force: true });
}
