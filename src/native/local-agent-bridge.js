// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const sourcePolicy = require('./source-policy');
const strategyShare = require('./strategy-share');
const { safeErrorText } = require('./error-text');

const LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

function constantTimeEquals(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejected = true;
        reject(Object.assign(new Error('请求体超过 64 KB 上限'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('请求体必须为 JSON 对象'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('请求体不是有效的 JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', (error) => {
      if (!rejected) {
        rejected = true;
        reject(Object.assign(error, { statusCode: 400 }));
      }
    });
  });
}

function buildAgentInstructions(baseUrl, token) {
  const curlExample = `curl -sS -H "Authorization: Bearer ${token}" "${baseUrl}/v1/diagnostics"`;
  const promptTemplate = [
    '你正在协助排查「红果短剧」桌面端的播放与取源策略异常。请仅通过以下受控本机桥接接口（127.0.0.1）读取脱敏诊断、探测上游并提交候选策略（支持 v2 自定义路由与响应提取）：',
    `- Base URL: ${baseUrl}`,
    `- Authorization: Bearer ${token}`,
    '可用接口（5 个）：',
    '1. GET /v1/diagnostics — 获取脱敏后的本地播放诊断、测试样本 vid 与路由探活结果',
    '2. GET /v1/policy — 获取当前生效策略与 v2 白名单字段 Schema（支持 custom_* 路由、extract 响应提取、任意公网 HTTPS 的 auth=none 路由）',
    '3. POST /v1/upstream/probe — 提交 {"url":"https://...","method":"GET","auth":"player|v5|none","values":{...},"body":{...},"headers":{...}} 实测上游接口，返回状态码与脱敏 JSON 骨架（自动拦内网 IP 且不带用户 Cookie）',
    '4. POST /v1/policy/test — 提交 {"routes":[...]} 做安全校验 + 内存沙盒试播 + 视频流 Range 实测（不修改线上策略）',
    '5. POST /v1/policy/apply — 提交 {"routes":[...],"label":"修复说明","diagnosis":"原因说明"}，沙盒真播通过后推送到桌面端「播放诊断」待用户一键确认应用',
    '要求：先调用 GET /v1/diagnostics 与 GET /v1/policy；若内置路由失效，用 POST /v1/upstream/probe 实测上游并构造自定义路由/extract 规则，先用 POST /v1/policy/test 验证拿到真实可播流后再调用 POST /v1/policy/apply。',
  ].join('\n');
  return { promptTemplate, curlExample };
}

function createLocalAgentBridge({
  getDiagnostics,
  getPolicyState,
  probeUpstream,
  testCandidatePolicy,
  submitCandidateDraft,
  onStateChange,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  let server = null;
  let port = 0;
  let token = '';
  let startedAt = 0;
  let expiresAt = 0;
  let idleTimer = null;

  function emitState() {
    try { onStateChange?.(status()); } catch {}
  }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function touchIdleTimer() {
    clearIdleTimer();
    const timeout = Math.max(1000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
    expiresAt = now() + timeout;
    idleTimer = setTimeout(() => {
      void stop();
    }, timeout);
    idleTimer.unref?.();
  }

  function isValidHostHeader(hostHeader) {
    if (!hostHeader || !port) return false;
    const normalized = String(hostHeader).trim().toLowerCase();
    return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
  }

  function checkAuthorized(req) {
    const header = String(req.headers.authorization || '').trim();
    if (!header.startsWith('Bearer ')) return false;
    const supplied = header.slice('Bearer '.length).trim();
    return constantTimeEquals(supplied, token);
  }

  async function handleRequest(req, res) {
    // Defense 1: block all browser cross-origin requests (CSRF).
    if (req.headers.origin) {
      sendJson(res, 403, { ok: false, error: 'Forbidden cross-origin request' });
      return;
    }
    // Defense 2: strict loopback Host check (anti DNS rebinding).
    if (!isValidHostHeader(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host header' });
      return;
    }
    // Defense 3: constant-time Bearer token check.
    if (!checkAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    touchIdleTimer();

    const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}:${port}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = String(req.method || 'GET').toUpperCase();

    try {
      if (pathname === '/v1/diagnostics') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
          return;
        }
        const data = typeof getDiagnostics === 'function' ? await getDiagnostics() : {};
        sendJson(res, 200, { ok: true, diagnostics: data });
        return;
      }

      if (pathname === '/v1/policy') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
          return;
        }
        const policyState = typeof getPolicyState === 'function'
          ? await getPolicyState()
          : { policy: sourcePolicy.getPolicy(), isLocalOverride: Boolean(sourcePolicy.getLocalOverride()) };
        const effectivePolicy = policyState?.policy || sourcePolicy.getPolicy();
        const fp = effectivePolicy?.routes?.length
          ? strategyShare.computeStrategyFingerprint(effectivePolicy)
          : { fingerprint: '', shortFingerprint: '', routes: [] };
        sendJson(res, 200, {
          ok: true,
          activeSource: policyState?.activeSource || 'embedded',
          isLocalOverride: Boolean(policyState?.isLocalOverride),
          officialRevision: Number(policyState?.officialRevision || sourcePolicy.getOfficialPolicy().revision || 0),
          fingerprint: fp.fingerprint,
          policy: {
            revision: Number(effectivePolicy?.revision || 0),
            routes: fp.routes,
          },
          schema: sourcePolicy.getPolicySchema(),
        });
        return;
      }

      if (pathname === '/v1/upstream/probe') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
          return;
        }
        const body = await readJsonBody(req);
        if (typeof probeUpstream !== 'function') {
          sendJson(res, 503, { ok: false, error: '上游主动探测能力暂不可用' });
          return;
        }
        try {
          const result = await probeUpstream(body);
          sendJson(res, 200, {
            ok: Boolean(result?.ok),
            ...result,
          });
        } catch (error) {
          const code = ['SECURITY_BLOCKED', 'INVALID_URL', 'INVALID_OPTIONS'].includes(error?.code) ? 400 : 400;
          sendJson(res, code, { ok: false, error: safeErrorText(error?.message || '上游探测参数无效或被安全拦截') });
        }
        return;
      }

      if (pathname === '/v1/policy/test') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
          return;
        }
        const body = await readJsonBody(req);
        let candidatePolicy;
        try {
          candidatePolicy = strategyShare.normalizeCandidatePolicy(body, { fallbackRevision: 2 });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: safeErrorText(error?.message || '候选策略未通过白名单校验') });
          return;
        }
        if (typeof testCandidatePolicy !== 'function') {
          sendJson(res, 503, { ok: false, error: '沙盒试播能力暂不可用' });
          return;
        }
        const result = await testCandidatePolicy(candidatePolicy);
        sendJson(res, 200, {
          ok: Boolean(result?.ok),
          fingerprint: result?.fingerprint || '',
          shortFingerprint: result?.shortFingerprint || '',
          diff: result?.diff || null,
          playback: result?.playback || null,
          routeResults: result?.routeResults || [],
          ...(result?.error ? { error: safeErrorText(result.error) } : {}),
        });
        return;
      }

      if (pathname === '/v1/policy/apply') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
          return;
        }
        const body = await readJsonBody(req);
        let candidatePolicy;
        try {
          candidatePolicy = strategyShare.normalizeCandidatePolicy(body, { fallbackRevision: 2 });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: safeErrorText(error?.message || '候选策略未通过白名单校验') });
          return;
        }
        if (typeof testCandidatePolicy !== 'function') {
          sendJson(res, 503, { ok: false, error: '沙盒试播能力暂不可用，拒绝应用未验证策略' });
          return;
        }
        const verified = await testCandidatePolicy(candidatePolicy);
        if (!verified?.ok) {
          sendJson(res, 422, {
            ok: false,
            error: safeErrorText(verified?.error || '候选策略未通过内存沙盒试播验证，已拒绝提交'),
            routeResults: verified?.routeResults || [],
          });
          return;
        }
        const label = String(body.label || body.summary || '本机 Agent 修复草案').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 80);
        const diagnosis = String(body.diagnosis || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 400);
        if (typeof submitCandidateDraft === 'function') {
          await submitCandidateDraft({
            source: 'local-agent',
            label,
            diagnosis,
            policy: verified.normalizedPolicy || candidatePolicy,
            fingerprint: verified.fingerprint,
            shortFingerprint: verified.shortFingerprint,
            diff: verified.diff,
            playback: verified.playback,
            routeResults: verified.routeResults,
            sandboxVerified: true,
          });
        }
        sendJson(res, 202, {
          ok: true,
          status: 'pending_confirmation',
          fingerprint: verified.fingerprint,
          shortFingerprint: verified.shortFingerprint,
          playback: verified.playback,
          message: '候选策略已通过白名单与沙盒试播验证，请在红果短剧「播放诊断」页面点击确认应用。',
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (error) {
      const code = Number(error?.statusCode) || 500;
      sendJson(res, code, { ok: false, error: safeErrorText(error?.message || '桥接请求处理失败') });
    }
  }

  function status() {
    if (!server || !port) {
      return {
        running: false,
        host: LOOPBACK_HOST,
        port: 0,
        baseUrl: '',
        token: '',
        startedAt: 0,
        expiresAt: 0,
        idleTimeoutMs,
        promptTemplate: '',
        curlExample: '',
      };
    }
    const baseUrl = `http://${LOOPBACK_HOST}:${port}`;
    const { promptTemplate, curlExample } = buildAgentInstructions(baseUrl, token);
    return {
      running: true,
      host: LOOPBACK_HOST,
      port,
      baseUrl,
      token,
      startedAt,
      expiresAt,
      idleTimeoutMs,
      promptTemplate,
      curlExample,
    };
  }

  async function start() {
    if (server && port) {
      touchIdleTimer();
      emitState();
      return status();
    }
    token = crypto.randomBytes(32).toString('hex');
    const created = http.createServer((req, res) => {
      void handleRequest(req, res);
    });
    await new Promise((resolve, reject) => {
      created.once('error', reject);
      created.listen(0, LOOPBACK_HOST, () => {
        created.removeListener('error', reject);
        resolve();
      });
    });
    const addr = created.address();
    if (!addr || typeof addr === 'string' || addr.address !== LOOPBACK_HOST) {
      created.close();
      throw new Error('本机 Agent 桥接未能绑定 127.0.0.1');
    }
    server = created;
    port = addr.port;
    startedAt = now();
    touchIdleTimer();
    emitState();
    return status();
  }

  async function stop() {
    clearIdleTimer();
    const active = server;
    server = null;
    port = 0;
    token = '';
    startedAt = 0;
    expiresAt = 0;
    if (active) {
      await new Promise((resolve) => {
        try { active.close(() => resolve()); } catch { resolve(); }
      });
    }
    emitState();
    return status();
  }

  function rotateToken() {
    if (!server || !port) {
      throw new Error('本机 Agent 桥接未启动');
    }
    token = crypto.randomBytes(32).toString('hex');
    touchIdleTimer();
    emitState();
    return status();
  }

  return {
    start,
    stop,
    rotateToken,
    status,
  };
}

module.exports = {
  LOOPBACK_HOST,
  DEFAULT_IDLE_TIMEOUT_MS,
  MAX_BODY_BYTES,
  buildAgentInstructions,
  createLocalAgentBridge,
};
