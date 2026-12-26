const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_FILENAME = 'hongguo.db';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS progress (
  series_id TEXT PRIMARY KEY,
  vid TEXT DEFAULT '',
  vid_index INTEGER DEFAULT 0,
  position REAL DEFAULT 0,
  duration REAL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  synced INTEGER DEFAULT 0,
  payload TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS pending_sync (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  UNIQUE(kind, target_id)
);

CREATE TABLE IF NOT EXISTS downloads (
  id TEXT PRIMARY KEY,
  series_id TEXT DEFAULT '',
  vid TEXT DEFAULT '',
  vid_index INTEGER DEFAULT 0,
  status TEXT DEFAULT '',
  save_path TEXT DEFAULT '',
  has_danmaku INTEGER DEFAULT 0,
  has_comments INTEGER DEFAULT 0,
  updated_at INTEGER NOT NULL,
  payload TEXT DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_pending_kind ON pending_sync(kind, created_at);
CREATE INDEX IF NOT EXISTS idx_downloads_series ON downloads(series_id, vid_index);
`;

function openDatabaseWithSelfHeal(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  let repaired = false;
  let backupPath = '';
  let message = '';

  const openAndVerify = () => {
    const db = new DatabaseSync(dbPath);
    try {
      const check = db.prepare('PRAGMA integrity_check(1)').get();
      const result = check ? Object.values(check)[0] : '';
      if (String(result).toLowerCase() !== 'ok') {
        throw new Error(`SQLite integrity_check failed: ${result}`);
      }
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
      db.exec(SCHEMA_SQL);
      return db;
    } catch (error) {
      try { db.close(); } catch (_) {}
      throw error;
    }
  };

  try {
    const db = openAndVerify();
    return { db, healthy: true, repaired, backupPath, message };
  } catch (error) {
    repaired = true;
    message = error?.message || '数据库损坏，已自动重建';
    backupPath = `${dbPath}.corrupt-${Date.now()}.bak`;
    for (const suffix of ['', '-wal', '-shm']) {
      const src = `${dbPath}${suffix}`;
      if (fs.existsSync(src)) {
        try {
          if (suffix === '') fs.renameSync(src, backupPath);
          else fs.unlinkSync(src);
        } catch (_) {}
      }
    }
    const db = openAndVerify();
    return { db, healthy: false, repaired, backupPath, message };
  }
}

function createSqliteStore(userDataDir, { filename = DB_FILENAME } = {}) {
  const dbPath = path.join(userDataDir, filename);
  const opened = openDatabaseWithSelfHeal(dbPath);
  const db = opened.db;
  let closed = false;

  const stmtGetKv = db.prepare('SELECT value FROM kv WHERE key = ?');
  const stmtSetKv = db.prepare('INSERT INTO kv(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
  const stmtDelKv = db.prepare('DELETE FROM kv WHERE key = ?');

  const stmtUpsertProgress = db.prepare(`
    INSERT INTO progress(series_id, vid, vid_index, position, duration, updated_at, synced, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(series_id) DO UPDATE SET
      vid = excluded.vid,
      vid_index = excluded.vid_index,
      position = excluded.position,
      duration = excluded.duration,
      updated_at = excluded.updated_at,
      synced = excluded.synced,
      payload = excluded.payload
  `);
  const stmtGetProgress = db.prepare('SELECT * FROM progress WHERE series_id = ?');
  const stmtListProgress = db.prepare('SELECT * FROM progress ORDER BY updated_at DESC LIMIT ?');

  const stmtEnqueuePending = db.prepare(`
    INSERT INTO pending_sync(kind, target_id, payload, created_at, attempts, last_error)
    VALUES (?, ?, ?, ?, 0, '')
    ON CONFLICT(kind, target_id) DO UPDATE SET
      payload = excluded.payload,
      created_at = MAX(pending_sync.created_at + 1, excluded.created_at),
      attempts = 0,
      last_error = ''
  `);
  const stmtListPendingAll = db.prepare('SELECT id, kind, target_id, payload, created_at, attempts, last_error FROM pending_sync ORDER BY created_at ASC');
  const stmtListPendingKind = db.prepare('SELECT id, kind, target_id, payload, created_at, attempts, last_error FROM pending_sync WHERE kind = ? ORDER BY created_at ASC');
  const stmtCountPending = db.prepare('SELECT COUNT(*) AS cnt FROM pending_sync');
  const stmtDeletePending = db.prepare('DELETE FROM pending_sync WHERE kind = ? AND target_id = ?');
  const stmtDeletePendingIfMatch = db.prepare('DELETE FROM pending_sync WHERE kind = ? AND target_id = ? AND created_at = ?');
  const stmtFailPendingIfMatch = db.prepare('UPDATE pending_sync SET attempts = attempts + 1, last_error = ? WHERE kind = ? AND target_id = ? AND created_at = ?');
  const stmtListDownloads = db.prepare('SELECT id, series_id, vid, vid_index, status, save_path, has_danmaku, has_comments, payload FROM downloads');
  const stmtDeleteDownload = db.prepare('DELETE FROM downloads WHERE id = ?');
  let downloadsSnapshotCache = null;

  const stmtUpsertDownload = db.prepare(`
    INSERT INTO downloads(id, series_id, vid, vid_index, status, save_path, has_danmaku, has_comments, updated_at, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      series_id = excluded.series_id,
      vid = excluded.vid,
      vid_index = excluded.vid_index,
      status = excluded.status,
      save_path = excluded.save_path,
      has_danmaku = excluded.has_danmaku,
      has_comments = excluded.has_comments,
      updated_at = excluded.updated_at,
      payload = excluded.payload
  `);

  function getKV(key, fallback = null) {
    if (closed) return fallback;
    const row = stmtGetKv.get(String(key));
    if (!row) return fallback;
    try { return JSON.parse(row.value); }
    catch (_) { return fallback; }
  }

  function setKV(key, value) {
    if (closed) return;
    if (value === undefined || value === null) {
      stmtDelKv.run(String(key));
      return;
    }
    stmtSetKv.run(String(key), JSON.stringify(value), Date.now());
  }

  function saveProgress(seriesId, data = {}, { synced = false } = {}) {
    if (closed || !seriesId) return;
    stmtUpsertProgress.run(
      String(seriesId),
      String(data.vid || ''),
      Number(data.vid_index || data.vidIndex || 0),
      Number(data.position || data.currentTime || 0),
      Number(data.duration || 0),
      Number(data.updatedAt || Date.now()),
      synced ? 1 : 0,
      JSON.stringify(data),
    );
  }

  function getProgress(seriesId) {
    if (closed || !seriesId) return null;
    const row = stmtGetProgress.get(String(seriesId));
    if (!row) return null;
    try { return { ...JSON.parse(row.payload || '{}'), synced: Boolean(row.synced) }; }
    catch (_) { return null; }
  }

  function listProgress(limit = 200) {
    if (closed) return [];
    return stmtListProgress.all(Math.max(1, Math.min(1000, Number(limit) || 200))).map(row => {
      let parsed = {};
      try { parsed = JSON.parse(row.payload || '{}'); } catch (_) {}
      return {
        seriesId: row.series_id,
        vid: row.vid,
        vidIndex: row.vid_index,
        position: row.position,
        duration: row.duration,
        updatedAt: row.updated_at,
        synced: Boolean(row.synced),
        ...parsed,
      };
    });
  }

  function downloadRowFingerprint(seriesId, vid, vidIndex, status, savePath, hasDanmaku, hasComments, payload) {
    return JSON.stringify([seriesId, vid, vidIndex, status, savePath, hasDanmaku, hasComments, payload]);
  }

  function ensureDownloadsSnapshotCache() {
    if (downloadsSnapshotCache) return downloadsSnapshotCache;
    downloadsSnapshotCache = new Map();
    for (const row of stmtListDownloads.all()) {
      downloadsSnapshotCache.set(
        String(row.id),
        downloadRowFingerprint(
          String(row.series_id || ''),
          String(row.vid || ''),
          Number(row.vid_index || 0),
          String(row.status || ''),
          String(row.save_path || ''),
          Number(row.has_danmaku || 0),
          Number(row.has_comments || 0),
          String(row.payload || '{}'),
        ),
      );
    }
    return downloadsSnapshotCache;
  }

  function syncDownloadsSnapshot(tasks) {
    if (closed || !Array.isArray(tasks)) return;
    const cached = ensureDownloadsSnapshotCache();
    const keepIds = new Set();
    const toUpsert = [];
    for (const t of tasks) {
      if (!t?.id) continue;
      const id = String(t.id);
      if (keepIds.has(id)) continue;
      keepIds.add(id);
      const seriesId = String(t.hongguoInfo?.series_id || '');
      const vid = String(t.hongguoInfo?.vid || '');
      const vidIndex = Number(t.hongguoInfo?.vid_index || 0);
      const status = String(t.status || '');
      const savePath = String(t.savePath || '');
      const hasDanmaku = t.hasDanmaku ? 1 : 0;
      const hasComments = t.hasComments ? 1 : 0;
      const payload = JSON.stringify({
        id: t.id,
        title: t.title || '',
        filename: t.filename || '',
        savePath,
        status,
        hasDanmaku: Boolean(t.hasDanmaku),
        hasComments: Boolean(t.hasComments),
      });
      const fingerprint = downloadRowFingerprint(seriesId, vid, vidIndex, status, savePath, hasDanmaku, hasComments, payload);
      if (cached.get(id) !== fingerprint) {
        toUpsert.push({ id, seriesId, vid, vidIndex, status, savePath, hasDanmaku, hasComments, payload, fingerprint });
      }
    }
    const toDelete = [];
    for (const id of cached.keys()) {
      if (!keepIds.has(id)) toDelete.push(id);
    }
    if (toUpsert.length === 0 && toDelete.length === 0) return;

    const now = Date.now();
    db.exec('BEGIN');
    try {
      for (const row of toUpsert) {
        stmtUpsertDownload.run(
          row.id,
          row.seriesId,
          row.vid,
          row.vidIndex,
          row.status,
          row.savePath,
          row.hasDanmaku,
          row.hasComments,
          now,
          row.payload,
        );
      }
      for (const id of toDelete) {
        stmtDeleteDownload.run(id);
      }
      db.exec('COMMIT');
      for (const row of toUpsert) cached.set(row.id, row.fingerprint);
      for (const id of toDelete) cached.delete(id);
    } catch (error) {
      downloadsSnapshotCache = null;
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
  }

  function enqueuePending(kind, targetId, payload = {}) {
    if (closed || !kind || !targetId) return false;
    stmtEnqueuePending.run(String(kind), String(targetId), JSON.stringify(payload), Date.now());
    return true;
  }

  function listPending(kind = '') {
    if (closed) return [];
    const rows = kind ? stmtListPendingKind.all(String(kind)) : stmtListPendingAll.all();
    return rows.map(row => {
      let payload = {};
      try { payload = JSON.parse(row.payload || '{}'); } catch (_) {}
      return {
        id: row.id,
        kind: row.kind,
        targetId: row.target_id,
        payload,
        createdAt: row.created_at,
        attempts: row.attempts,
        lastError: row.last_error,
      };
    });
  }

  function markPendingSynced(kind, targetId) {
    if (closed) return;
    stmtDeletePending.run(String(kind), String(targetId));
  }

  async function flushPending(handlers = {}) {
    if (closed) return { total: 0, synced: 0, failed: 0 };
    const items = listPending();
    let synced = 0;
    let failed = 0;
    for (const item of items) {
      if (closed) break;
      const handler = handlers[item.kind];
      if (typeof handler !== 'function') continue;
      try {
        await handler(item);
        if (closed) break;
        stmtDeletePendingIfMatch.run(item.kind, item.targetId, item.createdAt);
        synced += 1;
      } catch (error) {
        if (closed) break;
        stmtFailPendingIfMatch.run(String(error?.message || '同步失败').slice(0, 200), item.kind, item.targetId, item.createdAt);
        failed += 1;
      }
    }
    return { total: items.length, synced, failed };
  }

  function importLegacyJsonIfEmpty() {
    if (closed || getKV('legacy_imported_at')) return { imported: false };
    const dataJsonPath = path.join(userDataDir, 'data.json');
    const playbackJsonPath = path.join(userDataDir, 'data.playback.json');
    let importedCount = 0;
    try {
      if (fs.existsSync(dataJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(dataJsonPath, 'utf8'));
        if (parsed?.settings) { setKV('settings_backup', parsed.settings); importedCount += 1; }
        if (Array.isArray(parsed?.tasks) && parsed.tasks.length) {
          syncDownloadsSnapshot(parsed.tasks);
          importedCount += parsed.tasks.length;
        }
      }
      if (fs.existsSync(playbackJsonPath)) {
        const pb = JSON.parse(fs.readFileSync(playbackJsonPath, 'utf8'));
        const map = pb?.playback || pb || {};
        if (map && typeof map === 'object') {
          for (const [sid, entry] of Object.entries(map)) {
            if (entry && typeof entry === 'object') {
              saveProgress(sid, entry, { synced: true });
              importedCount += 1;
            }
          }
        }
      }
    } catch (_) {}
    setKV('legacy_imported_at', Date.now());
    return { imported: importedCount > 0, count: importedCount };
  }

  function getStatus() {
    if (closed) return { healthy: false, closed: true, pendingCount: 0, dbPath };
    let integrityOk = opened.healthy;
    try {
      const check = db.prepare('PRAGMA integrity_check(1)').get();
      integrityOk = String(check ? Object.values(check)[0] : '').toLowerCase() === 'ok';
    } catch (_) {
      integrityOk = false;
    }
    const row = stmtCountPending.get();
    return {
      healthy: integrityOk && !opened.repaired,
      integrityOk,
      repaired: opened.repaired,
      backupPath: opened.backupPath,
      message: opened.message,
      pendingCount: Number(row?.cnt || 0),
      dbPath,
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch (_) {}
    try { db.close(); } catch (_) {}
  }

  return {
    dbPath,
    getKV,
    setKV,
    saveProgress,
    getProgress,
    listProgress,
    syncDownloadsSnapshot,
    enqueuePending,
    listPending,
    markPendingSynced,
    flushPending,
    importLegacyJsonIfEmpty,
    getStatus,
    close,
  };
}

module.exports = {
  DB_FILENAME,
  createSqliteStore,
};
