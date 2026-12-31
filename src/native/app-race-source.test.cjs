const assert = require('node:assert/strict');
const { test } = require('node:test');
const { gunzipSync } = require('node:zlib');
const sourcePolicy = require('./source-policy');
const {
  createHostPicker,
  createSpareDevicePool,
  createAppRaceSource,
} = require('./app-race-source');

test('hostPicker prioritizes fastest winner and demotes cooling hosts', () => {
  let clock = 1000;
  const picker = createHostPicker({
    edgeHosts: ['h1.fqnovel.com', 'h2.fqnovel.com', 'h3.fqnovel.com'],
    baseCooldownMs: 10000,
    now: () => clock,
  });

  assert.deepEqual(picker.order('player'), ['h1.fqnovel.com', 'h2.fqnovel.com', 'h3.fqnovel.com']);
  picker.markBad('h1.fqnovel.com');
  assert.equal(picker.order('player')[2], 'h1.fqnovel.com');

  picker.markGood('h3.fqnovel.com', 120);
  assert.equal(picker.order('player')[0], 'h3.fqnovel.com');

  clock += 15000;
  // Cooldown expired; h3 still leads as lastWinner.
  assert.equal(picker.order('player')[0], 'h3.fqnovel.com');
});

test('spareDevicePool rotates away from cooled device and respects maxDevices', async () => {
  let clock = 10000;
  let seq = 0;
  const pool = createSpareDevicePool({
    registerDevice: async () => {
      seq += 1;
      return { device_id: `1000${seq}`, iid: `2000${seq}`, cdid: `00000000-0000-4000-8000-00000000000${seq}` };
    },
    maxDevices: 2,
    registerPacingMs: 1000,
    cooldownMs: 30000,
    now: () => clock,
  });

  const first = await pool.acquire();
  assert.equal(first.slotIndex, 0);
  pool.markBad(0, { hard: true });

  clock += 2000;
  const second = await pool.acquire();
  assert.equal(second.slotIndex, 1);
  assert.equal(pool.size(), 2);

  // When both are cooled and maxDevices reached, falls back without registering a 3rd.
  pool.markBad(1, { hard: true });
  clock += 5000;
  const third = await pool.acquire();
  assert.equal(pool.size(), 2);
  assert.ok(third.slotIndex === 0 || third.slotIndex === 1);
});

