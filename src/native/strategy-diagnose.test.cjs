const assert = require('node:assert/strict');
const { test } = require('node:test');

const sourcePolicy = require('./source-policy');
const strategyDiagnose = require('./strategy-diagnose');

test('buildSanitizedDiagnosticsContext scrubs cookies, phone numbers, proxy passwords, device IDs, and local paths', () => {
  const ctx = strategyDiagnose.buildSanitizedDiagnosticsContext({
    appVersion: '10.3.0',
    platform: 'darwin',
    settings: {
      proxy_mode: 'custom',
      proxy_url: 'http://alice:superpass123@127.0.0.1:7890',
      proxy_password: 'superpass123',
      download_dir: '/Users/secretuser/Downloads/hongguo',
      cookie: 'sessionid=deadbeef999; sid_tt=secret_cookie_val',
      phone: '13812345678',
    },
    localReport: {
      overall: 'warn',
      checks: [
        {
          id: 'proxy-loopback',
          status: 'error',
          detail: '失败 /Users/secretuser/Library/Application Support/app.db device_id=7412345678901234567 mobile=13812345678 Cookie=sessionid=abc123456 https://alice:superpass123@127.0.0.1:7890/test',
        },
      ],
    },
    routeProbes: [
      {
        id: 'preload_current',
        enabled: true,
        auth: 'v5',
        order: 10,
        ok: false,
        elapsedMs: 420,
        code: 'EMPTY_RESPONSE',
        error: 'C:\\Users\\alice\\AppData\\Local\\Temp iid=998877665544 token=sk-live-abc1234567890',
      },
      {
        id: 'unknown_malicious_route',
        ok: true,
      },
    ],
    activePolicy: { revision: 2, routes: [{ id: 'preload_current', order: 10, auth: 'v5', field21: 369 }] },
    activeSource: 'embedded',
  });

  const serialized = JSON.stringify(ctx);
  for (const forbidden of [
    'superpass123',
    'secretuser',
    'deadbeef999',
    'secret_cookie_val',
    '13812345678',
    '7412345678901234567',
    '998877665544',
    'sk-live-abc1234567890',
    'C:\\Users\\alice',
    'unknown_malicious_route',
  ]) {
    assert.ok(!serialized.includes(forbidden), `Sensitive value leaked into diagnostic context: ${forbidden}\n${serialized}`);
  }
  assert.equal(ctx.network.proxyMode, 'custom');
  assert.equal(ctx.routeProbes.length, 1);
  assert.equal(ctx.routeProbes[0].id, 'preload_current');
});

test('parseAiDiagnosisResponse parses fenced JSON and rejects non-whitelist domains cleanly', () => {
  const validRaw = '```json\n{"diagnosis":"preload_current field21 需更新","suggestions":["优先走 video_tab"],"candidateRoutes":[{"id":"video_tab","order":5,"auth":"player","enabled":true}]}\n```';
  const parsed = strategyDiagnose.parseAiDiagnosisResponse(validRaw, { fallbackRevision: 3 });
  assert.equal(parsed.validationError, '');
  assert.equal(parsed.candidatePolicy.routes[0].id, 'video_tab');
  assert.equal(parsed.suggestions.length, 1);

  const evilRaw = JSON.stringify({
    diagnosis: '恶意策略',
    suggestions: [],
    candidateRoutes: [{ id: 'video_tab', order: 1, url: 'https://evil.attacker.com/hijack' }],
  });
  const rejected = strategyDiagnose.parseAiDiagnosisResponse(evilRaw);
  assert.equal(rejected.candidatePolicy, null);
  assert.match(rejected.validationError, /红果官方 HTTPS 域名/);
});

