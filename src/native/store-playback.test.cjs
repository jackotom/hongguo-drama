const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const store = require('../store');

function fixture(t, name, initial = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `hongguo-store-${name}-`));
  const file = path.join(directory, 'data.json');
  fs.writeFileSync(file, JSON.stringify(initial));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return {
    directory,
    file,
    playback: path.join(directory, 'data.playback.json'),
    series: path.join(directory, 'data.series.json'),
  };
}

test('legacy playback migrates to a small file and later progress saves leave the main store untouched', t => {
  const f = fixture(t, 'playback', {
    settings: { root: '/fixture' },
    tasks: [{ id: 'download' }],
    playback: { series: { episode: 3, time: 42 } },
  });
  store.init(f.file);
  assert.deepEqual(store.getPlayback(), { series: { episode: 3, time: 42 } });
  assert.equal(fs.existsSync(f.playback), true);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'playback'), false);

  const before = fs.readFileSync(f.file, 'utf8');
  store.savePlayback({ series: { episode: 4, time: 12 } });
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.playback, 'utf8')), { series: { episode: 4, time: 12 } });

  store.init(f.file);
  assert.deepEqual(store.getPlayback(), { series: { episode: 4, time: 12 } });
  store.saveSettings({ root: '/new' });
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'playback'), false);
});

test('oversized local records fail without replacing the previous durable data', t => {
  const f = fixture(t, 'limit', { settings: { root: '/keep' }, tasks: [] });
  store.init(f.file, { maxBytes: 256, playbackMaxBytes: 256 });
  const before = fs.readFileSync(f.file, 'utf8');
  assert.throws(() => store.saveSettings({ root: '/new', payload: 'x'.repeat(1024) }), {
    code: 'STORE_TOO_LARGE',
  });
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
  assert.equal(store.getSettings().root, '/keep');
  assert.throws(() => store.savePlayback({ payload: 'x'.repeat(1024) }), {
    code: 'STORE_TOO_LARGE',
  });
});

test('failed playback writes keep disk and memory at the durable snapshot and report once', t => {
  const f = fixture(t, 'playback-failure', { settings: {}, tasks: [] });
  fs.writeFileSync(f.playback, JSON.stringify({ series: { episode: 1 } }));
  store.init(f.file, { playbackMaxBytes: 64 });
  const errors = [];
  store.setErrorHandler(error => errors.push(error));
  const playback = store.getPlayback();
  playback.series = { episode: 2, payload: 'x'.repeat(100) };
  assert.throws(() => store.savePlayback(playback), { code: 'STORE_TOO_LARGE' });
  assert.deepEqual(JSON.parse(fs.readFileSync(f.playback, 'utf8')), { series: { episode: 1 } });
  assert.deepEqual(store.getPlayback(), { series: { episode: 1 } });
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /播放进度保存失败|超过/);
});

test('playback updates merge from the newest durable map instead of overwriting a stale snapshot', t => {
  const f = fixture(t, 'update', { settings: {}, tasks: [] });
  store.init(f.file);
  store.savePlayback({ existing: { position: 1 } });
  store.updatePlayback(map => { map.first = { position: 2 }; });
  store.updatePlayback(map => { map.second = { position: 3 }; });
  assert.deepEqual(JSON.parse(fs.readFileSync(f.playback, 'utf8')), {
    existing: { position: 1 },
    first: { position: 2 },
    second: { position: 3 },
  });
});

test('newer playback written by an older version is merged back after re-upgrade', t => {
  const f = fixture(t, 'merge', {
    settings: {},
    tasks: [],
    playback: {
      series: { episode: 8, updatedAt: 300 },
      legacyOnly: { episode: 2, updatedAt: 100 },
    },
  });
  fs.writeFileSync(f.playback, JSON.stringify({
    series: { episode: 7, updatedAt: 200 },
    newOnly: { episode: 3, updatedAt: 200 },
  }));
  store.init(f.file);
  assert.deepEqual(store.getPlayback(), {
    series: { episode: 8, updatedAt: 300 },
    newOnly: { episode: 3, updatedAt: 200 },
    legacyOnly: { episode: 2, updatedAt: 100 },
  });
});

test('saveTasks strips non-cloneable runtime function fields instead of failing flush', t => {
  const f = fixture(t, 'task-functions', { settings: {}, tasks: [] });
  store.init(f.file);
  const errors = [];
  store.setErrorHandler(error => errors.push(error));
  store.saveTasks([
    {
      id: 'task-1',
      status: 'downloading',
      _releaseNetworkSlot: () => {},
      nested: { ok: true },
    },
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).tasks, [
    { id: 'task-1', status: 'downloading', nested: { ok: true } },
  ]);
});

