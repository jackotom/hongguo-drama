// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const crypto = require('node:crypto');
const axios = require('axios');
const sourcePolicy = require('./source-policy');
const { canonicalize } = require('./source-pack');
const { safeErrorText } = require('./error-text');

const DEFAULT_STRATEGY_HUB_URL = 'https://jaoktom.cv';
const DEFAULT_STRATEGY_API_URL = 'https://hongguo-strategy-hub.strategy-hub-worker.workers.dev';
const PROTOCOL_SCHEME = 'hongguo-drama';
const PROTOCOL_ACTION = 'import-strategy';
const MAX_IMPORT_URL_LENGTH = 16384;
const MAX_IMPORT_JSON_BYTES = 65536;
const ROUTE_ORDER = [...sourcePolicy.ROUTE_IDS];

function extractRoutes(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object') {
    if (Array.isArray(input.routes)) return input.routes;
    if (Array.isArray(input.candidateRoutes)) return input.candidateRoutes;
    if (input.policy && Array.isArray(input.policy.routes)) return input.policy.routes;
  }
  throw new Error('策略缺少 routes 字段');
}

function unwrapJsonText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  return text;
}

function buildStrategyTemplateJson() {
  return JSON.stringify({
    label: '我的自定义策略',
    summary: '调整路由优先级或 V5 签名参数',
    routes: [
      {
        id: 'preload_current',
        enabled: true,
        order: 10,
        auth: 'v5',
        field21: 369,
      },
      {
        id: 'video_tab',
        enabled: true,
        order: 20,
        auth: 'player',
      },
    ],
  }, null, 2);
}

function normalizeCandidatePolicy(input, { fallbackRevision = 2 } = {}) {
  const routes = extractRoutes(input);
  const rawRevision = Number(input?.revision ?? input?.policy?.revision);
  const revision = Number.isSafeInteger(rawRevision) && rawRevision >= 1 ? rawRevision : fallbackRevision;
  return sourcePolicy.normalizePolicy({ revision, routes });
}

