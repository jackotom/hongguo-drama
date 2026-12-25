import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { createWorkerHandler, computeStrategyFingerprint } from './worker.mjs';

const require = createRequire(import.meta.url);
const desktopShare = require('../../src/native/strategy-share.js');

function createMemoryKv() {
  const map = new Map();
  return {
    async get(key, type) {
      if (!map.has(key)) return null;
      const val = map.get(key);
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, value) {
      map.set(key, String(value));
    },
    async delete(key) {
      map.delete(key);
    },
    async list({ prefix = '', limit = 1000 } = {}) {
      const keys = [];
      for (const name of map.keys()) {
        if (!prefix || name.startsWith(prefix)) keys.push({ name });
        if (keys.length >= limit) break;
      }
      return { keys, list_complete: true };
    },
  };
}

const OFFICIAL_PAYLOAD = {
  revision: 2,
  issuedAt: '2026-12-25T03:52:00.000Z',
  policy: {
    routes: [
      { id: 'preload_current', order: 10, enabled: true, auth: 'v5', field21: 369 },
      { id: 'video_tab', order: 20, enabled: true, auth: 'player' },
    ],
  },
};

function makeHandler() {
  return createWorkerHandler({
    fetchImpl: async () => new Response(JSON.stringify(OFFICIAL_PAYLOAD), { status: 200 }),
  });
}

test('worker SHA-256 fingerprint matches desktop strategy-share.js bit-for-bit including fractional field21', async () => {
  const routes = [
    { id: 'video_tab', auth: 'player', order: 20, values: { version_name: '7.4.3.32', version_code: '74332' } },
    { id: 'preload_current', order: 10, enabled: true, auth: 'v5', field21: 369.5 },
  ];
  const workerFp = await computeStrategyFingerprint(routes);
  const desktopFp = desktopShare.computeStrategyFingerprint({ routes });
  assert.equal(workerFp.fingerprint, desktopFp.fingerprint);
  assert.equal(workerFp.routes[0].field21, 369);

  // v2 custom route with public HTTPS + extract also matches bit-for-bit
  const v2Routes = [
    {
      id: 'custom_pub_1',
      order: 5,
      auth: 'none',
      method: 'GET',
      url: 'https://api.example.org/play',
      values: { vid: '{{vid}}' },
      extract: { playUrlPath: 'data.url', playHeaders: { referer: 'https://api.example.org/' } },
    },
  ];
  const workerV2Fp = await computeStrategyFingerprint(v2Routes);
  const desktopV2Fp = desktopShare.computeStrategyFingerprint({ routes: v2Routes });
  assert.equal(workerV2Fp.fingerprint, desktopV2Fp.fingerprint);

  // Worker rejects SSRF loopback/private IP and signed third-party routes
  await assert.rejects(() => computeStrategyFingerprint([
    { id: 'custom_ssrf', auth: 'none', url: 'https://127.0.0.1/secret' },
  ]));
  await assert.rejects(() => computeStrategyFingerprint([
    { id: 'custom_signed_3p', auth: 'v5', url: 'https://api.example.org/play' },
  ]));
});

