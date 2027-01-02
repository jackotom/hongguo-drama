/**
 * store.js - 红果短剧持久化模块（兼容原资料格式）
 * 主 JSON 保存设置与下载队列；短剧档案与高频播放进度分别独立原子写入，
 * 避免下载队列更新时反复重写体积较大的短剧剧库或拖慢播放。
 */
const fs = require('fs');
const path = require('path');
const {
  writeJsonAtomic,
  writeJsonAtomicAsync,
  isRetryableRenameError,
  DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS,
} = require('./native/atomic-json');

function createWriteChannel() {
  return {
    generation: 0,
    persistedGeneration: 0,
    inFlight: false,
    exhausted: false,
    lastError: null,
    lastErrorMessage: '',
    lastErrorCode: '',
    wakeSleep: null,
    abortController: null,
    retryPromise: null,
    retryResetRequested: false,
  };
}

function createWriteChannels() {
  return {
    data: createWriteChannel(),
    series: createWriteChannel(),
    playback: createWriteChannel(),
  };
}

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
let retryDelaysMs = DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS;
let retryPlatform = null;
let storeInstanceId = 0;
let channels = createWriteChannels();
let safeStorage = null;
let runtimeProxyPassword = '';
let proxyPasswordWarning = '';
let proxyPasswordHydrated = false;
// Decrypted keys by provider: { [provider]: { key, warning } }. Filled on save or first use.
let runtimeAiKeys = {};
let maxBytes = 32 * 1024 * 1024;
let playbackMaxBytes = 16 * 1024 * 1024;
let seriesMaxBytes = 32 * 1024 * 1024;
const COMPACT_JSON_THRESHOLD_BYTES = 64 * 1024;
const PROXY_PASSWORD_CIPHER = 'proxy_password_ciphertext';
// On disk: { [provider]: { ciphertext, baseUrl, ...AI_MODEL_FIELDS } }
const AI_API_KEYS = 'ai_api_keys';
// Up to 10.8.0 one key was shared by all providers.
const LEGACY_AI_API_KEY_CIPHER = 'ai_api_key_ciphertext';
const DEFAULT_AI_PROVIDER = 'deepseek';
const AI_MODEL_FIELDS = ['model', 'effort', 'translationModel', 'translationEffort'];
const SECURE_STORAGE_UNAVAILABLE = '系统安全存储不可用；代理密码仅在本次运行期间保留，重启后需要重新输入。';
const PROXY_PASSWORD_DECRYPT_FAILED = '已保存的代理密码无法解密；原密文已保留，可重新输入密码或清除。';
const AI_SECURE_STORAGE_UNAVAILABLE = '系统安全存储不可用；AI API Key 仅在本次运行期间保留，重启后需要重新输入。';
const AI_KEY_DECRYPT_FAILED = '已保存的 AI API Key 无法解密；原密文已保留，可重新输入或清除。';
const READ_ERROR_MESSAGE = '读取本地数据失败，已保留原文件并暂停保存；请检查文件或目录权限，恢复数据后重启应用。';
const PLAYBACK_READ_ERROR_MESSAGE = '读取播放进度失败，已保留原文件并暂停覆盖；请检查文件或目录权限，恢复数据后重启应用。';
const SERIES_READ_ERROR_MESSAGE = '读取短剧档案失败，已保留原文件并暂停覆盖；请检查文件或目录权限，恢复数据后重启应用。';
const DATA_WRITE_ERROR_MESSAGE = '保存失败，请检查磁盘空间或目录权限；本次变更未能保存。';
const SERIES_WRITE_ERROR_MESSAGE = '短剧档案保存失败，已保留上次成功记录；请检查磁盘空间或目录权限。';
const PLAYBACK_WRITE_ERROR_MESSAGE = '播放进度保存失败，已保留上次成功记录；请检查磁盘空间或目录权限。';
const DATA_LOCK_ERROR_MESSAGE = '保存失败，目标文件可能正被其他程序占用，已保留原文件；请关闭占用后点击“重试保存”。';
const SERIES_LOCK_ERROR_MESSAGE = '短剧档案保存失败，目标文件可能正被其他程序占用，已保留原文件；请关闭占用后点击“重试保存”。';
const PLAYBACK_LOCK_ERROR_MESSAGE = '播放进度保存失败，目标文件可能正被其他程序占用，已保留原文件；请关闭占用后点击“重试保存”。';

function effectivePlatform() {
  return retryPlatform || (typeof process !== 'undefined' ? process.platform : '');
}

function isLockError(error) {
  return isRetryableRenameError(error, effectivePlatform());
}

function lockErrorMessageFor(name) {
  if (name === 'series') return SERIES_LOCK_ERROR_MESSAGE;
  if (name === 'playback') return PLAYBACK_LOCK_ERROR_MESSAGE;
  return DATA_LOCK_ERROR_MESSAGE;
}

