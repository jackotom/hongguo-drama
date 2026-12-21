const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_SIDECAR_BYTES = 4 * 1024 * 1024;
const MEDIA_EXT_RE = /\.(mp4|mkv|mov|m4v|ts)$/i;

function sidecarPathsFor(videoPath) {
  if (!videoPath || typeof videoPath !== 'string') return { danmakuPath: '', commentsPath: '' };
  const parsed = path.parse(videoPath);
  const base = path.join(parsed.dir, parsed.name);
  return {
    danmakuPath: `${base}.danmaku.json`,
    commentsPath: `${base}.comments.json`,
  };
}

function hasOfflineExtras(videoPath) {
  const { danmakuPath, commentsPath } = sidecarPathsFor(videoPath);
  return {
    hasDanmaku: Boolean(danmakuPath && fs.existsSync(danmakuPath)),
    hasComments: Boolean(commentsPath && fs.existsSync(commentsPath)),
  };
}

async function writeJsonAtomic(filePath, payload) {
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, 'utf8') > MAX_SIDECAR_BYTES) {
    throw new Error('离线附加数据超过大小限制');
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, filePath);
}

async function readJsonSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_SIDECAR_BYTES) return null;
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function saveOfflineExtras(videoPath, { danmaku, comments, meta = {} } = {}) {
  const { danmakuPath, commentsPath } = sidecarPathsFor(videoPath);
  const result = { hasDanmaku: false, hasComments: false };
  if (danmaku && danmakuPath) {
    const items = Array.isArray(danmaku) ? danmaku : (Array.isArray(danmaku.items) ? danmaku.items : []);
    if (items.length > 0) {
      await writeJsonAtomic(danmakuPath, {
        version: 1,
        savedAt: Date.now(),
        ...meta,
        items,
      });
      result.hasDanmaku = true;
    }
  }
  if (comments && commentsPath) {
    const items = Array.isArray(comments) ? comments : (Array.isArray(comments.items) ? comments.items : []);
    if (items.length > 0) {
      await writeJsonAtomic(commentsPath, {
        version: 1,
        savedAt: Date.now(),
        ...meta,
        items,
      });
      result.hasComments = true;
    }
  }
  return result;
}

async function loadOfflineExtras(videoPath, kind = 'all') {
  const { danmakuPath, commentsPath } = sidecarPathsFor(videoPath);
  const out = {};
  if (kind === 'all' || kind === 'danmaku') {
    out.danmaku = await readJsonSafe(danmakuPath);
  }
  if (kind === 'all' || kind === 'comments') {
    out.comments = await readJsonSafe(commentsPath);
  }
  return out;
}

function extractEpisodeIndex(filename) {
  const base = path.parse(String(filename || '')).name;
  const patterns = [
    /第\s*0*(\d+)\s*集/,
    /(?:^|[^\da-z])(?:ep?|episode)[_\-\s]*0*(\d+)(?:[^\d]|$)/i,
    /(?:^|[_\-\s])0*(\d{1,4})$/,
  ];
  for (const re of patterns) {
    const m = re.exec(base);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > 0 && n < 10000) return n;
    }
  }
  return null;
}

function normalizeTitleKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[《》【】\[\]()（）\s\-_·.,，。!?！？:：/\\]+/g, '');
}

function walkMediaFiles(rootDir, maxDepth = 3) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;
  const visit = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (_) { return; }
    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (/^(\.tmp|temp|compat|cache)$/i.test(entry.name)) continue;
        visit(fullPath, depth + 1);
      } else if (entry.isFile() && MEDIA_EXT_RE.test(entry.name)) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= 0) continue;
          results.push({
            path: fullPath,
            dir,
            parentName: path.basename(dir),
            parentKey: normalizeTitleKey(path.basename(dir)),
            filename: entry.name,
            size: stat.size,
            episodeIndex: extractEpisodeIndex(entry.name),
          });
        } catch (_) {}
      }
    }
  };
  visit(path.resolve(rootDir), 0);
  return results;
}

