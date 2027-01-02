const fsp = require('node:fs/promises');
const path = require('node:path');

const BROWSER_CACHE_SUBDIRS = Object.freeze([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Media Cache',
  path.join('Service Worker', 'CacheStorage'),
]);

const VALID_CLEAR_TARGETS = new Set(['all', 'browser', 'compat', 'online', 'translation']);
const IGNORABLE_FS_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR']);
const LOCKED_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);
const SAFE_STORAGE_TYPES = Object.freeze(['cachestorage', 'shadercache']);

async function isRealDirectory(targetPath) {
  try {
    const st = await fsp.lstat(targetPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch (error) {
    if (IGNORABLE_FS_CODES.has(error?.code)) return false;
    return false;
  }
}

async function listBrowserCacheDirs(userDataDir) {
  if (!userDataDir || typeof userDataDir !== 'string') return [];
  const root = path.resolve(userDataDir);
  if (!(await isRealDirectory(root))) return [];
  const found = new Set();

  const collectFromBase = async (baseDir) => {
    for (const rel of BROWSER_CACHE_SUBDIRS) {
      const candidate = path.join(baseDir, rel);
      if (await isRealDirectory(candidate)) found.add(candidate);
    }
  };

  await collectFromBase(root);

  const partitionsDir = path.join(root, 'Partitions');
  if (await isRealDirectory(partitionsDir)) {
    let entries = [];
    try {
      entries = await fsp.readdir(partitionsDir, { withFileTypes: true });
    } catch (_) {
      entries = [];
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      await collectFromBase(path.join(partitionsDir, entry.name));
    }
  }

  return [...found];
}

async function measureDirectory(targetDir, { maxDepth = 16 } = {}) {
  let bytes = 0;
  let files = 0;
  if (!targetDir || typeof targetDir !== 'string') return { bytes, files };

  const walk = async (dir, depth) => {
    if (depth > maxDepth) return;
    let st;
    try {
      st = await fsp.lstat(dir);
    } catch (error) {
      if (IGNORABLE_FS_CODES.has(error?.code)) return;
      return;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return;

    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (IGNORABLE_FS_CODES.has(error?.code)) return;
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      let entryStat;
      try {
        entryStat = await fsp.lstat(fullPath);
      } catch (error) {
        if (IGNORABLE_FS_CODES.has(error?.code)) continue;
        continue;
      }
      if (entryStat.isSymbolicLink()) continue;
      if (entryStat.isFile()) {
        bytes += entryStat.size;
        files += 1;
      } else if (entryStat.isDirectory()) {
        await walk(fullPath, depth + 1);
      }
    }
  };

  await walk(path.resolve(targetDir), 0);
  return { bytes, files };
}

async function emptyDirectoryContents(targetDir, { maxDepth = 16 } = {}) {
  let removed = 0;
  let failed = 0;
  if (!targetDir || typeof targetDir !== 'string') return { removed, failed };
  const root = path.resolve(targetDir);
  if (!(await isRealDirectory(root))) return { removed, failed };

  const clearDir = async (dir, depth, isRoot) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      if (LOCKED_FS_CODES.has(error?.code)) { failed += 1; return; }
      failed += 1;
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      let entryStat;
      try {
        entryStat = await fsp.lstat(fullPath);
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        failed += 1;
        continue;
      }

      if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
        try {
          await fsp.unlink(fullPath);
          removed += 1;
        } catch (error) {
          if (error?.code === 'ENOENT') continue;
          failed += 1;
        }
        continue;
      }

      await clearDir(fullPath, depth + 1, false);
    }

    if (!isRoot) {
      try {
        await fsp.rmdir(dir);
        removed += 1;
      } catch (error) {
        if (error?.code === 'ENOENT') return;
        if (LOCKED_FS_CODES.has(error?.code)) { failed += 1; return; }
        failed += 1;
      }
    }
  };

  await clearDir(root, 0, true);
  return { removed, failed };
}

function bytesForTarget(status, target) {
  if (!status || !Array.isArray(status.categories)) return 0;
  if (target === 'all') return Number(status.totalBytes) || 0;
  const item = status.categories.find(c => c.id === target);
  return Number(item?.bytes) || 0;
}

