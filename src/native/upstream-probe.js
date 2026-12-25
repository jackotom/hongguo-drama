// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const dns = require('node:dns');
const net = require('node:net');
const { gzipSync } = require('node:zlib');
const axios = require('axios');
const sourcePolicy = require('./source-policy');
const { abortError, throwIfAborted, networkFailure } = require('./request-signal');
const { safeErrorText } = require('./error-text');

const SENSITIVE_FIELD_RE = /^(?:cookie|set-cookie|sessionid|sid_tt|sid_guard|passport_csrf_token|token|password|passwd|secret|api[_-]?key|authorization|device_id|install_id|iid|cdid|openudid|uid|user_id|mobile|phone)$/i;
const SENSITIVE_KV_RE = /\b(cookie|set-cookie|sessionid|sid_tt|sid_guard|passport_csrf_token|token|password|passwd|secret|api[_-]?key|authorization|device_id|install_id|iid|cdid|openudid|uid|user_id|mobile|phone)\s*[:=]\s*[^\s;,&"'}\]]+/gi;
const CN_PHONE_RE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g;

const SAFE_RESPONSE_HEADERS = ['content-type', 'content-length', 'server', 'x-tt-logid', 'x-tt-trace-host', 'location', 'cache-control'];
const STREAM_ALLOWED_CT_RE = /^(?:video\/|audio\/|application\/octet-stream|binary\/octet-stream|application\/vnd\.apple\.mpegurl|application\/x-mpegurl|application\/dash\+xml)/i;

function scrubString(input, maxLen = 220) {
  let text = safeErrorText(String(input == null ? '' : input), 800)
    .replace(/\b(?:sk|rk|pk|AIza|ghp|gho|xox[baprs])-[A-Za-z0-9._-]{10,}\b/g, '[密钥已隐藏]')
    .replace(/\b(api[_-]?key|authorization|x-api-key)\s*[:=]\s*\S+/gi, '$1=[已隐藏]')
    .replace(/([A-Za-z]:\\Users\\[^\\\s"']+|\/(?:Users|home)\/[^/\s"']+)/g, '[路径已隐藏]')
    .replace(SENSITIVE_KV_RE, '$1=[已脱敏]')
    .replace(CN_PHONE_RE, '[手机号已脱敏]');
  return Array.from(text).slice(0, maxLen).join('');
}

async function assertPublicDns(hostname, { lookup = dns.promises.lookup } = {}) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').trim().toLowerCase();
  if (!sourcePolicy.isPublicHostname(host)) {
    throw Object.assign(new Error('目标主机不是允许访问的公网地址（已拦截内网或回环地址）'), { code: 'SECURITY_BLOCKED' });
  }
  if (net.isIP(host)) {
    if (sourcePolicy.isPrivateOrReservedIp(host)) {
      throw Object.assign(new Error('目标 IP 属于内网或保留地址，已拦截'), { code: 'SECURITY_BLOCKED' });
    }
    return;
  }
  if (typeof lookup !== 'function') return;
  let records;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw Object.assign(new Error(`域名解析失败：${safeErrorText(error?.message || host, 120)}`), {
      code: error?.code || 'ENOTFOUND',
    });
  }
  const list = Array.isArray(records) ? records : (records ? [records] : []);
  if (!list.length) {
    throw Object.assign(new Error('域名未解析到有效地址'), { code: 'ENOTFOUND' });
  }
  for (const item of list) {
    if (sourcePolicy.isPrivateOrReservedIp(item?.address)) {
      throw Object.assign(new Error('目标域名解析到内网或保留 IP，已拦截 SSRF'), { code: 'SECURITY_BLOCKED' });
    }
  }
}

function createCheckedLookup(lookup = dns.promises.lookup) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const settings = typeof options === 'number' ? { family: options } : (typeof options === 'object' && options ? options : {});
    const host = String(hostname || '').replace(/^\[|\]$/g, '').trim().toLowerCase();
    if (!sourcePolicy.isPublicHostname(host)) {
      cb(Object.assign(new Error('目标主机不是允许访问的公网地址（已拦截内网或回环地址）'), { code: 'SECURITY_BLOCKED' }));
      return;
    }
    const ipVer = net.isIP(host);
    if (ipVer === 4 || ipVer === 6) {
      if (sourcePolicy.isPrivateOrReservedIp(host)) {
        cb(Object.assign(new Error('目标 IP 属于内网或保留地址，已拦截'), { code: 'SECURITY_BLOCKED' }));
        return;
      }
      if (settings.all) cb(null, [{ address: host, family: ipVer }]);
      else cb(null, host, ipVer);
      return;
    }
    Promise.resolve(lookup(host, { ...settings, all: true, verbatim: true }))
      .then((records) => {
        const list = Array.isArray(records) ? records : (records ? [records] : []);
        if (!list.length) {
          cb(Object.assign(new Error('域名未解析到有效地址'), { code: 'ENOTFOUND' }));
          return;
        }
        for (const item of list) {
          if (sourcePolicy.isPrivateOrReservedIp(item?.address)) {
            cb(Object.assign(new Error('目标域名解析到内网或保留 IP，已拦截 SSRF'), { code: 'SECURITY_BLOCKED' }));
            return;
          }
        }
        if (settings.all) cb(null, list);
        else cb(null, list[0].address, list[0].family || net.isIP(list[0].address));
      })
      .catch((error) => cb(error));
  };
}

