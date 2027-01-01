const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CACHE_LIMIT = 2000;

let s2twConverter = null;
let tw2sConverter = null;
let s2twPromise = null;
let tw2sPromise = null;
const s2twCache = new Map();
const tw2sCache = new Map();
const readyListeners = new Set();

function notifyReady() {
  for (const listener of readyListeners) {
    try { listener(); } catch {}
  }
}

export function onChineseConvertReady(listener) {
  if (typeof listener !== 'function') return () => {};
  readyListeners.add(listener);
  return () => { readyListeners.delete(listener); };
}

export function isTraditionalConverterReady() {
  return typeof s2twConverter === 'function';
}

export function isSimplifiedConverterReady() {
  return typeof tw2sConverter === 'function';
}

export function ensureTraditionalConverter() {
  if (s2twConverter) return Promise.resolve(true);
  if (!s2twPromise) {
    s2twPromise = import('opencc-js/cn2t')
      .then((mod) => {
        const Converter = mod?.Converter || mod?.default?.Converter;
        if (typeof Converter === 'function') {
          s2twConverter = Converter({ from: 'cn', to: 'tw' });
          s2twCache.clear();
          notifyReady();
          return true;
        }
        return false;
      })
      .catch(() => {
        s2twPromise = null;
        return false;
      });
  }
  return s2twPromise;
}

export function ensureSimplifiedConverter() {
  if (tw2sConverter) return Promise.resolve(true);
  if (!tw2sPromise) {
    tw2sPromise = import('opencc-js/t2cn')
      .then((mod) => {
        const Converter = mod?.Converter || mod?.default?.Converter;
        if (typeof Converter === 'function') {
          tw2sConverter = Converter({ from: 'tw', to: 'cn' });
          tw2sCache.clear();
          notifyReady();
          return true;
        }
        return false;
      })
      .catch(() => {
        tw2sPromise = null;
        return false;
      });
  }
  return tw2sPromise;
}

function cacheSet(map, key, val) {
  if (map.size >= CACHE_LIMIT) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, val);
}

/**
 * 仅用于显示层：将简体中文内容（剧名、标签、简介、弹幕、评论）转为繁体中文。
 * 词库按需异步加载（拆入独立异步 chunk，简中/英/越零冷启动加载开销）；
 * 绝不改变原始存储与发往平台的数据。
 */
export function convertToTraditional(text) {
  if (typeof text !== 'string' || !text || !CJK_RE.test(text)) return text;
  if (!s2twConverter) {
    void ensureTraditionalConverter();
    return text;
  }
  const cached = s2twCache.get(text);
  if (cached !== undefined) return cached;
  try {
    const converted = s2twConverter(text);
    cacheSet(s2twCache, text, converted);
    return converted;
  } catch {
    return text;
  }
}

/**
 * 将搜索关键词中的繁体中文转为简体中文（官方搜索只识别简体）。
 * 词库按需异步加载，未就绪前安全直通，不抛错。
 */
export function convertToSimplified(text) {
  if (typeof text !== 'string' || !text || !CJK_RE.test(text)) return text;
  if (!tw2sConverter) {
    void ensureSimplifiedConverter();
    return text;
  }
  const cached = tw2sCache.get(text);
  if (cached !== undefined) return cached;
  try {
    const converted = tw2sConverter(text);
    cacheSet(tw2sCache, text, converted);
    return converted;
  } catch {
    return text;
  }
}
