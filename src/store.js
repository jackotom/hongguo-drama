/**
 * store.js - 红果短剧持久化模块（兼容原资料格式）
 * 主 JSON 保存设置与下载队列；短剧档案与高频播放进度分别独立原子写入，
 * 避免下载队列更新时反复重写体积较大的短剧剧库或拖慢播放。
 */
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./native/atomic-json');

let dataFile = null;
let playbackFile = null;
let seriesFile = null;
let cache = null; // { settings, tasks }
let playbackCache = null;
let seriesCache = null;
let durable = '{}';
let durableCompact = null;
let durableSeriesCompact = null;
let errorHandler = null;
let readError = null;
let playbackReadError = null;
let seriesReadError = null;
let playbackCleanupPending = false;
let seriesCleanupPending = false;
let playbackPersisted = false;
let seriesPersisted = false;
let writeError = false;
let safeStorage = null;
let runtimeProxyPassword = '';
let proxyPasswordWarning = '';
let runtimeAiApiKey = '';
let aiApiKeyWarning = '';
let maxBytes = 32 * 1024 * 1024;
let playbackMaxBytes = 16 * 1024 * 1024;
let seriesMaxBytes = 32 * 1024 * 1024;
const COMPACT_JSON_THRESHOLD_BYTES = 64 * 1024;
const PROXY_PASSWORD_CIPHER = 'proxy_password_ciphertext';
const AI_API_KEY_CIPHER = 'ai_api_key_ciphertext';
const SECURE_STORAGE_UNAVAILABLE = '系统安全存储不可用；代理密码仅在本次运行期间保留，重启后需要重新输入。';
const PROXY_PASSWORD_DECRYPT_FAILED = '已保存的代理密码无法解密；原密文已保留，可重新输入密码或清除。';
const AI_SECURE_STORAGE_UNAVAILABLE = '系统安全存储不可用；AI API Key 仅在本次运行期间保留，重启后需要重新输入。';
const AI_KEY_DECRYPT_FAILED = '已保存的 AI API Key 无法解密；原密文已保留，可重新输入或清除。';
const READ_ERROR_MESSAGE = '读取本地数据失败，已保留原文件并暂停保存；请检查文件或目录权限，恢复数据后重启应用。';
const PLAYBACK_READ_ERROR_MESSAGE = '读取播放进度失败，已保留原文件并暂停覆盖；请检查文件或目录权限，恢复数据后重启应用。';
const SERIES_READ_ERROR_MESSAGE = '读取短剧档案失败，已保留原文件并暂停覆盖；请检查文件或目录权限，恢复数据后重启应用。';

function reportReadError(message = READ_ERROR_MESSAGE) {
  try { errorHandler?.({ error: message }); } catch {}
}

function encryptionAvailable() {
  try {
    return safeStorage?.isEncryptionAvailable?.() === true
      && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
  } catch { return false; }
}

function encryptProxyPassword(password) {
  if (!encryptionAvailable()) return null;
  try {
    const encrypted = safeStorage.encryptString(password);
    if (!encrypted?.length) return null;
    return Buffer.from(encrypted).toString('base64');
  } catch {
    return null;
  }
}

function decodeUrlPart(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function extractEmbeddedProxyPassword(settings) {
  const original = String(settings.proxy_host || '').trim();
  if (!original.includes('@')) return '';
  let username = '';
  let password = '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(original) ? original : `http://${original}`);
    username = decodeUrlPart(url.username);
    password = decodeUrlPart(url.password);
  } catch {
    const at = original.lastIndexOf('@');
    const userInfo = original.slice(0, at).split('://').pop();
    const separator = userInfo.indexOf(':');
    username = decodeUrlPart(separator < 0 ? userInfo : userInfo.slice(0, separator));
    password = separator < 0 ? '' : decodeUrlPart(userInfo.slice(separator + 1));
  }
  settings.proxy_host = original.replace(/^((?:[a-z][a-z0-9+.-]*:\/\/)?)[^/]*@/i, '$1');
  if (username) settings.proxy_username = username;
  return password;
}

function stripPublicSecretFields(settings) {
  delete settings.proxy_password;
  delete settings.proxy_password_set;
  delete settings.proxy_password_warning;
  delete settings.clear_proxy_password;
}

function stripPublicAiSecretFields(config) {
  if (!config || typeof config !== 'object') return;
  delete config.api_key;
  delete config.api_key_set;
  delete config.api_key_warning;
  delete config.clear_api_key;
}

