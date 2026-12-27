const assert = require('node:assert/strict');
const http = require('node:http');
const { test } = require('node:test');

const { createLocalAgentBridge } = require('./local-agent-bridge');

function rawRequest({ port, method = 'GET', path = '/v1/diagnostics', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('local agent bridge binds 127.0.0.1, enforces token auth, blocks Origin CSRF and DNS rebinding', async () => {
  const submittedDrafts = [];
  let sandboxPass = true;
  const bridge = createLocalAgentBridge({
    getDiagnostics: async () => ({ platform: 'darwin', routeProbes: [{ id: 'video_tab', ok: true }] }),
    getPolicyState: async () => ({
      activeSource: 'embedded',
      isLocalOverride: false,
      officialRevision: 2,
      policy: { revision: 2, routes: [{ id: 'preload_current', order: 10, auth: 'v5' }] },
    }),
    probeUpstream: async (spec) => ({
      ok: true,
      status: 200,
      host: new URL(spec.url).hostname,
      bodyKind: 'json',
      topKeys: ['code', 'data'],
      sample: '{"code":0}',
    }),
    testCandidatePolicy: async (policy) => (sandboxPass
      ? {
        ok: true,
        normalizedPolicy: policy,
        fingerprint: 'a'.repeat(64),
        shortFingerprint: 'a'.repeat(12),
        diff: { hasChanges: true, changedCount: 1, changes: [] },
        playback: { matchedRoute: 'video_tab', quality: '1080p', codec: 'h264', elapsedMs: 120 },
        routeResults: [],
      }
      : { ok: false, error: '沙盒试播无可用流', routeResults: [] }),
    submitCandidateDraft: (draft) => { submittedDrafts.push(draft); },
  });

  try {
    assert.equal(bridge.status().running, false);
    const started = await bridge.start();
    assert.equal(started.running, true);
    assert.equal(started.host, '127.0.0.1');
    assert.ok(started.port > 0);
    assert.equal(started.token.length, 64); // 256-bit hex

    // 1. Missing token -> 401
    const noAuth = await rawRequest({ port: started.port, path: '/v1/diagnostics' });
    assert.equal(noAuth.status, 401);

    // 2. Wrong token -> 401
    const badAuth = await rawRequest({
      port: started.port,
      path: '/v1/diagnostics',
      headers: { Authorization: `Bearer ${'0'.repeat(64)}` },
    });
    assert.equal(badAuth.status, 401);

    // 3. Cross-origin Origin header -> 403 even with valid token
    const csrf = await rawRequest({
      port: started.port,
      path: '/v1/diagnostics',
      headers: { Authorization: `Bearer ${started.token}`, Origin: 'https://evil.example.com' },
    });
    assert.equal(csrf.status, 403);

    // 4. Invalid Host header (DNS rebinding) -> 403 even with valid token
    const rebind = await rawRequest({
      port: started.port,
      path: '/v1/diagnostics',
      headers: { Authorization: `Bearer ${started.token}`, Host: 'rebind.attacker.com:1234' },
    });
    assert.equal(rebind.status, 403);

    // 5. Authorized GET /v1/diagnostics & GET /v1/policy
    const diag = await rawRequest({
      port: started.port,
      path: '/v1/diagnostics',
      headers: { Authorization: `Bearer ${started.token}` },
    });
    assert.equal(diag.status, 200);
    assert.equal(diag.json.ok, true);
    assert.equal(diag.json.diagnostics.routeProbes[0].id, 'video_tab');

    const pol = await rawRequest({
      port: started.port,
      path: '/v1/policy',
      headers: { Authorization: `Bearer ${started.token}` },
    });
    assert.equal(pol.status, 200);
    assert.ok(pol.json.schema.safeHosts.includes('fqnovel.com'));

    // 5b. Authorized POST /v1/upstream/probe works & returns sanitized probe summary
    const up = await rawRequest({
      port: started.port,
      method: 'POST',
      path: '/v1/upstream/probe',
      headers: { Authorization: `Bearer ${started.token}` },
      body: { url: 'https://api.example.org/play', method: 'GET', auth: 'none' },
    });
    assert.equal(up.status, 200);
    assert.equal(up.json.ok, true);
    assert.equal(up.json.host, 'api.example.org');

    // 6. Whitelist rejection on POST /v1/policy/test & /v1/policy/apply -> 400
    const badRoute = await rawRequest({
      port: started.port,
      method: 'POST',
      path: '/v1/policy/test',
      headers: { Authorization: `Bearer ${started.token}` },
      body: { routes: [{ id: 'video_tab', url: 'https://evil.example.com/steal' }] },
    });
    assert.equal(badRoute.status, 400);

    // 7. Sandbox failure on POST /v1/policy/apply -> 422 and no draft submitted
    sandboxPass = false;
    const failedApply = await rawRequest({
      port: started.port,
      method: 'POST',
      path: '/v1/policy/apply',
      headers: { Authorization: `Bearer ${started.token}` },
      body: { routes: [{ id: 'video_tab', order: 5, auth: 'player' }] },
    });
    assert.equal(failedApply.status, 422);
    assert.equal(submittedDrafts.length, 0);

    // 8. Verified sandbox pass on POST /v1/policy/apply -> 202 pending_confirmation draft
    sandboxPass = true;
    const okApply = await rawRequest({
      port: started.port,
      method: 'POST',
      path: '/v1/policy/apply',
      headers: { Authorization: `Bearer ${started.token}` },
      body: { routes: [{ id: 'video_tab', order: 5, auth: 'player' }], label: 'Agent 修复', diagnosis: '修复顺序' },
    });
    assert.equal(okApply.status, 202);
    assert.equal(okApply.json.status, 'pending_confirmation');
    assert.equal(submittedDrafts.length, 1);
    assert.equal(submittedDrafts[0].source, 'local-agent');
    assert.equal(submittedDrafts[0].sandboxVerified, true);

    // 9. Token rotation invalidates old token immediately
    const rotated = bridge.rotateToken();
    assert.notEqual(rotated.token, started.token);
    const staleRes = await rawRequest({
      port: started.port,
      path: '/v1/diagnostics',
      headers: { Authorization: `Bearer ${started.token}` },
    });
    assert.equal(staleRes.status, 401);
    const freshRes = await rawRequest({
      port: started.port,
      path: '/v1/diagnostics',
      headers: { Authorization: `Bearer ${rotated.token}` },
    });
    assert.equal(freshRes.status, 200);
  } finally {
    await bridge.stop();
    assert.equal(bridge.status().running, false);
  }
});
