// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const ROUTE_IDS = new Set([
  'preload_current', 'video_tab', 'player_b', 'player_a', 'model_0', 'model_1', 'legacy',
]);
const SAFE_HOSTS = ['fqnovel.com', 'snssdk.com'];
const AUTH_MODES = new Set(['v5', 'player', 'none']);
const HEADER_NAMES = new Set(['user-agent', 'accept']);
const PROTECTED_QUERY_FIELDS = new Set(['iid', 'cdid', 'device_id', 'ts', '_rticket']);
const MAX_VALUE_LENGTH = 256;

const EMPTY_POLICY = Object.freeze({ revision: 0, routes: Object.freeze([]) });
const OVERRIDE_SOURCES = new Set(['ai-heal', 'community-import', 'local-agent', 'manual']);

let officialPolicy = EMPTY_POLICY;
let localOverride = null;

function safeUrl(value) {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
      || url.search
      || !SAFE_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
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
    if (key.split('.').some(part => ['__proto__', 'prototype', 'constructor'].includes(part))) {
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

function safeHeaders(value) {
  const map = safeMap(value, '请求头');
  const result = {};
  for (const [key, raw] of Object.entries(map)) {
    const name = key.toLowerCase();
    if (!HEADER_NAMES.has(name)) throw new Error(`不允许动态修改请求头 ${key}`);
    result[name] = String(raw);
  }
  return result;
}

function normalizePolicy(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('动态取源策略格式无效');
  const revision = Number(input.revision);
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 1_000_000_000) throw new Error('动态取源策略版本无效');
  const routes = Array.isArray(input.routes) ? input.routes : [];
  if (routes.length > ROUTE_IDS.size) throw new Error('动态取源入口数量过多');
  const seen = new Set();
  const normalized = routes.map(route => {
    if (!route || typeof route !== 'object' || !ROUTE_IDS.has(route.id)) throw new Error('动态取源入口不支持');
    if (seen.has(route.id)) throw new Error('动态取源入口重复');
    seen.add(route.id);
    const order = Number(route.order ?? 100);
    if (!Number.isSafeInteger(order) || order < 0 || order > 1000) throw new Error('动态取源入口顺序无效');
    const auth = String(route.auth || 'v5');
    if (!AUTH_MODES.has(auth)) throw new Error('动态取源签名方式不支持');
    return {
      id: route.id,
      enabled: route.enabled !== false,
      order,
      auth,
      ...(route.url ? { url: safeUrl(route.url) } : {}),
      ...(route.values ? { values: safeMap(route.values, '查询字段') } : {}),
      ...(route.body ? { body: safeMap(route.body, '请求正文字段') } : {}),
      ...(route.headers ? { headers: safeHeaders(route.headers) } : {}),
      ...(route.field21 != null ? { field21: Math.max(0, Math.min(1_000_000, Math.trunc(Number(route.field21) || 0))) } : {}),
    };
  });
  return Object.freeze({ revision, routes: Object.freeze(normalized) });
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
    if (defaultsById.has(item.id)) defaultsById.set(item.id, { ...defaultsById.get(item.id), ...item });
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
    safeHosts: [...SAFE_HOSTS],
    authModes: [...AUTH_MODES],
    headerNames: [...HEADER_NAMES],
    protectedQueryFields: [...PROTECTED_QUERY_FIELDS],
    maxValueLength: MAX_VALUE_LENGTH,
    fields: {
      id: 'one of routeIds',
      enabled: 'boolean (optional, default true)',
      order: 'integer 0..1000 (smaller runs first)',
      auth: 'one of authModes (v5 | player | none)',
      url: 'optional HTTPS URL under safeHosts with no query string',
      field21: 'optional integer 0..1000000 for v5 signature',
      values: 'optional flat key/value map (no protectedQueryFields)',
      body: 'optional flat dot-path key/value map for JSON body overrides',
      headers: 'optional map allowing only user-agent / accept',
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
  ROUTE_IDS,
  SAFE_HOSTS,
  AUTH_MODES,
  HEADER_NAMES,
  PROTECTED_QUERY_FIELDS,
  MAX_VALUE_LENGTH,
};