function hydrateAiApiKey(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(config, 'api_key')) changed = true;
  const plaintext = typeof config.api_key === 'string' ? config.api_key : '';
  const storedCipher = typeof config[AI_API_KEY_CIPHER] === 'string' ? config[AI_API_KEY_CIPHER] : '';
  stripPublicAiSecretFields(config);
  delete config[AI_API_KEY_CIPHER];
  runtimeAiApiKey = '';
  aiApiKeyWarning = '';

  if (plaintext) {
    runtimeAiApiKey = plaintext;
    const encrypted = encryptProxyPassword(plaintext);
    if (encrypted) config[AI_API_KEY_CIPHER] = encrypted;
    else aiApiKeyWarning = AI_SECURE_STORAGE_UNAVAILABLE;
    return true;
  }
  if (!storedCipher) return changed;
  config[AI_API_KEY_CIPHER] = storedCipher;
  if (!encryptionAvailable()) {
    aiApiKeyWarning = AI_SECURE_STORAGE_UNAVAILABLE;
    return changed;
  }
  try {
    const decrypted = safeStorage.decryptString(Buffer.from(storedCipher, 'base64'));
    if (typeof decrypted !== 'string') throw new TypeError('Invalid decrypted AI API key');
    runtimeAiApiKey = decrypted;
  } catch {
    aiApiKeyWarning = AI_KEY_DECRYPT_FAILED;
  }
  return changed;
}

function hydrateProxyPassword(settings) {
  let changed = false;
  const embeddedPassword = extractEmbeddedProxyPassword(settings);
  if (Object.prototype.hasOwnProperty.call(settings, 'proxy_password')) changed = true;
  const plaintext = typeof settings.proxy_password === 'string' ? settings.proxy_password : '';
  const storedCipher = typeof settings[PROXY_PASSWORD_CIPHER] === 'string'
    ? settings[PROXY_PASSWORD_CIPHER] : '';
  stripPublicSecretFields(settings);
  delete settings[PROXY_PASSWORD_CIPHER];
  runtimeProxyPassword = '';
  proxyPasswordWarning = '';

  const password = plaintext || embeddedPassword;
  if (password) {
    runtimeProxyPassword = password;
    const encrypted = encryptProxyPassword(password);
    if (encrypted) settings[PROXY_PASSWORD_CIPHER] = encrypted;
    else proxyPasswordWarning = SECURE_STORAGE_UNAVAILABLE;
    return true;
  }
  if (!storedCipher) return changed;
  settings[PROXY_PASSWORD_CIPHER] = storedCipher;
  if (!encryptionAvailable()) {
    proxyPasswordWarning = SECURE_STORAGE_UNAVAILABLE;
    return changed;
  }
  try {
    const decrypted = safeStorage.decryptString(Buffer.from(storedCipher, 'base64'));
    if (typeof decrypted !== 'string') throw new TypeError('Invalid decrypted proxy password');
    runtimeProxyPassword = decrypted;
  } catch {
    proxyPasswordWarning = PROXY_PASSWORD_DECRYPT_FAILED;
  }
  return changed;
}

function serializableCache() {
  const copy = structuredClone(cache || {});
  if (playbackPersisted) delete copy.playback;
  if (seriesPersisted) delete copy.series;
  if (copy.settings) {
    stripPublicSecretFields(copy.settings);
    if (!copy.settings[PROXY_PASSWORD_CIPHER]) delete copy.settings[PROXY_PASSWORD_CIPHER];
  }
  if (copy.aiConfig && typeof copy.aiConfig === 'object' && !Array.isArray(copy.aiConfig)) {
    stripPublicAiSecretFields(copy.aiConfig);
    if (!copy.aiConfig[AI_API_KEY_CIPHER]) delete copy.aiConfig[AI_API_KEY_CIPHER];
  }
  return copy;
}

function compactSeriesList(list, { includeDismissed = false } = {}) {
  if (!Array.isArray(list)) return false;
  let changed = false;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const removable = item.forgotten === true || (includeDismissed && item.dismissed === true);
    if (removable && Array.isArray(item.episodes) && item.episodes.length > 0) {
      item.total = Math.max(Number(item.total) || 0, item.episodes.length);
      item.episodes = [];
      changed = true;
    }
  }
  return changed;
}

