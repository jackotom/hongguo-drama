// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const net = require('node:net');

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

const EMPTY_POLICY = Object.freeze({ revision: 0, routes: Object.freeze([]) });
const OVERRIDE_SOURCES = new Set(['ai-heal', 'community-import', 'local-agent', 'manual']);

let officialPolicy = EMPTY_POLICY;
let localOverride = null;

function isCustomRouteId(id) {
  return typeof id === 'string' && CUSTOM_ROUTE_ID_RE.test(id);
}

function isValidRouteId(id) {
  return ROUTE_IDS.has(id) || isCustomRouteId(id);
}

function isOfficialHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!host) return false;
  return SAFE_HOSTS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function isPrivateOrReservedIpv4(ip) {
  const parts = String(ip || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a === 198 && b === 51 && parts[2] === 100) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function parseIpv6Words(raw) {
  const parts = raw.split('::');
  if (parts.length > 2) return null;
  const parseSide = (side, allowV4) => {
    if (!side) return [];
    const tokens = side.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) return null;
      if (allowV4 && i === tokens.length - 1 && tok.includes('.')) {
        const v4 = tok.split('.').map(Number);
        if (v4.length !== 4 || v4.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else if (/^[0-9a-f]{1,4}$/i.test(tok)) {
        out.push(parseInt(tok, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  if (parts.length === 1) {
    const words = parseSide(parts[0], true);
    return words && words.length === 8 ? words : null;
  }
  const left = parseSide(parts[0], false);
  const right = parseSide(parts[1], true);
  if (!left || !right || left.length + right.length >= 8) return null;
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || '').replace(/^\[|\]$/g, '').trim().toLowerCase();
  if (!ip) return true;
  const zoneIdx = ip.indexOf('%');
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const version = net.isIP(clean);
  if (version === 4) return isPrivateOrReservedIpv4(clean);
  if (version === 6) {
    const w = parseIpv6Words(clean);
    if (!w) return true;
    // IPv4-mapped ::ffff:0:0/96 -> delegate to IPv4 private/reserved check
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
      return isPrivateOrReservedIpv4(`${(w[6] >> 8) & 255}.${w[6] & 255}.${(w[7] >> 8) & 255}.${w[7] & 255}`);
    }
    // Strict allowlist: only global unicast 2000::/3 minus Teredo (2001::/32), docs (2001:db8::/32), and 6to4 (2002::/16)
    if ((w[0] & 0xe000) !== 0x2000) return true;
    if (w[0] === 0x2001 && (w[1] === 0x0000 || w[1] === 0x0db8)) return true;
    if (w[0] === 0x2002) return true;
    return false;
  }
  return true;
}

function isPublicHostname(rawHost) {
  const host = String(rawHost || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').trim().toLowerCase();
  if (!host || host.length > 253 || /[\s/\\@:?#]/.test(host)) return false;
  if (host === 'localhost' || /\.(?:localhost|local|internal|lan|home\.arpa|localdomain|corp|intranet)$/i.test(host)) {
    return false;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4 || ipVer === 6) {
    return !isPrivateOrReservedIp(host);
  }
  // Reject single-label hostnames (e.g. metadata, redis, host.docker.internal already caught)
  if (!host.includes('.')) return false;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    return false;
  }
  return true;
}

function safeUrl(value, { allowAnyPublicHost = false, allowQuery = false } = {}) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error('动态取源地址格式无效');
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error(allowAnyPublicHost
      ? '自定义取源地址必须使用标准 HTTPS（禁止内嵌凭据或非 443 端口）'
      : '动态取源地址不是受支持的红果官方 HTTPS 域名');
  }
  if (!allowQuery && url.search) {
    throw new Error('动态取源地址不得直接包含查询参数，请放入 values 字段');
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
    if (label === '查询字段' && PROTECTED_QUERY_FIELDS.has(key)) throw new Error(`不允许动态覆盖身份或时间字段 ${key}`);
    if (!['string', 'number', 'boolean'].includes(typeof raw)) throw new Error(`${label}字段值类型无效`);
    const text = String(raw);
    if (text.length > MAX_VALUE_LENGTH || /[\r\n\0]/.test(text)) throw new Error(`${label}字段值无效`);
    result[key] = raw;
  }
  return result;
}

function isAllowedHeaderName(rawName) {
  const name = String(rawName || '').trim().toLowerCase();
  if (!name || name.length > 48) return false;
  if (FORBIDDEN_HEADER_RE.test(name)) return false;
  return HEADER_NAMES.has(name) || SAFE_CUSTOM_HEADER_RE.test(name);
}

function safeHeaders(value) {
  const map = safeMap(value, '请求头');
  const result = {};
  for (const [key, raw] of Object.entries(map)) {
    const name = key.toLowerCase();
    if (!isAllowedHeaderName(name)) throw new Error(`不允许动态修改请求头 ${key}`);
    result[name] = String(raw);
  }
  return result;
}

function safeExtractPath(value, fieldName) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (!EXTRACT_PATH_RE.test(text)) throw new Error(`提取路径 ${fieldName} 格式无效`);
  const parts = text.split(/[.\[\]]+/).filter(Boolean);
  if (parts.some(part => FORBIDDEN_PATH_PARTS.has(part))) {
    throw new Error(`提取路径 ${fieldName} 包含非法字段`);
  }
  return text;
}

function safeExtract(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('响应提取规则 extract 必须为对象');
  }
  const out = {};
  for (const field of ['videoModelPath', 'playUrlPath', 'backupUrlPath', 'codecPath', 'qualityPath']) {
    if (value[field] != null && String(value[field]).trim()) {
      out[field] = safeExtractPath(value[field], field);
    }
  }
  if (typeof value.base64Decode === 'boolean' && value.base64Decode) {
    out.base64Decode = true;
  }
  if (value.playHeaders != null) {
    const ph = safeHeaders(value.playHeaders);
    if (Object.keys(ph).length) out.playHeaders = ph;
  }
  if (!out.videoModelPath && !out.playUrlPath) {
    throw new Error('响应提取规则 extract 必须至少包含 videoModelPath 或 playUrlPath');
  }
  return out;
}

function normalizePolicy(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('动态取源策略格式无效');
  const revision = Number(input.revision);
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 1_000_000_000) throw new Error('动态取源策略版本无效');
  const routes = Array.isArray(input.routes) ? input.routes : [];
  if (routes.length > MAX_ROUTES) throw new Error('动态取源入口数量过多');
  const seen = new Set();
  const normalized = routes.map(route => {
    if (!route || typeof route !== 'object' || !isValidRouteId(route.id)) throw new Error('动态取源入口不支持');
    if (seen.has(route.id)) throw new Error('动态取源入口重复');
    seen.add(route.id);
    const custom = isCustomRouteId(route.id);
    const order = Number(route.order ?? 100);
    if (!Number.isSafeInteger(order) || order < 0 || order > 1000) throw new Error('动态取源入口顺序无效');
    const auth = String(route.auth || (custom ? 'none' : 'v5'));
    if (!AUTH_MODES.has(auth)) throw new Error('动态取源签名方式不支持');
    if (custom && !route.url) throw new Error('自定义取源路由必须提供 url');
    const allowAnyPublicHost = custom && auth === 'none';
    const normalizedUrl = route.url ? safeUrl(route.url, { allowAnyPublicHost }) : '';
    let method;
    if (route.method != null && String(route.method).trim()) {
      const m = String(route.method).trim().toUpperCase();
      if (!HTTP_METHODS.has(m)) throw new Error('动态取源请求方法仅支持 GET 或 POST');
      method = m;
    }
    const gzipBody = typeof route.gzipBody === 'boolean' ? route.gzipBody : undefined;
    const extract = route.extract != null ? safeExtract(route.extract) : null;
    return {
      id: route.id,
      enabled: route.enabled !== false,
      order,
      auth,
      ...(method ? { method } : {}),
      ...(gzipBody !== undefined ? { gzipBody } : {}),
      ...(normalizedUrl ? { url: normalizedUrl } : {}),
      ...(route.values ? { values: safeMap(route.values, '查询字段') } : {}),
      ...(route.body ? { body: safeMap(route.body, '请求正文字段') } : {}),
      ...(route.headers ? { headers: safeHeaders(route.headers) } : {}),
      ...(route.field21 != null ? { field21: Math.max(0, Math.min(1_000_000, Math.trunc(Number(route.field21) || 0))) } : {}),
      ...(extract ? { extract } : {}),
    };
  });
  return Object.freeze({ revision, routes: Object.freeze(normalized) });
}

function renderTemplateString(text, vars = {}) {
  return String(text).replace(/\{\{(vid|contentType|vids)\}\}/g, (_m, key) => {
    if (key === 'vid') return String(vars.vid ?? '');
    if (key === 'contentType') return String(vars.contentType ?? '1004');
    if (key === 'vids') return Array.isArray(vars.vidList) ? vars.vidList.join(',') : String(vars.vid ?? '');
    return '';
  });
}

function renderTemplateMap(map, vars = {}) {
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(map || {})) {
    const key = renderTemplateString(rawKey, vars);
    if (rawVal === '{{vidList}}') {
      out[key] = Array.isArray(vars.vidList) && vars.vidList.length ? vars.vidList.map(String) : [String(vars.vid ?? '')];
    } else if (typeof rawVal === 'string') {
      out[key] = renderTemplateString(rawVal, vars);
    } else {
      out[key] = rawVal;
    }
  }
  return out;
}