async function getAppCacheStatus({
  userDataDir,
  compatCacheStatus,
  onlineCacheStatus,
  mediaStreamCacheStats,
  translationCacheStatus,
} = {}) {
  const dirs = await listBrowserCacheDirs(userDataDir);
  let browserBytes = 0;
  let browserFiles = 0;
  for (const dir of dirs) {
    const measured = await measureDirectory(dir);
    browserBytes += measured.bytes;
    browserFiles += measured.files;
  }

  let compatInfo = null;
  try { compatInfo = await compatCacheStatus?.(); } catch (_) { compatInfo = null; }
  const compatDir = typeof compatInfo?.dir === 'string' && compatInfo.dir ? compatInfo.dir : '';
  const compatMeasured = compatDir ? await measureDirectory(compatDir) : { bytes: 0, files: 0 };
  const compatBytes = Math.max(Number(compatInfo?.bytes) || 0, compatMeasured.bytes);
  const compatFiles = Number(compatInfo?.files) || compatMeasured.files;

  let onlineInfo = null;
  try { onlineInfo = await onlineCacheStatus?.(); } catch (_) { onlineInfo = null; }
  const onlineBytes = Math.max(0, Number(onlineInfo?.bytes) || 0);
  const onlineCount = Math.max(0, Number(onlineInfo?.count) || 0);
  let streamStats = null;
  try {
    streamStats = typeof mediaStreamCacheStats === 'function'
      ? mediaStreamCacheStats()
      : mediaStreamCacheStats;
  } catch (_) { streamStats = null; }
  const streamBytes = Math.max(0, Number(streamStats?.cachedBytes) || 0);
  const onlineTotalBytes = onlineBytes + streamBytes;
  const onlineTotalFiles = onlineCount + (streamBytes > 0 ? 1 : 0);

  let translationInfo = null;
  try { translationInfo = await translationCacheStatus?.(); } catch (_) { translationInfo = null; }

  const categories = [
    { id: 'browser', bytes: browserBytes, files: browserFiles, dirs: dirs.length },
    { id: 'compat', bytes: compatBytes, files: compatFiles },
    { id: 'online', bytes: onlineTotalBytes, files: onlineTotalFiles },
    { id: 'translation', bytes: Number(translationInfo?.bytes) || 0, files: Number(translationInfo?.files) || 0 },
  ];

  const totalBytes = categories.reduce((sum, item) => sum + item.bytes, 0);
  const totalFiles = categories.reduce((sum, item) => sum + item.files, 0);

  return {
    success: true,
    totalBytes,
    totalFiles,
    categories,
    updatedAt: Date.now(),
  };
}

async function clearAppCache({
  target = 'all',
  userDataDir,
  getSessions,
  clearCompatCache,
  clearOnlineCache,
  clearTranslationCache,
  compatCacheStatus,
  onlineCacheStatus,
  mediaStreamCacheStats,
  translationCacheStatus,
} = {}) {
  const normalizedTarget = String(target || 'all');
  if (!VALID_CLEAR_TARGETS.has(normalizedTarget)) {
    return { success: false, error: '不支持的缓存清理类型' };
  }

  const before = await getAppCacheStatus({
    userDataDir,
    compatCacheStatus,
    onlineCacheStatus,
    mediaStreamCacheStats,
    translationCacheStatus,
  });
  const beforeBytes = bytesForTarget(before, normalizedTarget);

  let clearError = '';
  const shouldClearBrowser = normalizedTarget === 'all' || normalizedTarget === 'browser';
  const shouldClearCompat = normalizedTarget === 'all' || normalizedTarget === 'compat';
  const shouldClearOnline = normalizedTarget === 'all' || normalizedTarget === 'online';
  const shouldClearTranslation = normalizedTarget === 'all' || normalizedTarget === 'translation';

  if (shouldClearBrowser) {
    const sessions = [...new Set((typeof getSessions === 'function' ? getSessions() : []).filter(Boolean))];
    for (const ses of sessions) {
      try { await ses.clearCache?.(); } catch (_) {}
      try { await ses.clearCodeCaches?.({}); } catch (_) {}
      try { await ses.clearStorageData?.({ storages: [...SAFE_STORAGE_TYPES] }); } catch (_) {}
    }
    const dirs = await listBrowserCacheDirs(userDataDir);
    for (const dir of dirs) {
      await emptyDirectoryContents(dir);
    }
  }

  if (shouldClearCompat && typeof clearCompatCache === 'function') {
    try {
      const res = await clearCompatCache();
      if (res && res.success === false) {
        clearError = res.error || '部分兼容缓存删除失败，请稍后重试';
      }
    } catch (error) {
      clearError = error?.message || '部分兼容缓存删除失败，请稍后重试';
    }
  }

  if (shouldClearOnline && typeof clearOnlineCache === 'function') {
    try {
      await clearOnlineCache();
    } catch (_) {}
  }

  if (shouldClearTranslation && typeof clearTranslationCache === 'function') {
    try {
      await clearTranslationCache();
    } catch (_) {
      clearError ||= '简介译文缓存删除失败，请重试';
    }
  }

  const after = await getAppCacheStatus({
    userDataDir,
    compatCacheStatus,
    onlineCacheStatus,
    mediaStreamCacheStats,
    translationCacheStatus,
  });
  const afterBytes = bytesForTarget(after, normalizedTarget);
  const freed = Math.max(0, beforeBytes - afterBytes);

  return {
    success: !clearError,
    target: normalizedTarget,
    freed,
    remainingBytes: afterBytes,
    status: after,
    ...(clearError ? { error: clearError } : {}),
  };
}

module.exports = {
  BROWSER_CACHE_SUBDIRS,
  listBrowserCacheDirs,
  measureDirectory,
  emptyDirectoryContents,
  getAppCacheStatus,
  clearAppCache,
};