function directPublicSocketOptions(parsedUrl, { lookup = dns.promises.lookup } = {}) {
  // Third-party/custom hosts must bypass any local proxy and validate DNS at socket connect time to prevent proxy SSRF and DNS rebinding.
  if (sourcePolicy.isOfficialHost(parsedUrl.hostname)) return {};
  return {
    proxy: false,
    adapter: 'http',
    lookup: createCheckedLookup(lookup),
  };
}

function validatePublicUrl(rawUrl, { allowHttp = false, allowQuery = true, requireOfficial = false } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw Object.assign(new Error('目标地址格式无效'), { code: 'INVALID_URL' });
  }
  const protocolOk = url.protocol === 'https:' || (allowHttp && url.protocol === 'http:');
  if (!protocolOk || url.username || url.password) {
    throw Object.assign(new Error(allowHttp ? '仅支持 HTTP/HTTPS 且禁止内嵌账号密码' : '仅支持标准 HTTPS 且禁止内嵌账号密码'), {
      code: 'SECURITY_BLOCKED',
    });
  }
  const allowedPort = url.protocol === 'https:' ? '443' : '80';
  if (url.port && url.port !== allowedPort) {
    throw Object.assign(new Error(allowHttp ? '仅支持标准 HTTP(80) / HTTPS(443) 端口' : '仅支持默认 HTTPS 443 端口'), {
      code: 'SECURITY_BLOCKED',
    });
  }
  if (!allowQuery && url.search) {
    throw Object.assign(new Error('URL 不得直接携带查询参数，请放入 values'), { code: 'INVALID_URL' });
  }
  if (requireOfficial && !sourcePolicy.isOfficialHost(url.hostname)) {
    throw Object.assign(new Error('签名请求仅允许访问红果/字节官方域名'), { code: 'SECURITY_BLOCKED' });
  }
  if (!sourcePolicy.isPublicHostname(url.hostname)) {
    throw Object.assign(new Error('目标地址不是合法公网地址（禁止内网与回环地址）'), { code: 'SECURITY_BLOCKED' });
  }
  url.hash = '';
  return url;
}

function applyDotBody(base, extra) {
  const result = JSON.parse(JSON.stringify(base || {}));
  for (const [keyPath, value] of Object.entries(extra || {})) {
    const parts = String(keyPath).split('.');
    if (parts.some(p => ['__proto__', 'prototype', 'constructor'].includes(p))) continue;
    let target = result;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!target[parts[i]] || typeof target[parts[i]] !== 'object' || Array.isArray(target[parts[i]])) {
        target[parts[i]] = {};
      }
      target = target[parts[i]];
    }
    target[parts[parts.length - 1]] = value;
  }
  return result;
}