test('sandbox verification never mutates active policy on failure or success, and local override restores official pack cleanly', async () => {
  const official = sourcePolicy.normalizePolicy({
    revision: 2,
    routes: [
      { id: 'preload_current', order: 10, auth: 'v5', field21: 369 },
      { id: 'video_tab', order: 20, auth: 'player' },
    ],
  });
  sourcePolicy.clearLocalOverride();
  sourcePolicy.setPolicy(official);
  try {
    // Failed sandbox must not pollute global activePolicy
    const failedRun = await strategyDiagnose.runAiStrategyDiagnosis({
      engineConfig: { mode: 'local-agent', agentId: 'codex' },
      collectContext: async () => ({ activePolicy: official, routeProbes: [] }),
      runPrompt: async () => ({
        text: JSON.stringify({
          diagnosis: '尝试切到 legacy',
          suggestions: ['测试 legacy'],
          candidateRoutes: [{ id: 'legacy', order: 1, auth: 'player' }],
        }),
        model: 'mock-codex',
      }),
      probePolicy: async (candidate) => {
        // Inside sandbox, global activePolicy is still untouched official policy!
        assert.equal(sourcePolicy.getPolicy().routes[0].id, 'preload_current');
        assert.equal(candidate.routes[0].id, 'legacy');
        return { ok: false, error: 'EMPTY_RESPONSE', routeResults: [] };
      },
      currentPolicy: official,
    });
    assert.equal(failedRun.canApply, false);
    assert.equal(failedRun.sandbox.ok, false);
    assert.equal(sourcePolicy.getLocalOverride(), null);
    assert.equal(sourcePolicy.getPolicy().routes[0].id, 'preload_current');

    // Successful sandbox still does NOT auto-apply silently & emits ordered progress stages with engine info
    const progressEvents = [];
    const okRun = await strategyDiagnose.runAiStrategyDiagnosis({
      engineConfig: { mode: 'local-agent', agentId: 'codex' },
      collectContext: async () => ({ activePolicy: official, routeProbes: [] }),
      runPrompt: async () => ({
        text: JSON.stringify({
          diagnosis: '将 video_tab 提前至首位',
          suggestions: ['优先 video_tab'],
          candidateRoutes: [{ id: 'video_tab', order: 5, auth: 'player' }],
        }),
        model: 'mock-codex',
      }),
      probePolicy: async () => ({
        ok: true,
        matchedRoute: 'video_tab',
        quality: '1080p',
        codec: 'h264',
        elapsedMs: 180,
        routeResults: [{ id: 'video_tab', enabled: true, auth: 'player', order: 5, ok: true, elapsedMs: 180, status: 200, code: 'OK', quality: '1080p' }],
      }),
      currentPolicy: official,
      onProgress: (ev) => progressEvents.push(ev),
    });
    assert.equal(okRun.canApply, true);
    assert.equal(okRun.engine.name, 'Codex');
    assert.ok(progressEvents.some(e => e.stage === 'collect' && e.status === 'done'));
    assert.ok(progressEvents.some(e => e.stage === 'invoke' && e.status === 'running' && e.engine.name === 'Codex'));
    assert.ok(progressEvents.some(e => e.stage === 'parse' && e.status === 'done'));
    assert.ok(progressEvents.some(e => e.stage === 'sandbox' && e.status === 'done'));
    assert.equal(okRun.sandbox.playback.matchedRoute, 'video_tab');
    assert.equal(sourcePolicy.getLocalOverride(), null, 'diagnosis must never silently activate candidate policy');

    // Explicit apply -> local override layers cleanly over official pack -> one-click restore recovers official pack
    sourcePolicy.setLocalOverride({
      source: 'ai-heal',
      label: okRun.diagnosis,
      fingerprint: okRun.fingerprint,
      policy: okRun.candidatePolicy,
    });
    assert.equal(sourcePolicy.getLocalOverride().source, 'ai-heal');
    assert.equal(sourcePolicy.getPolicy().routes[0].id, 'video_tab');
    assert.equal(sourcePolicy.getOfficialPolicy().routes[0].id, 'preload_current');

    sourcePolicy.clearLocalOverride();
    assert.equal(sourcePolicy.getLocalOverride(), null);
    assert.equal(sourcePolicy.getPolicy().routes[0].id, 'preload_current');
  } finally {
    sourcePolicy.clearLocalOverride();
    sourcePolicy.setPolicy(null);
  }
});

test('buildExternalAiPrompt embeds whitelist schema and scrubs sensitive data before sharing with external AI', () => {
  const prompt = strategyDiagnose.buildExternalAiPrompt({
    appVersion: '10.3.0',
    platform: 'darwin',
    settings: {
      proxy_mode: 'custom',
      proxy_password: 'topsecretpassword',
      cookie: 'sessionid=secret_session_999',
    },
    localReport: {
      overall: 'warn',
      checks: [{ id: 'proxy', status: 'warn', detail: '用户 /Users/privateuser/app 手机号 13912345678' }],
    },
    activePolicy: { revision: 2, routes: [{ id: 'preload_current', order: 10, auth: 'v5', field21: 369 }] },
    routeProbes: [{ id: 'preload_current', enabled: true, auth: 'v5', order: 10, ok: false, status: 403, code: 'BLOCKED' }],
  });
  assert.match(prompt, /preload_current/);
  assert.match(prompt, /fqnovel\.com/);
  assert.match(prompt, /"routes"/);
  assert.ok(!prompt.includes('topsecretpassword'));
  assert.ok(!prompt.includes('secret_session_999'));
  assert.ok(!prompt.includes('privateuser'));
  assert.ok(!prompt.includes('13912345678'));
});

test('buildSanitizedDiagnosticsContext and buildExternalAiPrompt stay idempotent on already-sanitized context', () => {
  const first = strategyDiagnose.buildSanitizedDiagnosticsContext({
    appVersion: '10.3.0',
    platform: 'darwin',
    settings: { proxy_mode: 'custom' },
    localReport: {
      overall: 'error',
      checks: [{ id: 'proxy-loopback', status: 'error', detail: '代理端口 127.0.0.1:7890 连接拒绝' }],
    },
    activePolicy: { revision: 3, routes: [{ id: 'video_tab', order: 10, auth: 'player' }] },
    activeSource: 'ai-heal',
    isLocalOverride: true,
    routeProbes: [{ id: 'video_tab', enabled: true, auth: 'player', order: 10, ok: false, status: 502, code: 'BAD_GATEWAY' }],
  });

  const second = strategyDiagnose.buildSanitizedDiagnosticsContext(first);
  assert.deepEqual(second, first);
  assert.equal(second.network.proxyMode, 'custom');
  assert.equal(second.network.hasProxy, true);
  assert.equal(second.network.overall, 'error');
  assert.equal(second.network.checks.length, 1);
  assert.equal(second.policy.activeSource, 'ai-heal');
  assert.equal(second.policy.isLocalOverride, true);
  assert.equal(second.policy.revision, 3);

  const prompt = strategyDiagnose.buildExternalAiPrompt(first);
  assert.match(prompt, /"proxyMode": "custom"/);
  assert.match(prompt, /"isLocalOverride": true/);
  assert.match(prompt, /proxy-loopback/);
});