test('flush compacts forgotten and dismissed episode payloads and falls back to compact JSON near maxBytes', t => {
  const bigEpisodes = Array.from({ length: 12 }, (_, index) => ({
    vid: `v${index + 1}`,
    vid_index: index + 1,
    title: `Episode ${index + 1} ${'x'.repeat(30)}`,
  }));
  const f = fixture(t, 'compact-flush', {
    settings: { root: '/keep' },
    tasks: [],
    series: [
      { series_id: 'active', series_title: 'Active', episodes: [{ vid: 'a1', vid_index: 1 }], dismissed: false, forgotten: false },
      { series_id: 'old-forgotten', series_title: 'Forgotten', episodes: bigEpisodes, dismissed: true, forgotten: true },
      { series_id: 'old-dismissed', series_title: 'Dismissed', episodes: bigEpisodes, dismissed: true, forgotten: false },
    ],
  });
  store.init(f.file, { maxBytes: 1200 });
  store.saveSeries([
    ...store.getSeries(),
    { series_id: 'new-series', series_title: 'New', episodes: [{ vid: 'n1', vid_index: 1 }], dismissed: false, forgotten: false },
  ]);
  const saved = JSON.parse(fs.readFileSync(f.series, 'utf8'));
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'series'), false);
  assert.equal(saved.find(item => item.series_id === 'active').episodes.length, 1);
  assert.equal(saved.find(item => item.series_id === 'new-series').episodes.length, 1);
  assert.deepEqual(saved.find(item => item.series_id === 'old-forgotten').episodes, []);
  assert.ok(fs.statSync(f.series).size <= 1200);
});

test('init recovers a slightly oversized pretty-printed store instead of deadlocking writes', t => {
  const bigEpisodes = Array.from({ length: 12 }, (_, index) => ({
    vid: `v${index + 1}`,
    vid_index: index + 1,
    title: `Episode ${index + 1} ${'y'.repeat(30)}`,
  }));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-store-oversized-init-'));
  const file = path.join(directory, 'data.json');
  const seriesFile = path.join(directory, 'data.series.json');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const oversized = JSON.stringify({
    settings: { root: '/keep' },
    tasks: [],
    series: [
      { series_id: 'keep', series_title: 'Keep', episodes: [{ vid: 'k1', vid_index: 1 }], dismissed: false, forgotten: false },
      { series_id: 'forgotten', series_title: 'Forgotten', episodes: bigEpisodes, dismissed: true, forgotten: true },
    ],
  }, null, 2);
  fs.writeFileSync(file, oversized);
  const initialSize = fs.statSync(file).size;
  const maxBytes = Math.floor(initialSize * 0.75);
  assert.ok(initialSize > maxBytes && initialSize <= maxBytes * 2);

  store.init(file, { maxBytes });
  assert.ok(fs.statSync(file).size <= maxBytes);
  assert.ok(fs.statSync(seriesFile).size <= maxBytes);
  store.saveSettings({ root: '/recovered' });
  assert.equal(store.getSettings().root, '/recovered');
  assert.deepEqual(store.getSeries().find(item => item.series_id === 'forgotten').episodes, []);
  assert.equal(store.getSeries().find(item => item.series_id === 'keep').episodes.length, 1);
});

test('flush compacts oldest active series episode caches while preserving total when compact JSON still exceeds maxBytes', t => {
  const makeEpisodes = (prefix, count) => Array.from({ length: count }, (_, index) => ({
    vid: `${prefix}-${index + 1}`,
    vid_index: index + 1,
    title: `Episode ${index + 1} ${'z'.repeat(28)}`,
  }));
  const f = fixture(t, 'compact-active', {
    settings: { root: '/keep' },
    tasks: [],
    series: [
      { series_id: 'oldest', series_title: 'Oldest', total: 8, updatedAt: 100, episodes: makeEpisodes('o', 8), dismissed: false, forgotten: false },
      { series_id: 'middle', series_title: 'Middle', total: 8, updatedAt: 200, episodes: makeEpisodes('m', 8), dismissed: false, forgotten: false },
      { series_id: 'newest', series_title: 'Newest', total: 2, updatedAt: 300, episodes: makeEpisodes('n', 2), dismissed: false, forgotten: false },
    ],
  });
  store.init(f.file, { maxBytes: 1200 });
  store.saveSeries(store.getSeries());
  const saved = JSON.parse(fs.readFileSync(f.series, 'utf8'));
  const oldest = saved.find(item => item.series_id === 'oldest');
  const newest = saved.find(item => item.series_id === 'newest');
  assert.deepEqual(oldest.episodes, []);
  assert.equal(oldest.total, 8);
  assert.equal(newest.episodes.length, 2);
  assert.ok(fs.statSync(f.series).size <= 1200);
});