function encodeQueryMap(values) {
  return Object.entries(values || {}).map(([k, v]) => {
    const enc = (s) => encodeURIComponent(String(s == null ? '' : s))
      .replace(/[!'()]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${enc(k)}=${enc(v)}`;
  }).join('&');
}

function buildCustomRouteRequest(routeCfg, {
  identity = null,
  vid = '',
  contentType = '1004',
  batchVids = null,
  signedRoute = null,
  playbackDeviceParams = {},
  defaultUserAgent = 'okhttp/4.12.0',
} = {}) {
  if (!routeCfg || typeof routeCfg !== 'object' || !routeCfg.url) {
    throw Object.assign(new Error('自定义取源路由缺少 url'), { code: 'INVALID_OPTIONS' });
  }
  const vidList = Array.isArray(batchVids) && batchVids.length > 0
    ? [...new Set([String(vid), ...batchVids.map(v => String(v || '').trim()).filter(v => /^\d{1,30}$/.test(v))])].slice(0, 8)
    : (vid ? [String(vid)] : []);
  const vars = { vid: String(vid || ''), contentType: String(contentType || '1004'), vidList };
  const auth = String(routeCfg.auth || 'none');
  const parsedUrl = validatePublicUrl(routeCfg.url, {
    allowHttp: false,
    allowQuery: false,
    requireOfficial: auth !== 'none',
  });
  const official = sourcePolicy.isOfficialHost(parsedUrl.hostname);
  const renderedValues = sourcePolicy.renderTemplateMap(routeCfg.values || {}, vars);
  const renderedBodyMap = routeCfg.body ? sourcePolicy.renderTemplateMap(routeCfg.body, vars) : null;
  const hasBody = renderedBodyMap && Object.keys(renderedBodyMap).length > 0;
  const method = String(routeCfg.method || (hasBody ? 'POST' : 'GET')).toUpperCase();
  const safeHeaders = routeCfg.headers ? sourcePolicy.safeHeaders(routeCfg.headers) : {};
  const useGzip = typeof routeCfg.gzipBody === 'boolean' ? routeCfg.gzipBody : (auth !== 'none');

  let bodyBuffer = null;
  if (method === 'POST' && hasBody) {
    const bodyObj = applyDotBody({}, renderedBodyMap);
    const raw = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    bodyBuffer = useGzip ? gzipSync(raw) : raw;
  }

  if (official && auth !== 'none' && typeof signedRoute === 'function' && identity) {
    const baseValues = {
      ...playbackDeviceParams,
      iid: identity.iid,
      cdid: identity.cdid,
      device_id: identity.device_id,
      ...renderedValues,
    };
    const signed = signedRoute(parsedUrl.href, baseValues, bodyBuffer, {
      ...routeCfg,
      auth,
      url: parsedUrl.href,
      values: renderedValues,
      headers: safeHeaders,
    }, {
      method,
      userAgent: safeHeaders['user-agent'] || defaultUserAgent,
    });
    const finalHeaders = { ...signed.headers };
    if (bodyBuffer && !useGzip) {
      delete finalHeaders['Content-Encoding'];
      delete finalHeaders['content-encoding'];
    }
    return {
      ...signed,
      method,
      body: bodyBuffer,
      headers: finalHeaders,
      allowPublicHost: false,
    };
  }

  const qs = encodeQueryMap(renderedValues);
  const finalUrl = qs ? `${parsedUrl.href}?${qs}` : parsedUrl.href;
  const headers = {
    'User-Agent': safeHeaders['user-agent'] || defaultUserAgent,
    Accept: safeHeaders.accept || 'application/json',
  };
  for (const [k, v] of Object.entries(safeHeaders)) {
    if (k === 'user-agent' || k === 'accept') continue;
    headers[k] = v;
  }
  if (bodyBuffer) {
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    }
    if (useGzip) headers['Content-Encoding'] = 'gzip';
  }
  return {
    url: finalUrl,
    method,
    headers,
    body: bodyBuffer,
    allowPublicHost: !official,
  };
}

function summarizeValue(val, depth = 0, budget = { nodes: 0 }) {
  if (budget.nodes > 120) return '[已省略]';
  budget.nodes += 1;
  if (val == null) return val;
  if (typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    // Expand nested JSON string (common for Hongguo video_model) up to 1 level
    if (depth <= 3 && trimmed.startsWith('{') && trimmed.endsWith('}') && trimmed.length <= 40000) {
      try {
        const parsed = JSON.parse(trimmed);
        return { __jsonString: true, parsed: summarizeValue(parsed, depth + 1, budget) };
      } catch {}
    }
    return scrubString(val, 140);
  }
  if (Array.isArray(val)) {
    if (depth >= 4) return `[Array(${val.length})]`;
    const sample = val.slice(0, 2).map(item => summarizeValue(item, depth + 1, budget));
    if (val.length > 2) sample.push(`...(+${val.length - 2} items)`);
    return sample;
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val);
    if (depth >= 4) return `{Object(${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ', ...' : ''})}`;
    const out = {};
    for (const key of keys.slice(0, 14)) {
      if (SENSITIVE_FIELD_RE.test(key)) {
        out[key] = '[已脱敏]';
      } else {
        out[key] = summarizeValue(val[key], depth + 1, budget);
      }
    }
    if (keys.length > 14) out.__moreKeys = keys.slice(14, 24);
    return out;
  }
  return String(val);
}