function nonLockErrorMessageFor(name, error) {
  if (error?.code === 'STORE_TOO_LARGE') return error.message;
  if (name === 'series') return SERIES_WRITE_ERROR_MESSAGE;
  if (name === 'playback') return PLAYBACK_WRITE_ERROR_MESSAGE;
  return DATA_WRITE_ERROR_MESSAGE;
}

function firstExhaustedChannel() {
  for (const name of ['data', 'series', 'playback']) {
    if (channels[name].exhausted) return channels[name];
  }
  return null;
}

function reportChannelError(ch) {
  try {
    errorHandler?.({
      error: ch.lastErrorMessage,
      code: ch.lastErrorCode,
      retryable: ch.lastErrorCode !== 'STORE_TOO_LARGE',
    });
  } catch {}
}

function markChannelExhausted(ch, error, message, code) {
  ch.exhausted = true;
  ch.lastError = error;
  ch.lastErrorMessage = message;
  ch.lastErrorCode = code;
  writeError = true;
  reportChannelError(ch);
}

function clearChannelError(ch) {
  ch.exhausted = false;
  ch.lastError = null;
  ch.lastErrorMessage = '';
  ch.lastErrorCode = '';
  const remaining = firstExhaustedChannel();
  if (remaining) {
    writeError = true;
    reportChannelError(remaining);
  } else if (writeError) {
    writeError = false;
    try { errorHandler?.(null); } catch {}
  }
}

function disposePendingChannels() {
  storeInstanceId++;
  for (const ch of Object.values(channels)) {
    try { ch.abortController?.abort(); } catch {}
    try { ch.wakeSleep?.('disposed'); } catch {}
  }
  channels = createWriteChannels();
}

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
  delete config.saved_keys;
}

function loadAiApiKeys(config) {
  const stored = config[AI_API_KEYS];
  const keys = {};
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [provider, entry] of Object.entries(stored)) {
      if (entry && typeof entry.ciphertext === 'string' && entry.ciphertext) keys[provider] = entry;
    }
  }
  const plaintext = typeof config.api_key === 'string' ? config.api_key : '';
  const legacyCipher = typeof config[LEGACY_AI_API_KEY_CIPHER] === 'string' ? config[LEGACY_AI_API_KEY_CIPHER] : '';
  const changed = Object.hasOwn(config, 'api_key') || Object.hasOwn(config, LEGACY_AI_API_KEY_CIPHER);
  runtimeAiKeys = {};
  if (plaintext || legacyCipher) {
    const provider = config.provider || DEFAULT_AI_PROVIDER;
    const ciphertext = plaintext ? encryptProxyPassword(plaintext) || '' : legacyCipher;
    keys[provider] = {
      ciphertext,
      baseUrl: config.baseUrl || '',
      model: config.mode === 'cloud' ? config.model || '' : '',
    };
    if (plaintext) runtimeAiKeys[provider] = { key: plaintext, warning: ciphertext ? '' : AI_SECURE_STORAGE_UNAVAILABLE };
  }
  stripPublicAiSecretFields(config);
  delete config[LEGACY_AI_API_KEY_CIPHER];
  config[AI_API_KEYS] = keys;
  return changed;
}

function urlOrigin(value) {
  try { return new URL(value).origin; } catch { return ''; }
}

function findAiKeyEntry(config, { provider, baseUrl } = {}) {
  const id = provider || DEFAULT_AI_PROVIDER;
  const keys = config[AI_API_KEYS];
  if (!keys || !Object.hasOwn(keys, id)) return null;
  // "custom" can point to any server, so its key only belongs to the one it was saved for.
  if (id === 'custom' && urlOrigin(keys[id].baseUrl) !== urlOrigin(baseUrl)) return null;
  return keys[id];
}

function getAiApiKey({ provider, baseUrl } = {}) {
  const id = provider || DEFAULT_AI_PROVIDER;
  const entry = findAiKeyEntry(loadCache().aiConfig, { provider: id, baseUrl });
  if (!entry) return '';
  if (!runtimeAiKeys[id]) {
    const state = { key: '', warning: '' };
    if (!encryptionAvailable()) {
      state.warning = AI_SECURE_STORAGE_UNAVAILABLE;
    } else {
      try {
        const decrypted = safeStorage.decryptString(Buffer.from(entry.ciphertext, 'base64'));
        if (typeof decrypted !== 'string') throw new TypeError('Invalid decrypted AI API key');
        state.key = decrypted;
      } catch {
        state.warning = AI_KEY_DECRYPT_FAILED;
      }
    }
    runtimeAiKeys[id] = state;
  }
  return runtimeAiKeys[id].key;
}

