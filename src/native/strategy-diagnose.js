// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const sourcePolicy = require('./source-policy');
const aiEngine = require('./ai-engine');
const strategyShare = require('./strategy-share');
const { safeErrorText } = require('./error-text');

const SENSITIVE_KEY_VALUE = /\b(cookie|set-cookie|sessionid|sid_tt|sid_guard|passport_csrf_token|token|password|passwd|secret|api[_-]?key|authorization|device_id|install_id|iid|cdid|openudid|uid|user_id|mobile|phone)\s*[:=]\s*[^\s;,&"'}\]]+/gi;
const CN_PHONE_RE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g;
const ABS_PATH_RE = /(?:[A-Za-z]:\\(?:[^\s"'<>|]+\\)*[^\s"'<>|]*|\/(?:Users|home|var|private|tmp|etc|opt|Applications|Library)\/[^\s"'<>|]+)/g;

function sanitizeDiagnosticText(input, maxLength = 300) {
  let text = safeErrorText(input == null ? '' : String(input), maxLength * 2);
  text = aiEngine.redactSecrets(text);
  text = text
    .replace(SENSITIVE_KEY_VALUE, '$1=[已脱敏]')
    .replace(CN_PHONE_RE, '[手机号已脱敏]')
    .replace(ABS_PATH_RE, '[路径已脱敏]');
  return Array.from(text).slice(0, maxLength).join('');
}

function sanitizeRouteProbes(probes) {
  if (!Array.isArray(probes)) return [];
  const allowed = sourcePolicy.ROUTE_IDS;
  const out = [];
  for (const row of probes) {
    if (!row || typeof row !== 'object' || !allowed.has(row.id)) continue;
    out.push({
      id: row.id,
      enabled: row.enabled !== false,
      auth: sourcePolicy.AUTH_MODES.has(row.auth) ? row.auth : 'v5',
      order: Number.isFinite(Number(row.order)) ? Number(row.order) : 100,
      ok: row.ok === true,
      ...(row.skipped ? { skipped: true } : {}),
      elapsedMs: Math.max(0, Math.round(Number(row.elapsedMs) || 0)),
      status: Number(row.status) || 0,
      code: String(row.code || '').slice(0, 40),
      ...(Number(row.businessCode) ? { businessCode: Number(row.businessCode) } : {}),
      ...(row.quality ? { quality: String(row.quality).slice(0, 24) } : {}),
      ...(row.codec ? { codec: String(row.codec).slice(0, 24) } : {}),
      ...(row.error ? { error: sanitizeDiagnosticText(row.error, 160) } : {}),
    });
  }
  return out;
}

function buildSanitizedDiagnosticsContext(input = {}) {
  const {
    appVersion = '',
    platform = process.platform,
    localReport = null,
    settings = null,
    routeProbes = [],
    activePolicy = null,
    activeSource,
    isLocalOverride,
    network: existingNetwork = null,
    policy: existingPolicy = null,
  } = input && typeof input === 'object' ? input : {};

  const safePlatform = ['darwin', 'win32', 'linux'].includes(platform) ? platform : 'other';
  const hasSettings = settings && typeof settings === 'object';
  const rawProxyMode = hasSettings
    ? (['direct', 'system', 'custom'].includes(settings.proxy_mode)
      ? settings.proxy_mode
      : (settings.proxy_enabled ? 'custom' : 'direct'))
    : (['direct', 'system', 'custom'].includes(existingNetwork?.proxyMode) ? existingNetwork.proxyMode : 'direct');
  const rawChecks = Array.isArray(localReport?.checks)
    ? localReport.checks
    : (Array.isArray(existingNetwork?.checks) ? existingNetwork.checks : []);
  const checks = rawChecks.slice(0, 10).map(item => ({
    id: String(item?.id || '').slice(0, 40),
    status: ['ok', 'warn', 'error'].includes(item?.status) ? item.status : 'warn',
    detail: sanitizeDiagnosticText(item?.detail || '', 200),
  }));
  const rawOverall = localReport?.overall ?? existingNetwork?.overall;

  let safeRoutes = [];
  let revision = 0;
  try {
    const policyObj = activePolicy
      || (existingPolicy && typeof existingPolicy === 'object' ? existingPolicy : null)
      || sourcePolicy.getPolicy();
    if (policyObj?.routes?.length) {
      safeRoutes = strategyShare.canonicalizePolicyRoutes(policyObj);
      revision = Number(policyObj.revision || 0);
    } else if (policyObj && typeof policyObj === 'object') {
      revision = Number(policyObj.revision || 0);
    }
  } catch {}

  const resolvedActiveSource = activeSource !== undefined
    ? activeSource
    : (existingPolicy?.activeSource ?? 'embedded');
  const resolvedLocalOverride = isLocalOverride !== undefined
    ? Boolean(isLocalOverride)
    : Boolean(existingPolicy?.isLocalOverride);

  return {
    appVersion: String(appVersion || '').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 24),
    platform: safePlatform,
    network: {
      proxyMode: rawProxyMode,
      hasProxy: rawProxyMode !== 'direct',
      overall: ['ok', 'warn', 'error'].includes(rawOverall) ? rawOverall : 'unknown',
      checks,
    },
    policy: {
      activeSource: String(resolvedActiveSource || 'embedded').slice(0, 32),
      revision,
      isLocalOverride: resolvedLocalOverride,
      routes: safeRoutes,
    },
    routeProbes: sanitizeRouteProbes(routeProbes),
  };
}

function buildStrategyRepairPrompt(context) {
  const schema = sourcePolicy.getPolicySchema();
  const systemPrompt = [
    '你是红果短剧桌面端的「播放诊断与取源策略修复」专家。',
    '你只负责排查播放与取源接口失败原因，并提出符合白名单的取源策略修复草案；禁止输出无关聊天、禁止虚构非官方域名、禁止输出任何可执行代码。',
    '严格约束（超出即判无效）：',
    `1. 仅允许 7 个固定路由 id：${schema.routeIds.join(', ')}。`,
    `2. 路由 url 仅允许 HTTPS 且域名必须属于：${schema.safeHosts.join(', ')}，且不得含查询参数。`,
    `3. auth 仅允许：${schema.authModes.join(', ')}。`,
    `4. headers 仅允许：${schema.headerNames.join(', ')}。`,
    `5. values 禁止覆盖身份与时间字段：${schema.protectedQueryFields.join(', ')}。`,
    '6. 仅调整确实需要修复的顺序、启用状态、签名方式、官方域名、版本号字段或 field21 / body 参数。',
    '必须只返回一个 JSON 对象（不要加解释前后缀），格式如下：',
    '{"diagnosis":"一句话人话诊断结论","suggestions":["具体建议1","具体建议2"],"candidateRoutes":[{"id":"preload_current","enabled":true,"order":10,"auth":"v5","field21":369,"url":"https://reading.snssdk.com/novel/player/multi_video_model/preload/v1"}]}',
    '如果判断问题仅是本地网络/代理异常、不需要改策略，请将 candidateRoutes 设为 []。',
  ].join('\n');

  const userPrompt = `以下是脱敏后的播放诊断与 7 条内置取源路由探活数据：\n${JSON.stringify(context, null, 2)}`;
  return { systemPrompt, userPrompt };
}

function buildExternalAiPrompt(context) {
  const schema = sourcePolicy.getPolicySchema();
  const safeContext = buildSanitizedDiagnosticsContext(context);
  return [
    '请帮我为「红果短剧桌面端」分析当前取源状态，并生成一份可直接导入软件的取源策略 JSON。',
    '',
    '【必须严格遵守的白名单格式规则（超出即被软件拦截）】',
    '1. 最外层必须是一个 JSON 对象，包含 `label`（策略名称）、`summary`（简短说明）和 `routes`（路由数组）。',
    `2. 每条路由的 \`id\` 必填，且只能从以下 7 个固定路由中选择（不可重复）：${schema.routeIds.join(', ')}。`,
    '3. 可用字段说明：',
    '   - `enabled`: boolean（可选，默认 true）',
    '   - `order`: 整数 0..1000（越小优先级越高，越先尝试）',
    `   - \`auth\`: 仅允许 ${schema.authModes.join(' | ')}`,
    `   - \`url\`: 可选，必须是 HTTPS 且域名属于 ${schema.safeHosts.join(' / ')}，不得包含 ? 查询参数`,
    '   - `field21`: 可选，整数 0..1000000（用于 v5 签名版本参数）',
    `   - \`values\`: 可选对象（附加查询参数，禁止覆盖：${schema.protectedQueryFields.join(', ')}）`,
    '   - `body`: 可选对象（JSON 正文点路径覆盖字段）',
    `   - \`headers\`: 可选对象，仅允许 ${schema.headerNames.join(' / ')}`,
    '4. 禁止输出可执行脚本、禁止编造非官方域名、禁止写入账号/Cookie/设备 ID 等敏感字段。',
    '',
    '【请按以下 JSON 格式回复（可直接粘贴回软件「自定义策略」或「导入策略」）】',
    '```json',
    '{',
    '  "label": "简短策略名（如：video_tab 1080P 优先）",',
    '  "summary": "一句话说明修改了哪些路由及原因",',
    '  "routes": [',
    '    { "id": "video_tab", "enabled": true, "order": 10, "auth": "player" },',
    '    { "id": "preload_current", "enabled": true, "order": 20, "auth": "v5", "field21": 369 }',
    '  ]',
    '}',
    '```',
    '',
    '【当前软件脱敏策略与诊断上下文】',
    '```json',
    JSON.stringify(safeContext, null, 2),
    '```',
  ].join('\n');
}

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('AI 未返回内容');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(text);
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  throw new Error('AI 返回内容不是可解析的结构化 JSON');
}