function canonicalizePolicyRoutes(policyInput) {
  const normalized = normalizeCandidatePolicy(policyInput, { fallbackRevision: 1 });
  const sortedRoutes = [...normalized.routes]
    .map(route => ({
      id: route.id,
      enabled: route.enabled !== false,
      order: Number(route.order ?? 100),
      auth: String(route.auth || (sourcePolicy.isCustomRouteId(route.id) ? 'none' : 'v5')),
      ...(route.method ? { method: route.method } : {}),
      ...(typeof route.gzipBody === 'boolean' ? { gzipBody: route.gzipBody } : {}),
      ...(route.url ? { url: route.url } : {}),
      ...(route.field21 != null ? { field21: Number(route.field21) } : {}),
      ...(route.values && Object.keys(route.values).length ? { values: route.values } : {}),
      ...(route.body && Object.keys(route.body).length ? { body: route.body } : {}),
      ...(route.headers && Object.keys(route.headers).length ? { headers: route.headers } : {}),
      ...(route.extract ? { extract: route.extract } : {}),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return sortedRoutes;
}

function computeStrategyFingerprint(policyInput) {
  const routes = canonicalizePolicyRoutes(policyInput);
  const canonical = canonicalize({ routes });
  const fingerprint = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return {
    fingerprint,
    shortFingerprint: fingerprint.slice(0, 12),
    canonical,
    routes,
  };
}

function diffStrategyPolicies(basePolicy, nextPolicy) {
  const baseRoutes = new Map(canonicalizePolicyRoutes(basePolicy || { routes: [] }).map(r => [r.id, r]));
  const nextRoutes = new Map(canonicalizePolicyRoutes(nextPolicy || { routes: [] }).map(r => [r.id, r]));
  const allIds = [...new Set([...ROUTE_ORDER, ...baseRoutes.keys(), ...nextRoutes.keys()])]
    .filter(id => baseRoutes.has(id) || nextRoutes.has(id));

  const changes = [];
  for (const id of allIds) {
    const before = baseRoutes.get(id) || null;
    const after = nextRoutes.get(id) || null;
    if (!before && after) {
      changes.push({ id, type: 'added', before: null, after, changedFields: Object.keys(after) });
      continue;
    }
    if (before && !after) {
      changes.push({ id, type: 'removed', before, after: null, changedFields: Object.keys(before) });
      continue;
    }
    if (canonicalize(before) === canonicalize(after)) {
      continue;
    }
    const fieldNames = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    const changedFields = fieldNames.filter(field => canonicalize(before[field]) !== canonicalize(after[field]));
    changes.push({ id, type: 'changed', before, after, changedFields });
  }
  return {
    hasChanges: changes.length > 0,
    changedCount: changes.length,
    changes,
  };
}

function sanitizeLabel(value, fallback = '', maxLen = 80) {
  const clean = String(value || '').replace(/[\r\n\t\0<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return clean || fallback;
}

function resolveHubBaseUrl(hubUrl = DEFAULT_STRATEGY_HUB_URL) {
  const raw = String(hubUrl || DEFAULT_STRATEGY_HUB_URL).trim();
  const parsed = new URL(raw);
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('策略中心地址必须使用 HTTPS');
  }
  if (parsed.username || parsed.password) throw new Error('策略中心地址不能包含认证信息');
  parsed.hash = '';
  return parsed.href.replace(/\/+$/, '');
}

function resolveApiBaseUrl(hubUrl = DEFAULT_STRATEGY_HUB_URL) {
  const base = resolveHubBaseUrl(hubUrl);
  return base === DEFAULT_STRATEGY_HUB_URL ? DEFAULT_STRATEGY_API_URL : base;
}

function decodeBase64UrlJson(encoded) {
  const raw = String(encoded || '').trim();
  if (!raw || raw.length > MAX_IMPORT_URL_LENGTH) throw new Error('策略导入参数长度超出限制');
  if (!/^[A-Za-z0-9_-]+=*$/.test(raw)) throw new Error('策略导入编码格式无效');
  const padded = raw.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(raw.length / 4) * 4, '=');
  const decoded = Buffer.from(padded, 'base64');
  if (!decoded.length || decoded.length > MAX_IMPORT_JSON_BYTES) throw new Error('策略导入数据过大');
  return JSON.parse(decoded.toString('utf8'));
}

function parseStrategyProtocolUrl(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) throw new Error('导入链接为空');
  if (text.length > MAX_IMPORT_URL_LENGTH) throw new Error('策略导入链接过长，已拦截');
  if (/[\r\n\0]/.test(text)) throw new Error('策略导入链接包含非法控制字符');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('不是有效的策略导入链接');
  }
  if (parsed.protocol !== `${PROTOCOL_SCHEME}:`) {
    throw new Error('仅支持 hongguo-drama:// 协议链接');
  }
  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, '')).toLowerCase();
  if (action !== PROTOCOL_ACTION) {
    throw new Error(`不支持的协议指令：${action || '未知'}`);
  }
  if (parsed.username || parsed.password) throw new Error('协议链接不允许包含凭据');

  const label = sanitizeLabel(parsed.searchParams.get('name') || parsed.searchParams.get('label'), '社区导入策略');
  const strategyId = String(parsed.searchParams.get('id') || '').trim();
  if (strategyId && !/^[A-Za-z0-9_-]{1,64}$/.test(strategyId)) {
    throw new Error('策略编号格式无效');
  }

  const encodedPayload = parsed.searchParams.get('payload') || parsed.searchParams.get('data') || '';
  if (!encodedPayload) {
    if (strategyId) {
      return {
        kind: 'hub-reference',
        strategyId,
        label,
        source: 'community-import',
      };
    }
    throw new Error('协议链接缺少 payload 或 id 参数');
  }

  let doc;
  if (encodedPayload.trim().startsWith('{') || encodedPayload.trim().startsWith('[')) {
    if (Buffer.byteLength(encodedPayload, 'utf8') > MAX_IMPORT_JSON_BYTES) {
      throw new Error('策略内容超过大小限制');
    }
    doc = JSON.parse(encodedPayload);
  } else {
    doc = decodeBase64UrlJson(encodedPayload);
  }

  const policy = normalizeCandidatePolicy(doc, { fallbackRevision: 2 });
  const fp = computeStrategyFingerprint(policy);
  return {
    kind: 'inline',
    strategyId,
    label: sanitizeLabel(doc?.label || doc?.name || label, '社区导入策略'),
    summary: sanitizeLabel(doc?.summary || '', ''),
    source: 'community-import',
    policy,
    ...fp,
  };
}

