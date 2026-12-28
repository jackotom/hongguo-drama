const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DB_FILENAME, createSqliteStore } = require('./sqlite-store.js');

test('createSqliteStore persists KV, progress, and pending sync queue with flush', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sqlite-'));
  const store = createSqliteStore(dir);
  try {
    assert.equal(store.getStatus().healthy, true);

    store.setKV('hevc_cache', { status: 'ok', reason: 'verified' });
    assert.equal(store.getKV('hevc_cache').status, 'ok');

    store.saveProgress('s100', { vid: 'v1', vidIndex: 3, position: 42.5, duration: 120 }, { synced: false });
    assert.equal(store.getProgress('s100').position, 42.5);
    assert.equal(store.listProgress(10).length, 1);

    store.enqueuePending('favorite', 's100', { add: true });
    store.enqueuePending('like', 'v1', { like: true });
    assert.equal(store.getStatus().pendingCount, 2);

    const handled = [];
    const flushRes = await store.flushPending({
      favorite: async (item) => { handled.push(`${item.kind}:${item.targetId}`); },
      like: async () => { throw new Error('network down'); },
    });
    assert.deepEqual(flushRes, { total: 2, synced: 1, failed: 1 });
    assert.deepEqual(handled, ['favorite:s100']);
    const remaining = store.listPending();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].attempts, 1);
    assert.equal(remaining[0].lastError, 'network down');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createSqliteStore self-heals a corrupted database file and keeps backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sqlite-corrupt-'));
  const dbPath = path.join(dir, DB_FILENAME);
  fs.writeFileSync(dbPath, 'THIS IS NOT A VALID SQLITE DATABASE FILE');

  const store = createSqliteStore(dir);
  try {
    const status = store.getStatus();
    assert.equal(status.repaired, true);
    assert.equal(status.integrityOk, true);
    assert.ok(status.backupPath && fs.existsSync(status.backupPath));

    store.setKV('after_repair', { ok: true });
    assert.deepEqual(store.getKV('after_repair'), { ok: true });
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createSqliteStore imports legacy data.json and data.playback.json without deleting originals', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sqlite-migrate-'));
  const dataJson = path.join(dir, 'data.json');
  const playbackJson = path.join(dir, 'data.playback.json');
  fs.writeFileSync(dataJson, JSON.stringify({
    settings: { max_concurrent: 3 },
    tasks: [{ id: 't1', status: 'completed', savePath: '/tmp/a.mp4', hongguoInfo: { series_id: 's1', vid: 'v1', vid_index: 1 } }],
  }));
  fs.writeFileSync(playbackJson, JSON.stringify({
    playback: { s1: { vid: 'v1', vidIndex: 1, position: 15, duration: 90 } },
  }));

  const store = createSqliteStore(dir);
  try {
    const res = store.importLegacyJsonIfEmpty();
    assert.equal(res.imported, true);
    assert.equal(store.getKV('settings_backup').max_concurrent, 3);
    assert.equal(store.getProgress('s1').position, 15);
    assert.ok(fs.existsSync(dataJson));
    assert.ok(fs.existsSync(playbackJson));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('flushPending preserves newer updates enqueued mid-flight and handles close() safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sqlite-race-'));
  const store = createSqliteStore(dir);
  try {
    store.enqueuePending('progress', 's1', { position: 10 });
    await store.flushPending({
      progress: async () => {
        // Newer progress arrives before the old sync request finishes.
        store.enqueuePending('progress', 's1', { position: 55 });
      },
    });
    const pending = store.listPending('progress');
    assert.equal(pending.length, 1);
    assert.equal(pending[0].payload.position, 55);

    // Closing mid-flush must not throw database-not-open errors.
    const res = await store.flushPending({
      progress: async () => {
        store.close();
      },
    });
    assert.equal(res.failed, 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncDownloadsSnapshot removes deleted task rows from downloads table', () => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sqlite-dl-'));
  const store = createSqliteStore(dir);
  try {
    store.syncDownloadsSnapshot([
      { id: 't1', status: 'completed', savePath: '/tmp/1.mp4', hongguoInfo: { series_id: 's1', vid: 'v1', vid_index: 1 } },
      { id: 't2', status: 'completed', savePath: '/tmp/2.mp4', hongguoInfo: { series_id: 's1', vid: 'v2', vid_index: 2 } },
    ]);
    store.syncDownloadsSnapshot([
      { id: 't2', status: 'completed', savePath: '/tmp/2.mp4', hongguoInfo: { series_id: 's1', vid: 'v2', vid_index: 2 } },
    ]);
    store.close();
    const db = new DatabaseSync(path.join(dir, DB_FILENAME));
    try {
      const ids = db.prepare('SELECT id FROM downloads ORDER BY id').all().map(r => r.id);
      assert.deepEqual(ids, ['t2']);
    } finally {
      db.close();
    }
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncDownloadsSnapshot only writes changed rows and skips WAL writes when unchanged', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sqlite-diff-'));
  const store = createSqliteStore(dir);
  try {
    const tasks = Array.from({ length: 50 }, (_, idx) => ({
      id: `t${idx + 1}`,
      title: `Episode ${idx + 1}`,
      filename: `ep-${idx + 1}.mp4`,
      status: 'completed',
      savePath: `/tmp/ep-${idx + 1}.mp4`,
      hongguoInfo: { series_id: 's1', vid: `v${idx + 1}`, vid_index: idx + 1 },
    }));
    store.syncDownloadsSnapshot(tasks);

    const walPath = path.join(dir, `${DB_FILENAME}-wal`);
    const walBefore = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    await new Promise(resolve => setTimeout(resolve, 15));

    // Repeated sync with identical snapshot (even with transient non-SQLite fields like temporaryDownloads) must not grow WAL.
    for (let i = 0; i < 10; i++) {
      store.syncDownloadsSnapshot(tasks.map(item => ({ ...item, progress: i * 10, temporaryDownloads: [{ token: i }] })));
    }
    const walAfterNoop = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    assert.equal(walAfterNoop, walBefore);

    // Updating a single task only touches that row's updated_at.
    const dbReadBefore = new DatabaseSync(path.join(dir, DB_FILENAME));
    const tsBefore = new Map(dbReadBefore.prepare('SELECT id, updated_at FROM downloads').all().map(r => [r.id, r.updated_at]));
    dbReadBefore.close();

    await new Promise(resolve => setTimeout(resolve, 15));
    const updated = tasks.map((item, idx) => (idx === 0 ? { ...item, status: 'failed' } : item));
    store.syncDownloadsSnapshot(updated);
    store.close();

    const dbAfter = new DatabaseSync(path.join(dir, DB_FILENAME));
    try {
      const rows = dbAfter.prepare('SELECT id, status, updated_at FROM downloads').all();
      const t1 = rows.find(r => r.id === 't1');
      const t2 = rows.find(r => r.id === 't2');
      assert.equal(t1.status, 'failed');
      assert.ok(t1.updated_at > tsBefore.get('t1'));
      assert.equal(t2.updated_at, tsBefore.get('t2'));
    } finally {
      dbAfter.close();
    }
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