test('appRaceSource hedges slow primary, aborts loser, and remembers winning route/host', async () => {
  let regSeq = 0;
  const abortedWaves = [];
  const calls = [];

  const race = createAppRaceSource({
    edgeHosts: ['slow.fqnovel.com', 'fast.fqnovel.com', 'third.fqnovel.com'],
    preloadHosts: ['slow.snssdk.com', 'fast.fqnovel.com'],
    routeKinds: ['preload', 'video_tab', 'player'],
    hedgeDelaysMs: [0, 30, 200],
    registerPacingMs: 0,
    registerDevice: async () => {
      regSeq += 1;
      return { device_id: `100${regSeq}`, iid: `200${regSeq}`, cdid: `00000000-0000-4000-8000-00000000000${regSeq}` };
    },
    buildRaceRequest: (kind, identity, vid, _ct, host) => ({
      url: `https://${host}/${kind}?vid=${vid}&did=${identity.device_id}`,
      method: kind === 'video_tab' ? 'GET' : 'POST',
      headers: {},
      body: null,
    }),
    requestJson: (url, _opts, _deadline, signal) => new Promise((resolve, reject) => {
      calls.push(url);
      if (url.includes('slow.snssdk.com')) {
        signal.addEventListener('abort', () => {
          abortedWaves.push(url);
          reject(Object.assign(new Error('aborted'), { code: 'ERR_CANCELED' }));
        }, { once: true });
        return;
      }
      setTimeout(() => {
        if (signal.aborted) return;
        resolve({
          code: 0,
          data: {
            '1004': {
              '123456': {
                video_model: { video_list: { v1: { main_url: 'https://v.fqnovelvod.com/ok.mp4' } } },
              },
            },
          },
        });
      }, 15);
    }),
    resolveAppPlayModel: async (_model, vid) => ({
      url: 'https://v.fqnovelvod.com/ok.mp4',
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const res1 = await race.fetchAppRacePlayUrl('123456');
  assert.equal(res1.url, 'https://v.fqnovelvod.com/ok.mp4');
  assert.equal(res1.sourceProvider, 'app_race');
  assert.equal(res1.raceRoute, 'video_tab');
  assert.equal(abortedWaves.length, 1);
  assert.ok(abortedWaves[0].includes('slow.snssdk.com'));

  // Second call (bypassing model cache) should go straight to the remembered winning route (video_tab) first.
  const callsBefore = calls.length;
  const res2 = await race.fetchAppRacePlayUrl('123456', { bypassCache: true });
  assert.equal(res2.raceRoute, 'video_tab');
  assert.ok(calls[callsBefore].includes('/video_tab?'));
});

test('appRaceSource fast-fails immediately into wave 2 on EMPTY_RESPONSE', async () => {
  let regSeq = 0;
  const calls = [];
  const race = createAppRaceSource({
    edgeHosts: ['bad.fqnovel.com', 'good.fqnovel.com'],
    preloadHosts: ['bad.snssdk.com'],
    routeKinds: ['preload', 'player'],
    hedgeDelaysMs: [0, 5000],
    registerPacingMs: 0,
    registerDevice: async () => {
      regSeq += 1;
      return { device_id: `300${regSeq}`, iid: `400${regSeq}`, cdid: `00000000-0000-4000-8000-00000000000${regSeq}` };
    },
    buildRaceRequest: (kind, identity, vid, _ct, host) => ({
      url: `https://${host}/${kind}?vid=${vid}&did=${identity.device_id}`,
      method: 'POST',
      headers: {},
      body: null,
    }),
    requestJson: async (url) => {
      calls.push(url);
      if (url.includes('bad.snssdk.com')) {
        throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE', status: 200 });
      }
      return {
        code: 0,
        data: { '1004': { '999': { video_model: { video_list: { v1: {} } } } } },
      };
    },
    resolveAppPlayModel: async (_model, vid) => ({
      url: 'https://v.fqnovelvod.com/fast.mp4',
      codec: 'hevc',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const started = Date.now();
  const res = await race.fetchAppRacePlayUrl('999');
  assert.equal(res.url, 'https://v.fqnovelvod.com/fast.mp4');
  assert.ok(Date.now() - started < 1000, 'should fast-fail immediately without waiting 5s hedge delay');
  assert.equal(calls.length, 2);
});

test('appRaceSource caches sibling models from batchVids so subsequent episodes skip network', async () => {
  let networkCalls = 0;
  const race = createAppRaceSource({
    edgeHosts: ['fast.fqnovel.com'],
    preloadHosts: ['fast.snssdk.com'],
    routeKinds: ['preload'],
    registerDevice: async () => ({
      device_id: '5001',
      iid: '6001',
      cdid: '00000000-0000-4000-8000-000000000001',
    }),
    buildRaceRequest: (kind, identity, vid, _ct, host, batchVids) => ({
      url: `https://${host}/${kind}?vids=${(batchVids || [vid]).join(',')}`,
      method: 'POST',
      headers: {},
      body: null,
    }),
    requestJson: async () => {
      networkCalls += 1;
      return {
        code: 0,
        data: {
          '1004': {
            '101': { video_model: { video_id: 'v101', video_list: { a: {} } } },
            '102': { video_model: { video_id: 'v102', video_list: { a: {} } } },
            '103': { video_model: { video_id: 'v103', video_list: { a: {} } } },
          },
        },
      };
    },
    resolveAppPlayModel: async (model, vid) => ({
      url: `https://v.fqnovelvod.com/${model.video_id}.mp4`,
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const r1 = await race.fetchAppRacePlayUrl('101', { batchVids: ['101', '102', '103'] });
  const r2 = await race.fetchAppRacePlayUrl('102');
  const r3 = await race.fetchAppRacePlayUrl('103');

  assert.equal(networkCalls, 1);
  assert.equal(r1.url, 'https://v.fqnovelvod.com/v101.mp4');
  assert.equal(r2.url, 'https://v.fqnovelvod.com/v102.mp4');
  assert.equal(r2.raceBatchHit, true);
  assert.equal(r3.url, 'https://v.fqnovelvod.com/v103.mp4');
  assert.equal(r3.raceBatchHit, true);
});

test('appRaceSource coalesces concurrent sibling episode requests onto one in-flight batch call', async () => {
  let networkCalls = 0;
  const routesUsed = [];
  const race = createAppRaceSource({
    edgeHosts: ['fast.fqnovel.com'],
    preloadHosts: ['fast.snssdk.com'],
    routeKinds: ['video_tab', 'preload'],
    hedgeDelaysMs: [0, 5000],
    registerDevice: async () => ({
      device_id: '7001',
      iid: '8001',
      cdid: '00000000-0000-4000-8000-000000000001',
    }),
    buildRaceRequest: (kind, identity, vid, _ct, host, batchVids) => {
      routesUsed.push(kind);
      return {
        url: `https://${host}/${kind}?vids=${(batchVids || [vid]).join(',')}`,
        method: 'POST',
        headers: {},
        body: null,
      };
    },
    requestJson: async () => {
      networkCalls += 1;
      await new Promise(r => setTimeout(r, 30));
      return {
        code: 0,
        data: {
          '1004': {
            '201': { video_model: { video_id: 'v201', video_list: { a: {} } } },
            '202': { video_model: { video_id: 'v202', video_list: { a: {} } } },
            '203': { video_model: { video_id: 'v203', video_list: { a: {} } } },
          },
        },
      };
    },
    resolveAppPlayModel: async (model, vid) => ({
      url: `https://v.fqnovelvod.com/${model.video_id}.mp4`,
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const [r1, r2, r3] = await Promise.all([
    race.fetchAppRacePlayUrl('201', { batchVids: ['201', '202', '203'] }),
    race.fetchAppRacePlayUrl('202', { batchVids: ['202', '203'] }),
    race.fetchAppRacePlayUrl('203'),
  ]);

  assert.equal(networkCalls, 1);
  assert.equal(routesUsed[0], 'preload', 'batch request should prioritize batch-capable route over video_tab');
  assert.equal(r1.url, 'https://v.fqnovelvod.com/v201.mp4');
  assert.equal(r2.url, 'https://v.fqnovelvod.com/v202.mp4');
  assert.equal(r2.raceBatchHit, true);
  assert.equal(r3.url, 'https://v.fqnovelvod.com/v203.mp4');
  assert.equal(r3.raceBatchHit, true);
});

test('appRaceSource cools down EMPTY_RESPONSE batch routes so subsequent batch calls start with healthy video_tab', async () => {
  let clock = 1000;
  let regSeq = 0;
  const routesUsed = [];
  const race = createAppRaceSource({
    edgeHosts: ['h1.fqnovel.com', 'h2.fqnovel.com', 'h3.fqnovel.com'],
    preloadHosts: ['p1.snssdk.com'],
    routeKinds: ['preload', 'player', 'video_tab'],
    hedgeDelaysMs: [0, 5000, 5000],
    registerPacingMs: 0,
    routeCooldownMs: 60000,
    now: () => clock,
    registerDevice: async () => {
      regSeq += 1;
      return { device_id: `900${regSeq}`, iid: `910${regSeq}`, cdid: `00000000-0000-4000-8000-00000000000${regSeq}` };
    },
    buildRaceRequest: (kind, identity, vid, _ct, host) => {
      routesUsed.push(kind);
      return { url: `https://${host}/${kind}?vid=${vid}`, method: kind === 'video_tab' ? 'GET' : 'POST', headers: {}, body: null };
    },
    requestJson: async (url) => {
      if (url.includes('/preload?') || url.includes('/player?')) {
        throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE', status: 200 });
      }
      const vid = new URL(url).searchParams.get('vid');
      return { code: 0, data: { '1004': { [vid]: { video_model: { video_id: `v${vid}`, video_list: { a: {} } } } } } };
    },
    resolveAppPlayModel: async (model, vid) => ({
      url: `https://v.fqnovelvod.com/${model.video_id}.mp4`,
      codec: 'hevc',
      width: 1920,
      height: 1080,
      quality: '1080p',
      vid,
    }),
  });

  const r1 = await race.fetchAppRacePlayUrl('301', { batchVids: ['301', '302'] });
  assert.equal(r1.raceRoute, 'video_tab');
  const countBefore = routesUsed.length;

  clock += 1000;
  const r2 = await race.fetchAppRacePlayUrl('302', { batchVids: ['302', '303'] });
  assert.equal(r2.raceRoute, 'video_tab');
  assert.equal(routesUsed[countBefore], 'video_tab', 'should skip cooling preload/player and start directly on video_tab');
});

test('source policy updates apply immediately to race order, fields, auth and cached models', async () => {
  const calls = [];
  const race = createAppRaceSource({
    edgeHosts: ['api5-normal-sinfonlinea.fqnovel.com', 'api5-normal-sinfonlineb.fqnovel.com'],
    preloadHosts: ['reading.snssdk.com'],
    hedgeDelaysMs: [0, 5000, 5000],
    registerPacingMs: 0,
    registerDevice: async () => ({
      device_id: '9001', iid: '9101', cdid: '00000000-0000-4000-8000-000000000009',
    }),
    requestJson: async (url, options) => {
      calls.push({ url, method: options.method, headers: options.headers, body: options.data });
      return { code: 0, data: { '1004': { '555': { video_model: { video_id: 'v555' } } } } };
    },
    resolveAppPlayModel: async (_model, vid) => ({
      url: 'https://v.fqnovelvod.com/555.mp4',
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });
  try {
    sourcePolicy.setPolicy(sourcePolicy.normalizePolicy({
      revision: 2,
      routes: [
        { id: 'video_tab', enabled: false }, { id: 'player_b', enabled: false },
        { id: 'player_a', enabled: false }, { id: 'model_0', enabled: false },
        { id: 'model_1', enabled: false }, { id: 'legacy', enabled: false },
        {
          id: 'preload_current', order: 0, auth: 'v5',
          url: 'https://reading.snssdk.com/novel/player/multi_video_model/preload/v1',
          values: { version_code: '75555', version_name: '7.5.5.55' },
          body: { 'biz_param.device_level': 4 },
        },
      ],
    }));
    const first = await race.fetchAppRacePlayUrl('555');
    assert.equal(first.raceRoute, 'preload_current');
    const firstUrl = new URL(calls[0].url);
    assert.equal(firstUrl.hostname, 'reading.snssdk.com');
    assert.equal(firstUrl.searchParams.get('version_code'), '75555');
    assert.equal(JSON.parse(gunzipSync(calls[0].body)).biz_param.device_level, 4);
    assert.ok(calls[0].headers['x-medusa']);

    sourcePolicy.setPolicy(sourcePolicy.normalizePolicy({
      revision: 3,
      routes: [
        { id: 'preload_current', enabled: false },
        { id: 'player_b', enabled: false }, { id: 'player_a', enabled: false },
        { id: 'model_0', enabled: false }, { id: 'model_1', enabled: false },
        { id: 'legacy', enabled: false },
        {
          id: 'video_tab', order: 0, auth: 'v5',
          url: 'https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/',
          values: { version_code: '76666', version_name: '7.6.6.66' },
        },
      ],
    }));
    const before = calls.length;
    const second = await race.fetchAppRacePlayUrl('555');
    assert.equal(second.raceRoute, 'video_tab');
    assert.equal(second.raceBatchHit, undefined, 'policy revision change must invalidate cached models');
    const secondUrl = new URL(calls[before].url);
    assert.equal(secondUrl.pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.equal(secondUrl.searchParams.get('version_code'), '76666');
    assert.ok(calls[before].headers['x-medusa'], 'policy revision > 1 must activate current V5 video_tab auth');
  } finally {
    sourcePolicy.setPolicy(null);
  }
});


test('race uses one single-episode fallback only after every planned request returned empty', async () => {
  const singlePath = '/reading/bookapi/video_tab/video_model/v1/';
  const run = async (refuse = false) => {
    const calls = [];
    let regSeq = 0;
    const race = createAppRaceSource({
      registerPacingMs: 0,
      registerDevice: async () => {
        regSeq += 1;
        return { device_id: String(1000 + regSeq), iid: String(2000 + regSeq), cdid: 'fixture' };
      },
      requestJson: async (url, options, deadline) => {
        const parsed = new URL(url);
        calls.push({ path: parsed.pathname, deviceId: parsed.searchParams.get('device_id'), deadline });
        if (parsed.pathname === singlePath) return { code: 0, data: { video_model: JSON.stringify({ vid: '101' }) } };
        if (refuse && calls.length === 1) return { code: 403 };
        throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
      },
      resolveAppPlayModel: async model => ({ url: 'https://example.com/' + model.vid }),
    });
    const fetch = race.fetchAppRacePlayUrl('101');
    if (refuse || sourcePolicy.getPolicy().revision > 1) {
      await assert.rejects(fetch);
      assert.equal(calls.some(call => call.path === singlePath), false);
    } else {
      const result = await fetch;
      assert.equal(result.url, 'https://example.com/101');
      assert.equal(result.raceRoute, 'single_tab');
      assert.equal(calls.length, 4);
      assert.equal(calls.at(-1).path, singlePath);
      assert.equal(calls.at(-1).deadline, calls[0].deadline);
      assert.equal(calls.at(-1).deviceId, calls[1].deviceId, 'should prefer non-video_tab device not marked bad');
    }
  };
  await run();
  await run(true);
  try {
    sourcePolicy.setPolicy({ revision: 2, routes: [{ id: 'video_tab', enabled: false }] });
    await run();
  } finally { sourcePolicy.setPolicy(null); }
});

test('single-episode fallback caches current vid and short-circuits next episodes without draining device pool', async () => {
  const singlePath = '/reading/bookapi/video_tab/video_model/v1/';
  const calls = [];
  let registrations = 0;
  let singleShouldFail = false;
  let currentNow = 100000;
  const race = createAppRaceSource({
    now: () => currentNow,
    registerPacingMs: 0,
    routeCooldownMs: 60000,
    registerDevice: async () => {
      registrations += 1;
      return { device_id: String(2000 + registrations), iid: String(3000 + registrations), cdid: 'fixture' };
    },
    requestJson: async (url) => {
      const parsed = new URL(url);
      const vid = parsed.searchParams.get('video_id') || 'unknown';
      calls.push({ path: parsed.pathname, vid });
      if (parsed.pathname === singlePath) {
        if (singleShouldFail) throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
        return { code: 0, data: { video_model: JSON.stringify({ vid }) } };
      }
      throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE' });
    },
    resolveAppPlayModel: async model => ({ url: 'https://example.com/' + model.vid }),
  });

  // First episode probes 3 normal routes, then recovers on single_tab.
  const ep1 = await race.fetchAppRacePlayUrl('101');
  assert.equal(ep1.raceRoute, 'single_tab');
  assert.equal(calls.length, 4);
  const regsAfterEp1 = registrations;

  // Re-fetching ep1 hits model cache with zero network calls.
  const ep1Cached = await race.fetchAppRacePlayUrl('101');
  assert.equal(ep1Cached.raceBatchHit, true);
  assert.equal(calls.length, 4);

  // Subsequent episodes within cooldown go straight to single_tab without 3 empty probes or device churn.
  for (const nextVid of ['102', '103', '104']) {
    const before = calls.length;
    const res = await race.fetchAppRacePlayUrl(nextVid);
    assert.equal(res.raceRoute, 'single_tab');
    assert.equal(res.url, 'https://example.com/' + nextVid);
    assert.equal(calls.length - before, 1, 'should issue only 1 single_tab call during cooldown');
    assert.equal(calls.at(-1).path, singlePath);
  }
  assert.equal(registrations, regsAfterEp1, 'device pool should stay healthy with no extra registrations');

  // Once cooldown expires, normal probing resumes.
  currentNow += 61000;
  const beforeExpiry = calls.length;
  const ep5 = await race.fetchAppRacePlayUrl('105');
  assert.equal(ep5.raceRoute, 'single_tab');
  assert.equal(calls.length - beforeExpiry, 4);
});