function buildStrategyProtocolUrl(policyInput, { label = '', id = '' } = {}) {
  const { routes } = computeStrategyFingerprint(policyInput);
  const encoded = Buffer.from(JSON.stringify({ routes }), 'utf8').toString('base64url');
  const params = new URLSearchParams();
  if (id && /^[A-Za-z0-9_-]{1,64}$/.test(id)) params.set('id', id);
  if (label) params.set('name', sanitizeLabel(label));
  params.set('payload', encoded);
  const url = `${PROTOCOL_SCHEME}://${PROTOCOL_ACTION}?${params.toString()}`;
  if (url.length > MAX_IMPORT_URL_LENGTH) throw new Error('生成的策略链接超出长度限制');
  return url;
}

function parseStrategyImportInput(rawInput) {
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const policy = normalizeCandidatePolicy(rawInput, { fallbackRevision: 2 });
    const fp = computeStrategyFingerprint(policy);
    return {
      kind: 'inline',
      strategyId: sanitizeLabel(rawInput.id || '', ''),
      label: sanitizeLabel(rawInput.label || rawInput.name, '手动导入策略'),
      summary: sanitizeLabel(rawInput.summary || '', ''),
      source: 'community-import',
      policy,
      ...fp,
    };
  }
  const text = String(rawInput || '').trim();
  if (!text) throw new Error('请输入策略 JSON 或 hongguo-drama:// 链接');
  if (/^hongguo-drama:\/\//i.test(text)) {
    return parseStrategyProtocolUrl(text);
  }
  const unwrapped = unwrapJsonText(text);
  if (Buffer.byteLength(unwrapped, 'utf8') > MAX_IMPORT_JSON_BYTES) {
    throw new Error('策略 JSON 体积超过 64 KB 上限');
  }
  let parsed;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    throw new Error('策略内容不是有效的 JSON 格式');
  }
  const policy = normalizeCandidatePolicy(parsed, { fallbackRevision: 2 });
  const fp = computeStrategyFingerprint(policy);
  return {
    kind: 'inline',
    strategyId: sanitizeLabel(parsed?.id || '', ''),
    label: sanitizeLabel(parsed?.label || parsed?.name, '手动导入策略'),
    summary: sanitizeLabel(parsed?.summary || parsed?.diagnosis || '', ''),
    source: 'community-import',
    policy,
    ...fp,
  };
}

function exportSanitizedStrategyJson(policyInput, { summary = '', label = '' } = {}) {
  const fp = computeStrategyFingerprint(policyInput);
  return JSON.stringify({
    format: 1,
    fingerprint: fp.fingerprint,
    ...(label ? { label: sanitizeLabel(label) } : {}),
    ...(summary ? { summary: sanitizeLabel(summary) } : {}),
    routes: fp.routes,
  }, null, 2);
}

async function fetchHubStrategies({ hubUrl = DEFAULT_STRATEGY_HUB_URL, request = axios.get, timeoutMs = 8000 } = {}) {
  const base = resolveApiBaseUrl(hubUrl);
  const res = await request(`${base}/api/strategies`, {
    timeout: timeoutMs,
    maxContentLength: 256 * 1024,
    headers: { Accept: 'application/json', 'User-Agent': 'hongguo-drama-strategy-client/1' },
  });
  const data = typeof res?.data === 'string' ? JSON.parse(res.data) : res?.data;
  if (!data || typeof data !== 'object') throw new Error('策略中心返回数据无效');
  const items = Array.isArray(data.strategies) ? data.strategies
    : Array.isArray(data.items) ? data.items
      : [];
  return {
    official: data.official || null,
    items,
  };
}