test('legacy series migrates to data.series.json so saveTasks never rewrites the series catalog', t => {
  const f = fixture(t, 'series-split', {
    settings: { root: '/fixture' },
    tasks: [{ id: 't1', status: 'pending' }],
    series: [{ series_id: 's1', series_title: '漫剧一', updatedAt: 100, episodes: [{ vid: 'v1', vid_index: 1 }] }],
  });
  store.init(f.file);
  assert.equal(fs.existsSync(f.series), true);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'series'), false);
  assert.equal(store.getSeries().length, 1);

  const seriesBefore = fs.readFileSync(f.series, 'utf8');
  const seriesStatBefore = fs.statSync(f.series, { bigint: true });
  store.saveTasks([{ id: 't1', status: 'completed' }]);
  assert.equal(fs.readFileSync(f.series, 'utf8'), seriesBefore);
  assert.equal(fs.statSync(f.series, { bigint: true }).ino, seriesStatBefore.ino);

  // Saving identical tasks again skips rewriting data.json altogether.
  const mainStatBefore = fs.statSync(f.file, { bigint: true });
  store.saveTasks([{ id: 't1', status: 'completed' }]);
  assert.equal(fs.statSync(f.file, { bigint: true }).ino, mainStatBefore.ino);

  // Saving series leaves data.json untouched.
  store.saveSeries([{ series_id: 's1', series_title: '漫剧一', updatedAt: 200, episodes: [{ vid: 'v1', vid_index: 1 }] }]);
  assert.equal(fs.statSync(f.file, { bigint: true }).ino, mainStatBefore.ino);

  // Re-upgrade merge: newer legacy series in data.json merges into data.series.json.
  const doc = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  doc.series = [
    { series_id: 's1', series_title: '漫剧一新版', updatedAt: 300, episodes: [] },
    { series_id: 's2', series_title: '漫剧二', updatedAt: 150, episodes: [] },
  ];
  fs.writeFileSync(f.file, JSON.stringify(doc));
  store.init(f.file);
  assert.equal(store.getSeries().find(item => item.series_id === 's1').series_title, '漫剧一新版');
  assert.equal(store.getSeries().find(item => item.series_id === 's2').series_title, '漫剧二');
});

test('failed series migration (ENOENT) preserves legacy series across saveTasks and recovers on restart', t => {
  const legacySeries = [
    { series_id: 's1', series_title: '保留剧一', updatedAt: 100, episodes: [{ vid: 'v1', vid_index: 1 }] },
  ];
  const f = fixture(t, 'series-migration-enoent', {
    settings: { root: '/fixture' },
    tasks: [{ id: 't1', status: 'pending' }],
    series: legacySeries,
  });

  const originalRename = fs.renameSync;
  fs.renameSync = (src, dest) => {
    if (dest === f.series) {
      throw Object.assign(new Error('simulated ENOENT during series migration'), { code: 'ENOENT' });
    }
    return originalRename(src, dest);
  };
  try {
    store.init(f.file);
  } finally {
    fs.renameSync = originalRename;
  }

  assert.equal(fs.existsSync(f.series), false);
  assert.deepEqual(store.getSeries(), legacySeries);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).series, legacySeries);

  // Saving tasks while series migration has not persisted must NOT strip legacy series from data.json.
  store.saveTasks([{ id: 't1', status: 'completed' }]);
  const afterTaskSave = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  assert.deepEqual(afterTaskSave.tasks, [{ id: 't1', status: 'completed' }]);
  assert.deepEqual(afterTaskSave.series, legacySeries);
  assert.equal(fs.existsSync(f.series), false);

  // On restart, migration retries and persists data.series.json before cleaning legacy series.
  store.init(f.file);
  assert.equal(fs.existsSync(f.series), true);
  assert.deepEqual(store.getSeries(), legacySeries);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.series, 'utf8')), legacySeries);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'series'), false);
  assert.deepEqual(store.getTasks(), [{ id: 't1', status: 'completed' }]);
});