function summarizeResponseForAi(rawText, { maxChars = 2600 } = {}) {
  const text = typeof rawText === 'string' ? rawText : '';
  if (!text.trim()) {
    return { bodyKind: 'empty', businessCode: 0, topKeys: [], sample: '' };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const businessCode = Number(parsed.Code ?? parsed.code ?? parsed.status_code ?? 0) || 0;
      const topKeys = Array.isArray(parsed) ? [] : Object.keys(parsed).slice(0, 20);
      const summaryObj = summarizeValue(parsed, 0, { nodes: 0 });
      let serialized = JSON.stringify(summaryObj);
      if (serialized.length > maxChars) {
        serialized = `${serialized.slice(0, maxChars - 12)}...[已截断]`;
      }
      return {
        bodyKind: 'json',
        businessCode,
        topKeys,
        sample: serialized,
      };
    }
  } catch {}
  return {
    bodyKind: 'text',
    businessCode: 0,
    topKeys: [],
    sample: scrubString(text, Math.min(800, maxChars)),
  };
}

async function requestPublicJson(url, options = {}, deadline = Date.now() + 10000, signal, {
  httpClient = axios,
  lookup = dns.promises.lookup,
  allowPublicHost = true,
} = {}) {
  let currentUrl = String(url || '');
  const reqOpts = { ...options };
  const preserveFields = Array.isArray(reqOpts.preserveLargeIntegerFields) ? reqOpts.preserveLargeIntegerFields : null;
  delete reqOpts.preserveLargeIntegerFields;

  for (let redirects = 0; redirects < 4; redirects += 1) {
    throwIfAborted(signal);
    const parsed = validatePublicUrl(currentUrl, {
      allowHttp: false,
      allowQuery: true,
      requireOfficial: !allowPublicHost,
    });
    if (httpClient === axios) {
      await assertPublicDns(parsed.hostname, { lookup });
    }
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw Object.assign(new Error('上游片源请求超时'), { code: 'ETIMEDOUT' });
    let response;
    try {
      const directGuard = directPublicSocketOptions(parsed, { lookup });
      response = await httpClient({
        ...reqOpts,
        ...directGuard,
        url: parsed.href,
        timeout,
        signal,
        maxRedirects: 0,
        responseType: 'text',
        transformResponse: [(data) => data],
        maxContentLength: Math.min(8 * 1024 * 1024, Math.max(512 * 1024, Number(reqOpts.maxContentLength) || 2 * 1024 * 1024)),
        maxBodyLength: 1024 * 1024,
        validateStatus: () => true,
      });
    } catch (error) {
      if (signal?.aborted) throw abortError(signal);
      if (error?.code === 'ERR_CANCELED') throw abortError();
      if (error?.code === 'SECURITY_BLOCKED') throw error;
      const detail = networkFailure(error?.code);
      const code = detail || ['ECONNABORTED', 'ETIMEDOUT'].includes(error?.code) ? error.code : 'ERR_NETWORK';
      throw Object.assign(new Error(['ECONNABORTED', 'ETIMEDOUT'].includes(code)
        ? '上游片源请求超时' : '上游片源网络请求失败'), { code });
    }
    throwIfAborted(signal);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const bound = Object.keys(reqOpts.headers || {}).some(name => /^(?:x-argus|x-ladon|x-gorgon|x-medusa|cookie|authorization)$/i.test(name));
      if (String(reqOpts.method || 'GET').toUpperCase() === 'POST' || bound || !response.headers?.location) {
        throw Object.assign(new Error('上游接口发生不支持的跳转'), { code: 'SECURITY_BLOCKED' });
      }
      currentUrl = new URL(response.headers.location, parsed.href).href;
      continue;
    }
    if (response.status !== 200) {
      throw Object.assign(new Error(`上游片源请求失败（HTTP ${response.status}）`), { status: response.status, code: `HTTP_${response.status}` });
    }
    const raw = typeof response.data === 'string' ? response.data : '';
    if (!raw.trim()) {
      throw Object.assign(new Error('上游接口返回空响应（HTTP 200）'), { code: 'EMPTY_RESPONSE', status: 200 });
    }
    let text = raw;
    if (preserveFields?.length) {
      const names = preserveFields.map(f => String(f).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      text = raw.replace(new RegExp(`("(?:${names})"\\s*:\\s*)(-?\\d{16,})(?=\\s*[,}\\]])`, 'g'), '$1"$2"');
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw Object.assign(new Error('上游接口未返回有效 JSON'), { code: 'INVALID_RESPONSE' });
    }
    if (!json || typeof json !== 'object') {
      throw Object.assign(new Error('上游接口未返回有效数据对象'), { code: 'INVALID_RESPONSE' });
    }
    return json;
  }
  throw Object.assign(new Error('上游片源跳转次数过多'), { code: 'SECURITY_BLOCKED' });
}