async function checkStrategyDuplicate({
  policy,
  officialPack = null,
  hubUrl = DEFAULT_STRATEGY_HUB_URL,
  request = axios.get,
  skipRemote = false,
} = {}) {
  const target = computeStrategyFingerprint(policy);
  const officialPolicy = officialPack?.policy || sourcePolicy.getOfficialPolicy();
  if (officialPolicy?.routes?.length) {
    const officialFp = computeStrategyFingerprint(officialPolicy);
    if (officialFp.fingerprint === target.fingerprint) {
      const rev = Number(officialPack?.revision || officialPolicy.revision || 0);
      return {
        duplicate: true,
        source: 'official',
        id: rev ? `official-v${rev}` : 'official',
        revision: rev,
        label: rev ? `官方签名策略包 v${rev}` : '官方签名策略包',
        fingerprint: target.fingerprint,
        shortFingerprint: target.shortFingerprint,
        remoteChecked: false,
      };
    }
  }

  if (skipRemote) {
    return {
      duplicate: false,
      fingerprint: target.fingerprint,
      shortFingerprint: target.shortFingerprint,
      remoteChecked: false,
    };
  }

  try {
    const hub = await fetchHubStrategies({ hubUrl, request });
    if (hub.official) {
      const remoteOfficialFp = String(hub.official.fingerprint || '').trim()
        || (hub.official.routes ? computeStrategyFingerprint({ routes: hub.official.routes }).fingerprint : '');
      if (remoteOfficialFp && remoteOfficialFp === target.fingerprint) {
        const rev = Number(hub.official.revision || 0);
        return {
          duplicate: true,
          source: 'official',
          id: rev ? `official-v${rev}` : 'official',
          revision: rev,
          label: rev ? `线上官方策略包 v${rev}` : '线上官方策略包',
          fingerprint: target.fingerprint,
          shortFingerprint: target.shortFingerprint,
          remoteChecked: true,
        };
      }
    }
    for (const item of hub.items) {
      if (!item || typeof item !== 'object') continue;
      let itemFp = String(item.fingerprint || '').trim();
      if (!itemFp && Array.isArray(item.routes)) {
        try { itemFp = computeStrategyFingerprint({ routes: item.routes }).fingerprint; } catch {}
      }
      if (itemFp && itemFp === target.fingerprint) {
        return {
          duplicate: true,
          source: 'community',
          id: String(item.id || ''),
          label: sanitizeLabel(item.label || item.summary || item.id, '线上社区策略'),
          fingerprint: target.fingerprint,
          shortFingerprint: target.shortFingerprint,
          remoteChecked: true,
        };
      }
    }
    return {
      duplicate: false,
      fingerprint: target.fingerprint,
      shortFingerprint: target.shortFingerprint,
      remoteChecked: true,
    };
  } catch (error) {
    const status = Number(error?.response?.status || 0);
    return {
      duplicate: false,
      fingerprint: target.fingerprint,
      shortFingerprint: target.shortFingerprint,
      remoteChecked: false,
      remoteStatus: status,
      remoteError: status === 404
        ? '官网策略中心线上接口暂未开放，不影响复制脱敏策略 JSON 分享'
        : safeErrorText(error?.message || '策略中心暂不可达'),
    };
  }
}