function parseAiDiagnosisResponse(rawText, { fallbackRevision = 2 } = {}) {
  const parsed = extractJsonObject(rawText);
  const diagnosis = sanitizeDiagnosticText(parsed.diagnosis || parsed.summary || '已完成诊断分析', 600);
  const rawSuggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
  const suggestions = rawSuggestions
    .map(item => sanitizeDiagnosticText(item, 220))
    .filter(Boolean)
    .slice(0, 8);

  const rawRoutes = Array.isArray(parsed.candidateRoutes)
    ? parsed.candidateRoutes
    : Array.isArray(parsed.routes)
      ? parsed.routes
      : Array.isArray(parsed.policy?.routes)
        ? parsed.policy.routes
        : [];

  let candidatePolicy = null;
  let validationError = '';
  if (rawRoutes.length > 0) {
    try {
      candidatePolicy = sourcePolicy.normalizePolicy({
        revision: Math.max(2, Number(fallbackRevision) || 2),
        routes: rawRoutes,
      });
    } catch (error) {
      validationError = sanitizeDiagnosticText(error?.message || 'AI 提供的候选策略未通过白名单校验', 240);
    }
  }

  return {
    diagnosis,
    suggestions,
    candidatePolicy,
    validationError,
  };
}

async function verifyCandidatePolicy({
  candidatePolicy,
  probePolicy,
  currentPolicy = null,
} = {}) {
  const normalizedPolicy = strategyShare.normalizeCandidatePolicy(candidatePolicy, { fallbackRevision: 2 });
  const fp = strategyShare.computeStrategyFingerprint(normalizedPolicy);
  const basePolicy = currentPolicy || sourcePolicy.getPolicy();
  const diff = strategyShare.diffStrategyPolicies(basePolicy, normalizedPolicy);
  if (typeof probePolicy !== 'function') {
    throw new Error('缺少内存沙盒试播函数');
  }
  const sandbox = await probePolicy(normalizedPolicy);
  return {
    ok: Boolean(sandbox?.ok),
    normalizedPolicy,
    fingerprint: fp.fingerprint,
    shortFingerprint: fp.shortFingerprint,
    diff,
    playback: sandbox?.ok ? {
      matchedRoute: String(sandbox.matchedRoute || ''),
      quality: String(sandbox.quality || ''),
      codec: String(sandbox.codec || ''),
      elapsedMs: Number(sandbox.elapsedMs || 0),
    } : null,
    routeResults: sanitizeRouteProbes(sandbox?.routeResults || []),
    error: sandbox?.ok ? '' : sanitizeDiagnosticText(sandbox?.error || '沙盒试播未取得有效视频流', 240),
  };
}