function looksLikeMediaBuffer(buf, contentType = '') {
  if (STREAM_ALLOWED_CT_RE.test(contentType)) return true;
  if (!buf || buf.length < 4) return false;
  // MP4/MOV ftyp box
  if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return true;
  // FLV
  if (buf.subarray(0, 3).toString('ascii') === 'FLV') return true;
  // MPEG-TS sync byte
  if (buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47)) return true;
  // HLS m3u8
  const head = buf.subarray(0, 32).toString('utf8').trimStart();
  if (head.startsWith('#EXTM3U')) return true;
  // Matroska / WebM EBML
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  // Reject obvious HTML/JSON error pages
  if (/^(?:<!doctype|<html|\s*\{)/i.test(head)) return false;
  return !/^text\/html|application\/json/i.test(contentType);
}

async function verifyPlayableStreamUrl(playUrl, {
  headers = {},
  timeoutMs = 6500,
  signal,
  httpClient = axios,
  lookup = dns.promises.lookup,
} = {}) {
  const startedAt = Date.now();
  let currentUrl = String(playUrl || '').trim();
  const safeReqHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (sourcePolicy.isAllowedHeaderName(k)) safeReqHeaders[k] = String(v);
    }
  }
  const reqHeaders = {
    'User-Agent': safeReqHeaders['user-agent'] || 'okhttp/4.12.0',
    ...safeReqHeaders,
    Range: 'bytes=0-65535',
  };

  try {
    for (let redirects = 0; redirects < 4; redirects += 1) {
      throwIfAborted(signal);
      const parsed = validatePublicUrl(currentUrl, { allowHttp: true, allowQuery: true, requireOfficial: false });
      if (httpClient === axios) {
        await assertPublicDns(parsed.hostname, { lookup });
      }
      const directGuard = directPublicSocketOptions(parsed, { lookup });
      const res = await httpClient({
        ...directGuard,
        method: 'GET',
        url: parsed.href,
        headers: reqHeaders,
        timeout: Math.max(1500, Number(timeoutMs) || 6500),
        signal,
        maxRedirects: 0,
        responseType: 'arraybuffer',
        maxContentLength: 2 * 1024 * 1024,
        validateStatus: () => true,
      });
      throwIfAborted(signal);
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers?.location) {
        currentUrl = new URL(res.headers.location, parsed.href).href;
        continue;
      }
      const status = Number(res.status) || 0;
      const contentType = String(res.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
      const buf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || '');
      const bytes = buf.length;
      if (status !== 200 && status !== 206) {
        return {
          ok: false,
          status,
          contentType,
          bytes,
          elapsedMs: Date.now() - startedAt,
          error: `视频流拉取失败（HTTP ${status}）`,
        };
      }
      if (bytes === 0) {
        return {
          ok: false,
          status,
          contentType,
          bytes: 0,
          elapsedMs: Date.now() - startedAt,
          error: '视频流返回空内容（0 字节）',
        };
      }
      if (!looksLikeMediaBuffer(buf, contentType)) {
        return {
          ok: false,
          status,
          contentType,
          bytes,
          elapsedMs: Date.now() - startedAt,
          error: `返回内容不是可播放媒体（${contentType || '未知格式'}）`,
        };
      }
      return {
        ok: true,
        status,
        contentType,
        bytes,
        elapsedMs: Date.now() - startedAt,
      };
    }
    return {
      ok: false,
      status: 0,
      contentType: '',
      bytes: 0,
      elapsedMs: Date.now() - startedAt,
      error: '视频流跳转次数过多',
    };
  } catch (error) {
    if (signal?.aborted || error?.code === 'ABORT_ERR') throw abortError(signal);
    return {
      ok: false,
      status: Number(error?.status) || 0,
      contentType: '',
      bytes: 0,
      elapsedMs: Date.now() - startedAt,
      error: scrubString(error?.message || '视频流连通性探测失败', 160),
    };
  }
}

