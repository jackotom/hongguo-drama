// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const axios = require('axios');
const sourcePolicy = require('./source-policy');
const playbackDevice = require('./playback-device');
const appSource = require('./app-source');
const appRaceSource = require('./app-race-source');
const aiEngine = require('./ai-engine');
const strategyShare = require('./strategy-share');
const strategyDiagnose = require('./strategy-diagnose');
const { createSynopsisTranslator } = require('./synopsis-translate');
const { createLocalAgentBridge } = require('./local-agent-bridge');
const { safeErrorText } = require('./error-text');

function createStrategyHubController({
  ipcMain,
  dialog,
  nativeText = zhCN => zhCN,
  store,
  hongguo,
  appVersion = '',
  getMainWindow,
  isTrustedSender,
  sendToRenderer,
  getCurrentSettings,
  getLocalDiagnostics,
  pickPlaybackTestSample,
  getSourcePackService,
  getProxyStartupFallback,
  clearHongguoSourceBackoff,
  synopsisCacheFile,
}) {
  const synopsisTranslator = createSynopsisTranslator({ cacheFile: synopsisCacheFile });
  let pendingDraft = null;
  let lastDetectedEngines = null;
  let activeDiagnoseController = null;

  function guardSender(event) {
    const win = getMainWindow?.();
    if (typeof isTrustedSender === 'function') {
      return isTrustedSender(event, win);
    }
    return Boolean(win && event?.sender === win.webContents && event?.senderFrame === win.webContents.mainFrame);
  }

  function publicAiConfig(stored) {
    return {
      ...aiEngine.normalizeAiConfig(stored),
      api_key_set: Boolean(stored.api_key_set),
      api_key_warning: stored.api_key_warning || '',
      saved_keys: stored.saved_keys || {},
      agent_models: stored.agent_models || {},
    };
  }

  // A saved key is only used for the provider it was saved for.
  function resolveApiKey(payload, config) {
    const typed = typeof payload?.api_key === 'string' ? payload.api_key.trim() : '';
    return typed || store?.getAiApiKey?.(config) || '';
  }

  function decorateSourcePackStatus(baseStatus) {
    const override = sourcePolicy.getLocalOverride();
    const effective = sourcePolicy.getPolicy();
    let effectiveFingerprint = '';
    if (effective?.routes?.length) {
      try { effectiveFingerprint = strategyShare.computeStrategyFingerprint(effective).fingerprint; } catch {}
    }
    return {
      ...baseStatus,
      effectiveFingerprint,
      effectiveShortFingerprint: effectiveFingerprint ? effectiveFingerprint.slice(0, 12) : '',
      localOverride: override ? {
        source: override.source,
        label: override.label,
        fingerprint: override.fingerprint,
        shortFingerprint: override.fingerprint ? override.fingerprint.slice(0, 12) : '',
        appliedAt: override.appliedAt,
        routeCount: override.policy?.routes?.length || 0,
      } : null,
    };
  }

  function broadcastSourcePackStatus() {
    const service = getSourcePackService?.();
    if (!service) return;
    sendToRenderer?.('source-pack-status', decorateSourcePackStatus(service.status()));
  }

  function clearPlaybackCaches() {
    try { appSource.resetPlaybackState?.(); } catch {}
    try { appRaceSource.reset?.(); } catch {}
    try { hongguo?.clearResponseCache?.(); } catch {}
    try { clearHongguoSourceBackoff?.(); } catch {}
  }

  function restoreSavedOverride() {
    try {
      const saved = store?.getLocalStrategyOverride?.();
      if (!saved?.policy?.routes?.length) return false;
      const fp = strategyShare.computeStrategyFingerprint(saved.policy);
      sourcePolicy.setLocalOverride({
        source: saved.source || 'manual',
        label: saved.label || '',
        fingerprint: saved.fingerprint || fp.fingerprint,
        appliedAt: saved.appliedAt || Date.now(),
        policy: saved.policy,
      });
      return true;
    } catch {
      try { store?.saveLocalStrategyOverride?.(null); } catch {}
      sourcePolicy.clearLocalOverride();
      return false;
    }
  }

  async function probePolicyInSandbox(candidatePolicy, { probeAll = false, signal, sample: providedSample = null } = {}) {
    if (getProxyStartupFallback?.()) {
      return { ok: false, error: '网络代理配置无效，请先修复或关闭代理', routeResults: [] };
    }
    const sample = providedSample?.vid ? providedSample : await pickPlaybackTestSample?.('app');
    if (!sample?.vid) {
      return { ok: false, error: '无法获取测试剧集样本，请检查网络连接', routeResults: [] };
    }
    return appSource.probePolicyRoutes(sample.vid, candidatePolicy, { probeAll, signal });
  }

  async function probeUpstreamInSandbox(spec = {}, { signal } = {}) {
    if (getProxyStartupFallback?.()) {
      throw Object.assign(new Error('网络代理配置无效，请先修复或关闭代理'), { code: 'INVALID_OPTIONS' });
    }
    let vid = String(spec?.vid || '').trim();
    if (!/^\d{1,30}$/.test(vid)) {
      const sample = await pickPlaybackTestSample?.('app').catch(() => null);
      if (sample?.vid) vid = String(sample.vid);
    }
    return appSource.probeUpstreamRequest({
      ...spec,
      ...(vid ? { vid } : {}),
    }, { signal });
  }

  async function rotateAnonymousDevice() {
    playbackDevice.resetPlaybackDevice?.({ rotateProfile: true });
    clearPlaybackCaches();
    const profile = playbackDevice.getActiveDeviceProfile?.() || null;
    return {
      ok: true,
      profile,
      detail: profile?.label ? `已切换至 ${profile.label} 并清空缓存` : '已切换新匿名设备指纹并清空受限缓存',
    };
  }

  const MAX_CUSTOM_STRATEGIES = 30;

  function sanitizeText(value, maxLen = 80, fallback = '') {
    const clean = String(value || '').replace(/[\r\n\t\0<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
    return clean || fallback;
  }

  function readCustomStrategies() {
    const raw = store?.getCustomStrategies?.();
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || !item.id || !Array.isArray(item.policy?.routes)) continue;
      try {
        const normalized = strategyShare.normalizeCandidatePolicy(item.policy, { fallbackRevision: 2 });
        const fp = strategyShare.computeStrategyFingerprint(normalized);
        out.push({
          id: String(item.id).slice(0, 64),
          name: sanitizeText(item.name, 60, '自定义策略'),
          summary: sanitizeText(item.summary, 120, ''),
          fingerprint: fp.fingerprint,
          shortFingerprint: fp.shortFingerprint,
          routeCount: fp.routes.length,
          policy: { revision: normalized.revision, routes: fp.routes },
          createdAt: Number(item.createdAt) || Date.now(),
          updatedAt: Number(item.updatedAt) || Date.now(),
          verifiedAt: Number(item.verifiedAt) || 0,
          matchedRoute: sanitizeText(item.matchedRoute, 40, ''),
          quality: sanitizeText(item.quality, 24, ''),
        });
      } catch {}
      if (out.length >= MAX_CUSTOM_STRATEGIES) break;
    }
    return out;
  }

  function buildPolicySnapshot(policy, { label = '', summary = '' } = {}) {
    if (!policy?.routes?.length) {
      return {
        revision: Number(policy?.revision || 0),
        routeCount: 0,
        fingerprint: '',
        shortFingerprint: '',
        policy: { revision: Number(policy?.revision || 0), routes: [] },
        json: strategyShare.buildStrategyTemplateJson(),
      };
    }
    const fp = strategyShare.computeStrategyFingerprint(policy);
    return {
      revision: Number(policy.revision || 0),
      routeCount: fp.routes.length,
      fingerprint: fp.fingerprint,
      shortFingerprint: fp.shortFingerprint,
      policy: { revision: Number(policy.revision || 2), routes: fp.routes },
      json: strategyShare.exportSanitizedStrategyJson(policy, { label, summary }),
    };
  }

  async function collectSanitizedContext({ signal, includeProbes = true } = {}) {
    const localReport = includeProbes && typeof getLocalDiagnostics === 'function'
      ? await getLocalDiagnostics()
      : null;
    const effective = sourcePolicy.getPolicy();
    const override = sourcePolicy.getLocalOverride();
    const packStatus = getSourcePackService?.()?.status?.() || {};
    let routeProbes = [];
    let sampleVid = '';
    if (includeProbes) {
      try {
        const sample = await pickPlaybackTestSample?.('app').catch(() => null);
        if (sample?.vid) sampleVid = String(sample.vid);
        const probe = await probePolicyInSandbox(effective?.routes?.length ? effective : null, {
          probeAll: true,
          signal,
          sample,
        });
        routeProbes = probe?.routeResults || [];
      } catch (error) {
        routeProbes = [{ id: 'preload_current', enabled: true, auth: 'v5', order: 10, ok: false, code: 'PROBE_FAILED', error: error?.message || '探测失败' }];
      }
    }
    return strategyDiagnose.buildSanitizedDiagnosticsContext({
      appVersion,
      platform: process.platform,
      sampleVid,
      localReport,
      settings: getCurrentSettings?.() || {},
      routeProbes,
      activePolicy: effective,
      activeSource: override ? override.source : (packStatus.source || 'embedded'),
      isLocalOverride: Boolean(override),
    });
  }

  function pushPendingDraft(draft, { navigate = true } = {}) {
    pendingDraft = draft ? { ...draft, receivedAt: Date.now() } : null;
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      if (navigate) sendToRenderer?.('navigate', { page: 'diagnostics' });
      if (pendingDraft) sendToRenderer?.('strategy-draft-received', pendingDraft);
    }
  }

  function flushPendingDraft() {
    if (!pendingDraft) return;
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      sendToRenderer?.('navigate', { page: 'diagnostics' });
      sendToRenderer?.('strategy-draft-received', pendingDraft);
    }
  }

  async function resolveImportInput(rawInput) {
    const parsed = strategyShare.parseStrategyImportInput(rawInput);
    const aiCfg = aiEngine.normalizeAiConfig(store?.getAiConfig?.() || {});
    let resolved = parsed;
    if (parsed.kind === 'hub-reference') {
      const hub = await strategyShare.fetchHubStrategies({
        hubUrl: aiCfg.strategyHubUrl,
        request: (url, opts) => axios.get(url, opts),
      });
      const hit = hub.items.find(item => String(item?.id || '') === parsed.strategyId);
      if (!hit || !Array.isArray(hit.routes)) {
        throw new Error(`策略中心未找到编号为 ${parsed.strategyId} 的策略`);
      }
      const policy = strategyShare.normalizeCandidatePolicy({ routes: hit.routes }, { fallbackRevision: 2 });
      const fp = strategyShare.computeStrategyFingerprint(policy);
      resolved = {
        kind: 'inline',
        strategyId: parsed.strategyId,
        label: hit.summary || hit.label || parsed.label,
        summary: hit.summary || '',
        source: 'community-import',
        policy,
        ...fp,
      };
    }
    const diff = strategyShare.diffStrategyPolicies(sourcePolicy.getPolicy(), resolved.policy);
    const official = sourcePolicy.getOfficialPolicy();
    const duplicate = await strategyShare.checkStrategyDuplicate({
      policy: resolved.policy,
      officialPack: { policy: official, revision: official.revision },
      hubUrl: aiCfg.strategyHubUrl,
      skipRemote: true,
    });
    return { ...resolved, diff, duplicate };
  }

  async function handleProtocolUrl(rawUrl) {
    try {
      const resolved = await resolveImportInput(rawUrl);
      pushPendingDraft({
        source: 'community-import',
        label: resolved.label || '协议导入策略',
        summary: resolved.summary || '',
        strategyId: resolved.strategyId || '',
        policy: resolved.policy,
        fingerprint: resolved.fingerprint,
        shortFingerprint: resolved.shortFingerprint,
        diff: resolved.diff,
        duplicate: resolved.duplicate,
        sandboxVerified: false,
      }, { navigate: true });
      return { success: true };
    } catch (error) {
      pushPendingDraft({
        source: 'community-import',
        error: safeErrorText(error?.message || '策略导入链接无效'),
      }, { navigate: true });
      return { success: false, error: safeErrorText(error?.message || '策略导入链接无效') };
    }
  }

  const bridge = createLocalAgentBridge({
    getDiagnostics: () => collectSanitizedContext(),
    getPolicyState: () => {
      const override = sourcePolicy.getLocalOverride();
      const packStatus = getSourcePackService?.()?.status?.() || {};
      return {
        policy: sourcePolicy.getPolicy(),
        activeSource: override ? override.source : (packStatus.source || 'embedded'),
        isLocalOverride: Boolean(override),
        officialRevision: Number(packStatus.revision || sourcePolicy.getOfficialPolicy().revision || 0),
      };
    },
    probeUpstream: (spec) => probeUpstreamInSandbox(spec),
    testCandidatePolicy: (candidatePolicy) => strategyDiagnose.verifyCandidatePolicy({
      candidatePolicy,
      probePolicy: (normalized) => probePolicyInSandbox(normalized, { probeAll: false }),
      currentPolicy: sourcePolicy.getPolicy(),
    }),
    submitCandidateDraft: (draft) => {
      pushPendingDraft(draft, { navigate: true });
    },
    onStateChange: (state) => {
      sendToRenderer?.('local-bridge-status', state);
    },
  });

  function registerIpc() {
    ipcMain.handle('ai-detect-engines', async () => {
      try {
        const agents = await aiEngine.detectLocalAgents();
        lastDetectedEngines = agents;
        return {
          success: true,
          agents,
          providers: aiEngine.CLOUD_PROVIDERS,
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '检测本机 AI 引擎失败') };
      }
    });

    ipcMain.handle('ai-list-models', async (event, agentId) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        return { success: true, models: await aiEngine.listAgentModels(agentId) };
      } catch (error) {
        return { success: false, error: aiEngine.redactSecrets(error?.message || '读取模型列表失败') };
      }
    });

    ipcMain.handle('ai-list-openrouter-models', async (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        return { success: true, models: await aiEngine.listOpenRouterModels() };
      } catch (error) {
        return { success: false, error: aiEngine.redactSecrets(error?.message || '读取模型列表失败') };
      }
    });

    ipcMain.handle('ai-load-model', async (event, agentId, model) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        await aiEngine.loadLocalModel(agentId, model);
        return { success: true };
      } catch (error) {
        return { success: false, error: aiEngine.redactSecrets(error?.message || '载入模型失败') };
      }
    });

    ipcMain.handle('ai-get-config', () => {
      try {
        const stored = store?.getAiConfig?.() || {};
        const config = publicAiConfig(stored);
        return {
          success: true,
          config,
          engineSummary: aiEngine.describeEngine(config),
          providers: aiEngine.CLOUD_PROVIDERS,
          localAgents: lastDetectedEngines,
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '读取 AI 配置失败') };
      }
    });

    ipcMain.handle('ai-save-config', (event, payload) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const normalized = aiEngine.normalizeAiConfig(payload);
        if (normalized.mode === 'cloud' && normalized.provider === 'custom' && normalized.baseUrl) {
          aiEngine.validateEndpointUrl(normalized.baseUrl, { allowLoopbackHttp: true });
        }
        if (normalized.strategyHubUrl) {
          aiEngine.validateEndpointUrl(normalized.strategyHubUrl, { allowLoopbackHttp: true });
        }
        const saved = store.saveAiConfig({
          ...normalized,
          ...(typeof payload?.api_key === 'string' && payload.api_key.trim() ? { api_key: payload.api_key.trim() } : {}),
          ...(payload?.clear_api_key === true ? { clear_api_key: true } : {}),
        }, {
          clearApiKey: payload?.clear_api_key === true,
          clearProvider: String(payload?.clear_api_key_provider || ''),
        });
        const config = publicAiConfig(saved);
        return {
          success: true,
          config,
          engineSummary: aiEngine.describeEngine(config),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '保存 AI 配置失败') };
      }
    });

    ipcMain.handle('ai-test-engine', async (event, draft) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const config = aiEngine.normalizeAiConfig(draft || store?.getAiConfig?.());
        const apiKey = resolveApiKey(draft, config);
        const result = await aiEngine.testEngineConnection(config, { apiKey });
        return { success: true, ...result };
      } catch (error) {
        return { success: false, ok: false, error: safeErrorText(error?.message || '引擎测试失败') };
      }
    });

    ipcMain.handle('synopsis-translation-info', () => ({ builtin: synopsisTranslator.builtinAvailable }));

    ipcMain.handle('translate-synopsis', async (event, { text, language, method } = {}) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const engineConfig = aiEngine.normalizeAiConfig(store?.getAiConfig?.());
        const apiKey = resolveApiKey(null, engineConfig);
        return { success: true, text: await synopsisTranslator.translate({ text, language, method, engineConfig, apiKey }) };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '翻译失败，请重试。') };
      }
    });

    ipcMain.handle('ai-diagnose-cancel', (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      if (activeDiagnoseController) {
        try { activeDiagnoseController.abort(); } catch {}
        activeDiagnoseController = null;
      }
      return { success: true };
    });

    ipcMain.handle('ai-diagnose-strategy', async (event, options = {}) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      if (activeDiagnoseController) {
        try { activeDiagnoseController.abort(); } catch {}
      }
      const controller = new AbortController();
      activeDiagnoseController = controller;
      try {
        const engineConfig = aiEngine.normalizeAiConfig(options?.engineConfig || store?.getAiConfig?.());
        const apiKey = resolveApiKey(options, engineConfig);
        const result = await strategyDiagnose.runAiStrategyDiagnosis({
          engineConfig,
          apiKey,
          signal: controller.signal,
          collectContext: ({ signal }) => collectSanitizedContext({ signal }),
          probeUpstream: (spec, opts) => probeUpstreamInSandbox(spec, { signal: opts?.signal || controller.signal }),
          rotateDevice: () => rotateAnonymousDevice(),
          probePolicy: (candidatePolicy) => probePolicyInSandbox(candidatePolicy, { probeAll: false, signal: controller.signal }),
          currentPolicy: sourcePolicy.getPolicy(),
          timeoutMs: 95000,
          maxTurns: 8,
          onProgress: (progress) => {
            sendToRenderer?.('ai-diagnose-progress', progress);
          },
        });
        return result;
      } catch (error) {
        if (controller.signal.aborted || error?.code === 'ABORT_ERR') {
          return { success: false, cancelled: true, error: 'AI 自检已取消' };
        }
        return { success: false, error: safeErrorText(error?.message || 'AI 自检诊断失败') };
      } finally {
        if (activeDiagnoseController === controller) activeDiagnoseController = null;
      }
    });

    ipcMain.handle('strategy-test-candidate', async (event, payload) => {
      if (!guardSender(event)) return { success: false, ok: false, error: 'Window unavailable' };
      try {
        const candidatePolicy = strategyShare.normalizeCandidatePolicy(payload, { fallbackRevision: 2 });
        const result = await strategyDiagnose.verifyCandidatePolicy({
          candidatePolicy,
          probePolicy: (normalized) => probePolicyInSandbox(normalized, { probeAll: false }),
          currentPolicy: sourcePolicy.getPolicy(),
        });
        return { success: true, ...result };
      } catch (error) {
        return { success: false, ok: false, error: safeErrorText(error?.message || '候选策略沙盒试播失败') };
      }
    });

    ipcMain.handle('strategy-apply-override', async (event, payload) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const candidatePolicy = strategyShare.normalizeCandidatePolicy(payload?.policy || payload, { fallbackRevision: 2 });
        // Always enforce whitelist + memory sandbox verification before applying!
        const verified = await strategyDiagnose.verifyCandidatePolicy({
          candidatePolicy,
          probePolicy: (normalized) => probePolicyInSandbox(normalized, { probeAll: false }),
          currentPolicy: sourcePolicy.getPolicy(),
        });
        if (!verified.ok) {
          return {
            success: false,
            error: `沙盒试播验证未通过，未应用策略：${verified.error || '未取得有效视频流'}`,
            sandbox: verified,
          };
        }
        const record = {
          source: ['ai-heal', 'community-import', 'local-agent', 'manual'].includes(payload?.source) ? payload.source : 'ai-heal',
          label: String(payload?.label || '本机临时自愈策略').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 80),
          fingerprint: verified.fingerprint,
          appliedAt: Date.now(),
          policy: {
            revision: verified.normalizedPolicy.revision,
            routes: verified.normalizedPolicy.routes,
          },
        };
        store.saveLocalStrategyOverride(record);
        sourcePolicy.setLocalOverride(record);
        clearPlaybackCaches();
        pendingDraft = null;
        broadcastSourcePackStatus();
        return {
          success: true,
          override: sourcePolicy.getLocalOverride(),
          playback: verified.playback,
          status: decorateSourcePackStatus(getSourcePackService?.()?.status?.() || { success: true }),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '应用本机临时策略失败') };
      }
    });

    ipcMain.handle('strategy-restore-official', async (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        store.saveLocalStrategyOverride(null);
        sourcePolicy.clearLocalOverride();
        clearPlaybackCaches();
        broadcastSourcePackStatus();
        return {
          success: true,
          status: decorateSourcePackStatus(getSourcePackService?.()?.status?.() || { success: true }),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '还原官方签名策略包失败') };
      }
    });

    ipcMain.handle('strategy-parse-import', async (event, rawInput) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const resolved = await resolveImportInput(rawInput);
        return { success: true, ...resolved };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '解析策略内容失败') };
      }
    });

    ipcMain.handle('strategy-pick-import-file', async (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const win = getMainWindow?.();
        const picked = await dialog.showOpenDialog(win || undefined, {
          title: nativeText('选择策略 JSON 文件', 'Chọn tệp JSON cấu hình', 'Select a strategy JSON file'),
          properties: ['openFile'],
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (picked.canceled || !picked.filePaths?.[0]) return { success: true, canceled: true };
        const filePath = picked.filePaths[0];
        const stat = fs.statSync(filePath);
        if (stat.size > strategyShare.MAX_IMPORT_JSON_BYTES) {
          return { success: false, error: '策略文件超过 64 KB 上限' };
        }
        const text = fs.readFileSync(filePath, 'utf8');
        const resolved = await resolveImportInput(text);
        return { success: true, ...resolved };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '读取策略文件失败') };
      }
    });

    ipcMain.handle('strategy-get-workspace', () => {
      try {
        const aiCfg = aiEngine.normalizeAiConfig(store?.getAiConfig?.() || {});
        const officialPolicy = sourcePolicy.getOfficialPolicy();
        const activePolicy = sourcePolicy.getPolicy();
        const override = sourcePolicy.getLocalOverride();
        const packStatus = getSourcePackService?.()?.status?.() || {};
        const officialRev = Number(packStatus.revision || officialPolicy.revision || 0);
        const officialLabel = officialRev ? `官方签名策略包 v${officialRev}` : '官方内置策略包';
        const activeLabel = override?.label || officialLabel;
        return {
          success: true,
          hubUrl: aiCfg.strategyHubUrl || strategyShare.DEFAULT_STRATEGY_HUB_URL,
          official: {
            label: officialLabel,
            ...buildPolicySnapshot(officialPolicy, { label: officialLabel }),
          },
          active: {
            label: activeLabel,
            isLocalOverride: Boolean(override),
            source: override ? override.source : (packStatus.source || 'embedded'),
            ...buildPolicySnapshot(activePolicy, { label: activeLabel }),
          },
          customStrategies: readCustomStrategies(),
          schema: sourcePolicy.getPolicySchema(),
          templateJson: strategyShare.buildStrategyTemplateJson(),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '读取策略工作区失败') };
      }
    });

    ipcMain.handle('strategy-build-external-prompt', async (event, options = {}) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const includeProbes = options?.includeProbes !== false;
        const context = await collectSanitizedContext({ includeProbes });
        const prompt = strategyDiagnose.buildExternalAiPrompt(context);
        return {
          success: true,
          prompt,
          probeCount: context.routeProbes?.length || 0,
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '生成外部 AI 提示词失败') };
      }
    });

    ipcMain.handle('strategy-save-custom', (event, payload = {}) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        let parsedPolicy;
        let parsedLabel = '';
        let parsedSummary = '';
        if (typeof payload?.rawText === 'string' && payload.rawText.trim()) {
          const parsed = strategyShare.parseStrategyImportInput(payload.rawText);
          parsedPolicy = parsed.policy;
          parsedLabel = parsed.label || '';
          parsedSummary = parsed.summary || '';
        } else {
          parsedPolicy = strategyShare.normalizeCandidatePolicy(payload?.policy || payload, { fallbackRevision: 2 });
        }
        const fp = strategyShare.computeStrategyFingerprint(parsedPolicy);
        const name = sanitizeText(payload?.name || parsedLabel, 60, '我的自定义策略');
        const summary = sanitizeText(payload?.summary ?? parsedSummary, 120, '');
        const existingList = readCustomStrategies();
        const now = Date.now();
        const editId = sanitizeText(payload?.id, 64, '');
        const idx = editId ? existingList.findIndex(item => item.id === editId) : -1;
        const prev = idx >= 0 ? existingList[idx] : null;
        const record = {
          id: prev?.id || `custom_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          name,
          summary,
          fingerprint: fp.fingerprint,
          shortFingerprint: fp.shortFingerprint,
          routeCount: fp.routes.length,
          policy: { revision: parsedPolicy.revision, routes: fp.routes },
          createdAt: prev?.createdAt || now,
          updatedAt: now,
          verifiedAt: payload?.sandboxVerified ? now : (prev?.fingerprint === fp.fingerprint ? (prev?.verifiedAt || 0) : 0),
          matchedRoute: payload?.matchedRoute ? sanitizeText(payload.matchedRoute, 40, '') : (prev?.fingerprint === fp.fingerprint ? (prev?.matchedRoute || '') : ''),
          quality: payload?.quality ? sanitizeText(payload.quality, 24, '') : (prev?.fingerprint === fp.fingerprint ? (prev?.quality || '') : ''),
        };
        const nextList = idx >= 0
          ? [record, ...existingList.filter((_, i) => i !== idx)]
          : [record, ...existingList].slice(0, MAX_CUSTOM_STRATEGIES);
        store.saveCustomStrategies(nextList);
        return {
          success: true,
          item: record,
          customStrategies: readCustomStrategies(),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '保存自定义策略失败') };
      }
    });

    ipcMain.handle('strategy-delete-custom', (event, id) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const targetId = String(id || '').trim();
        if (!targetId) return { success: false, error: '缺少策略编号' };
        const nextList = readCustomStrategies().filter(item => item.id !== targetId);
        store.saveCustomStrategies(nextList);
        return {
          success: true,
          customStrategies: readCustomStrategies(),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '删除自定义策略失败') };
      }
    });

    ipcMain.handle('strategy-check-duplicate', async (_event, payload) => {
      try {
        const rawTarget = payload?.policy
          ? payload.policy
          : (Array.isArray(payload?.routes) ? payload : sourcePolicy.getPolicy());
        if (!rawTarget?.routes?.length) {
          return { success: false, error: '当前没有可校验指纹的取源策略' };
        }
        const targetPolicy = strategyShare.normalizeCandidatePolicy(rawTarget, { fallbackRevision: 2 });
        const aiCfg = aiEngine.normalizeAiConfig(store?.getAiConfig?.() || {});
        const official = sourcePolicy.getOfficialPolicy();
        const diff = strategyShare.diffStrategyPolicies(official, targetPolicy);
        const dup = await strategyShare.checkStrategyDuplicate({
          policy: targetPolicy,
          officialPack: { policy: official, revision: official.revision },
          hubUrl: aiCfg.strategyHubUrl,
          request: (url, opts) => axios.get(url, opts),
        });
        return {
          success: true,
          ...dup,
          diff,
          routeCount: targetPolicy.routes.length,
          sanitizedJson: strategyShare.exportSanitizedStrategyJson(targetPolicy, {
            label: sanitizeText(payload?.label, 80, ''),
            summary: sanitizeText(payload?.summary, 120, ''),
          }),
        };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '策略指纹查重失败') };
      }
    });

    ipcMain.handle('strategy-upload', async (event, payload = {}) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const rawTarget = payload?.policy
          ? payload.policy
          : (Array.isArray(payload?.routes) ? payload : sourcePolicy.getPolicy());
        if (!rawTarget?.routes?.length) {
          return { success: false, error: '当前没有可上传的取源策略' };
        }
        const aiCfg = aiEngine.normalizeAiConfig(store?.getAiConfig?.() || {});
        const official = sourcePolicy.getOfficialPolicy();
        return await strategyShare.uploadStrategy({
          policy: rawTarget,
          label: payload?.label || '',
          summary: payload?.summary || '',
          officialPack: { policy: official, revision: official.revision },
          hubUrl: aiCfg.strategyHubUrl,
          probePolicy: (normalized) => probePolicyInSandbox(normalized, { probeAll: false }),
          getRequest: (url, opts) => axios.get(url, opts),
          postRequest: (url, body, opts) => axios.post(url, body, opts),
        });
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '上传策略失败') };
      }
    });

    ipcMain.handle('strategy-get-pending-draft', () => ({
      success: true,
      draft: pendingDraft,
    }));

    ipcMain.handle('strategy-dismiss-pending-draft', (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      pendingDraft = null;
      return { success: true };
    });

    ipcMain.handle('local-bridge-status', () => ({
      success: true,
      ...bridge.status(),
    }));

    ipcMain.handle('local-bridge-start', async (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const state = await bridge.start();
        return { success: true, ...state };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '启动本机 Agent 桥接失败') };
      }
    });

    ipcMain.handle('local-bridge-stop', async (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const state = await bridge.stop();
        return { success: true, ...state };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '停止本机 Agent 桥接失败') };
      }
    });

    ipcMain.handle('local-bridge-rotate-token', (event) => {
      if (!guardSender(event)) return { success: false, error: 'Window unavailable' };
      try {
        const state = bridge.rotateToken();
        return { success: true, ...state };
      } catch (error) {
        return { success: false, error: safeErrorText(error?.message || '轮换令牌失败') };
      }
    });
  }

  return {
    registerIpc,
    synopsisCacheStatus: synopsisTranslator.cacheStatus,
    clearSynopsisCache: synopsisTranslator.clearCache,
    decorateSourcePackStatus,
    restoreSavedOverride,
    handleProtocolUrl,
    flushPendingDraft,
    stopBridge: () => {
      try { return bridge.stop(); } catch { return undefined; }
    },
    cancelDiagnose: () => {
      try { activeDiagnoseController?.abort?.(); } catch {}
      activeDiagnoseController = null;
    },
    dispose: () => {
      try { activeDiagnoseController?.abort?.(); } catch {}
      activeDiagnoseController = null;
      void bridge.stop();
    },
  };
}

module.exports = { createStrategyHubController };