function hydrateProxyPassword(settings, { decryptStored = false } = {}) {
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
    proxyPasswordHydrated = true;
    const encrypted = encryptProxyPassword(password);
    if (encrypted) settings[PROXY_PASSWORD_CIPHER] = encrypted;
    else proxyPasswordWarning = SECURE_STORAGE_UNAVAILABLE;
    return true;
  }
  if (!storedCipher) {
    proxyPasswordHydrated = true;
    return changed;
  }
  settings[PROXY_PASSWORD_CIPHER] = storedCipher;
  if (!decryptStored) {
    proxyPasswordHydrated = false;
    return changed;
  }
  proxyPasswordHydrated = true;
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

function ensureProxyPasswordHydrated() {
  if (proxyPasswordHydrated) return;
  const current = loadCache();
  hydrateProxyPassword(current.settings, { decryptStored: true });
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
    const keys = Object.entries(copy.aiConfig[AI_API_KEYS] || {}).filter(([, entry]) => entry.ciphertext);
    if (keys.length) copy.aiConfig[AI_API_KEYS] = Object.fromEntries(keys);
    else delete copy.aiConfig[AI_API_KEYS];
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

async function writeStoreWithCompactionAsync(payload, writeOptions) {
  const compactBytes = Buffer.byteLength(JSON.stringify(payload));
  const initialPretty = compactBytes > COMPACT_JSON_THRESHOLD_BYTES ? 0 : 2;
  try {
    return {
      serialized: await writeJsonAtomicAsync(dataFile, payload, { ...writeOptions, maxBytes, pretty: initialPretty }),
      compacted: false,
    };
  } catch (error) {
    if (error.code !== 'STORE_TOO_LARGE') throw error;
  }
  let compacted = compactSeriesList(payload.series, { includeDismissed: false });
  if (compacted) {
    try {
      return {
        serialized: await writeJsonAtomicAsync(dataFile, payload, { ...writeOptions, maxBytes, pretty: initialPretty }),
        compacted: true,
      };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (compactSeriesList(payload.series, { includeDismissed: true })) {
    compacted = true;
    try {
      return {
        serialized: await writeJsonAtomicAsync(dataFile, payload, { ...writeOptions, maxBytes, pretty: initialPretty }),
        compacted: true,
      };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (initialPretty !== 0) {
    try {
      return {
        serialized: await writeJsonAtomicAsync(dataFile, payload, { ...writeOptions, maxBytes, pretty: 0 }),
        compacted,
      };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (compactOldestActiveSeries(payload, maxBytes)) {
    compacted = true;
  }
  return {
    serialized: await writeJsonAtomicAsync(dataFile, payload, { ...writeOptions, maxBytes, pretty: 0 }),
    compacted,
  };
}

async function writeSeriesWithCompactionAsync(list, limitBytes, writeOptions) {
  const next = Array.isArray(list) ? structuredClone(list) : [];
  const compactBytes = Buffer.byteLength(JSON.stringify(next));
  const initialPretty = compactBytes > COMPACT_JSON_THRESHOLD_BYTES ? 0 : 2;
  try {
    return {
      serialized: await writeJsonAtomicAsync(seriesFile, next, { ...writeOptions, maxBytes: limitBytes, pretty: initialPretty }),
      list: next,
      compacted: false,
    };
  } catch (error) {
    if (error.code !== 'STORE_TOO_LARGE') throw error;
  }
  let compacted = compactSeriesList(next, { includeDismissed: false });
  if (compacted) {
    try {
      return {
        serialized: await writeJsonAtomicAsync(seriesFile, next, { ...writeOptions, maxBytes: limitBytes, pretty: initialPretty }),
        list: next,
        compacted: true,
      };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (compactSeriesList(next, { includeDismissed: true })) {
    compacted = true;
    try {
      return {
        serialized: await writeJsonAtomicAsync(seriesFile, next, { ...writeOptions, maxBytes: limitBytes, pretty: initialPretty }),
        list: next,
        compacted: true,
      };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  if (initialPretty !== 0) {
    try {
      return {
        serialized: await writeJsonAtomicAsync(seriesFile, next, { ...writeOptions, maxBytes: limitBytes, pretty: 0 }),
        list: next,
        compacted,
      };
    } catch (error) {
      if (error.code !== 'STORE_TOO_LARGE') throw error;
    }
  }
  const wrapper = { series: next };
  if (compactOldestActiveSeries(wrapper, limitBytes)) {
    compacted = true;
  }
  return {
    serialized: await writeJsonAtomicAsync(seriesFile, wrapper.series, { ...writeOptions, maxBytes: limitBytes, pretty: 0 }),
    list: wrapper.series,
    compacted,
  };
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
  if (loadAiApiKeys(cache.aiConfig)) secretsChanged = true;
  const compactSnapshot = JSON.stringify(serializableCache());
  durable = compactSnapshot;
  durableCompact = fileExisted && !oversizedRecovery && !secretsChanged ? compactSnapshot : null;
  if (secretsChanged && !readError) {
    // A full or read-only disk must not stop startup. flush() reports the error, and the next save writes this again.
    try { flush(); } catch {}
  }
  return cache;
}

function applyDataPersisted(serialized, payload, targetGen) {
  durable = serialized;
  durableCompact = JSON.stringify(payload);
  channels.data.persistedGeneration = Math.max(channels.data.persistedGeneration, targetGen);
  if (playbackPersisted) {
    if (cache) delete cache.playback;
    playbackCleanupPending = false;
  }
  if (seriesPersisted) {
    if (cache) delete cache.series;
    seriesCleanupPending = false;
  }
  if (channels.data.persistedGeneration >= channels.data.generation) {
    clearChannelError(channels.data);
  }
}

function sleepChannel(ch, ms, instanceId) {
  if (instanceId !== storeInstanceId) return Promise.resolve('disposed');
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      ch.wakeSleep = null;
      resolve('timeout');
    }, ms);
    ch.wakeSleep = reason => {
      clearTimeout(timer);
      ch.wakeSleep = null;
      resolve(reason || 'manual');
    };
  });
}

async function persistChannelAsync(name, targetGen, writeOptions, instanceId) {
  if (name === 'data') {
    if (!dataFile) return 'noop';
    if (readError) throw readError;
    const payload = serializableCache();
    const compact = JSON.stringify(payload);
    if (!playbackCleanupPending && !seriesCleanupPending && durableCompact !== null
        && compact === durableCompact && Buffer.byteLength(compact) <= maxBytes && fs.existsSync(dataFile)) {
      channels.data.persistedGeneration = Math.max(channels.data.persistedGeneration, targetGen);
      return 'noop';
    }
    const { serialized, compacted } = await writeStoreWithCompactionAsync(payload, writeOptions);
    if (instanceId !== storeInstanceId) return 'disposed';
    if (compacted && targetGen === channels.data.generation) syncCompactedSeries(payload);
    applyDataPersisted(serialized, payload, targetGen);
    return 'written';
  }
  if (name === 'series') {
    if (!seriesFile) return 'noop';
    if (readError) throw readError;
    if (seriesReadError) throw seriesReadError;
    const next = Array.isArray(seriesCache) ? structuredClone(seriesCache) : [];
    const compact = JSON.stringify(next);
    if (seriesPersisted && durableSeriesCompact !== null && compact === durableSeriesCompact
        && Buffer.byteLength(compact) <= seriesMaxBytes && fs.existsSync(seriesFile)) {
      channels.series.persistedGeneration = Math.max(channels.series.persistedGeneration, targetGen);
      return 'noop';
    }
    const result = await writeSeriesWithCompactionAsync(next, seriesMaxBytes, writeOptions);
    if (instanceId !== storeInstanceId) return 'disposed';
    if (targetGen === channels.series.generation) seriesCache = result.list;
    durableSeriesCompact = JSON.stringify(result.list);
    seriesPersisted = true;
    channels.series.persistedGeneration = Math.max(channels.series.persistedGeneration, targetGen);
    return 'written';
  }
  if (name === 'playback') {
    if (!playbackFile) return 'noop';
    if (readError) throw readError;
    if (playbackReadError) throw playbackReadError;
    const next = structuredClone(playbackCache || {});
    await writeJsonAtomicAsync(playbackFile, next, { ...writeOptions, maxBytes: playbackMaxBytes });
    if (instanceId !== storeInstanceId) return 'disposed';
    playbackPersisted = true;
    channels.playback.persistedGeneration = Math.max(channels.playback.persistedGeneration, targetGen);
    return 'written';
  }
  return 'noop';
}

function startChannelRetry(name, { delays = retryDelaysMs, initialDelay = true } = {}) {
  const ch = channels[name];
  if (ch.inFlight) return ch.retryPromise;
  const instanceId = storeInstanceId;
  const schedule = Array.isArray(delays) ? [...delays] : [...DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS];
  ch.inFlight = true;
  ch.retryResetRequested = false;
  ch.abortController = typeof AbortController === 'function' ? new AbortController() : null;

  const promise = (async () => {
    let attempt = 0;
    let needDelay = initialDelay;
    try {
      while (instanceId === storeInstanceId) {
        if (ch.retryResetRequested) {
          ch.retryResetRequested = false;
          attempt = 0;
          needDelay = false;
        }
        if (needDelay) {
          if (attempt >= schedule.length) {
            markChannelExhausted(ch, ch.lastError, lockErrorMessageFor(name), 'STORE_LOCKED');
            return { success: false, error: ch.lastErrorMessage, code: ch.lastErrorCode };
          }
          const wakeReason = await sleepChannel(ch, schedule[attempt], instanceId);
          if (instanceId !== storeInstanceId || wakeReason === 'disposed') {
            return { success: false, aborted: true };
          }
          if (wakeReason === 'manual' || ch.retryResetRequested) {
            ch.retryResetRequested = false;
            attempt = 0;
          } else {
            attempt++;
          }
        }
        needDelay = false;

        const targetGen = ch.generation;
        const writeOptions = {
          retryDelaysMs: [],
          platform: effectivePlatform(),
          signal: ch.abortController?.signal || null,
          shouldAbort: () => instanceId !== storeInstanceId || ch.generation !== targetGen,
        };
        try {
          const status = await persistChannelAsync(name, targetGen, writeOptions, instanceId);
          if (instanceId !== storeInstanceId || status === 'disposed') {
            return { success: false, aborted: true };
          }
          if (ch.persistedGeneration < ch.generation) {
            attempt = 0;
            needDelay = false;
            continue;
          }
          clearChannelError(ch);
          if (name === 'series') cleanupLegacySeries();
          if (name === 'playback') cleanupLegacyPlayback();
          return { success: true };
        } catch (error) {
          if (instanceId !== storeInstanceId) return { success: false, aborted: true };
          if (error?.code === 'ATOMIC_WRITE_ABORTED') {
            if (ch.abortController?.signal?.aborted) return { success: false, aborted: true };
            // Newer state arrived before rename: drop stale snapshot and write the latest immediately.
            needDelay = false;
            continue;
          }
          if (isLockError(error)) {
            ch.lastError = error;
            if (ch.retryResetRequested) {
              ch.retryResetRequested = false;
              attempt = 0;
              needDelay = false;
              continue;
            }
            if (attempt < schedule.length) {
              needDelay = true;
              continue;
            }
            markChannelExhausted(ch, error, lockErrorMessageFor(name), 'STORE_LOCKED');
            return { success: false, error: ch.lastErrorMessage, code: ch.lastErrorCode };
          }
          const message = nonLockErrorMessageFor(name, error);
          const code = error?.code || 'STORE_WRITE_FAILED';
          markChannelExhausted(ch, error, message, code);
          return { success: false, error: message, code };
        }
      }
      return { success: false, aborted: true };
    } finally {
      if (instanceId === storeInstanceId) {
        ch.inFlight = false;
        ch.wakeSleep = null;
        ch.abortController = null;
        ch.retryPromise = null;
      }
    }
  })();

  ch.retryPromise = promise;
  return promise;
}

function flush() {
  if (!dataFile) return;
  if (readError) {
    cache = JSON.parse(durable);
    reportReadError(readError.message);
    throw readError;
  }
  const ch = channels.data;
  const targetGen = ++ch.generation;
  if (ch.inFlight) return;
  const hadExhausted = ch.exhausted;
  try {
    const payload = serializableCache();
    const compact = JSON.stringify(payload);
    if (!playbackCleanupPending && !seriesCleanupPending && durableCompact !== null
        && compact === durableCompact && Buffer.byteLength(compact) <= maxBytes && fs.existsSync(dataFile)) {
      ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
      if (ch.persistedGeneration >= ch.generation) clearChannelError(ch);
      return;
    }
    const { serialized, compacted } = writeStoreWithCompaction(payload);
    if (compacted) syncCompactedSeries(payload);
    applyDataPersisted(serialized, payload, targetGen);
  } catch (e) {
    if (isLockError(e)) {
      ch.lastError = e;
      ch.lastErrorCode = 'STORE_LOCKED';
      ch.lastErrorMessage = DATA_LOCK_ERROR_MESSAGE;
      if (!hadExhausted && retryDelaysMs.length > 0) {
        startChannelRetry('data', { delays: retryDelaysMs, initialDelay: true });
        return;
      }
      markChannelExhausted(ch, e, DATA_LOCK_ERROR_MESSAGE, 'STORE_LOCKED');
      return;
    }
    if (!hadExhausted) {
      cache = JSON.parse(durable);
      ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
    }
    writeError = true;
    const message = nonLockErrorMessageFor('data', e);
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
  seriesCleanupPending = true;
  try {
    flush();
  } catch {
    seriesCleanupPending = true;
  }
}

function cleanupLegacyPlayback() {
  if (!playbackPersisted || readError) return;
  const hasLegacy = Boolean(cache && Object.prototype.hasOwnProperty.call(cache, 'playback'));
  if (!hasLegacy && !playbackCleanupPending) return;
  if (hasLegacy) delete cache.playback;
  playbackCleanupPending = true;
  try {
    flush();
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
  retryDelaysMs: injectedRetryDelaysMs,
  platform: injectedPlatform,
} = {}) {
  disposePendingChannels();
  dataFile = filePath;
  playbackFile = playbackPathFor(filePath);
  seriesFile = seriesPathFor(filePath);
  safeStorage = injectedSafeStorage || null;
  maxBytes = Number(injectedMaxBytes) > 0 ? Number(injectedMaxBytes) : 32 * 1024 * 1024;
  playbackMaxBytes = Number(injectedPlaybackMaxBytes) > 0 ? Number(injectedPlaybackMaxBytes) : 16 * 1024 * 1024;
  seriesMaxBytes = Number(injectedSeriesMaxBytes) > 0 ? Number(injectedSeriesMaxBytes) : maxBytes;
  retryDelaysMs = Array.isArray(injectedRetryDelaysMs) ? [...injectedRetryDelaysMs] : DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS;
  retryPlatform = typeof injectedPlatform === 'string' ? injectedPlatform : null;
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
  proxyPasswordHydrated = false;
  runtimeAiKeys = {};
  loadCache();
  if (!readError) {
    try { loadSeriesCache(); }
    catch { /* The error handler has already reported it; keep the rest of the app usable. */ }
    try { loadPlaybackCache(); }
    catch { /* The error handler has already reported it; keep the rest of the app usable. */ }
  }
}

function getSettings({ includeSecret = true } = {}) {
  const current = loadCache();
  if (includeSecret !== false) ensureProxyPasswordHydrated();
  const settings = { ...current.settings };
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
  const previousHydrated = proxyPasswordHydrated;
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
  let nextHydrated = proxyPasswordHydrated;
  if (shouldClear) {
    nextPassword = '';
    nextCipher = '';
    nextWarning = '';
    nextHydrated = true;
  } else if (requestedPassword || embeddedPassword) {
    const password = requestedPassword || embeddedPassword;
    if (proxyPasswordHydrated && password === nextPassword && nextCipher) {
      nextWarning = proxyPasswordWarning;
    } else {
      nextPassword = password;
      nextCipher = encryptProxyPassword(password) || '';
      nextWarning = nextCipher ? '' : SECURE_STORAGE_UNAVAILABLE;
      nextHydrated = true;
    }
  } else if (nextPassword && !nextCipher) {
    nextCipher = encryptProxyPassword(nextPassword) || '';
    if (nextCipher) nextWarning = '';
    nextHydrated = true;
  }

  if (nextCipher) incoming[PROXY_PASSWORD_CIPHER] = nextCipher;
  current.settings = incoming;
  runtimeProxyPassword = nextPassword;
  proxyPasswordWarning = nextWarning;
  proxyPasswordHydrated = nextHydrated;
  try {
    flush();
  } catch (error) {
    cache = previousCache;
    runtimeProxyPassword = previousPassword;
    proxyPasswordWarning = previousWarning;
    proxyPasswordHydrated = previousHydrated;
    throw error;
  }
}

function getAnnouncementState() {
  const state = loadCache().announcement;
  return state && typeof state === 'object' && !Array.isArray(state) ? structuredClone(state) : {};
}

function saveAnnouncementState(patch) {
  const current = loadCache();
  const previous = current.announcement;
  current.announcement = { ...getAnnouncementState(), ...patch };
  try {
    flush();
  } catch (error) {
    if (channels.data.exhausted) current.announcement = previous;
    throw error;
  }
}

function getAiConfig({ includeSecret = false } = {}) {
  const raw = loadCache().aiConfig;
  const apiKey = includeSecret === true ? getAiApiKey(raw) : '';
  const config = { ...raw };
  delete config[AI_API_KEYS];
  stripPublicAiSecretFields(config);
  config.api_key_set = Boolean(findAiKeyEntry(raw, raw));
  config.saved_keys = Object.fromEntries(Object.entries(raw[AI_API_KEYS] || {})
    .map(([provider, { ciphertext, ...fields }]) => [provider, fields]));
  const warning = config.api_key_set && runtimeAiKeys[raw.provider || DEFAULT_AI_PROVIDER]?.warning;
  if (warning) config.api_key_warning = warning;
  if (includeSecret === true) config.api_key = apiKey;
  return config;
}

function saveAiConfig(patch, { clearApiKey = false, clearProvider = '' } = {}) {
  const current = loadCache();
  const previousCache = structuredClone(current);
  const previousKeys = structuredClone(runtimeAiKeys);
  const incoming = patch && typeof patch === 'object' && !Array.isArray(patch) ? structuredClone(patch) : {};
  const shouldClear = clearApiKey === true || incoming.clear_api_key === true;
  const requestedKey = typeof incoming.api_key === 'string' ? incoming.api_key.trim() : '';

  stripPublicAiSecretFields(incoming);
  delete incoming[LEGACY_AI_API_KEY_CIPHER];
  delete incoming[AI_API_KEYS];
  const merged = { ...structuredClone(current.aiConfig), ...incoming };
  const keys = merged[AI_API_KEYS] || (merged[AI_API_KEYS] = {});
  const provider = merged.provider || DEFAULT_AI_PROVIDER;

  if (shouldClear) {
    delete keys[clearProvider || provider];
    delete runtimeAiKeys[clearProvider || provider];
  } else {
    const previous = findAiKeyEntry(merged, merged);
    const runtimeKey = previous ? runtimeAiKeys[provider]?.key || '' : '';
    const key = requestedKey || (previous && !previous.ciphertext ? runtimeKey : '');
    if (key) {
      const ciphertext = encryptProxyPassword(key) || (key === runtimeKey && previous?.ciphertext) || '';
      keys[provider] = { model: '', ...previous, ciphertext, baseUrl: merged.baseUrl || '' };
      runtimeAiKeys[provider] = { key, warning: ciphertext ? '' : AI_SECURE_STORAGE_UNAVAILABLE };
    }
    const modelChoice = Object.fromEntries(AI_MODEL_FIELDS.map(field => [field, merged[field] || '']));
    // Remember the address and models with the key, so switching back restores them.
    const entry = findAiKeyEntry(merged, merged);
    if (entry && merged.mode === 'cloud') {
      entry.baseUrl = merged.baseUrl || '';
      Object.assign(entry, modelChoice);
    }
    if (merged.mode === 'local-agent' && merged.agentId) {
      merged.agent_models = {
        ...merged.agent_models,
        [merged.agentId]: modelChoice,
      };
    }
  }

  current.aiConfig = merged;
  try {
    flush();
  } catch (error) {
    cache = previousCache;
    runtimeAiKeys = previousKeys;
    throw error;
  }
  return getAiConfig();
}

function getLocalStrategyOverride() {
  const state = loadCache().localStrategyOverride;
  return state && typeof state === 'object' && !Array.isArray(state) ? structuredClone(state) : null;
}

function saveLocalStrategyOverride(override) {
  const current = loadCache();
  const previous = current.localStrategyOverride;
  current.localStrategyOverride = override && typeof override === 'object' && !Array.isArray(override)
    ? structuredClone(override)
    : null;
  try {
    flush();
  } catch (error) {
    if (channels.data.exhausted) current.localStrategyOverride = previous;
    throw error;
  }
  return getLocalStrategyOverride();
}

function getCustomStrategies() {
  const list = loadCache().customStrategies;
  return Array.isArray(list) ? structuredClone(list) : [];
}

function saveCustomStrategies(list) {
  const current = loadCache();
  const previous = current.customStrategies;
  current.customStrategies = Array.isArray(list) ? structuredClone(list) : [];
  try {
    flush();
  } catch (error) {
    if (channels.data.exhausted) current.customStrategies = previous;
    throw error;
  }
  return getCustomStrategies();
}

function getTasks() {
  return loadCache().tasks;
}

function stripFunctionsValue(value) {
  if (typeof value === 'function') return undefined;
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(stripFunctionsValue).filter(item => item !== undefined);
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return structuredClone(value);
  }
  const clean = {};
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = value[key];
    if (typeof entry === 'function') continue;
    const next = stripFunctionsValue(entry);
    if (next !== undefined) clean[key] = next;
  }
  return clean;
}

function stripTaskFunctions(tasks) {
  if (!Array.isArray(tasks)) return [];
  return tasks.map(stripFunctionsValue);
}

function saveTasks(tasks) {
  const current = loadCache();
  const previousTasks = current.tasks;
  current.tasks = stripTaskFunctions(tasks);
  try {
    flush();
  } catch (error) {
    if (channels.data.exhausted) current.tasks = previousTasks;
    throw error;
  }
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
  const ch = channels.series;
  const targetGen = ++ch.generation;
  if (ch.inFlight) {
    seriesCache = next;
    return;
  }
  const hadExhausted = ch.exhausted;
  const compact = JSON.stringify(next);
  if (seriesPersisted && durableSeriesCompact !== null && compact === durableSeriesCompact
      && Buffer.byteLength(compact) <= seriesMaxBytes && fs.existsSync(seriesFile)) {
    seriesCache = next;
    ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
    if (ch.persistedGeneration >= ch.generation) clearChannelError(ch);
    cleanupLegacySeries();
    return;
  }
  try {
    const result = writeSeriesWithCompaction(next, seriesMaxBytes);
    seriesCache = result.list;
    durableSeriesCompact = JSON.stringify(result.list);
    seriesPersisted = true;
    ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
    if (ch.persistedGeneration >= ch.generation) clearChannelError(ch);
  } catch (error) {
    if (isLockError(error)) {
      seriesCache = next;
      ch.lastError = error;
      ch.lastErrorCode = 'STORE_LOCKED';
      ch.lastErrorMessage = SERIES_LOCK_ERROR_MESSAGE;
      if (!hadExhausted && retryDelaysMs.length > 0) {
        startChannelRetry('series', { delays: retryDelaysMs, initialDelay: true });
        return;
      }
      markChannelExhausted(ch, error, SERIES_LOCK_ERROR_MESSAGE, 'STORE_LOCKED');
      return;
    }
    if (!hadExhausted) ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
    writeError = true;
    const message = nonLockErrorMessageFor('series', error);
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
  const ch = channels.playback;
  const targetGen = ++ch.generation;
  if (ch.inFlight) {
    playbackCache = next;
    return;
  }
  const hadExhausted = ch.exhausted;
  try {
    writeJsonAtomic(playbackFile, next, { maxBytes: playbackMaxBytes });
    playbackCache = next;
    playbackPersisted = true;
    ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
    if (ch.persistedGeneration >= ch.generation) clearChannelError(ch);
  } catch (error) {
    if (isLockError(error)) {
      playbackCache = next;
      ch.lastError = error;
      ch.lastErrorCode = 'STORE_LOCKED';
      ch.lastErrorMessage = PLAYBACK_LOCK_ERROR_MESSAGE;
      if (!hadExhausted && retryDelaysMs.length > 0) {
        startChannelRetry('playback', { delays: retryDelaysMs, initialDelay: true });
        return;
      }
      markChannelExhausted(ch, error, PLAYBACK_LOCK_ERROR_MESSAGE, 'STORE_LOCKED');
      return;
    }
    if (!hadExhausted) ch.persistedGeneration = Math.max(ch.persistedGeneration, targetGen);
    writeError = true;
    const message = nonLockErrorMessageFor('playback', error);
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
  const current = loadCache();
  const previous = current.mergeTasks;
  current.mergeTasks = Array.isArray(list) ? structuredClone(list) : [];
  try {
    flush();
  } catch (error) {
    if (channels.data.exhausted) current.mergeTasks = previous;
    throw error;
  }
}

function hasPendingSaves() {
  return Object.values(channels).some(ch => ch.inFlight || ch.exhausted || ch.persistedGeneration < ch.generation);
}

async function retryPendingSaves({ delays = retryDelaysMs } = {}) {
  if (readError) return { success: false, error: readError.message, code: readError.code || 'STORE_READ_FAILED' };
  const instanceId = storeInstanceId;
  let lastFailure = null;
  // Loop up to 2 passes so legacy cleanup queued by series/playback recovery also flushes.
  for (let pass = 0; pass < 2; pass++) {
    const active = [];
    for (const name of ['series', 'playback', 'data']) {
      const ch = channels[name];
      if (!ch.inFlight && !ch.exhausted && ch.persistedGeneration >= ch.generation) continue;
      if (ch.inFlight) {
        ch.retryResetRequested = true;
        ch.wakeSleep?.('manual');
        active.push(ch.retryPromise);
      } else {
        active.push(startChannelRetry(name, { delays, initialDelay: false }));
      }
    }
    if (!active.length) break;
    const results = await Promise.all(active);
    if (instanceId !== storeInstanceId) return { success: false, aborted: true };
    const failed = results.find(result => result && result.success === false);
    if (failed) lastFailure = failed;
    if (!hasPendingSaves() || lastFailure) break;
  }
  if (!hasPendingSaves()) {
    if (writeError) {
      writeError = false;
      try { errorHandler?.(null); } catch {}
    }
    return { success: true };
  }
  const exhausted = firstExhaustedChannel();
  return {
    success: false,
    error: lastFailure?.error || exhausted?.lastErrorMessage || DATA_LOCK_ERROR_MESSAGE,
    code: lastFailure?.code || exhausted?.lastErrorCode || 'STORE_LOCKED',
  };
}

async function flushPendingSaves({ delays = retryDelaysMs } = {}) {
  if (!hasPendingSaves()) return { success: true };
  return retryPendingSaves({ delays });
}

module.exports = {
  setErrorHandler: (handler) => { errorHandler = handler; },
  init,
  dispose: disposePendingChannels,
  hasPendingSaves,
  retryPendingSaves,
  flushPendingSaves,
  getSettings,
  saveSettings,
  getAnnouncementState,
  saveAnnouncementState,
  getAiConfig,
  getAiApiKey,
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