function relinkDownloadTasks(tasks, scanDirs, { readDirectoryIdentity } = {}) {
  const dirs = [...new Set((Array.isArray(scanDirs) ? scanDirs : [scanDirs]).filter(Boolean).map(d => path.resolve(d)))];
  const diskFiles = [];
  const seenPaths = new Set();
  for (const dir of dirs) {
    for (const file of walkMediaFiles(dir)) {
      if (seenPaths.has(file.path)) continue;
      seenPaths.add(file.path);
      diskFiles.push(file);
    }
  }

  const byFilename = new Map();
  const bySeriesEp = new Map();
  for (const f of diskFiles) {
    const fnKey = f.filename.toLowerCase();
    if (!byFilename.has(fnKey)) byFilename.set(fnKey, []);
    byFilename.get(fnKey).push(f);
    if (f.parentKey && f.episodeIndex) {
      const seKey = `${f.parentKey}#${f.episodeIndex}`;
      if (!bySeriesEp.has(seKey)) bySeriesEp.set(seKey, []);
      bySeriesEp.get(seKey).push(f);
    }
  }

  let relinked = 0;
  let intact = 0;
  let missing = 0;
  let extrasUpdated = 0;
  const usedPaths = new Set();

  for (const task of tasks) {
    if (!task || task.status !== 'completed') continue;
    if (task.savePath && fs.existsSync(task.savePath)) {
      intact += 1;
      usedPaths.add(path.resolve(task.savePath));
      const extras = hasOfflineExtras(task.savePath);
      if (task.hasDanmaku !== extras.hasDanmaku || task.hasComments !== extras.hasComments) {
        task.hasDanmaku = extras.hasDanmaku;
        task.hasComments = extras.hasComments;
        extrasUpdated += 1;
      }
      continue;
    }

    const titleKey = normalizeTitleKey(task.hongguoInfo?.series_title || task.videoInfo?.author || '');
    const epIdx = Number(task.hongguoInfo?.vid_index) || extractEpisodeIndex(task.filename || task.savePath);
    const filename = path.basename(task.filename || task.savePath || '').toLowerCase();

    let match = null;
    // 1. Exact filename in matching series directory
    if (filename && byFilename.has(filename)) {
      const candidates = byFilename.get(filename).filter(c => !usedPaths.has(c.path));
      match = (titleKey && candidates.find(c => c.parentKey === titleKey))
        || (task.totalBytes > 0 && candidates.find(c => c.size === task.totalBytes))
        || (candidates.length === 1 ? candidates[0] : null);
    }
    // 2. Series folder + episode index
    if (!match && titleKey && epIdx) {
      const candidates = (bySeriesEp.get(`${titleKey}#${epIdx}`) || []).filter(c => !usedPaths.has(c.path));
      if (candidates.length > 0) match = candidates[0];
    }

    if (match) {
      task.savePath = match.path;
      task.filename = match.filename;
      task.customDir = match.dir;
      task.totalBytes = match.size;
      task.receivedBytes = match.size;
      if (typeof readDirectoryIdentity === 'function') {
        task.directoryIdentity = readDirectoryIdentity(match.dir);
      }
      const extras = hasOfflineExtras(match.path);
      task.hasDanmaku = extras.hasDanmaku;
      task.hasComments = extras.hasComments;
      usedPaths.add(match.path);
      relinked += 1;
    } else {
      missing += 1;
    }
  }

  return {
    scannedFiles: diskFiles.length,
    intact,
    relinked,
    missing,
    extrasUpdated,
  };
}

module.exports = {
  sidecarPathsFor,
  hasOfflineExtras,
  saveOfflineExtras,
  loadOfflineExtras,
  extractEpisodeIndex,
  walkMediaFiles,
  relinkDownloadTasks,
};
