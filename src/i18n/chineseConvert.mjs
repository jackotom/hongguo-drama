import * as OpenccCn2t from 'opencc-js/cn2t';
import * as OpenccT2cn from 'opencc-js/t2cn';

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CACHE_LIMIT = 2000;

let s2twConverter = null;
let tw2sConverter = null;
const s2twCache = new Map();
const tw2sCache = new Map();

function getS2tw() {
  if (!s2twConverter) {
    const Converter = OpenccCn2t?.Converter || OpenccCn2t?.default?.Converter;
    s2twConverter = typeof Converter === 'function' ? Converter({ from: 'cn', to: 'tw' }) : (s => s);
  }
  return s2twConverter;
}

function getTw2s() {
  if (!tw2sConverter) {
    const Converter = OpenccT2cn?.Converter || OpenccT2cn?.default?.Converter;
    tw2sConverter = typeof Converter === 'function' ? Converter({ from: 'tw', to: 'cn' }) : (s => s);
  }
  return tw2sConverter;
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
 * 不改变原始存储与发往平台的数据。
 */
export function convertToTraditional(text) {
  if (typeof text !== 'string' || !text || !CJK_RE.test(text)) return text;
  const cached = s2twCache.get(text);
  if (cached !== undefined) return cached;
  try {
    const converted = getS2tw()(text);
    cacheSet(s2twCache, text, converted);
    return converted;
  } catch {
    return text;
  }
}

/**
 * 将搜索关键词中的繁体中文转为简体中文（官方搜索只识别简体）。
 */
export function convertToSimplified(text) {
  if (typeof text !== 'string' || !text || !CJK_RE.test(text)) return text;
  const cached = tw2sCache.get(text);
  if (cached !== undefined) return cached;
  try {
    const converted = getTw2s()(text);
    cacheSet(tw2sCache, text, converted);
    return converted;
  } catch {
    return text;
  }
}