function compactOldestActiveSeries(payload, limitBytes) {
  if (!Array.isArray(payload.series)) return false;
  const candidates = payload.series
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item && typeof item === 'object' && Array.isArray(item.episodes) && item.episodes.length > 0)
    .sort((a, b) => ((Number(a.item.updatedAt) || 0) - (Number(b.item.updatedAt) || 0)) || (b.index - a.index))
    .map(({ item }) => item);
  if (!candidates.length) return false;
  let estimatedBytes = Buffer.byteLength(JSON.stringify(payload));
  if (estimatedBytes <= limitBytes) return false;
  let changed = false;
  for (const item of candidates) {
    const episodeBytes = Buffer.byteLength(JSON.stringify(item.episodes));
    item.total = Math.max(Number(item.total) || 0, item.episodes.length);
    item.episodes = [];
    changed = true;
    estimatedBytes -= Math.max(0, episodeBytes - 2);
    if (estimatedBytes <= limitBytes) {
      estimatedBytes = Buffer.byteLength(JSON.stringify(payload));
      if (estimatedBytes <= limitBytes) break;
    }
  }
  return changed;
}

function syncCompactedSeries(payload) {
  if (!Array.isArray(payload?.series)) return;
  if (Array.isArray(cache?.series)) {
    cache.series.splice(0, cache.series.length, ...payload.series);
  } else if (cache) {
    cache.series = payload.series;
  }
}

