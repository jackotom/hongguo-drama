// SPDX-License-Identifier: GPL-3.0-only
// Cloudflare Worker for jaoktom.cv live Strategy Hub API (/api/strategies)
// Bindings:
//   - STRATEGIES_KV (KV Namespace)
//   - ADMIN_TOKEN (optional secret for DELETE /api/strategies/:id)
//   - OFFICIAL_PAYLOAD_URL (optional var, defaults to GitHub raw payload.json)

const ROUTE_IDS = new Set([
  'preload_current', 'video_tab', 'player_b', 'player_a', 'model_0', 'model_1', 'legacy',
]);
const CUSTOM_ROUTE_ID_RE = /^custom_[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_ROUTES = 12;
const SAFE_HOSTS = ['fqnovel.com', 'snssdk.com', 'toutiaoapi.com', 'bytedance.com'];
const AUTH_MODES = new Set(['v5', 'player', 'none']);
const HTTP_METHODS = new Set(['GET', 'POST']);
const HEADER_NAMES = new Set([
  'user-agent', 'accept', 'accept-language', 'referer', 'origin', 'content-type', 'cache-control', 'pragma',
]);
const FORBIDDEN_HEADER_RE = /^(?:cookie|set-cookie|authorization|proxy-authorization|host|connection|content-length|transfer-encoding|upgrade|te|trailer|keep-alive|x-forwarded-.*|x-real-ip|x-client-ip)$|(?:cookie|auth|token|secret|key|session)/i;
const SAFE_CUSTOM_HEADER_RE = /^x-[a-z0-9-]{1,40}$/;
const PROTECTED_QUERY_FIELDS = new Set(['iid', 'cdid', 'device_id', 'ts', '_rticket']);
const EXTRACT_PATH_RE = /^[A-Za-z0-9_.\[\]{}-]{1,160}$/;
const FORBIDDEN_PATH_PARTS = new Set(['__proto__', 'prototype', 'constructor']);

const MAX_VALUE_LENGTH = 256;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_STORED_STRATEGIES = 100;
const RATE_LIMIT_PER_HOUR = 5;
const STRATEGIES_MEMORY_TTL_MS = 30 * 1000;
const OFFICIAL_MEMORY_TTL_MS = 10 * 60 * 1000;
const OFFICIAL_KV_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_OFFICIAL_URLS = [
  'https://raw.githubusercontent.com/jackotom/hongguo-drama/main/source-packs/hongguo-playback.payload.json',
  'https://cdn.jsdelivr.net/gh/jackotom/hongguo-drama@main/source-packs/hongguo-playback.payload.json',
];
const FALLBACK_OFFICIAL_PAYLOAD = {
  revision: 2,
  issuedAt: '2026-12-25T03:52:00.000Z',
  routes: [
    { id: 'preload_current', order: 10, enabled: true, auth: 'v5', field21: 369, url: 'https://reading.snssdk.com/novel/player/multi_video_model/preload/v1', values: { version_code: '74532', version_name: '7.4.5.32', update_version_code: '74532', manifest_version_code: '74532' }, body: { 'biz_param.device_level': 2, 'biz_param.video_platform': 1024 } },
    { id: 'video_tab', order: 20, enabled: true, auth: 'v5', field21: 369, url: 'https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/', values: { version_code: '74332', version_name: '7.4.3.32', update_version_code: '74332' } },
    { id: 'player_b', order: 30, enabled: true, auth: 'v5', field21: 369, url: 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1', values: { version_code: '74332', version_name: '7.4.3.32', update_version_code: '74332' } },
    { id: 'player_a', order: 40, enabled: true, auth: 'v5', field21: 369, url: 'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1' },
    { id: 'model_0', order: 50, enabled: true, auth: 'v5', field21: 369, url: 'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/' },
    { id: 'model_1', order: 60, enabled: true, auth: 'v5', field21: 369, url: 'https://api5-normal-sinfonlinec.fqnovel.com/novel/player/video_model/v1/' },
    { id: 'legacy', order: 70, enabled: true, auth: 'player', url: 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/v1/' },
  ],
};

const KV_STRATEGIES_KEY = 'strategies:v1';
const KV_STRATEGIES_INDEX_KEY = 'strategies:index:v1';
const KV_STRATEGY_PREFIX = 'st:';
const KV_OFFICIAL_CACHE_KEY = 'official:cache:v1';

const QUOTA_ERROR_NOTICE = '今日云端额度已满，北京时间 08:00 重置';

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
});

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

export function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function isCustomRouteId(id) {
  return typeof id === 'string' && CUSTOM_ROUTE_ID_RE.test(id);
}

function isOfficialHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  return Boolean(host && SAFE_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`)));
}

function isPrivateOrReservedIpv4(ip) {
  const parts = String(ip || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && parts[2] === 100) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPublicHostname(rawHost) {
  const host = String(rawHost || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').trim().toLowerCase();
  if (!host || host.length > 253 || /[\s/\\@:?#]/.test(host)) return false;
  if (host === 'localhost' || /\.(?:localhost|local|internal|lan|home\.arpa|localdomain|corp|intranet)$/i.test(host)) {
    return false;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return !isPrivateOrReservedIpv4(host);
  if (host.includes(':')) return false;
  if (!host.includes('.')) return false;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host);
}

function safeUrl(value, { allowAnyPublicHost = false } = {}) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error('动态取源地址格式无效');
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
      || url.search) {
    throw new Error(allowAnyPublicHost
      ? '自定义取源地址必须使用标准 HTTPS 且不得含查询参数'
      : '动态取源地址不是受支持的红果官方 HTTPS 域名');
  }
  if (allowAnyPublicHost) {
    if (!isPublicHostname(url.hostname)) {
      throw new Error('自定义取源地址必须是合法的公网 HTTPS 地址（禁止内网与回环地址）');
    }
  } else if (!isOfficialHost(url.hostname)) {
    throw new Error('动态取源地址不是受支持的红果官方 HTTPS 域名');
  }
  url.hash = '';
  return url.href;
}

function safeMap(value, label) {
  if (value == null) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}必须为对象`);
  const entries = Object.entries(value);
  if (entries.length > 40) throw new Error(`${label}字段过多`);
  const result = {};
  for (const [key, raw] of entries) {
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key)) throw new Error(`${label}字段名无效`);
    if (key.split('.').some(part => FORBIDDEN_PATH_PARTS.has(part))) {
      throw new Error(`${label}字段名无效`);
    }
    if (label === '查询字段' && PROTECTED_QUERY_FIELDS.has(key)) {
      throw new Error(`不允许动态覆盖身份或时间字段 ${key}`);
    }
    if (!['string', 'number', 'boolean'].includes(typeof raw)) throw new Error(`${label}字段值类型无效`);
    const text = String(raw);
    if (text.length > MAX_VALUE_LENGTH || /[\r\n\0]/.test(text)) throw new Error(`${label}字段值无效`);
    result[key] = raw;
  }
  return result;
}