test('GET/POST/dedup/rate-limit/security-reject/DELETE full lifecycle', async () => {
  const worker = makeHandler();
  const env = { STRATEGIES_KV: createMemoryKv(), ADMIN_TOKEN: 'secret-admin-token' };

  // 1. Initial GET returns official pack + empty community list
  const get1 = await worker.fetch(new Request('https://jaoktom.cv/api/strategies'), env);
  assert.equal(get1.status, 200);
  const data1 = await get1.json();
  assert.equal(data1.official.revision, 2);
  assert.deepEqual(data1.strategies, []);

  // 2. Reject malicious non-official host
  const badHost = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      summary: 'bad host',
      routes: [{ id: 'video_tab', order: 10, auth: 'player', url: 'https://evil.example.com/steal' }],
    }),
  }), env);
  assert.equal(badHost.status, 400);

  // 3. Reject protected query field override
  const badField = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      summary: 'bad field',
      routes: [{ id: 'video_tab', order: 10, auth: 'player', values: { device_id: '12345' } }],
    }),
  }), env);
  assert.equal(badField.status, 400);

  // 4. Reject duplicate of official pack -> 409
  const dupOfficial = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ summary: 'same as official', routes: OFFICIAL_PAYLOAD.policy.routes }),
  }), env);
  assert.equal(dupOfficial.status, 409);

  // 5. Valid new community strategy -> 201 and immediately visible in GET
  const goodRes = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      label: '<b>Claude 1080P</b> 策略',
      summary: '<script>alert(1)</script> 优先 video_tab 1080P',
      routes: [{ id: 'video_tab', order: 5, auth: 'player', enabled: true }],
      verifiedMeta: { matchedRoute: 'video_tab', quality: '1080p', codec: 'h264' },
    }),
  }), env);
  assert.equal(goodRes.status, 201);
  const created = await goodRes.json();
  assert.equal(created.ok, true);
  assert.ok(created.id.startsWith('st_'));

  const get2 = await worker.fetch(new Request('https://jaoktom.cv/api/strategies'), env);
  const data2 = await get2.json();
  assert.equal(data2.strategies.length, 1);
  assert.equal(data2.strategies[0].id, created.id);
  assert.equal(data2.strategies[0].label, 'b Claude 1080P /b 策略');
  assert.ok(!data2.strategies[0].label.includes('<b>'));
  assert.ok(!data2.strategies[0].summary.includes('<script>'));

  // 6. Duplicate community strategy -> 409 reporting label
  const dupComm = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
    body: JSON.stringify({
      summary: 'duplicate',
      routes: [{ id: 'video_tab', order: 5, auth: 'player' }],
    }),
  }), env);
  assert.equal(dupComm.status, 409);
  const dupCommBody = await dupComm.json();
  assert.equal(dupCommBody.existing.label, data2.strategies[0].label);

  // 7. Rate limit enforces max 5 actual uploads/hour per IP (409 duplicates do not consume quota; already made 1 actual 201 from 1.2.3.4)
  for (let i = 0; i < 4; i += 1) {
    const r = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({
        label: `策略 ${i}`,
        summary: i === 0 ? '' : `strat ${i}`,
        routes: [{ id: 'player_b', order: 10 + i, auth: 'v5', field21: 370 + i }],
      }),
    }), env);
    assert.equal(r.status, 201);
  }
  const getAfterBatch = await (await worker.fetch(new Request('https://jaoktom.cv/api/strategies'), env)).json();
  const labelOnlyEntry = getAfterBatch.strategies.find(item => item.label === '策略 0');
  assert.equal(labelOnlyEntry?.summary, '');
  const rlBlocked = await worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      summary: 'over limit',
      routes: [{ id: 'player_a', order: 99, auth: 'v5' }],
    }),
  }), env);
  assert.equal(rlBlocked.status, 429);

  // Concurrent uploads from different IPs write independent KV keys without overwriting each other
  const [concA, concB] = await Promise.all([
    worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.1' },
      body: JSON.stringify({ label: '并发A', routes: [{ id: 'model_0', order: 1, auth: 'v5' }] }),
    }), env),
    worker.fetch(new Request('https://jaoktom.cv/api/strategies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.2' },
      body: JSON.stringify({ label: '并发B', routes: [{ id: 'model_1', order: 2, auth: 'v5' }] }),
    }), env),
  ]);
  assert.equal(concA.status, 201);
  assert.equal(concB.status, 201);
  const afterConc = await (await worker.fetch(new Request('https://jaoktom.cv/api/strategies'), env)).json();
  assert.ok(afterConc.strategies.some(s => s.label === '并发A'));
  assert.ok(afterConc.strategies.some(s => s.label === '并发B'));

  // 8. Admin DELETE rejects bad token, accepts valid token
  const unauthDel = await worker.fetch(new Request(`https://jaoktom.cv/api/strategies/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer wrong' },
  }), env);
  assert.equal(unauthDel.status, 401);

  const okDel = await worker.fetch(new Request(`https://jaoktom.cv/api/strategies/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer secret-admin-token' },
  }), env);
  assert.equal(okDel.status, 200);
  const delBody = await okDel.json();
  assert.equal(delBody.deleted, created.id);
});
