// Offline background refresh regression checks: no app data or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const source = path.resolve(__dirname, '../main.js'), req = createRequire(source);

function load(sid, { partial = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-history-'));
  const handlers = {}, app = new EventEmitter(), queries = [];
  const current = { series_id: sid, series_title: '春日来信第二季', total: 1, episodes: [{ vid_index: 1, vid: 'one' }] };
  const id = season => sid.startsWith('xifan:') ? `xifan:1:${season}` : sid.startsWith('hema:') ? `hema:${season}` : `100000${season}`;
  const fourth = { series_id: id(4), series_title: '春日来信第四季', total: 1, episodes: [{ vid_index: 1 }] };
  let playback = { [sid]: { watched: true, vid_index: 1, currentTime: 3, updatedAt: 1, lastSequelCheckAt: 1 } };
  Object.assign(app, { getVersion: () => 'test', getPath: () => dir, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }) });
  const electron = { app, ipcMain: { handle: (name, fn) => handlers[name] = fn }, protocol: { registerSchemesAsPrivileged() {} } };
  const search = origin => async keyword => {
    queries.push([origin, keyword]);
    if (partial && keyword.includes('第三季')) return { success: false, error: 'fixture offline' };
    return { success: true, results: keyword.includes('第三季') ? [{ series_id: id(3), series_title: '春日来信第三季' }] : [] };
  };
  const store = { getSettings: () => ({}), getPlayback: () => structuredClone(playback),
    savePlayback: next => { playback = structuredClone(next); },
    updatePlayback: updater => { const next = structuredClone(playback); const result = updater(next); playback = next; return result; },
    saveSeries() {} };
  const hongguoSearch = { searchHongguo: async keyword => {
    const result = await search('hongguo')(keyword);
    if (!result.success) throw new Error(result.error || 'fixture offline');
    return { results: result.results || [], total: (result.results || []).length, page: 1, totalPages: 1, hasMore: false };
  } };
  const overrides = { electron, './src/store': store, './src/native/hongguo': { fetchEpisodeList: async () => current }, './src/native/hongguo-search': hongguoSearch,
    './src/native/hongguo-app-search': { searchApp: async () => { throw new Error('fixture App search unavailable'); } },
    './src/native/hongguo-app-new': { searchNewReleasesDetailed: async () => ({ results: [], partial: false }) },
    './src/native/xifan': { search: search('xifan') }, './src/native/hema': { search: search('hema') } };
  const context = vm.createContext({ require: name => overrides[name] || req(name), __dirname: path.dirname(source), process, console: { log() {}, warn() {}, error() {} }, Buffer, URL, Response, Request, Headers, AbortController, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(source, 'utf8'), context, { filename: source });
  require('./fixtures/trusted-ipc.cjs')(context, handlers);
  context.fixture = [current, fourth]; vm.runInContext('seriesRegistry = fixture', context);
  return { queries, run: () => handlers['refresh-watch-history']({}), record: () => playback[sid], cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

for (const [sourceName, sid] of [['hongguo', '1000002'], ['xifan', 'xifan:1:2'], ['hema', 'hema:2']]) test(`background ${sourceName} refresh fills next missing season with bounded same-source searches`, async () => {
  const h = load(sid);
  try {
    const result = await h.run();
    assert.equal(result.checked, 1); assert.equal(result.failed, 0);
    assert.equal(h.queries.length, 3, 'base plus at most two supplemental queries');
    assert.ok(h.queries.every(([source]) => source === sourceName));
    assert.ok(h.queries.some(([, keyword]) => keyword === '春日来信第三季'));
    assert.deepEqual(h.record().sequels.map(row => row.series_title), ['春日来信第三季', '春日来信第四季']);
  } finally { h.cleanup(); }
});

for (const sid of ['custom:fixture:2', 'unknown:2']) test(`background refresh skips unsupported sequel sources: ${sid}`, async () => {
  const h = load(sid);
  try { const result = await h.run(); assert.equal(result.checked, 1); assert.deepEqual(h.queries, []); assert.equal(h.record().lastCheckError, ''); }
  finally { h.cleanup(); }
});

test('partial background sequel lookup keeps local candidates and exposes incomplete check', async () => {
  const h = load('1000002', { partial: true });
  try {
    const result = await h.run(); assert.equal(result.checked, 1); assert.equal(result.failed, 1);
    assert.match(h.record().lastCheckError, /续作检查.*未完成/);
    assert.equal(h.record().lastSequelCheckAt, 1, 'partial result must not become a successful 24-hour checkpoint');
    assert.deepEqual(h.record().sequels.map(row => row.series_title), ['春日来信第四季']);
  } finally { h.cleanup(); }
});

test('history episode check does not re-inflate dismissed series or fail on main store 32 MB limit and clears stale limit errors', async () => {
  const { createHistoryService } = require('../src/native/history-service');
  const watchHistory = require('../src/native/watch-history');
  const seriesSearch = require('../src/native/series-search');
  const handlers = {};
  const registry = [
    {
      series_id: '2000001',
      series_title: '已移除测试剧',
      cover: 'https://example.com/c1.jpg',
      total: 10,
      episodes: [],
      dismissed: true,
      forgotten: true,
    },
    {
      series_id: '2000002',
      series_title: '主库满载测试剧',
      cover: 'https://example.com/c2.jpg',
      total: 10,
      episodes: Array.from({ length: 10 }, (_, i) => ({ vid: `v${i + 1}`, vid_index: i + 1 })),
      dismissed: false,
      forgotten: false,
    },
  ];
  let playback = {
    '2000001': {
      watched: true,
      vid_index: 5,
      currentTime: 20,
      updatedAt: 1000,
      knownTotal: 10,
      acknowledgedTotal: 10,
      lastCheckedAt: 1,
      lastEpisodeCheckError: '本地记录超过 32 MB 上限，请清理旧任务或剧库后重试',
      lastCheckError: '本地记录超过 32 MB 上限，请清理旧任务或剧库后重试',
    },
    '2000002': {
      watched: true,
      vid_index: 3,
      currentTime: 10,
      updatedAt: 900,
      knownTotal: 10,
      acknowledgedTotal: 10,
      lastCheckedAt: 1,
    },
  };
  let upsertCalls = 0;
  let saveCalls = 0;
  const service = createHistoryService({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    watchHistory,
    seriesSearch,
    store: {
      getPlayback: () => structuredClone(playback),
      updatePlayback: updater => {
        const next = structuredClone(playback);
        const res = updater(next);
        playback = next;
        return res;
      },
    },
    hongguo: {
      fetchEpisodeList: async sid => ({
        series_id: sid,
        series_title: sid === '2000001' ? '已移除测试剧' : '主库满载测试剧',
        episodes: Array.from({ length: 12 }, (_, i) => ({ vid: `${sid}-${i + 1}`, vid_index: i + 1 })),
      }),
    },
    Notification: null,
    getSettings: () => ({ watch_sequels_enabled: false }),
    getSeriesRegistry: () => registry,
    upsertSeriesRegistry: () => {
      upsertCalls++;
      throw Object.assign(new Error('本地记录超过 32 MB 上限，请清理旧任务或剧库后重试'), { code: 'STORE_TOO_LARGE' });
    },
    saveSeriesRegistry: () => {
      saveCalls++;
    },
    searchAtSource: async () => ({ success: true, results: [] }),
    send: () => {},
    safeErrorText: msg => String(msg || ''),
    onNotificationClick: () => {},
  });

  // Reading rows immediately clears stale 32 MB errors from previous versions and schedules re-check.
  const initialRows = service.rows();
  assert.equal(initialRows.find(r => r.series_id === '2000001').lastEpisodeCheckError, '');
  assert.equal(playback['2000001'].lastEpisodeCheckError, '');
  assert.equal(playback['2000001'].lastCheckedAt, 0);

  // Checking dismissed/forgotten series updates total & playback without re-inflating episodes or calling upsertSeriesRegistry.
  const dismissedResult = await handlers['check-watch-history-item']({}, '2000001');
  assert.equal(dismissedResult.success, true);
  assert.equal(dismissedResult.failed, 0);
  assert.equal(upsertCalls, 0);
  assert.equal(saveCalls, 1);
  assert.deepEqual(registry[0].episodes, []);
  assert.equal(registry[0].total, 12);
  assert.equal(registry[0].dismissed, true);
  assert.equal(registry[0].forgotten, true);
  assert.equal(playback['2000001'].knownTotal, 12);
  assert.equal(playback['2000001'].unreadEpisodes, 2);
  assert.equal(playback['2000001'].lastEpisodeCheckError, '');

  // Main store STORE_TOO_LARGE during active series sync must not fail playback episode check.
  const activeResult = await handlers['check-watch-history-item']({}, '2000002');
  assert.equal(activeResult.success, true);
  assert.equal(activeResult.failed, 0);
  assert.equal(upsertCalls, 1);
  assert.equal(playback['2000002'].knownTotal, 12);
  assert.equal(playback['2000002'].unreadEpisodes, 2);
  assert.equal(playback['2000002'].lastEpisodeCheckError, '');
});

for (const [label, manual, expected] of [['manual check runs past the 90 s budget', true, 6], ['background check stops at the 90 s budget', false, 2]]) test(label, async t => {
  const { createHistoryService } = require('../src/native/history-service');
  let now = 1_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const handlers = {};
  const registry = Array.from({ length: 6 }, (_, i) => ({ series_id: `300000${i}`, series_title: `预算剧${'甲乙丙丁戊己'[i]}`, total: 1, episodes: [{ vid_index: 1 }] }));
  const playback = Object.fromEntries(registry.map(item => [item.series_id, { watched: true, vid_index: 1, currentTime: 1, updatedAt: 1 }]));
  const service = createHistoryService({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    watchHistory: require('../src/native/watch-history'),
    seriesSearch: require('../src/native/series-search'),
    store: { getPlayback: () => structuredClone(playback), updatePlayback: updater => updater(playback) },
    // Each fetch costs 50 s of fake time, so the second one exhausts the budget.
    hongguo: { fetchEpisodeList: async sid => { now += 50_000; return registry.find(item => item.series_id === sid); } },
    getSettings: () => ({ watch_sequels_enabled: false }),
    getSeriesRegistry: () => registry,
    upsertSeriesRegistry() {}, saveSeriesRegistry() {}, send() {}, safeErrorText: text => text,
  });
  const result = manual ? await handlers['refresh-watch-history']({}) : await service.refresh();
  assert.equal(result.checked, expected);
  assert.equal(result.remaining, 6 - expected);
});