function safeHeaders(value) {
  const map = safeMap(value, '请求头');
  const result = {};
  for (const [key, raw] of Object.entries(map)) {
    const name = key.toLowerCase();
    if (FORBIDDEN_HEADER_RE.test(name) || (!HEADER_NAMES.has(name) && !SAFE_CUSTOM_HEADER_RE.test(name))) {
      throw new Error(`不允许动态修改请求头 ${key}`);
    }
    result[name] = String(raw);
  }
  return result;
}

function safeExtract(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('响应提取规则 extract 必须为对象');
  }
  const out = {};
  for (const field of ['videoModelPath', 'playUrlPath', 'backupUrlPath', 'codecPath', 'qualityPath']) {
    if (value[field] != null && String(value[field]).trim()) {
      const text = String(value[field]).trim();
      if (!EXTRACT_PATH_RE.test(text) || text.split(/[.\[\]]+/).some(p => FORBIDDEN_PATH_PARTS.has(p))) {
        throw new Error(`提取路径 ${field} 格式无效`);
      }
      out[field] = text;
    }
  }
  if (value.base64Decode === true) out.base64Decode = true;
  if (value.playHeaders != null) {
    const ph = safeHeaders(value.playHeaders);
    if (Object.keys(ph).length) out.playHeaders = ph;
  }
  if (!out.videoModelPath && !out.playUrlPath) {
    throw new Error('响应提取规则 extract 必须至少包含 videoModelPath 或 playUrlPath');
  }
  return out;
}