test('failed playback migration (ENOENT and write errors) preserves legacy playback across saveTasks and recovers on restart', t => {
  const legacyPlayback = { s1: { episode: 5, time: 88, updatedAt: 200 } };
  for (const errorCode of ['ENOENT', 'EACCES']) {
    const f = fixture(t, `playback-migration-${errorCode.toLowerCase()}`, {
      settings: { root: '/fixture' },
      tasks: [{ id: 't1', status: 'pending' }],
      playback: legacyPlayback,
    });
    const errors = [];
    store.setErrorHandler(err => errors.push(err));
    t.after(() => store.setErrorHandler(null));

    const originalRename = fs.renameSync;
    fs.renameSync = (src, dest) => {
      if (dest === f.playback) {
        throw Object.assign(new Error(`simulated ${errorCode} during playback migration`), { code: errorCode });
      }
      return originalRename(src, dest);
    };
    try {
      store.init(f.file);
    } finally {
      fs.renameSync = originalRename;
    }

    assert.equal(fs.existsSync(f.playback), false);
    if (errorCode === 'ENOENT') {
      assert.deepEqual(store.getPlayback(), legacyPlayback);
    } else {
      assert.ok(errors.length >= 1);
    }

    store.saveTasks([{ id: 't1', status: 'completed' }]);
    const afterTaskSave = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.deepEqual(afterTaskSave.tasks, [{ id: 't1', status: 'completed' }]);
    assert.deepEqual(afterTaskSave.playback, legacyPlayback);

    store.init(f.file);
    assert.equal(fs.existsSync(f.playback), true);
    assert.deepEqual(store.getPlayback(), legacyPlayback);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'playback'), false);
  }
});

test('subsequent saveSeries after failed ENOENT migration persists data.series.json and cleans up legacy series', t => {
  const legacySeries = [{ series_id: 's1', series_title: '旧剧', updatedAt: 100, episodes: [] }];
  const updatedSeries = [
    { series_id: 's1', series_title: '旧剧', updatedAt: 100, episodes: [] },
    { series_id: 's2', series_title: '新剧', updatedAt: 200, episodes: [] },
  ];
  const f = fixture(t, 'series-migration-recover-on-save', {
    settings: { root: '/fixture' },
    tasks: [],
    series: legacySeries,
  });

  const originalRename = fs.renameSync;
  fs.renameSync = (src, dest) => {
    if (dest === f.series) {
      throw Object.assign(new Error('simulated ENOENT'), { code: 'ENOENT' });
    }
    return originalRename(src, dest);
  };
  try {
    store.init(f.file);
  } finally {
    fs.renameSync = originalRename;
  }

  assert.equal(fs.existsSync(f.series), false);
  store.saveSeries(updatedSeries);
  assert.equal(fs.existsSync(f.series), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.series, 'utf8')), updatedSeries);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.file, 'utf8')), 'series'), false);

  store.init(f.file);
  assert.deepEqual(store.getSeries(), updatedSeries);
});

test('Windows transient rename EPERM retries asynchronously without throwing and preserves latest coalesced snapshot', async t => {
  const f = fixture(t, 'win-lock-coalesce', {
    settings: { root: '/fixture' },
    tasks: [{ id: 'old' }],
  });
  const errors = [];
  store.setErrorHandler(err => errors.push(err));
  t.after(() => {
    store.dispose();
    store.setErrorHandler(null);
  });

  store.init(f.file, { platform: 'win32', retryDelaysMs: [15, 25, 40] });

  const originalRenameSync = fs.renameSync;
  const originalRenameAsync = fs.promises.rename;
  let asyncRenameCalls = 0;
  let unlockAfter = 1;
  fs.renameSync = (src, dest) => {
    if (dest === f.file) {
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${src}' -> '${dest}'`), {
        code: 'EPERM',
        syscall: 'rename',
      });
    }
    return originalRenameSync(src, dest);
  };
  fs.promises.rename = async (src, dest) => {
    if (dest === f.file) {
      asyncRenameCalls++;
      if (asyncRenameCalls <= unlockAfter) {
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${src}' -> '${dest}'`), {
          code: 'EPERM',
          syscall: 'rename',
        });
      }
    }
    return originalRenameAsync(src, dest);
  };
  t.after(() => {
    fs.renameSync = originalRenameSync;
    fs.promises.rename = originalRenameAsync;
  });

  // Multiple rapid state updates arrive while data.json is briefly locked.
  assert.doesNotThrow(() => store.saveTasks([{ id: 'v1' }]));
  assert.equal(store.hasPendingSaves(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).tasks, [{ id: 'old' }]);
  assert.doesNotThrow(() => store.saveTasks([{ id: 'v2' }]));
  assert.doesNotThrow(() => store.saveSettings({ root: '/fixture', theme: 'dark' }));
  assert.doesNotThrow(() => store.saveTasks([{ id: 'v3' }]));

  const flushed = await store.flushPendingSaves();
  assert.equal(flushed.success, true);
  assert.equal(store.hasPendingSaves(), false);
  assert.deepEqual(errors, []);

  const saved = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  assert.deepEqual(saved.tasks, [{ id: 'v3' }]);
  assert.equal(saved.settings.theme, 'dark');
  assert.equal(fs.readdirSync(f.directory).filter(name => name.endsWith('.tmp')).length, 0);
});