async function runAiStrategyDiagnosis({
  engineConfig,
  apiKey = '',
  collectContext,
  runPrompt = aiEngine.runDiagnosticsPrompt,
  probePolicy,
  currentPolicy = null,
  signal,
  timeoutMs = 60000,
  onProgress,
  deps = {},
} = {}) {
  const startedAt = Date.now();
  const engine = aiEngine.describeEngine(engineConfig);
  const emit = (payload) => {
    try { onProgress?.({ engine, ts: Date.now(), elapsedMs: Date.now() - startedAt, ...payload }); } catch {}
  };

  emit({
    stage: 'collect',
    status: 'running',
    detail: '正在采集脱敏本地诊断与 7 条内置取源路由探活…',
  });
  const collectStart = Date.now();
  const rawContext = typeof collectContext === 'function' ? await collectContext({ signal }) : {};
  const diagnosticsContext = buildSanitizedDiagnosticsContext(rawContext);
  const okRoutes = diagnosticsContext.routeProbes.filter(r => r.ok).length;
  const totalRoutes = diagnosticsContext.routeProbes.length;
  emit({
    stage: 'collect',
    status: 'done',
    stepElapsedMs: Date.now() - collectStart,
    routeProbes: diagnosticsContext.routeProbes,
    detail: totalRoutes > 0
      ? `已完成脱敏诊断与 ${totalRoutes} 条路由探活（可用 ${okRoutes} 条，异常 ${totalRoutes - okRoutes} 条）`
      : '已完成本地脱敏诊断采集',
  });

  const { systemPrompt, userPrompt } = buildStrategyRepairPrompt(diagnosticsContext);

  emit({
    stage: 'invoke',
    status: 'running',
    detail: `正在调用 ${engine.name}（${engine.kindLabel}${engine.model && engine.model !== '默认模型' ? ` · ${engine.model}` : ''}）分析播放故障并生成白名单建议…`,
  });
  const invokeStart = Date.now();
  let lastByteReport = 0;
  const aiResponse = await runPrompt({
    engineConfig,
    apiKey,
    systemPrompt,
    userPrompt,
    promptPayload: diagnosticsContext,
    signal,
    timeoutMs,
    onOutputBytes: (bytes) => {
      if (bytes - lastByteReport >= 120 || lastByteReport === 0) {
        lastByteReport = bytes;
        emit({
          stage: 'invoke',
          status: 'running',
          receivedBytes: bytes,
          detail: `正在接收 ${engine.name} 返回内容（已接收 ${bytes} 字节）…`,
        });
      }
    },
    deps,
  });
  const invokeElapsedMs = Date.now() - invokeStart;
  emit({
    stage: 'invoke',
    status: 'done',
    stepElapsedMs: invokeElapsedMs,
    detail: `${engine.name} 已返回结果（耗时 ${(invokeElapsedMs / 1000).toFixed(1)}s）`,
  });

  emit({
    stage: 'parse',
    status: 'running',
    detail: '正在解析结构化诊断结论并执行白名单安全校验…',
  });
  const parsed = parseAiDiagnosisResponse(aiResponse?.text || '', {
    fallbackRevision: Math.max(2, Number(diagnosticsContext.policy.revision || 0) + 1),
  });
  emit({
    stage: 'parse',
    status: parsed.validationError ? 'warn' : 'done',
    detail: parsed.validationError
      ? `白名单拦截：${parsed.validationError}`
      : parsed.candidatePolicy
        ? `白名单校验通过，共 ${parsed.candidatePolicy.routes.length} 条候选路由`
        : 'AI 判断无需修改取源路由策略',
  });

  let verification = null;
  if (parsed.candidatePolicy && typeof probePolicy === 'function') {
    emit({
      stage: 'sandbox',
      status: 'running',
      detail: '正在内存沙盒中用候选策略真实试拉片源（不影响当前播放）…',
    });
    const sandboxStart = Date.now();
    verification = await verifyCandidatePolicy({
      candidatePolicy: parsed.candidatePolicy,
      probePolicy,
      currentPolicy: currentPolicy || { routes: diagnosticsContext.policy.routes },
    });
    const sandboxElapsedMs = Date.now() - sandboxStart;
    emit({
      stage: 'sandbox',
      status: verification.ok ? 'done' : 'fail',
      stepElapsedMs: sandboxElapsedMs,
      detail: verification.ok
        ? `沙盒试播通过：命中 ${verification.playback?.matchedRoute || 'app'}${verification.playback?.quality ? ` · ${verification.playback.quality}` : ''}（${sandboxElapsedMs}ms）`
        : `沙盒试播未通过：${verification.error || '未取得有效视频流'}`,
    });
  } else if (parsed.candidatePolicy) {
    const fp = strategyShare.computeStrategyFingerprint(parsed.candidatePolicy);
    const diff = strategyShare.diffStrategyPolicies(currentPolicy || { routes: diagnosticsContext.policy.routes }, parsed.candidatePolicy);
    verification = {
      ok: false,
      normalizedPolicy: parsed.candidatePolicy,
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      diff,
      playback: null,
      routeResults: [],
      error: '未配置沙盒试播探测，不能自动应用',
    };
    emit({ stage: 'sandbox', status: 'skipped', detail: '未配置沙盒试播探测' });
  } else {
    emit({ stage: 'sandbox', status: 'skipped', detail: '本次无路由修改方案，跳过沙盒试播' });
  }

  return {
    success: true,
    engine,
    diagnosis: parsed.diagnosis,
    suggestions: parsed.suggestions,
    diagnosticsContext,
    candidatePolicy: verification?.normalizedPolicy || null,
    fingerprint: verification?.fingerprint || '',
    shortFingerprint: verification?.shortFingerprint || '',
    diff: verification?.diff || null,
    sandbox: verification ? {
      ok: verification.ok,
      playback: verification.playback,
      routeResults: verification.routeResults,
      error: verification.error,
    } : null,
    canApply: Boolean(verification?.ok),
    validationError: parsed.validationError,
    engineModel: String(aiResponse?.model || engine.model || ''),
    elapsedMs: Date.now() - startedAt,
  };
}

module.exports = {
  sanitizeDiagnosticText,
  sanitizeRouteProbes,
  buildSanitizedDiagnosticsContext,
  buildStrategyRepairPrompt,
  buildExternalAiPrompt,
  extractJsonObject,
  parseAiDiagnosisResponse,
  verifyCandidatePolicy,
  runAiStrategyDiagnosis,
};
