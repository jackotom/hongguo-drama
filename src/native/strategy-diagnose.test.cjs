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

test('multi-turn AI agent loop probes upstream, iterates on failed stream check, and builds verified custom v2 route', async () => {
  const upstreamProbe = require('./upstream-probe');
  const appSource = require('./app-source');

  // DNS SSRF guard blocks public hostname resolving to loopback / metadata IP
  await assert.rejects(
    () => upstreamProbe.assertPublicDns('rebind.example.org', {
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    }),
    /SSRF/,
  );

  // verifyPlayableStreamUrl accepts 206 MP4 bytes and rejects 200 HTML error page
  const mp4Bytes = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
  const okStream = await upstreamProbe.verifyPlayableStreamUrl('https://cdn.example.org/v.mp4', {
    httpClient: async () => ({ status: 206, headers: { 'content-type': 'video/mp4' }, data: mp4Bytes }),
  });
  assert.equal(okStream.ok, true);
  assert.equal(okStream.status, 206);

  const htmlFake = await upstreamProbe.verifyPlayableStreamUrl('https://cdn.example.org/v.mp4', {
    httpClient: async () => ({ status: 200, headers: { 'content-type': 'text/html' }, data: Buffer.from('<html>blocked</html>') }),
  });
  assert.equal(htmlFake.ok, false);

  // Full 4-turn loop: probe_upstream -> test_policy (fails missing referer) -> test_policy (passes with referer) -> finish (reuses verified sandbox)
  let turn = 0;
  let probePolicyCalls = 0;
  const run = await strategyDiagnose.runAiStrategyDiagnosis({
    engineConfig: { mode: 'cloud', provider: 'deepseek', model: 'deepseek-chat' },
    collectContext: async () => ({
      sampleVid: '74123456789',
      activePolicy: { revision: 2, routes: [{ id: 'preload_current', order: 10, auth: 'v5' }] },
      routeProbes: [{ id: 'preload_current', ok: false, status: 200, code: 'EMPTY_RESPONSE', error: '空响应' }],
    }),
    probeUpstream: async (spec) => upstreamProbe.probeUpstreamRequest(spec, {
      httpClient: async (req) => {
        assert.match(req.url, /^https:\/\/api\.example\.org\/v2\/play\?vid=74123456789$/);
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          data: JSON.stringify({ code: 0, token: 'secret-token-should-scrub', payload: { stream_url: 'https://cdn.example.org/ep1.mp4', fmt: '1080p' } }),
        };
      },
    }),
    probePolicy: async (candidate) => {
      probePolicyCalls += 1;
      return appSource.probePolicyRoutes('74123456789', candidate, {
        request: async () => ({ code: 0, payload: { stream_url: 'https://cdn.example.org/ep1.mp4', fmt: '1080p' } }),
        verifyStream: async (_url, { headers }) => (headers?.referer === 'https://api.example.org/'
          ? { ok: true, status: 206, bytes: 4096, contentType: 'video/mp4', elapsedMs: 40 }
          : { ok: false, status: 403, bytes: 0, error: '视频流拉取失败（HTTP 403）' }),
      });
    },
    runPrompt: async ({ messages }) => {
      turn += 1;
      if (turn === 1) {
        return {
          model: 'deepseek-chat',
          text: JSON.stringify({
            action: 'probe_upstream',
            thought: '内置路由全空，先探测新公开接口结构',
            request: { url: 'https://api.example.org/v2/play', method: 'GET', auth: 'none', values: { vid: '{{vid}}' } },
          }),
        };
      }
      if (turn === 2) {
        // Verify previous upstream observation was fed back with scrubbed secrets and real keys
        const lastMsg = messages[messages.length - 1].content;
        assert.match(lastMsg, /stream_url/);
        assert.ok(!lastMsg.includes('secret-token-should-scrub'));
        return {
          model: 'deepseek-chat',
          text: JSON.stringify({
            action: 'test_policy',
            thought: '先测不带 referer 的自定义路由',
            routes: [{
              id: 'custom_v2_play',
              order: 1,
              auth: 'none',
              method: 'GET',
              url: 'https://api.example.org/v2/play',
              values: { vid: '{{vid}}' },
              extract: { playUrlPath: 'payload.stream_url', qualityPath: 'payload.fmt' },
            }],
          }),
        };
      }
      if (turn === 3) {
        // Confirm stream failure was fed back to AI
        assert.match(messages[messages.length - 1].content, /403/);
        return {
          model: 'deepseek-chat',
          text: JSON.stringify({
            action: 'test_policy',
            thought: 'CDN 返回 403，补充 playHeaders.referer 重测',
            routes: [{
              id: 'custom_v2_play',
              order: 1,
              auth: 'none',
              method: 'GET',
              url: 'https://api.example.org/v2/play',
              values: { vid: '{{vid}}' },
              extract: {
                playUrlPath: 'payload.stream_url',
                qualityPath: 'payload.fmt',
                playHeaders: { referer: 'https://api.example.org/' },
              },
            }],
          }),
        };
      }
      assert.match(messages[messages.length - 1].content, /"streamVerified": true/);
      return {
        model: 'deepseek-chat',
        text: JSON.stringify({
          action: 'finish',
          thought: '已验证自定义策略拿到真实 206 视频流',
          diagnosis: '内置路由返回空响应，已通过新接口 custom_v2_play 补充 Referer 验通 1080p 视频流',
          suggestions: ['应用此临时策略即可恢复播放'],
          candidateRoutes: [{
            id: 'custom_v2_play',
            order: 1,
            auth: 'none',
            method: 'GET',
            url: 'https://api.example.org/v2/play',
            values: { vid: '{{vid}}' },
            extract: {
              playUrlPath: 'payload.stream_url',
              qualityPath: 'payload.fmt',
              playHeaders: { referer: 'https://api.example.org/' },
            },
          }],
        }),
      };
    },
  });

  assert.equal(run.success, true);
  assert.equal(run.canApply, true);
  assert.equal(run.turnsUsed, 4);
  assert.equal(run.agentTrace.length, 4);
  assert.equal(probePolicyCalls, 2, 'finish should reuse verified sandbox without redundant 3rd probe');
  assert.equal(run.sandbox.playback.matchedRoute, 'custom_v2_play');
  assert.equal(run.sandbox.playback.streamVerified, true);
  assert.equal(run.sandbox.playback.streamStatus, 206);
});