async function uploadStrategy({
  policy,
  label = '',
  summary = '',
  officialPack = null,
  hubUrl = DEFAULT_STRATEGY_HUB_URL,
  probePolicy,
  getRequest = axios.get,
  postRequest = axios.post,
} = {}) {
  const normalized = normalizeCandidatePolicy(policy, { fallbackRevision: 2 });
  const fp = computeStrategyFingerprint(normalized);
  const cleanLabel = sanitizeLabel(label, '', 60);
  const cleanSummary = sanitizeLabel(summary, cleanLabel ? '' : '社区验证可用取源策略', 120);
  const fallbackJson = exportSanitizedStrategyJson(normalized, {
    label: cleanLabel,
    summary: cleanSummary,
  });

  // Gate 1: sandbox playback verification is required before uploading.
  if (typeof probePolicy !== 'function') {
    return {
      success: false,
      error: '缺少沙盒试播校验能力，已取消上传',
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      fallbackJson,
    };
  }
  const sandbox = await probePolicy(normalized);
  if (!sandbox?.ok) {
    return {
      success: false,
      error: `沙盒试播未通过，不能上传：${safeErrorText(sandbox?.error || '未取得有效视频流')}`,
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      sandbox,
      fallbackJson,
    };
  }

  // Gate 2: fingerprint deduplication against official pack + strategy hub.
  const dup = await checkStrategyDuplicate({
    policy: normalized,
    officialPack,
    hubUrl,
    request: getRequest,
  });
  if (dup.duplicate) {
    return {
      success: false,
      duplicate: true,
      existing: dup,
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      error: `线上已有该策略（${dup.label}${dup.id ? ` · ${dup.id}` : ''}），无需重复上传`,
    };
  }

  // Gate 3: POST strictly sanitized payload to strategy hub.
  const base = resolveApiBaseUrl(hubUrl);
  try {
    const res = await postRequest(`${base}/api/strategies`, {
      fingerprint: fp.fingerprint,
      ...(cleanLabel ? { label: cleanLabel } : {}),
      summary: cleanSummary,
      routes: fp.routes,
      verifiedMeta: {
        matchedRoute: String(sandbox.matchedRoute || ''),
        quality: String(sandbox.quality || ''),
        codec: String(sandbox.codec || ''),
      },
    }, {
      timeout: 10000,
      maxContentLength: 64 * 1024,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'hongguo-drama-strategy-client/1' },
    });
    const data = typeof res?.data === 'string' ? JSON.parse(res.data) : res?.data;
    return {
      success: true,
      id: String(data?.id || ''),
      status: String(data?.status || 'published'),
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      sandbox,
      message: data?.message || '策略已上传至取源策略中心',
    };
  } catch (error) {
    const status = Number(error?.response?.status || 0);
    if (status === 409) {
      const existing = error?.response?.data?.existing || error?.response?.data || {};
      const label = sanitizeLabel(existing.label || existing.summary || existing.id, '线上已有策略');
      return {
        success: false,
        duplicate: true,
        existing: { source: existing.source || 'community', id: String(existing.id || ''), label },
        fingerprint: fp.fingerprint,
        shortFingerprint: fp.shortFingerprint,
        error: `线上已有该策略（${label}），无需重复上传`,
      };
    }
    return {
      success: false,
      hubUnavailable: true,
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      sandbox,
      fallbackJson,
      error: status === 404
        ? '策略中心接口尚未上线，已生成脱敏策略 JSON 供复制留存'
        : `策略中心暂时不可达（${safeErrorText(error?.message || `HTTP ${status || 'ERR'}`)}），已生成脱敏策略 JSON 供复制留存`,
    };
  }
}

module.exports = {
  DEFAULT_STRATEGY_HUB_URL,
  DEFAULT_STRATEGY_API_URL,
  PROTOCOL_SCHEME,
  PROTOCOL_ACTION,
  MAX_IMPORT_URL_LENGTH,
  MAX_IMPORT_JSON_BYTES,
  normalizeCandidatePolicy,
  canonicalizePolicyRoutes,
  computeStrategyFingerprint,
  diffStrategyPolicies,
  parseStrategyProtocolUrl,
  buildStrategyProtocolUrl,
  parseStrategyImportInput,
  exportSanitizedStrategyJson,
  buildStrategyTemplateJson,
  fetchHubStrategies,
  checkStrategyDuplicate,
  uploadStrategy,
};