function decodeMaybeBase64(text, forceDecode = false) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (!forceDecode && (/^https?:\/\//i.test(raw) || raw.startsWith('{'))) return raw;
  try {
    const decoded = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').trim();
    if (decoded) return decoded;
  } catch {}
  return raw;
}

async function extractPlayResultFromResponse(response, {
  vid = '',
  contentType = '1004',
  routeCfg = null,
  options = {},
  deadline = Date.now() + 10000,
  signal,
  resolveModelFn,
} = {}) {
  const vars = { vid: String(vid || ''), contentType: String(contentType || '1004') };
  const extract = routeCfg?.extract || null;
  const playHeaders = extract?.playHeaders && Object.keys(extract.playHeaders).length ? extract.playHeaders : null;

  const attachPlayHeaders = (parsed) => {
    if (!playHeaders || !parsed || typeof parsed !== 'object') return parsed;
    const out = {
      ...parsed,
      headers: { ...(parsed.headers || {}), ...playHeaders },
      ...(playHeaders['user-agent'] ? { userAgent: playHeaders['user-agent'] } : {}),
      ...(playHeaders.referer ? { referer: playHeaders.referer } : {}),
    };
    if (Array.isArray(out.variants)) {
      out.variants = out.variants.map(v => ({
        ...v,
        ...(playHeaders['user-agent'] ? { userAgent: playHeaders['user-agent'] } : {}),
      }));
    }
    return out;
  };

  if (extract?.playUrlPath) {
    let rawUrl = sourcePolicy.extractByPath(response, extract.playUrlPath, vars);
    if (typeof rawUrl === 'string') {
      rawUrl = decodeMaybeBase64(rawUrl, Boolean(extract.base64Decode));
      rawUrl = rawUrl.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/&amp;/g, '&').trim();
    }
    if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl)) {
      throw Object.assign(new Error('自定义提取路径未找到有效视频地址'), { code: 'MISSING_URL' });
    }
    validatePublicUrl(rawUrl, { allowHttp: true, allowQuery: true, requireOfficial: false });
    const backupRaw = extract.backupUrlPath ? sourcePolicy.extractByPath(response, extract.backupUrlPath, vars) : '';
    const backupList = [];
    if (typeof backupRaw === 'string' && /^https?:\/\//i.test(backupRaw.trim())) {
      try {
        validatePublicUrl(backupRaw.trim(), { allowHttp: true, allowQuery: true, requireOfficial: false });
        backupList.push(backupRaw.trim());
      } catch {}
    } else if (Array.isArray(backupRaw)) {
      for (const item of backupRaw.slice(0, 4)) {
        if (typeof item === 'string' && /^https?:\/\//i.test(item.trim())) {
          try {
            validatePublicUrl(item.trim(), { allowHttp: true, allowQuery: true, requireOfficial: false });
            backupList.push(item.trim());
          } catch {}
        }
      }
    }
    const codec = extract.codecPath ? String(sourcePolicy.extractByPath(response, extract.codecPath, vars) || '').trim().toLowerCase() : 'h264';
    const quality = extract.qualityPath ? String(sourcePolicy.extractByPath(response, extract.qualityPath, vars) || '').trim() : 'custom';
    return attachPlayHeaders({
      url: rawUrl,
      backup_urls: backupList,
      quality: quality || 'custom',
      codec: codec || 'h264',
      width: 0,
      height: 0,
      source: 'app',
      variants: [{
        url: rawUrl,
        backup_urls: backupList,
        quality: quality || 'custom',
        codec: codec || 'h264',
      }],
    });
  }

  if (extract?.videoModelPath) {
    let rawModel = sourcePolicy.extractByPath(response, extract.videoModelPath, vars);
    if (typeof rawModel === 'string') {
      const decoded = decodeMaybeBase64(rawModel, Boolean(extract.base64Decode));
      try { rawModel = JSON.parse(decoded); } catch { rawModel = null; }
    }
    if (!rawModel || typeof rawModel !== 'object' || Array.isArray(rawModel)) {
      throw Object.assign(new Error('自定义提取路径未找到有效视频模型'), { code: 'MISSING_MODEL' });
    }
    const parsed = await resolveModelFn(rawModel, vid, options, deadline, signal);
    return attachPlayHeaders(parsed);
  }

  // Default Hongguo extraction (also checks direct data.video_model for single-episode endpoints)
  const businessCode = Number(response?.Code || response?.code || 0);
  if (businessCode !== 0) {
    throw Object.assign(new Error(`业务拒绝 (${businessCode})`), {
      code: 'BUSINESS_REJECTED',
      businessCode,
    });
  }
  const entries = response?.data?.[contentType] ?? response?.data?.video_model_data ?? response?.data;
  const entry = entries?.[vid];
  let rawModel = entry?.video_model ?? response?.data?.video_model;
  if (typeof rawModel === 'string') {
    const decoded = decodeMaybeBase64(rawModel, false);
    try { rawModel = JSON.parse(decoded); } catch { rawModel = null; }
  }
  if (!rawModel || typeof rawModel !== 'object' || Array.isArray(rawModel)) {
    throw Object.assign(new Error('未返回有效视频模型'), {
      code: entry?.video_model || response?.data?.video_model ? 'INVALID_RESPONSE' : 'MISSING_MODEL',
    });
  }
  const parsed = await resolveModelFn(rawModel, vid, options, deadline, signal);
  return attachPlayHeaders(parsed);
}