export function normalizeRoutes(rawRoutes) {
  if (!Array.isArray(rawRoutes) || rawRoutes.length === 0) {
    throw new Error('策略必须包含至少 1 条有效路由');
  }
  if (rawRoutes.length > MAX_ROUTES) {
    throw new Error('动态取源入口数量过多');
  }
  const seen = new Set();
  const normalized = rawRoutes.map(route => {
    if (!route || typeof route !== 'object' || (!ROUTE_IDS.has(route.id) && !isCustomRouteId(route.id))) {
      throw new Error('动态取源入口不支持');
    }
    if (seen.has(route.id)) throw new Error('动态取源入口重复');
    seen.add(route.id);
    const custom = isCustomRouteId(route.id);
    const order = Number(route.order ?? 100);
    if (!Number.isSafeInteger(order) || order < 0 || order > 1000) {
      throw new Error('动态取源入口顺序无效');
    }
    const auth = String(route.auth || (custom ? 'none' : 'v5'));
    if (!AUTH_MODES.has(auth)) throw new Error('动态取源签名方式不支持');
    if (custom && !route.url) throw new Error('自定义取源路由必须提供 url');
    const allowAnyPublicHost = custom && auth === 'none';
    let method;
    if (route.method != null && String(route.method).trim()) {
      const m = String(route.method).trim().toUpperCase();
      if (!HTTP_METHODS.has(m)) throw new Error('动态取源请求方法仅支持 GET 或 POST');
      method = m;
    }
    const gzipBody = typeof route.gzipBody === 'boolean' ? route.gzipBody : undefined;
    const values = route.values ? safeMap(route.values, '查询字段') : null;
    const body = route.body ? safeMap(route.body, '请求正文字段') : null;
    const headers = route.headers ? safeHeaders(route.headers) : null;
    const extract = route.extract != null ? safeExtract(route.extract) : null;
    return {
      id: route.id,
      enabled: route.enabled !== false,
      order,
      auth,
      ...(method ? { method } : {}),
      ...(gzipBody !== undefined ? { gzipBody } : {}),
      ...(route.url ? { url: safeUrl(route.url, { allowAnyPublicHost }) } : {}),
      ...(route.field21 != null ? { field21: Math.max(0, Math.min(1_000_000, Math.trunc(Number(route.field21) || 0))) } : {}),
      ...(values && Object.keys(values).length ? { values } : {}),
      ...(body && Object.keys(body).length ? { body } : {}),
      ...(headers && Object.keys(headers).length ? { headers } : {}),
      ...(extract ? { extract } : {}),
    };
  });
  return normalized.sort((a, b) => a.id.localeCompare(b.id));
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function computeStrategyFingerprint(rawRoutes) {
  const routes = normalizeRoutes(rawRoutes);
  const canonical = canonicalize({ routes });
  const fingerprint = await sha256Hex(canonical);
  return {
    fingerprint,
    shortFingerprint: fingerprint.slice(0, 12),
    routes,
  };
}

function sanitizeText(value, maxLen = 80, fallback = '') {
  const clean = String(value || '')
    .replace(/[\r\n\t\0<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

function timingSafeEqualString(a, b) {
  const ab = new TextEncoder().encode(String(a || ''));
  const bb = new TextEncoder().encode(String(b || ''));
  if (ab.length !== bb.length || ab.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function isKvQuotaError(error) {
  const msg = String(error?.message || error || '');
  return /\b429\b|quota|limit exceeded|daily limit|too many requests|rate.?limit/i.test(msg);
}

function getIsolateCache(cacheMap, kv) {
  if (!kv || (typeof kv !== 'object' && typeof kv !== 'function')) {
    return { strategies: null, official: null };
  }
  let entry = cacheMap.get(kv);
  if (!entry) {
    entry = { strategies: null, official: null };
    cacheMap.set(kv, entry);
  }
  return entry;
}

function sortAndTrimStrategies(items) {
  const byFingerprint = new Map();
  for (const item of items) {
    if (item && typeof item === 'object' && item.fingerprint && !byFingerprint.has(item.fingerprint)) {
      byFingerprint.set(item.fingerprint, item);
    }
  }
  return [...byFingerprint.values()]
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, MAX_STORED_STRATEGIES);
}

async function rebuildStrategiesIndex(env, {
  include = [],
  excludeIds = [],
  excludeFingerprints = [],
  mergeExistingIndex = false,
  persist = true,
} = {}) {
  const excludedIdSet = new Set(excludeIds.filter(Boolean));
  const excludedFpSet = new Set(excludeFingerprints.filter(Boolean));
  const collected = [];

  for (const item of include) {
    if (item && typeof item === 'object' && item.fingerprint) {
      collected.push(item);
    }
  }

  if (typeof env.STRATEGIES_KV.list === 'function') {
    const listed = await env.STRATEGIES_KV.list({ prefix: KV_STRATEGY_PREFIX, limit: MAX_STORED_STRATEGIES });
    const keys = Array.isArray(listed?.keys) ? listed.keys : [];
    const loaded = await Promise.all(keys.map(k => env.STRATEGIES_KV.get(k.name, 'json')));
    for (const item of loaded) {
      if (item && typeof item === 'object' && item.fingerprint) {
        collected.push(item);
      }
    }
  }

  if (mergeExistingIndex) {
    try {
      const existingIdx = await env.STRATEGIES_KV.get(KV_STRATEGIES_INDEX_KEY, 'json');
      if (Array.isArray(existingIdx?.items)) {
        collected.push(...existingIdx.items);
      }
    } catch {}
  }

  try {
    const legacy = await env.STRATEGIES_KV.get(KV_STRATEGIES_KEY, 'json');
    if (Array.isArray(legacy)) {
      collected.push(...legacy);
    }
  } catch {}

  const filtered = collected.filter(item => (
    item
    && typeof item === 'object'
    && item.fingerprint
    && !excludedIdSet.has(item.id)
    && !excludedFpSet.has(item.fingerprint)
  ));
  const items = sortAndTrimStrategies(filtered);

  if (persist) {
    await env.STRATEGIES_KV.put(
      KV_STRATEGIES_INDEX_KEY,
      JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items }),
    );
  }
  return items;
}

async function readStrategies(env, cache, { bypassMemory = false } = {}) {
  const now = Date.now();
  if (!bypassMemory && cache.strategies && cache.strategies.expiresAt > now) {
    return cache.strategies.items;
  }

  const indexDoc = await env.STRATEGIES_KV.get(KV_STRATEGIES_INDEX_KEY, 'json');
  if (indexDoc && Array.isArray(indexDoc.items)) {
    const items = sortAndTrimStrategies(indexDoc.items);
    cache.strategies = { items, expiresAt: now + STRATEGIES_MEMORY_TTL_MS };
    return items;
  }

  // One-time bootstrap when upgrading from per-key st:* / legacy strategies:v1 without an index.
  const items = await rebuildStrategiesIndex(env, { persist: false });
  cache.strategies = { items, expiresAt: now + STRATEGIES_MEMORY_TTL_MS };
  try {
    await env.STRATEGIES_KV.put(
      KV_STRATEGIES_INDEX_KEY,
      JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items }),
    );
  } catch {}
  return items;
}

async function putStrategyEntry(env, entry, cache) {
  if (typeof env.STRATEGIES_KV.list === 'function') {
    await env.STRATEGIES_KV.put(`${KV_STRATEGY_PREFIX}${entry.fingerprint}`, JSON.stringify(entry));
    const items = await rebuildStrategiesIndex(env, {
      include: [entry],
      mergeExistingIndex: true,
      persist: true,
    });
    cache.strategies = { items, expiresAt: Date.now() + STRATEGIES_MEMORY_TTL_MS };
    return items;
  }
  const existing = await readStrategies(env, cache, { bypassMemory: true });
  const items = sortAndTrimStrategies([entry, ...existing]);
  await env.STRATEGIES_KV.put(KV_STRATEGIES_KEY, JSON.stringify(items));
  await env.STRATEGIES_KV.put(
    KV_STRATEGIES_INDEX_KEY,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items }),
  );
  cache.strategies = { items, expiresAt: Date.now() + STRATEGIES_MEMORY_TTL_MS };
  return items;
}

