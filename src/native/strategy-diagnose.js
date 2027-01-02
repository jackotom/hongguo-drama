// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const sourcePolicy = require('./source-policy');
const aiEngine = require('./ai-engine');
const strategyShare = require('./strategy-share');
const { safeErrorText } = require('./error-text');

const SENSITIVE_KEY_VALUE = /\b(cookie|set-cookie|sessionid|sid_tt|sid_guard|passport_csrf_token|token|password|passwd|secret|api[_-]?key|authorization|device_id|install_id|iid|cdid|openudid|uid|user_id|mobile|phone)\s*[:=]\s*[^\s;,&"'}\]]+/gi;
const CN_PHONE_RE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g;
const ABS_PATH_RE = /(?:[A-Za-z]:\\(?:[^\s"'<>|]+\\)*[^\s"'<>|]*|\/(?:Users|home|var|private|tmp|etc|opt|Applications|Library)\/[^\s"'<>|]+)/g;

const DEFAULT_MAX_TURNS = 8;
const DEFAULT_TOTAL_TIMEOUT_MS = 95000;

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
  const out = [];
  for (const row of probes) {
    if (!row || typeof row !== 'object' || !sourcePolicy.isValidRouteId(row.id)) continue;
    out.push({
      id: row.id,
      enabled: row.enabled !== false,
      auth: sourcePolicy.AUTH_MODES.has(row.auth) ? row.auth : (sourcePolicy.isCustomRouteId(row.id) ? 'none' : 'v5'),
      order: Number.isFinite(Number(row.order)) ? Number(row.order) : 100,
      ok: row.ok === true,
      ...(row.skipped ? { skipped: true } : {}),
      elapsedMs: Math.max(0, Math.round(Number(row.elapsedMs) || 0)),
      status: Number(row.status) || 0,
      code: String(row.code || '').slice(0, 40),
      ...(Number(row.businessCode) ? { businessCode: Number(row.businessCode) } : {}),
      ...(row.quality ? { quality: String(row.quality).slice(0, 24) } : {}),
      ...(row.codec ? { codec: String(row.codec).slice(0, 24) } : {}),
      ...(typeof row.streamVerified === 'boolean' ? { streamVerified: row.streamVerified } : {}),
      ...(Number(row.streamStatus) ? { streamStatus: Number(row.streamStatus) } : {}),
      ...(Number(row.streamBytes) ? { streamBytes: Number(row.streamBytes) } : {}),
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
    sampleVid = '',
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
  const cleanSampleVid = /^\d{1,30}$/.test(String(sampleVid || '').trim())
    ? String(sampleVid).trim()
    : (/^\d{1,30}$/.test(String(input?.sampleVid || '').trim()) ? String(input.sampleVid).trim() : '');

  return {
    appVersion: String(appVersion || '').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 24),
    platform: safePlatform,
    ...(cleanSampleVid ? { sampleVid: cleanSampleVid } : {}),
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

function buildStrategyRepairPrompt(context, { allowTools = false, maxTurns = DEFAULT_MAX_TURNS } = {}) {
  const schema = sourcePolicy.getPolicySchema();
  const baseRules = [
    '你是红果短剧桌面端的「播放诊断与动态取源策略修复」专家。',
    '你拥有编写新取源策略与自定义响应提取规则的能力，禁止输出无关闲聊或可执行代码。',
    '策略规范（v2，超出即被校验拦截）：',
    `1. 路由 id 可选 7 条内置路由（${schema.routeIds.join(', ')}）或新增自定义路由（格式 custom_<a-z0-9_->，如 custom_api_v2），总数最多 ${schema.maxRoutes} 条。`,
    `2. 路由 url 必须是标准 HTTPS（不含查询参数，查询参数放 values）：内置路由或 auth=v5/player 仅限官方域（${schema.safeHosts.join(', ')}）；自定义路由 custom_* 且 auth=none 支持任意合法公网 HTTPS 域名（自动拦截内网/回环 IP，不带 Cookie）。`,
    `3. auth 仅允许：${schema.authModes.join(', ')}；method 可选 GET 或 POST；gzipBody 可选 boolean。`,
    '4. values（查询字段）与 body（JSON 点路径覆盖）支持模板变量 {{vid}}、{{contentType}}、{{vids}}、{{vidList}}；values 禁止覆盖身份与时间字段：' + schema.protectedQueryFields.join(', ') + '。',
    '5. headers 允许常规请求头及安全 x-* 头，禁止 Cookie / Authorization / Host / Token 等敏感头。',
    '6. extract（可选，用于自定义接口或上游 JSON 结构变化）：{"videoModelPath":"data.video_model","playUrlPath":"data.url","backupUrlPath":"...","codecPath":"...","qualityPath":"...","base64Decode":false,"playHeaders":{"referer":"...","user-agent":"..."}}。',
  ];

  if (!allowTools) {
    const systemPrompt = [
      ...baseRules,
      '必须只返回一个 JSON 对象（不要加解释前后缀），格式如下：',
      '{"diagnosis":"一句话人话诊断结论","suggestions":["具体建议1","具体建议2"],"candidateRoutes":[{"id":"video_tab","enabled":true,"order":10,"auth":"player"}]}',
      '如果判断问题仅是本地网络/代理异常、不需要改策略，请将 candidateRoutes 设为 []。',
    ].join('\n');
    const userPrompt = `以下是脱敏后的播放诊断与取源路由探活数据：\n${JSON.stringify(context, null, 2)}`;
    return { systemPrompt, userPrompt };
  }

  const systemPrompt = [
    ...baseRules,
    '',
    `【自主多轮探测与验证协议（最多 ${maxTurns} 轮）】`,
    '每轮你必须且只能输出一个 JSON 对象，通过 action 字段指挥软件执行真实探测与验证，软件会把真实返回喂给你继续下一轮：',
    '1. 主动探测上游接口（可尝试新路径、GET/POST、新参数、不同官方域名或公开 HTTPS 接口，软件返回状态码与脱敏 JSON 骨架）：',
    '   {"action":"probe_upstream","thought":"为什么要测这个接口","request":{"url":"https://...","method":"GET","auth":"player","values":{"video_id":"{{vid}}"},"body":{},"headers":{},"field21":369,"gzipBody":false}}',
    '2. 沙盒实测候选策略（软件会校验白名单、拉取测试分集、并对拿到的视频链接发 Range 请求真拉流验证）：',
    '   {"action":"test_policy","thought":"验证这条策略能否拿到真实可播视频流","routes":[...]}',
    '3. 若怀疑匿名设备被风控（如 110001 / 全线空响应），可轮换匿名设备指纹后重测：',
    '   {"action":"rotate_device","thought":"换新设备指纹排查风控"}',
    '4. 确认找到真可播策略（或确认仅本地网络/签名算法变更无法靠策略修复）后结束：',
    '   {"action":"finish","thought":"总结依据","diagnosis":"一句话人话诊断结论","suggestions":["具体建议1"],"candidateRoutes":[...]}',
    '',
    '排障原则：',
    '- 先看初始探活数据；如果有路由直接失败或全线失败，优先用 probe_upstream 查看上游真实返回结构或尝试新参数/新接口，再构造内置或 custom_* 策略用 test_policy 实测。',
    '- 只有 test_policy 返回 ok=true（且流验证通过）的策略才放进 finish.candidateRoutes；不要盲猜未实测的策略。',
    '- 如果初始路由里已有明确可用且更优的方案，可以直接 test_policy 验证通过后 finish，不必浪费轮次。',
  ].join('\n');

  const userPrompt = `以下是脱敏后的初始播放诊断与路由探活数据（可用 {{vid}} 代表当前测试分集${context?.sampleVid ? ` ${context.sampleVid}` : ''}）：\n${JSON.stringify(context, null, 2)}\n\n请输出你的第 1 步 JSON action。`;
  return { systemPrompt, userPrompt };
}

function buildExternalAiPrompt(context) {
  const schema = sourcePolicy.getPolicySchema();
  const safeContext = buildSanitizedDiagnosticsContext(context);
  return [
    '请帮我为「红果短剧桌面端」分析当前取源状态，并生成一份可直接导入软件的取源策略 JSON（支持 v2 自定义路由与响应提取）。',
    '',
    '【必须严格遵守的安全规范（超出即被软件拦截）】',
    '1. 最外层必须是一个 JSON 对象，包含 `label`（策略名称）、`summary`（简短说明）和 `routes`（路由数组，最多 12 条）。',
    `2. 每条路由的 \`id\` 必填：可选 7 条内置路由（${schema.routeIds.join(', ')}）或新增自定义路由（格式 \`custom_<名称>\`，如 \`custom_api_v2\`）。`,
    '3. 可用字段说明：',
    '   - `enabled`: boolean（可选，默认 true）',
    '   - `order`: 整数 0..1000（越小优先级越高，越先尝试）',
    `   - \`auth\`: 仅允许 ${schema.authModes.join(' | ')}（内置路由与签名请求仅限官方域 ${schema.safeHosts.join(' / ')}；自定义 \`custom_*\` 且 \`auth: "none"\` 支持任意公网 HTTPS 域名，自动拦内网 IP）`,
    '   - `method`: 可选 `GET` | `POST`；`gzipBody`: 可选 boolean',
    '   - `url`: HTTPS 地址，不得包含 ? 查询参数（放 `values`）',
    '   - `field21`: 可选，整数 0..1000000（用于 v5 签名版本参数）',
    `   - \`values\` / \`body\`: 支持模板变量 \`{{vid}}\` / \`{{contentType}}\` / \`{{vids}}\` / \`{{vidList}}\`（values 禁止覆盖：${schema.protectedQueryFields.join(', ')}）`,
    '   - `headers`: 可选安全请求头（禁止 Cookie / Authorization / Host / Token 等敏感头）',
    '   - `extract`: 可选响应提取规则，如 `{"videoModelPath":"data.video_model"}` 或 `{"playUrlPath":"data.url","playHeaders":{"referer":"..."}}`',
    '4. 禁止输出可执行脚本、禁止写入账号/Cookie/设备 ID 等敏感字段。',
    '',
    '【请按以下 JSON 格式回复（可直接粘贴回软件「自定义策略」或「导入策略」）】',
    '```json',
    '{',
    '  "label": "简短策略名（如：自定义上游提取或 video_tab 优先）",',
    '  "summary": "一句话说明修改了哪些路由及原因",',
    '  "routes": [',
    '    { "id": "video_tab", "enabled": true, "order": 10, "auth": "player" },',
    '    { "id": "custom_api_v2", "enabled": true, "order": 20, "auth": "none", "method": "GET", "url": "https://api.example.org/play", "values": { "vid": "{{vid}}" }, "extract": { "playUrlPath": "data.url" } }',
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
      validationError = sanitizeDiagnosticText(error?.message || 'AI 提供的候选策略未通过安全校验', 240);
    }
  }

  return {
    diagnosis,
    suggestions,
    candidatePolicy,
    validationError,
  };
}

function parseAgentTurnAction(rawText) {
  const parsed = extractJsonObject(rawText);
  const action = String(parsed.action || '').trim().toLowerCase();
  const thought = sanitizeDiagnosticText(parsed.thought || '', 220);
  if (action === 'probe_upstream') {
    const req = parsed.request && typeof parsed.request === 'object' && !Array.isArray(parsed.request)
      ? parsed.request
      : parsed;
    return { action: 'probe_upstream', thought, request: req };
  }
  if (action === 'test_policy') {
    const routes = Array.isArray(parsed.routes)
      ? parsed.routes
      : (Array.isArray(parsed.candidateRoutes) ? parsed.candidateRoutes : parsed.policy?.routes);
    return { action: 'test_policy', thought, routes: Array.isArray(routes) ? routes : [] };
  }
  if (action === 'rotate_device') {
    return { action: 'rotate_device', thought };
  }
  // Default / explicit finish (also supports legacy single-shot JSON without action field)
  return { action: 'finish', thought, rawParsed: parsed };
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
      ...(typeof sandbox.streamVerified === 'boolean' ? {
        streamVerified: sandbox.streamVerified,
        streamStatus: Number(sandbox.streamStatus || 0),
        streamBytes: Number(sandbox.streamBytes || 0),
      } : {}),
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
  probeUpstream,
  rotateDevice,
  currentPolicy = null,
  signal,
  timeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  maxTurns = DEFAULT_MAX_TURNS,
  onProgress,
  deps = {},
} = {}) {
  const startedAt = Date.now();
  const totalBudgetMs = Math.max(15000, Number(timeoutMs) || DEFAULT_TOTAL_TIMEOUT_MS);
  const deadline = startedAt + totalBudgetMs;
  const turnLimit = Math.max(1, Math.min(10, Number(maxTurns) || DEFAULT_MAX_TURNS));
  const engine = aiEngine.describeEngine(engineConfig);
  const agentTrace = [];
  const emit = (payload) => {
    try {
      onProgress?.({
        engine,
        ts: Date.now(),
        elapsedMs: Date.now() - startedAt,
        agentTrace: agentTrace.slice(-12),
        ...payload,
      });
    } catch {}
  };

  emit({
    stage: 'collect',
    status: 'running',
    detail: '正在采集脱敏本地诊断与内置取源路由探活…',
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

  const allowTools = typeof probeUpstream === 'function' || typeof probePolicy === 'function';
  const fallbackRevision = Math.max(2, Number(diagnosticsContext.policy.revision || 0) + 1);
  const { systemPrompt, userPrompt } = buildStrategyRepairPrompt(diagnosticsContext, {
    allowTools,
    maxTurns: turnLimit,
  });

  const messages = [{ role: 'user', content: userPrompt }];
  let finalParsed = null;
  let lastVerifiedPass = null;
  let lastTestedResult = null;
  let lastModelName = engine.model || '';
  let turnsUsed = 0;

  for (let turn = 1; turn <= (allowTools ? turnLimit : 1); turn += 1) {
    if (signal?.aborted) {
      throw Object.assign(new Error('AI 诊断已取消'), { code: 'ABORT_ERR' });
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs < 3500) break;
    turnsUsed = turn;

    emit({
      stage: 'invoke',
      status: 'running',
      turn,
      maxTurns: allowTools ? turnLimit : 1,
      detail: allowTools
        ? `第 ${turn}/${turnLimit} 轮：正在调用 ${engine.name} 自主分析与决策…`
        : `正在调用 ${engine.name}（${engine.kindLabel}${engine.model && engine.model !== '默认模型' ? ` · ${engine.model}` : ''}）分析播放故障…`,
    });

    const invokeStart = Date.now();
    let lastByteReport = 0;
    const perTurnTimeout = Math.min(45000, Math.max(8000, remainingMs));
    const aiResponse = await runPrompt({
      engineConfig,
      apiKey,
      systemPrompt,
      userPrompt: turn === 1 ? userPrompt : messages[messages.length - 1].content,
      messages,
      promptPayload: diagnosticsContext,
      signal,
      timeoutMs: perTurnTimeout,
      onOutputBytes: (bytes) => {
        if (bytes - lastByteReport >= 120 || lastByteReport === 0) {
          lastByteReport = bytes;
          emit({
            stage: 'invoke',
            status: 'running',
            turn,
            receivedBytes: bytes,
            detail: allowTools
              ? `第 ${turn}/${turnLimit} 轮：接收 ${engine.name} 响应（${bytes} 字节）…`
              : `正在接收 ${engine.name} 返回内容（已接收 ${bytes} 字节）…`,
          });
        }
      },
      deps,
    });
    const invokeElapsedMs = Date.now() - invokeStart;
    if (aiResponse?.model) lastModelName = String(aiResponse.model);
    const rawText = String(aiResponse?.text || '').trim();
    messages.push({ role: 'assistant', content: rawText });

    let turnAction;
    try {
      turnAction = parseAgentTurnAction(rawText);
    } catch (parseErr) {
      agentTrace.push({
        turn,
        action: 'parse_error',
        thought: '',
        ok: false,
        elapsedMs: invokeElapsedMs,
        summary: sanitizeDiagnosticText(parseErr?.message || '返回非 JSON', 140),
      });
      if (!allowTools || turn >= turnLimit) throw parseErr;
      messages.push({
        role: 'user',
        content: `上一轮输出不是合法 JSON（${parseErr.message}）。请严格只返回一个合法 JSON 对象（action 为 probe_upstream / test_policy / rotate_device / finish 之一）。`,
      });
      continue;
    }

    if (turnAction.action === 'probe_upstream') {
      const targetUrl = sanitizeDiagnosticText(turnAction.request?.url || '', 120);
      emit({
        stage: 'invoke',
        status: 'running',
        turn,
        detail: `第 ${turn}/${turnLimit} 轮：正在实测上游 ${targetUrl || '接口'}…`,
      });
      const probeStart = Date.now();
      let observation;
      if (typeof probeUpstream !== 'function') {
        observation = { ok: false, error: '当前运行环境未启用上游主动探测能力' };
      } else {
        try {
          observation = await probeUpstream({
            ...turnAction.request,
            vid: turnAction.request?.vid || diagnosticsContext.sampleVid || '',
          }, { signal });
        } catch (probeErr) {
          observation = { ok: false, error: sanitizeDiagnosticText(probeErr?.message || '上游探测被安全规则拦截或失败', 200) };
        }
      }
      const probeElapsed = Date.now() - probeStart;
      agentTrace.push({
        turn,
        action: 'probe_upstream',
        thought: turnAction.thought,
        ok: Boolean(observation?.ok),
        elapsedMs: probeElapsed,
        summary: observation?.ok
          ? `探测 ${observation.host || targetUrl} → HTTP ${observation.status}（${observation.bodyKind}${observation.businessCode ? `, code=${observation.businessCode}` : ''}）`
          : `探测 ${targetUrl || '上游'} 失败：${sanitizeDiagnosticText(observation?.error || `HTTP ${observation?.status || 0}`, 120)}`,
      });
      emit({
        stage: 'invoke',
        status: 'running',
        turn,
        detail: agentTrace[agentTrace.length - 1].summary,
      });
      if (turn >= turnLimit) break;
      messages.push({
        role: 'user',
        content: `【第 ${turn} 轮 probe_upstream 观测结果】\n${JSON.stringify(observation, null, 2)}\n\n剩余 ${turnLimit - turn} 轮。请根据上述上游真实返回继续探测、用 test_policy 沙盒验策略，或用 finish 结束。`,
      });
      continue;
    }

    if (turnAction.action === 'rotate_device') {
      emit({
        stage: 'invoke',
        status: 'running',
        turn,
        detail: `第 ${turn}/${turnLimit} 轮：正在轮换匿名设备指纹并清空受限缓存…`,
      });
      const rotStart = Date.now();
      let observation;
      if (typeof rotateDevice !== 'function') {
        observation = { ok: false, error: '当前环境不支持轮换匿名设备指纹' };
      } else {
        try {
          const res = await rotateDevice({ signal });
          observation = { ok: true, detail: sanitizeDiagnosticText(res?.detail || res?.profile?.label || '已切换新匿名设备指纹并清空受限缓存', 160) };
        } catch (rotErr) {
          observation = { ok: false, error: sanitizeDiagnosticText(rotErr?.message || '轮换设备指纹失败', 160) };
        }
      }
      agentTrace.push({
        turn,
        action: 'rotate_device',
        thought: turnAction.thought,
        ok: Boolean(observation?.ok),
        elapsedMs: Date.now() - rotStart,
        summary: observation.ok ? `已轮换匿名设备指纹（${observation.detail}）` : `轮换失败：${observation.error}`,
      });
      emit({
        stage: 'invoke',
        status: 'running',
        turn,
        detail: agentTrace[agentTrace.length - 1].summary,
      });
      if (turn >= turnLimit) break;
      messages.push({
        role: 'user',
        content: `【第 ${turn} 轮 rotate_device 结果】\n${JSON.stringify(observation)}\n\n剩余 ${turnLimit - turn} 轮，请继续 probe_upstream / test_policy 或 finish。`,
      });
      continue;
    }

    if (turnAction.action === 'test_policy') {
      emit({
        stage: 'invoke',
        status: 'running',
        turn,
        detail: `第 ${turn}/${turnLimit} 轮：正在沙盒试播验证 AI 编写的候选策略（含真流探测）…`,
      });
      const testStart = Date.now();
      let observation;
      try {
        const candidatePolicy = sourcePolicy.normalizePolicy({
          revision: fallbackRevision,
          routes: turnAction.routes,
        });
        const verified = await verifyCandidatePolicy({
          candidatePolicy,
          probePolicy,
          currentPolicy: currentPolicy || { routes: diagnosticsContext.policy.routes },
        });
        lastTestedResult = verified;
        if (verified.ok) lastVerifiedPass = verified;
        observation = {
          ok: verified.ok,
          fingerprint: verified.shortFingerprint,
          playback: verified.playback,
          routeResults: verified.routeResults,
          ...(verified.error ? { error: verified.error } : {}),
        };
      } catch (testErr) {
        observation = {
          ok: false,
          error: sanitizeDiagnosticText(testErr?.message || '候选策略未通过安全校验或试播失败', 220),
        };
      }
      const testElapsed = Date.now() - testStart;
      agentTrace.push({
        turn,
        action: 'test_policy',
        thought: turnAction.thought,
        ok: Boolean(observation?.ok),
        elapsedMs: testElapsed,
        summary: observation?.ok
          ? `沙盒试播通过：${observation.playback?.matchedRoute || 'custom'}${observation.playback?.quality ? ` · ${observation.playback.quality}` : ''}${observation.playback?.streamVerified ? '（真流 206 通过）' : ''}`
          : `沙盒试播未通过：${sanitizeDiagnosticText(observation?.error || '未拿到可播流', 120)}`,
      });
      emit({
        stage: 'invoke',
        status: 'running',
        turn,
        detail: agentTrace[agentTrace.length - 1].summary,
      });
      if (turn >= turnLimit) break;
      messages.push({
        role: 'user',
        content: `【第 ${turn} 轮 test_policy 沙盒试播结果】\n${JSON.stringify(observation, null, 2)}\n\n剩余 ${turnLimit - turn} 轮。${observation.ok ? '该策略已实测通过！若满意请立即输出 finish 并在 candidateRoutes 中返回这组 routes。' : '未通过，请分析报错继续 probe_upstream 或修改 routes 重测。'}`,
      });
      continue;
    }

    // finish action (or legacy direct JSON)
    const parsedFinish = parseAiDiagnosisResponse(rawText, { fallbackRevision });
    if (parsedFinish.validationError && allowTools && turn < turnLimit) {
      agentTrace.push({
        turn,
        action: 'finish_rejected',
        thought: turnAction.thought,
        ok: false,
        elapsedMs: invokeElapsedMs,
        summary: `策略校验拦截：${parsedFinish.validationError}`,
      });
      messages.push({
        role: 'user',
        content: `你的 finish 候选策略未通过安全校验：${parsedFinish.validationError}。请修正后重新 test_policy 或 finish（剩余 ${turnLimit - turn} 轮）。`,
      });
      continue;
    }
    agentTrace.push({
      turn,
      action: 'finish',
      thought: turnAction.thought,
      ok: true,
      elapsedMs: invokeElapsedMs,
      summary: sanitizeDiagnosticText(parsedFinish.diagnosis, 120),
    });
    finalParsed = parsedFinish;
    break;
  }

  emit({
    stage: 'invoke',
    status: 'done',
    stepElapsedMs: Date.now() - startedAt,
    detail: `${engine.name} 完成 ${turnsUsed} 轮自主排查（耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s）`,
  });

  if (!finalParsed) {
    finalParsed = {
      diagnosis: lastVerifiedPass
        ? `已完成 ${turnsUsed} 轮自主排查并验证到可用取源策略（命中 ${lastVerifiedPass.playback?.matchedRoute || 'custom'}）`
        : `已完成 ${turnsUsed} 轮上游探测与试错，暂未找到可稳定播放的新策略`,
      suggestions: lastVerifiedPass
        ? ['可点击下方「应用为临时策略」立即生效，随时可一键还原官方策略包']
        : ['可检查本机网络/代理设置，或切换匿名设备指纹后重试'],
      candidatePolicy: lastVerifiedPass ? lastVerifiedPass.normalizedPolicy : null,
      validationError: '',
    };
  } else if (!finalParsed.candidatePolicy && !finalParsed.validationError && lastVerifiedPass) {
    // AI already verified a passing policy in an earlier test_policy turn but omitted repeating routes in finish
    finalParsed.candidatePolicy = lastVerifiedPass.normalizedPolicy;
  }

  emit({
    stage: 'parse',
    status: finalParsed.validationError ? 'warn' : 'done',
    detail: finalParsed.validationError
      ? `安全校验拦截：${finalParsed.validationError}`
      : finalParsed.candidatePolicy
        ? `安全校验通过，共 ${finalParsed.candidatePolicy.routes.length} 条候选路由`
        : 'AI 判断无需修改取源路由策略',
  });

  let verification = null;
  if (finalParsed.candidatePolicy && typeof probePolicy === 'function') {
    const finalFp = strategyShare.computeStrategyFingerprint(finalParsed.candidatePolicy).fingerprint;
    if (lastVerifiedPass && lastVerifiedPass.fingerprint === finalFp) {
      verification = lastVerifiedPass;
      emit({
        stage: 'sandbox',
        status: 'done',
        detail: `已复用沙盒真播验证结果：命中 ${verification.playback?.matchedRoute || 'app'}${verification.playback?.quality ? ` · ${verification.playback.quality}` : ''}${verification.playback?.streamVerified ? ' · 真流已验通' : ''}`,
      });
    } else if (lastTestedResult && lastTestedResult.fingerprint === finalFp && !lastTestedResult.ok) {
      verification = lastTestedResult;
      emit({
        stage: 'sandbox',
        status: 'fail',
        detail: `沙盒试播未通过：${verification.error || '未取得有效视频流'}`,
      });
    } else {
      emit({
        stage: 'sandbox',
        status: 'running',
        detail: '正在内存沙盒中用候选策略真实试拉片源与视频流（不影响当前播放）…',
      });
      const sandboxStart = Date.now();
      verification = await verifyCandidatePolicy({
        candidatePolicy: finalParsed.candidatePolicy,
        probePolicy,
        currentPolicy: currentPolicy || { routes: diagnosticsContext.policy.routes },
      });
      const sandboxElapsedMs = Date.now() - sandboxStart;
      emit({
        stage: 'sandbox',
        status: verification.ok ? 'done' : 'fail',
        stepElapsedMs: sandboxElapsedMs,
        detail: verification.ok
          ? `沙盒试播通过：命中 ${verification.playback?.matchedRoute || 'app'}${verification.playback?.quality ? ` · ${verification.playback.quality}` : ''}${verification.playback?.streamVerified ? ' · 真流已验通' : ''}（${sandboxElapsedMs}ms）`
          : `沙盒试播未通过：${verification.error || '未取得有效视频流'}`,
      });
    }
  } else if (finalParsed.candidatePolicy) {
    const fp = strategyShare.computeStrategyFingerprint(finalParsed.candidatePolicy);
    const diff = strategyShare.diffStrategyPolicies(currentPolicy || { routes: diagnosticsContext.policy.routes }, finalParsed.candidatePolicy);
    verification = {
      ok: false,
      normalizedPolicy: finalParsed.candidatePolicy,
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
    diagnosis: finalParsed.diagnosis,
    suggestions: finalParsed.suggestions,
    diagnosticsContext,
    agentTrace,
    turnsUsed,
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
    validationError: finalParsed.validationError,
    engineModel: String(lastModelName || engine.model || ''),
    elapsedMs: Date.now() - startedAt,
  };
}

module.exports = {
  DEFAULT_MAX_TURNS,
  DEFAULT_TOTAL_TIMEOUT_MS,
  sanitizeDiagnosticText,
  sanitizeRouteProbes,
  buildSanitizedDiagnosticsContext,
  buildStrategyRepairPrompt,
  buildExternalAiPrompt,
  extractJsonObject,
  parseAiDiagnosisResponse,
  parseAgentTurnAction,
  verifyCandidatePolicy,
  runAiStrategyDiagnosis,
};