async function probeUpstreamRequest(spec = {}, {
  getIdentity,
  signedRoute,
  playbackDeviceParams = {},
  defaultUserAgent = 'okhttp/4.12.0',
  httpClient = axios,
  lookup = dns.promises.lookup,
  timeoutMs = 8000,
  signal,
} = {}) {
  const startedAt = Date.now();
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('上游探测参数必须为对象');
  }
  const auth = String(spec.auth || 'none');
  if (!sourcePolicy.AUTH_MODES.has(auth)) {
    throw new Error('探测签名方式仅支持 v5 / player / none');
  }
  const method = String(spec.method || (spec.body && Object.keys(spec.body).length ? 'POST' : 'GET')).toUpperCase();
  if (!sourcePolicy.HTTP_METHODS.has(method)) {
    throw new Error('探测请求方法仅支持 GET 或 POST');
  }
  const parsedUrl = validatePublicUrl(spec.url, {
    allowHttp: false,
    allowQuery: false,
    requireOfficial: auth !== 'none',
  });
  const official = sourcePolicy.isOfficialHost(parsedUrl.hostname);
  const safeValues = sourcePolicy.safeMap(spec.values, '查询字段');
  const safeBody = spec.body != null ? sourcePolicy.safeMap(spec.body, '请求正文字段') : null;
  const safeHeaders = spec.headers != null ? sourcePolicy.safeHeaders(spec.headers) : {};
  const field21 = spec.field21 != null ? Math.max(0, Math.min(1_000_000, Math.trunc(Number(spec.field21) || 0))) : undefined;

  let identity = null;
  if (official && auth !== 'none' && typeof getIdentity === 'function') {
    identity = await getIdentity({ signal });
  }
  throwIfAborted(signal);

  const req = buildCustomRouteRequest({
    url: parsedUrl.href,
    method,
    auth,
    ...(field21 != null ? { field21 } : {}),
    ...(typeof spec.gzipBody === 'boolean' ? { gzipBody: spec.gzipBody } : {}),
    values: safeValues,
    ...(safeBody && Object.keys(safeBody).length ? { body: safeBody } : {}),
    headers: safeHeaders,
  }, {
    identity,
    vid: String(spec.vid || ''),
    contentType: String(spec.contentType || '1004'),
    signedRoute,
    playbackDeviceParams,
    defaultUserAgent,
  });

  if (httpClient === axios) {
    await assertPublicDns(parsedUrl.hostname, { lookup });
  }
  throwIfAborted(signal);

  try {
    const directGuard = directPublicSocketOptions(parsedUrl, { lookup });
    const res = await httpClient({
      ...directGuard,
      method: req.method,
      url: req.url,
      headers: req.headers,
      data: req.body,
      timeout: Math.max(2000, Math.min(15000, Number(timeoutMs) || 8000)),
      signal,
      maxRedirects: 0,
      responseType: 'text',
      transformResponse: [(data) => data],
      maxContentLength: 512 * 1024,
      maxBodyLength: 256 * 1024,
      validateStatus: () => true,
    });
    throwIfAborted(signal);
    const status = Number(res.status) || 0;
    const rawText = typeof res.data === 'string' ? res.data : '';
    const responseHeaders = {};
    for (const h of SAFE_RESPONSE_HEADERS) {
      if (res.headers?.[h] != null) responseHeaders[h] = scrubString(res.headers[h], 160);
    }
    const summary = summarizeResponseForAi(rawText);
    return {
      ok: status >= 200 && status < 300 && summary.bodyKind !== 'empty',
      status,
      elapsedMs: Date.now() - startedAt,
      host: parsedUrl.hostname,
      officialHost: official,
      auth,
      method: req.method,
      headers: responseHeaders,
      bodyKind: summary.bodyKind,
      businessCode: summary.businessCode,
      topKeys: summary.topKeys,
      sample: summary.sample,
    };
  } catch (error) {
    if (signal?.aborted || error?.code === 'ABORT_ERR') throw abortError(signal);
    return {
      ok: false,
      status: Number(error?.response?.status) || 0,
      elapsedMs: Date.now() - startedAt,
      host: parsedUrl.hostname,
      officialHost: official,
      auth,
      method: req.method,
      headers: {},
      bodyKind: 'empty',
      businessCode: 0,
      topKeys: [],
      sample: '',
      error: scrubString(error?.message || '上游探测请求失败', 180),
    };
  }
}

module.exports = {
  scrubString,
  assertPublicDns,
  validatePublicUrl,
  buildCustomRouteRequest,
  summarizeResponseForAi,
  requestPublicJson,
  verifyPlayableStreamUrl,
  extractPlayResultFromResponse,
  probeUpstreamRequest,
};