async function deleteStrategyEntry(env, target, cache) {
  if (typeof env.STRATEGIES_KV.delete === 'function' && target?.fingerprint) {
    await env.STRATEGIES_KV.delete(`${KV_STRATEGY_PREFIX}${target.fingerprint}`);
  }
  const legacy = await env.STRATEGIES_KV.get(KV_STRATEGIES_KEY, 'json');
  if (Array.isArray(legacy)) {
    const filtered = legacy.filter(item => item?.id !== target?.id);
    if (filtered.length !== legacy.length) {
      await env.STRATEGIES_KV.put(KV_STRATEGIES_KEY, JSON.stringify(filtered));
    }
  }
  const items = await rebuildStrategiesIndex(env, {
    excludeIds: [target?.id],
    excludeFingerprints: [target?.fingerprint],
    mergeExistingIndex: true,
    persist: true,
  });
  cache.strategies = { items, expiresAt: Date.now() + STRATEGIES_MEMORY_TTL_MS };
  return items;
}

async function getOfficialPack(env, fetchImpl = fetch, cache = { official: null }) {
  const now = Date.now();
  if (cache.official && cache.official.expiresAt > now) {
    return cache.official.data;
  }

  let kvCached = null;
  try {
    kvCached = await env.STRATEGIES_KV.get(KV_OFFICIAL_CACHE_KEY, 'json');
    if (kvCached?.official && Number(kvCached.fetchedAt) > now - OFFICIAL_KV_TTL_MS) {
      cache.official = { data: kvCached.official, expiresAt: now + OFFICIAL_MEMORY_TTL_MS };
      return kvCached.official;
    }
  } catch {}

  const urls = [
    ...(env.OFFICIAL_PAYLOAD_URL ? [String(env.OFFICIAL_PAYLOAD_URL).trim()] : []),
    ...DEFAULT_OFFICIAL_URLS,
  ].filter((u, i, arr) => u && arr.indexOf(u) === i);

  for (const url of urls) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'jaoktom-strategy-hub/1' },
      });
      if (!res.ok) continue;
      const text = await res.text();
      const payload = JSON.parse(text);
      const routes = payload?.policy?.routes || payload?.routes;
      if (Array.isArray(routes) && routes.length) {
        const fp = await computeStrategyFingerprint(routes);
        const official = {
          revision: Number(payload.revision || 0),
          issuedAt: String(payload.issuedAt || ''),
          fingerprint: fp.fingerprint,
          shortFingerprint: fp.shortFingerprint,
          routes: fp.routes,
        };
        cache.official = { data: official, expiresAt: now + OFFICIAL_MEMORY_TTL_MS };
        const kvStale = !kvCached?.official
          || kvCached.official.fingerprint !== official.fingerprint
          || kvCached.official.revision !== official.revision
          || Number(kvCached.fetchedAt || 0) <= now - OFFICIAL_KV_TTL_MS;
        if (kvStale) {
          try {
            await env.STRATEGIES_KV.put(KV_OFFICIAL_CACHE_KEY, JSON.stringify({ fetchedAt: now, official }));
          } catch {}
        }
        return official;
      }
    } catch {}
  }

  if (kvCached?.official) {
    cache.official = { data: kvCached.official, expiresAt: now + OFFICIAL_MEMORY_TTL_MS };
    return kvCached.official;
  }

  const fallbackFp = await computeStrategyFingerprint(FALLBACK_OFFICIAL_PAYLOAD.routes);
  const fallback = {
    revision: FALLBACK_OFFICIAL_PAYLOAD.revision,
    issuedAt: FALLBACK_OFFICIAL_PAYLOAD.issuedAt,
    fingerprint: fallbackFp.fingerprint,
    shortFingerprint: fallbackFp.shortFingerprint,
    routes: fallbackFp.routes,
  };
  cache.official = { data: fallback, expiresAt: now + OFFICIAL_MEMORY_TTL_MS };
  return fallback;
}