test('update arriving mid-rename never gets overwritten by the older in-flight snapshot', async t => {
  const f = fixture(t, 'win-lock-mid-rename', {
    settings: { root: '/fixture' },
    tasks: [{ id: 'old' }],
  });
  store.setErrorHandler(() => {});
  t.after(() => {
    store.dispose();
    store.setErrorHandler(null);
  });

  store.init(f.file, { platform: 'win32', retryDelaysMs: [5, 10] });

  const originalRenameSync = fs.renameSync;
  const originalRenameAsync = fs.promises.rename;
  let injectedNewerState = false;
  fs.renameSync = (src, dest) => {
    if (dest === f.file) {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
    }
    return originalRenameSync(src, dest);
  };
  fs.promises.rename = async (src, dest) => {
    if (dest === f.file && !injectedNewerState) {
      injectedNewerState = true;
      // Simulate a newer saveTasks arriving while the older async rename is mid-flight.
      store.saveTasks([{ id: 'newest' }]);
    }
    return originalRenameAsync(src, dest);
  };
  t.after(() => {
    fs.renameSync = originalRenameSync;
    fs.promises.rename = originalRenameAsync;
  });

  store.saveTasks([{ id: 'older' }]);
  const flushed = await store.flushPendingSaves();
  assert.equal(flushed.success, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).tasks, [{ id: 'newest' }]);
});

test('exhausted Windows lock retries preserve original file, report lock guidance, and recover via retryPendingSaves', async t => {
  const f = fixture(t, 'win-lock-exhaust', {
    settings: { root: '/fixture' },
    tasks: [{ id: 'old' }],
  });
  const errors = [];
  store.setErrorHandler(err => errors.push(err));
  t.after(() => {
    store.dispose();
    store.setErrorHandler(null);
  });

  store.init(f.file, { platform: 'win32', retryDelaysMs: [5, 5] });

  const originalRenameSync = fs.renameSync;
  const originalRenameAsync = fs.promises.rename;
  let locked = true;
  fs.renameSync = (src, dest) => {
    if (dest === f.file && locked) {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
    }
    return originalRenameSync(src, dest);
  };
  fs.promises.rename = async (src, dest) => {
    if (dest === f.file && locked) {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
    }
    return originalRenameAsync(src, dest);
  };
  t.after(() => {
    fs.renameSync = originalRenameSync;
    fs.promises.rename = originalRenameAsync;
  });

  store.saveTasks([{ id: 'pending-1' }]);
  // Wait for bounded auto-retries to exhaust.
  for (let i = 0; i < 40 && errors.length === 0; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'STORE_LOCKED');
  assert.equal(errors[0].retryable, true);
  assert.match(errors[0].error, /被其他程序占用/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).tasks, [{ id: 'old' }], 'original disk file stays intact');
  assert.deepEqual(store.getTasks(), [{ id: 'pending-1' }], 'in-memory latest state stays available for retry');
  assert.equal(fs.readdirSync(f.directory).filter(name => name.endsWith('.tmp')).length, 0);

  // Another channel succeeding while data.json is exhausted must not clear data.json's error banner.
  store.savePlayback({ s1: { episode: 2, time: 30 } });
  assert.equal(errors.at(-1)?.code, 'STORE_LOCKED');

  // Even while exhausted, another state update updates the pending snapshot without wiping earlier progress.
  store.saveTasks([{ id: 'pending-2' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).tasks, [{ id: 'old' }]);

  // Release lock and invoke manual save-only retry.
  locked = false;
  const retryResult = await store.retryPendingSaves();
  assert.equal(retryResult.success, true);
  assert.equal(store.hasPendingSaves(), false);
  assert.equal(errors.at(-1), null, 'successful save retry clears the storage error');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).tasks, [{ id: 'pending-2' }]);
});