function extractByPath(root, pathExpr, vars = {}) {
  const rendered = renderTemplateString(String(pathExpr || '').trim(), vars);
  if (!rendered || root == null) return undefined;
  const tokens = [];
  const tokenRe = /[^.\[\]]+|\[\s*([^\]]+)\s*\]/g;
  let m;
  while ((m = tokenRe.exec(rendered)) !== null) {
    const seg = m[1] !== undefined ? m[1].replace(/^['"]|['"]$/g, '').trim() : m[0];
    if (!seg || FORBIDDEN_PATH_PARTS.has(seg)) return undefined;
    tokens.push(seg);
  }
  let cur = root;
  for (const seg of tokens) {
    if (cur == null) return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) return undefined;
      cur = cur[Number(seg)];
    } else if (typeof cur === 'object') {
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
      cur = cur[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

function setPolicy(policy) {
  officialPolicy = policy ? normalizePolicy(policy) : EMPTY_POLICY;
  return getPolicy();
}

function getOfficialPolicy() {
  return officialPolicy;
}

function getLocalOverride() {
  return localOverride;
}

function setLocalOverride(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('本机临时策略格式无效');
  }
  const rawPolicy = input.policy && typeof input.policy === 'object' ? input.policy : input;
  const fallbackRevision = Math.max(2, Number(officialPolicy.revision || 0) + 1);
  const revision = Number(rawPolicy.revision) >= 2 ? Number(rawPolicy.revision) : fallbackRevision;
  const normalized = normalizePolicy({ revision, routes: rawPolicy.routes });
  const source = OVERRIDE_SOURCES.has(input.source) ? input.source : 'manual';
  const label = String(input.label || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 120);
  const fingerprint = String(input.fingerprint || '').trim().slice(0, 128);
  const appliedAt = Number.isFinite(Number(input.appliedAt)) && Number(input.appliedAt) > 0
    ? Number(input.appliedAt)
    : Date.now();
  localOverride = Object.freeze({
    source,
    label,
    fingerprint,
    appliedAt,
    policy: normalized,
  });
  return localOverride;
}

function clearLocalOverride() {
  localOverride = null;
  return officialPolicy;
}

function getPolicy() {
  return localOverride ? localOverride.policy : officialPolicy;
}

function route(id, policyOverride = null) {
  const policy = policyOverride || getPolicy();
  return (policy?.routes || []).find(item => item.id === id) || null;
}

function applyRoutes(defaults, policyOverride = null) {
  if (!Array.isArray(defaults)) throw new Error('默认取源入口无效');
  const policy = policyOverride || getPolicy();
  const defaultsById = new Map(defaults.map(item => [item.id, item]));
  for (const item of policy?.routes || []) {
    if (defaultsById.has(item.id)) {
      defaultsById.set(item.id, { ...defaultsById.get(item.id), ...item });
    } else if (isCustomRouteId(item.id)) {
      defaultsById.set(item.id, { ...item });
    }
  }
  const seen = new Set();
  return [...defaultsById.values()]
    .filter(item => item.enabled !== false)
    .sort((a, b) => Number(a.order ?? 100) - Number(b.order ?? 100))
    .filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
}

function getPolicySchema() {
  return {
    routeIds: [...ROUTE_IDS],
    customRoutePattern: 'custom_<a-z0-9_-{1,32}>',
    maxRoutes: MAX_ROUTES,
    safeHosts: [...SAFE_HOSTS],
    allowPublicHttpsForCustomNoneAuth: true,
    authModes: [...AUTH_MODES],
    methods: [...HTTP_METHODS],
    headerNames: [...HEADER_NAMES],
    allowSafeXHeaders: true,
    protectedQueryFields: [...PROTECTED_QUERY_FIELDS],
    maxValueLength: MAX_VALUE_LENGTH,
    fields: {
      id: 'built-in routeId OR custom_<name>',
      enabled: 'boolean (optional, default true)',
      order: 'integer 0..1000 (smaller runs first)',
      auth: 'v5 | player | none (non-official public HTTPS custom routes MUST use none)',
      method: 'optional GET | POST',
      gzipBody: 'optional boolean (for POST custom routes)',
      url: 'HTTPS URL with no query string (official hosts for built-in/signed routes; any public HTTPS host for custom_* with auth=none)',
      field21: 'optional integer 0..1000000 for v5 signature',
      values: 'optional flat key/value map supporting {{vid}}/{{contentType}}/{{vids}} (no protectedQueryFields)',
      body: 'optional flat dot-path key/value map supporting {{vid}}/{{contentType}}/{{vidList}}',
      headers: 'optional safe request headers (Cookie/Authorization/Host forbidden)',
      extract: 'optional { videoModelPath?, playUrlPath?, backupUrlPath?, codecPath?, qualityPath?, base64Decode?, playHeaders? }',
    },
  };
}

module.exports = {
  normalizePolicy,
  setPolicy,
  getPolicy,
  getOfficialPolicy,
  getLocalOverride,
  setLocalOverride,
  clearLocalOverride,
  route,
  applyRoutes,
  getPolicySchema,
  isCustomRouteId,
  isValidRouteId,
  isOfficialHost,
  isPrivateOrReservedIp,
  isPublicHostname,
  isAllowedHeaderName,
  safeUrl,
  safeMap,
  safeHeaders,
  safeExtract,
  renderTemplateString,
  renderTemplateMap,
  extractByPath,
  ROUTE_IDS,
  CUSTOM_ROUTE_ID_RE,
  MAX_ROUTES,
  SAFE_HOSTS,
  AUTH_MODES,
  HTTP_METHODS,
  HEADER_NAMES,
  PROTECTED_QUERY_FIELDS,
  MAX_VALUE_LENGTH,
};