// shortcut: KV rate limit is eventually consistent and client verifiedMeta is self-reported; upgrade to Durable Object/D1 + Turnstile before high-traffic public launch.
async function checkAndIncrementRateLimit(env, request) {
  const ip = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
  const hourBucket = Math.floor(Date.now() / (60 * 60 * 1000));
  const key = `rl:${hourBucket}:${(await sha256Hex(ip)).slice(0, 20)}`;
  const count = Number((await env.STRATEGIES_KV.get(key)) || '0');
  if (count >= RATE_LIMIT_PER_HOUR) return false;
  await env.STRATEGIES_KV.put(key, String(count + 1), { expirationTtl: 3900 });
  return true;
}

async function handleGet(request, env, fetchImpl, cache) {
  const url = new URL(request.url);
  const bypassMemory = url.searchParams.get('refresh') === '1';
  const official = await getOfficialPack(env, fetchImpl, cache);
  let strategies = [];
  let quotaExceeded = false;
  try {
    strategies = await readStrategies(env, cache, { bypassMemory });
  } catch (error) {
    if (isKvQuotaError(error)) {
      quotaExceeded = true;
      strategies = Array.isArray(cache.strategies?.items) ? cache.strategies.items : [];
    } else {
      throw error;
    }
  }
  const cacheHeader = bypassMemory || quotaExceeded ? 'no-store' : 'public, max-age=30';
  return jsonResponse({
    official,
    strategies,
    items: strategies,
    ...(quotaExceeded ? { quotaExceeded: true, code: 'KV_QUOTA_EXCEEDED', notice: QUOTA_ERROR_NOTICE } : {}),
    updatedAt: strategies[0]?.createdAt || official?.issuedAt || new Date().toISOString(),
  }, 200, { 'Cache-Control': cacheHeader });
}