function writeStoreWithCompaction(payload) {
  const compactBytes = Buffer.byteLength(JSON.stringify(payload));
  const initialPretty = compactBytes > COMPACT_JSON_THRESHOLD_BYTES ? 0 : 2;
  try {
    return { serialized: writeJsonAtomic(dataFile, payload, { maxBytes, pretty: initialPretty }), compacted: false };
  } catch (error) {
    if (error.code !== 'STORE_TOO_LARGE') throw error;
  }
  let compacted = compactSeriesList(payload.series, { includeDismissed: false });
  if (compacted) {
    try {
      return { serialized: writeJsonAtomic(dataFile, payload, { maxBytes, pretty: initialPretty }), compacted: true };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (compactSeriesList(payload.series, { includeDismissed: true })) {
    compacted = true;
    try {
      return { serialized: writeJsonAtomic(dataFile, payload, { maxBytes, pretty: initialPretty }), compacted: true };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (initialPretty !== 0) {
    try {
      return { serialized: writeJsonAtomic(dataFile, payload, { maxBytes, pretty: 0 }), compacted };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (compactOldestActiveSeries(payload, maxBytes)) {
    compacted = true;
  }
  return { serialized: writeJsonAtomic(dataFile, payload, { maxBytes, pretty: 0 }), compacted };
}

function writeSeriesWithCompaction(list, limitBytes = seriesMaxBytes) {
  const next = Array.isArray(list) ? structuredClone(list) : [];
  const compactBytes = Buffer.byteLength(JSON.stringify(next));
  const initialPretty = compactBytes > COMPACT_JSON_THRESHOLD_BYTES ? 0 : 2;
  try {
    return { serialized: writeJsonAtomic(seriesFile, next, { maxBytes: limitBytes, pretty: initialPretty }), list: next, compacted: false };
  } catch (error) {
    if (error.code !== 'STORE_TOO_LARGE') throw error;
  }
  let compacted = compactSeriesList(next, { includeDismissed: false });
  if (compacted) {
    try {
      return { serialized: writeJsonAtomic(seriesFile, next, { maxBytes: limitBytes, pretty: initialPretty }), list: next, compacted: true };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (compactSeriesList(next, { includeDismissed: true })) {
    compacted = true;
    try {
      return { serialized: writeJsonAtomic(seriesFile, next, { maxBytes: limitBytes, pretty: initialPretty }), list: next, compacted: true };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (initialPretty !== 0) {
    try {
      return { serialized: writeJsonAtomic(seriesFile, next, { maxBytes: limitBytes, pretty: 0 }), list: next, compacted };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  const wrapper = { series: next };
  if (compactOldestActiveSeries(wrapper, limitBytes)) {
    compacted = true;
  }
  return { serialized: writeJsonAtomic(seriesFile, wrapper.series, { maxBytes: limitBytes, pretty: 0 }), list: wrapper.series, compacted };
}

function loadCache() {
  if (!dataFile) throw new Error('store 未初始化');
  if (cache) return cache;
  let secretsChanged = false;
  let oversizedRecovery = false;
  let fileExisted = false;
  try {
    const fileSize = fs.statSync(dataFile).size;
    fileExisted = true;
    if (fileSize > maxBytes * 2) {
      throw Object.assign(new Error('STORE_TOO_LARGE'), { code: 'STORE_TOO_LARGE' });
    }
    oversizedRecovery = fileSize > maxBytes;
    cache = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
      throw new TypeError('Invalid store document');
    }
    for (const key of ['tasks', 'series', 'mergeTasks', 'customStrategies']) {
      if (key in cache && !Array.isArray(cache[key])) throw new TypeError(`Invalid store ${key}`);
    }
    for (const key of ['settings', 'playback', 'aiConfig']) {
      if (key in cache && (!cache[key] || typeof cache[key] !== 'object' || Array.isArray(cache[key]))) {
        throw new TypeError(`Invalid store ${key}`);
      }
    }
    if ('localStrategyOverride' in cache && cache.localStrategyOverride !== null
        && (typeof cache.localStrategyOverride !== 'object' || Array.isArray(cache.localStrategyOverride))) {
      throw new TypeError('Invalid store localStrategyOverride');
    }
    if (oversizedRecovery && !(Array.isArray(cache.series) && cache.series.length > 0)) {
      const payload = serializableCache();
      const { serialized, compacted } = writeStoreWithCompaction(payload);
      if (compacted) syncCompactedSeries(payload);
      durable = serialized;
      durableCompact = JSON.stringify(payload);
      oversizedRecovery = false;
    }
  } catch (e) {
    cache = {};
    fileExisted = false;
    if (e.code !== 'ENOENT') {
      const message = e.code === 'STORE_TOO_LARGE'
        ? `本地记录超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限；已保留原文件并暂停保存，请先备份并清理旧任务或剧库。`
        : READ_ERROR_MESSAGE;
      readError = new Error(message, { cause: e });
      readError.code = 'STORE_READ_FAILED';
      reportReadError(message);
    }
  }
  if (!Array.isArray(cache.tasks)) cache.tasks = [];
  if (!cache.settings || typeof cache.settings !== 'object') cache.settings = {};
  if (!cache.aiConfig || typeof cache.aiConfig !== 'object' || Array.isArray(cache.aiConfig)) cache.aiConfig = {};
  secretsChanged = hydrateProxyPassword(cache.settings);
  if (hydrateAiApiKey(cache.aiConfig)) secretsChanged = true;
  const compactSnapshot = JSON.stringify(serializableCache());
  durable = compactSnapshot;
  durableCompact = fileExisted && !oversizedRecovery && !secretsChanged ? compactSnapshot : null;
  if (secretsChanged && !readError) flush();
  return cache;
}

function flush() {
  if (!dataFile) return;
  if (readError) {
    cache = JSON.parse(durable);
    reportReadError(readError.message);
    throw readError;
  }
  try {
    const payload = serializableCache();
    const compact = JSON.stringify(payload);
    if (!playbackCleanupPending && !seriesCleanupPending && durableCompact !== null
        && compact === durableCompact && Buffer.byteLength(compact) <= maxBytes && fs.existsSync(dataFile)) {
      return;
    }
    const { serialized, compacted } = writeStoreWithCompaction(payload);
    if (compacted) syncCompactedSeries(payload);
    durable = serialized;
    durableCompact = JSON.stringify(payload);
    if (writeError) {
      writeError = false;
      try { errorHandler?.(null); } catch {}
    }
    if (playbackPersisted) {
      if (cache) delete cache.playback;
      playbackCleanupPending = false;
    }
    if (seriesPersisted) {
      if (cache) delete cache.series;
      seriesCleanupPending = false;
    }
  } catch (e) {
    cache = JSON.parse(durable);
    writeError = true;
    const message = e.code === 'STORE_TOO_LARGE'
      ? e.message
      : '保存失败，请检查磁盘空间或目录权限；本次变更未能保存。';
    try { errorHandler?.({ error: message }); } catch {}
    throw e;
  }
}

function playbackPathFor(filePath) {
  const extension = path.extname(filePath);
  return path.join(path.dirname(filePath), `${path.basename(filePath, extension)}.playback${extension || '.json'}`);
}

function seriesPathFor(filePath) {
  const extension = path.extname(filePath);
  return path.join(path.dirname(filePath), `${path.basename(filePath, extension)}.series${extension || '.json'}`);
}

function playbackReadFailure(cause) {
  const error = new Error(PLAYBACK_READ_ERROR_MESSAGE, { cause });
  error.code = 'PLAYBACK_READ_FAILED';
  return error;
}

function seriesReadFailure(cause) {
  const error = new Error(SERIES_READ_ERROR_MESSAGE, { cause });
  error.code = 'SERIES_READ_FAILED';
  return error;
}

function mergeSeriesLists(primary, legacy) {
  const merged = Array.isArray(primary) ? structuredClone(primary) : [];
  if (!Array.isArray(legacy) || legacy.length === 0) return { list: merged, changed: false };
  const byId = new Map();
  merged.forEach((item, index) => {
    if (item && typeof item === 'object' && item.series_id != null) byId.set(String(item.series_id), index);
  });
  let changed = false;
  for (const item of legacy) {
    if (!item || typeof item !== 'object') continue;
    const sid = item.series_id != null ? String(item.series_id) : '';
    if (!sid || !byId.has(sid)) {
      if (sid) byId.set(sid, merged.length);
      merged.push(structuredClone(item));
      changed = true;
      continue;
    }
    const index = byId.get(sid);
    const current = merged[index];
    if ((Number(item.updatedAt) || 0) > (Number(current?.updatedAt) || 0)) {
      merged[index] = structuredClone(item);
      changed = true;
    }
  }
  return { list: merged, changed };
}

function cleanupLegacySeries() {
  if (!seriesPersisted || readError) return;
  const hasLegacy = Boolean(cache && Object.prototype.hasOwnProperty.call(cache, 'series'));
  if (!hasLegacy && !seriesCleanupPending) return;
  if (hasLegacy) delete cache.series;
  try {
    flush();
    seriesCleanupPending = false;
  } catch {
    seriesCleanupPending = true;
  }
}

function cleanupLegacyPlayback() {
  if (!playbackPersisted || readError) return;
  const hasLegacy = Boolean(cache && Object.prototype.hasOwnProperty.call(cache, 'playback'));
  if (!hasLegacy && !playbackCleanupPending) return;
  if (hasLegacy) delete cache.playback;
  try {
    flush();
    playbackCleanupPending = false;
  } catch {
    playbackCleanupPending = true;
  }
}

function loadSeriesCache() {
  if (seriesCache) return seriesCache;
  if (seriesReadError) throw seriesReadError;
  const legacy = Array.isArray(cache?.series) ? cache.series : null;
  let fallback = legacy ? structuredClone(legacy) : [];
  try {
    if (fs.existsSync(seriesFile)) {
      const fileSize = fs.statSync(seriesFile).size;
      if (fileSize > seriesMaxBytes * 2) {
        throw Object.assign(new Error('SERIES_TOO_LARGE'), { code: 'STORE_TOO_LARGE' });
      }
      const oversizedRecovery = fileSize > seriesMaxBytes;
      const parsed = JSON.parse(fs.readFileSync(seriesFile, 'utf8'));
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' && Array.isArray(parsed.series) ? parsed.series : null);
      if (!list) throw new TypeError('Invalid series document');
      const { list: merged, changed } = mergeSeriesLists(list, legacy);
      fallback = merged;
      if (changed || oversizedRecovery) {
        const result = writeSeriesWithCompaction(merged, seriesMaxBytes);
        seriesCache = result.list;
        durableSeriesCompact = JSON.stringify(result.list);
      } else {
        seriesCache = merged;
        durableSeriesCompact = JSON.stringify(merged);
      }
      seriesPersisted = true;
    } else {
      if (legacy && legacy.length > 0) {
        const result = writeSeriesWithCompaction(legacy, seriesMaxBytes);
        seriesCache = result.list;
        durableSeriesCompact = JSON.stringify(result.list);
      } else {
        seriesCache = [];
        durableSeriesCompact = null;
      }
      seriesPersisted = true;
    }
    cleanupLegacySeries();
    return seriesCache;
  } catch (error) {
    if (error.code === 'ENOENT') {
      seriesCache = fallback;
      durableSeriesCompact = null;
      seriesPersisted = false;
      return seriesCache;
    }
    seriesReadError = seriesReadFailure(error);
    reportReadError(SERIES_READ_ERROR_MESSAGE);
    throw seriesReadError;
  }
}

function loadPlaybackCache() {
  if (playbackCache) return playbackCache;
  if (playbackReadError) throw playbackReadError;
  const legacy = cache?.playback && typeof cache.playback === 'object' && !Array.isArray(cache.playback)
    ? cache.playback : null;
  let fallback = legacy ? structuredClone(legacy) : {};
  try {
    if (fs.existsSync(playbackFile)) {
      if (fs.statSync(playbackFile).size > playbackMaxBytes) {
        throw Object.assign(new Error('PLAYBACK_TOO_LARGE'), { code: 'STORE_TOO_LARGE' });
      }
      const parsed = JSON.parse(fs.readFileSync(playbackFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('Invalid playback document');
      const next = { ...parsed };
      let changed = false;
      if (legacy) {
        for (const [seriesId, record] of Object.entries(legacy)) {
          const current = next[seriesId];
          if (!current || Number(record?.updatedAt) > Number(current?.updatedAt)) {
            next[seriesId] = record;
            changed = true;
          }
        }
      }
      fallback = structuredClone(next);
      if (changed) writeJsonAtomic(playbackFile, next, { maxBytes: playbackMaxBytes });
      playbackCache = next;
      playbackPersisted = true;
    } else {
      const next = legacy ? structuredClone(legacy) : {};
      if (legacy && Object.keys(legacy).length) {
        writeJsonAtomic(playbackFile, next, { maxBytes: playbackMaxBytes });
      }
      playbackCache = next;
      playbackPersisted = true;
    }
    cleanupLegacyPlayback();
    return playbackCache;
  } catch (error) {
    if (error.code === 'ENOENT') {
      playbackCache = fallback;
      playbackPersisted = false;
      return playbackCache;
    }
    playbackReadError = playbackReadFailure(error);
    reportReadError(PLAYBACK_READ_ERROR_MESSAGE);
    throw playbackReadError;
  }
}

function init(filePath, {
  safeStorage: injectedSafeStorage,
  maxBytes: injectedMaxBytes,
  playbackMaxBytes: injectedPlaybackMaxBytes,
  seriesMaxBytes: injectedSeriesMaxBytes,
} = {}) {
  dataFile = filePath;
  playbackFile = playbackPathFor(filePath);
  seriesFile = seriesPathFor(filePath);
  safeStorage = injectedSafeStorage || null;
  maxBytes = Number(injectedMaxBytes) > 0 ? Number(injectedMaxBytes) : 32 * 1024 * 1024;
  playbackMaxBytes = Number(injectedPlaybackMaxBytes) > 0 ? Number(injectedPlaybackMaxBytes) : 16 * 1024 * 1024;
  seriesMaxBytes = Number(injectedSeriesMaxBytes) > 0 ? Number(injectedSeriesMaxBytes) : maxBytes;
  cache = null;
  playbackCache = null;
  seriesCache = null;
  durableCompact = null;
  durableSeriesCompact = null;
  readError = null;
  playbackReadError = null;
  seriesReadError = null;
  playbackCleanupPending = false;
  seriesCleanupPending = false;
  playbackPersisted = false;
  seriesPersisted = false;
  writeError = false;
  runtimeProxyPassword = '';
  proxyPasswordWarning = '';
  runtimeAiApiKey = '';
  aiApiKeyWarning = '';
  loadCache();
  if (!readError) {
    try { loadSeriesCache(); }
    catch { /* The error handler has already reported it; keep the rest of the app usable. */ }
    try { loadPlaybackCache(); }
    catch { /* The error handler has already reported it; keep the rest of the app usable. */ }
  }
}

function getSettings() {
  const settings = { ...loadCache().settings };
  const hasStoredPassword = Object.prototype.hasOwnProperty.call(settings, PROXY_PASSWORD_CIPHER);
  delete settings[PROXY_PASSWORD_CIPHER];
  if (runtimeProxyPassword || hasStoredPassword || proxyPasswordWarning) {
    settings.proxy_password = runtimeProxyPassword;
    settings.proxy_password_set = !!runtimeProxyPassword || hasStoredPassword;
    settings.proxy_password_warning = proxyPasswordWarning;
  }
  return settings;
}

function saveSettings(settings, { clearProxyPassword = false } = {}) {
  const current = loadCache();
  const previousCache = structuredClone(current);
  const previousPassword = runtimeProxyPassword;
  const previousWarning = proxyPasswordWarning;
  const incoming = settings && typeof settings === 'object' ? structuredClone(settings) : {};
  const shouldClear = clearProxyPassword === true || incoming.clear_proxy_password === true;
  const embeddedPassword = extractEmbeddedProxyPassword(incoming);
  const requestedPassword = typeof incoming.proxy_password === 'string' ? incoming.proxy_password : '';
  const currentCipher = typeof current.settings[PROXY_PASSWORD_CIPHER] === 'string'
    ? current.settings[PROXY_PASSWORD_CIPHER] : '';
  stripPublicSecretFields(incoming);
  delete incoming[PROXY_PASSWORD_CIPHER];

  let nextPassword = runtimeProxyPassword;
  let nextCipher = currentCipher;
  let nextWarning = proxyPasswordWarning;
  if (shouldClear) {
    nextPassword = '';
    nextCipher = '';
    nextWarning = '';
  } else if (requestedPassword || embeddedPassword) {
    const password = requestedPassword || embeddedPassword;
    if (password === nextPassword && nextCipher) {
      nextWarning = proxyPasswordWarning;
    } else {
      nextPassword = password;
      nextCipher = encryptProxyPassword(password) || '';
      nextWarning = nextCipher ? '' : SECURE_STORAGE_UNAVAILABLE;
    }
  } else if (nextPassword && !nextCipher) {
    nextCipher = encryptProxyPassword(nextPassword) || '';
    if (nextCipher) nextWarning = '';
  }

  if (nextCipher) incoming[PROXY_PASSWORD_CIPHER] = nextCipher;
  current.settings = incoming;
  runtimeProxyPassword = nextPassword;
  proxyPasswordWarning = nextWarning;
  try {
    flush();
  } catch (error) {
    cache = previousCache;
    runtimeProxyPassword = previousPassword;
    proxyPasswordWarning = previousWarning;
    throw error;
  }
}

function getAnnouncementState() {
  const state = loadCache().announcement;
  return state && typeof state === 'object' && !Array.isArray(state) ? structuredClone(state) : {};
}

function saveAnnouncementState(patch) {
  loadCache().announcement = { ...getAnnouncementState(), ...patch };
  flush();
}

function getAiConfig({ includeSecret = false } = {}) {
  const raw = loadCache().aiConfig;
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  const hasStoredKey = Object.prototype.hasOwnProperty.call(config, AI_API_KEY_CIPHER) && Boolean(config[AI_API_KEY_CIPHER]);
  delete config[AI_API_KEY_CIPHER];
  stripPublicAiSecretFields(config);
  config.api_key_set = Boolean(runtimeAiApiKey) || hasStoredKey;
  if (aiApiKeyWarning) config.api_key_warning = aiApiKeyWarning;
  if (includeSecret === true) config.api_key = runtimeAiApiKey;
  return config;
}

function saveAiConfig(patch, { clearApiKey = false } = {}) {
  const current = loadCache();
  const previousCache = structuredClone(current);
  const previousKey = runtimeAiApiKey;
  const previousWarning = aiApiKeyWarning;
  const base = current.aiConfig && typeof current.aiConfig === 'object' && !Array.isArray(current.aiConfig)
    ? structuredClone(current.aiConfig)
    : {};
  const incoming = patch && typeof patch === 'object' && !Array.isArray(patch) ? structuredClone(patch) : {};
  const shouldClear = clearApiKey === true || incoming.clear_api_key === true;
  const requestedKey = typeof incoming.api_key === 'string' ? incoming.api_key.trim() : '';
  const currentCipher = typeof base[AI_API_KEY_CIPHER] === 'string' ? base[AI_API_KEY_CIPHER] : '';

  stripPublicAiSecretFields(incoming);
  delete incoming[AI_API_KEY_CIPHER];
  const merged = { ...base, ...incoming };
  stripPublicAiSecretFields(merged);
  delete merged[AI_API_KEY_CIPHER];

  let nextKey = runtimeAiApiKey;
  let nextCipher = currentCipher;
  let nextWarning = aiApiKeyWarning;
  if (shouldClear) {
    nextKey = '';
    nextCipher = '';
    nextWarning = '';
  } else if (requestedKey) {
    if (requestedKey === nextKey && nextCipher) {
      nextWarning = aiApiKeyWarning;
    } else {
      nextKey = requestedKey;
      nextCipher = encryptProxyPassword(requestedKey) || '';
      nextWarning = nextCipher ? '' : AI_SECURE_STORAGE_UNAVAILABLE;
    }
  } else if (nextKey && !nextCipher) {
    nextCipher = encryptProxyPassword(nextKey) || '';
    if (nextCipher) nextWarning = '';
  }

  if (nextCipher) merged[AI_API_KEY_CIPHER] = nextCipher;
  current.aiConfig = merged;
  runtimeAiApiKey = nextKey;
  aiApiKeyWarning = nextWarning;
  try {
    flush();
  } catch (error) {
    cache = previousCache;
    runtimeAiApiKey = previousKey;
    aiApiKeyWarning = previousWarning;
    throw error;
  }
  return getAiConfig();
}

function getLocalStrategyOverride() {
  const state = loadCache().localStrategyOverride;
  return state && typeof state === 'object' && !Array.isArray(state) ? structuredClone(state) : null;
}

function saveLocalStrategyOverride(override) {
  loadCache().localStrategyOverride = override && typeof override === 'object' && !Array.isArray(override)
    ? structuredClone(override)
    : null;
  flush();
  return getLocalStrategyOverride();
}

function getCustomStrategies() {
  const list = loadCache().customStrategies;
  return Array.isArray(list) ? structuredClone(list) : [];
}

function saveCustomStrategies(list) {
  loadCache().customStrategies = Array.isArray(list) ? structuredClone(list) : [];
  flush();
  return getCustomStrategies();
}

function getTasks() {
  return loadCache().tasks;
}

function stripTaskFunctions(tasks) {
  if (!Array.isArray(tasks)) return [];
  return tasks.map((task) => {
    if (!task || typeof task !== 'object' || Array.isArray(task)) return task;
    const clean = {};
    for (const [key, value] of Object.entries(task)) {
      if (typeof value === 'function') continue;
      clean[key] = value;
    }
    return clean;
  });
}

function saveTasks(tasks) {
  loadCache().tasks = stripTaskFunctions(tasks);
  flush();
}

// ===== 短剧档案（独立文件保存，避免下载队列高频持久化时反复重写庞大剧库）=====
function getSeries() {
  loadCache();
  if (readError) return [];
  try {
    const list = loadSeriesCache();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveSeries(list) {
  loadCache();
  if (readError) throw readError;
  loadSeriesCache();
  const next = Array.isArray(list) ? structuredClone(list) : [];
  const compact = JSON.stringify(next);
  if (seriesPersisted && durableSeriesCompact !== null && compact === durableSeriesCompact
      && Buffer.byteLength(compact) <= seriesMaxBytes && fs.existsSync(seriesFile)) {
    seriesCache = next;
    cleanupLegacySeries();
    return;
  }
  try {
    const result = writeSeriesWithCompaction(next, seriesMaxBytes);
    seriesCache = result.list;
    durableSeriesCompact = JSON.stringify(result.list);
    seriesPersisted = true;
    if (writeError) {
      writeError = false;
      try { errorHandler?.(null); } catch {}
    }
  } catch (error) {
    writeError = true;
    const message = error.code === 'STORE_TOO_LARGE'
      ? error.message
      : '短剧档案保存失败，已保留上次成功记录；请检查磁盘空间或目录权限。';
    try { errorHandler?.({ error: message }); } catch {}
    throw error;
  }
  cleanupLegacySeries();
}

// ===== 播放进度（断点续播）=====
function getPlayback() {
  loadCache();
  return structuredClone(loadPlaybackCache());
}

function savePlayback(map) {
  loadCache();
  if (readError) throw readError;
  loadPlaybackCache();
  const next = structuredClone(map || {});
  try {
    writeJsonAtomic(playbackFile, next, { maxBytes: playbackMaxBytes });
    playbackCache = next;
    playbackPersisted = true;
    if (writeError) {
      writeError = false;
      try { errorHandler?.(null); } catch {}
    }
  } catch (error) {
    writeError = true;
    const message = error.code === 'STORE_TOO_LARGE'
      ? error.message
      : '播放进度保存失败，已保留上次成功记录；请检查磁盘空间或目录权限。';
    try { errorHandler?.({ error: message }); } catch {}
    throw error;
  }
  cleanupLegacyPlayback();
}

function updatePlayback(updater) {
  loadCache();
  if (readError) throw readError;
  loadPlaybackCache();
  const next = structuredClone(playbackCache || {});
  const result = updater(next);
  savePlayback(next);
  return result;
}

// ===== 合并任务记录 =====
function getMergeTasks() {
  const c = loadCache();
  if (!Array.isArray(c.mergeTasks)) c.mergeTasks = [];
  return c.mergeTasks;
}

function saveMergeTasks(list) {
  loadCache().mergeTasks = list || [];
  flush();
}

module.exports = {
  setErrorHandler: (handler) => { errorHandler = handler; },
  init,
  getSettings,
  saveSettings,
  getAnnouncementState,
  saveAnnouncementState,
  getAiConfig,
  saveAiConfig,
  getLocalStrategyOverride,
  saveLocalStrategyOverride,
  getCustomStrategies,
  saveCustomStrategies,
  getTasks,
  saveTasks,
  getSeries,
  saveSeries,
  getPlayback,
  savePlayback,
  updatePlayback,
  getMergeTasks,
  saveMergeTasks,
};