async function handlePost(request, env, fetchImpl, cache) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: '请求体积超过 32 KB 上限' }, 413);
  }
  const rawText = await request.text();
  if (!rawText || new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: '策略内容为空或超过 32 KB 上限' }, 400);
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ ok: false, error: '请求体不是有效 JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: '策略请求格式无效' }, 400);
  }

  let computed;
  try {
    computed = await computeStrategyFingerprint(body.routes || body.policy?.routes);
  } catch (error) {
    return jsonResponse({ ok: false, error: error?.message || '策略未通过服务端白名单校验' }, 400);
  }

  let official;
  let strategies;
  let directHit;
  try {
    [official, strategies, directHit] = await Promise.all([
      getOfficialPack(env, fetchImpl, cache),
      readStrategies(env, cache),
      env.STRATEGIES_KV.get(`${KV_STRATEGY_PREFIX}${computed.fingerprint}`, 'json'),
    ]);
  } catch (error) {
    if (isKvQuotaError(error)) {
      return jsonResponse({ ok: false, quotaExceeded: true, code: 'KV_QUOTA_EXCEEDED', error: QUOTA_ERROR_NOTICE }, 429);
    }
    throw error;
  }

  if (official?.fingerprint && official.fingerprint === computed.fingerprint) {
    const label = official.revision ? `线上官方策略包 v${official.revision}` : '线上官方策略包';
    return jsonResponse({
      ok: false,
      duplicate: true,
      existing: { source: 'official', id: official.revision ? `official-v${official.revision}` : 'official', label },
      error: `线上已有该策略（${label}），无需重复上传`,
    }, 409);
  }

  const existing = directHit || strategies.find(item => item.fingerprint === computed.fingerprint);
  if (existing) {
    const existingLabel = existing.label || existing.summary || existing.id;
    return jsonResponse({
      ok: false,
      duplicate: true,
      existing: { source: 'community', id: existing.id, label: existingLabel, summary: existing.summary || '' },
      error: `线上已有该策略（${existingLabel}），无需重复上传`,
    }, 409);
  }

  if (strategies.length >= MAX_STORED_STRATEGIES) {
    return jsonResponse({ ok: false, error: '策略中心容量已满，请联系维护者清理后再试' }, 503);
  }

  try {
    const allowed = await checkAndIncrementRateLimit(env, request);
    if (!allowed) {
      return jsonResponse({ ok: false, error: '当前上传过于频繁，请 1 小时后再试' }, 429);
    }
  } catch (error) {
    if (isKvQuotaError(error)) {
      return jsonResponse({ ok: false, quotaExceeded: true, code: 'KV_QUOTA_EXCEEDED', error: QUOTA_ERROR_NOTICE }, 429);
    }
    throw error;
  }

  const routeIdSet = new Set(computed.routes.map(r => r.id));
  const verifiedMeta = body.verifiedMeta && typeof body.verifiedMeta === 'object' ? {
    matchedRoute: routeIdSet.has(body.verifiedMeta.matchedRoute) ? body.verifiedMeta.matchedRoute : '',
    quality: sanitizeText(body.verifiedMeta.quality, 24, ''),
    codec: sanitizeText(body.verifiedMeta.codec, 24, ''),
  } : { matchedRoute: '', quality: '', codec: '' };

  const label = sanitizeText(body.label || body.name, 60, '');
  const summary = sanitizeText(body.summary, 120, label ? '' : '社区验证可用取源策略');
  const id = `st_${Date.now().toString(36)}_${computed.shortFingerprint.slice(0, 6)}`;
  const entry = {
    id,
    fingerprint: computed.fingerprint,
    shortFingerprint: computed.shortFingerprint,
    ...(label ? { label } : {}),
    summary,
    routes: computed.routes,
    verifiedMeta,
    createdAt: new Date().toISOString(),
  };

  try {
    await putStrategyEntry(env, entry, cache);
  } catch (error) {
    if (isKvQuotaError(error)) {
      return jsonResponse({ ok: false, quotaExceeded: true, code: 'KV_QUOTA_EXCEEDED', error: QUOTA_ERROR_NOTICE }, 429);
    }
    throw error;
  }
  return jsonResponse({
    ok: true,
    id: entry.id,
    status: 'published',
    fingerprint: entry.fingerprint,
    shortFingerprint: entry.shortFingerprint,
    message: '策略已实时发布至官网策略中心',
  }, 201);
}

async function handleDelete(request, env, targetId, cache) {
  const token = String(env.ADMIN_TOKEN || '').trim();
  const auth = String(request.headers.get('Authorization') || '');
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || !timingSafeEqualString(provided, token)) {
    return jsonResponse({ ok: false, error: '未授权操作' }, 401);
  }
  try {
    const strategies = await readStrategies(env, cache, { bypassMemory: true });
    const target = strategies.find(item => item.id === targetId);
    if (!target) {
      return jsonResponse({ ok: false, error: '未找到指定策略' }, 404);
    }
    const remaining = await deleteStrategyEntry(env, target, cache);
    return jsonResponse({ ok: true, deleted: targetId, remaining: remaining.length });
  } catch (error) {
    if (isKvQuotaError(error)) {
      return jsonResponse({ ok: false, quotaExceeded: true, code: 'KV_QUOTA_EXCEEDED', error: QUOTA_ERROR_NOTICE }, 429);
    }
    throw error;
  }
}

export function createWorkerHandler({ fetchImpl = fetch } = {}) {
  const cacheMap = new WeakMap();
  return {
    async fetch(request, env) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (!env?.STRATEGIES_KV) {
        return jsonResponse({ ok: false, error: '未绑定 STRATEGIES_KV 存储' }, 500);
      }
      const cache = getIsolateCache(cacheMap, env.STRATEGIES_KV);
      const url = new URL(request.url);
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      if (pathname === '/api/strategies') {
        if (request.method === 'GET') return handleGet(request, env, fetchImpl, cache);
        if (request.method === 'POST') return handlePost(request, env, fetchImpl, cache);
        return jsonResponse({ ok: false, error: 'Method Not Allowed' }, 405);
      }

      const deleteMatch = pathname.match(/^\/api\/strategies\/([A-Za-z0-9_-]{1,64})$/);
      if (deleteMatch && request.method === 'DELETE') {
        return handleDelete(request, env, deleteMatch[1], cache);
      }

      return jsonResponse({ ok: false, error: 'Not Found' }, 404);
    },
  };
}

export default createWorkerHandler();
