import React, { useEffect, useState } from 'react';
import { t, useLanguage } from '../i18n';
import { Sparkles, RefreshCw, Check, AlertCircle, Copy, Link2, Lock, Eye, Settings } from './icons';
import AiEngineModels, { ModelSelect } from './AiEngineModels';
import './SourcePackSettings.css';

const FALLBACK_PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'siliconflow', name: '硅基流动 (SiliconFlow)', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'deepseek-ai/DeepSeek-V3', models: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen2.5-72B-Instruct', 'Qwen/Qwen2.5-32B-Instruct'] },
  { id: 'dashscope', name: '通义千问 (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus', models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen2.5-72b-instruct'] },
  { id: 'volcengine', name: '豆包（火山方舟）', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', defaultModel: 'doubao-1-5-pro-32k-250115', models: ['doubao-1-5-pro-32k-250115', 'doubao-1-5-lite-32k-250115', 'doubao-seed-1-6-250615'] },
  { id: 'moonshot', name: 'Kimi (Moonshot)', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-8k', models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0711-preview'] },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-flash', models: ['glm-4-flash', 'glm-4-plus', 'glm-4-air', 'glm-4.5'] },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini', models: ['openai/gpt-4o-mini', 'google/gemini-3.5-flash-lite', 'anthropic/claude-sonnet-4.6', 'deepseek/deepseek-chat-v3-0324'] },
  { id: 'gemini', name: 'Gemini (OpenAI 兼容)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.5-flash', models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'] },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'] },
  { id: 'custom', name: '自定义兼容接口', baseUrl: '', defaultModel: '', models: [] },
];

const CUSTOM_MODEL_SENTINEL = '__custom__';

function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
}

function getProviderById(list, id) {
  return list.find(item => item.id === id) || list[0];
}

export default function AiEngineSettings({ onEngineStateChange } = {}) {
  useLanguage();
  const api = window.electronAPI;
  const [agents, setAgents] = useState([]);
  const [providers, setProviders] = useState(FALLBACK_PROVIDERS);
  const [config, setConfig] = useState({
    mode: 'local-agent',
    agentId: 'codex',
    provider: 'deepseek',
    baseUrl: '',
    model: '',
    translationModel: '',
    strategyHubUrl: 'https://jaoktom.cv',
    api_key_set: false,
    api_key_warning: '',
    saved_keys: {},
    agent_models: {},
  });
  const [activeTab, setActiveTab] = useState('primary');
  const [activeSummary, setActiveSummary] = useState(null);

  // DeepSeek inline drawer inside the primary list (collapsed automatically after verified save)
  const [deepseekOpen, setDeepseekOpen] = useState(false);
  const [deepseekModel, setDeepseekModel] = useState('deepseek-chat');
  const [deepseekCustomModel, setDeepseekCustomModel] = useState('');
  const [deepseekTranslationModel, setDeepseekTranslationModel] = useState('');
  const [deepseekBaseUrl, setDeepseekBaseUrl] = useState('https://api.deepseek.com/v1');
  const [deepseekKeyInput, setDeepseekKeyInput] = useState('');
  const [deepseekTesting, setDeepseekTesting] = useState(false);
  const [deepseekResult, setDeepseekResult] = useState(null);

  // More cloud API tab state (collapses into compact ready card with "设置" button after verified save)
  const [cloudProvider, setCloudProvider] = useState('siliconflow');
  const [cloudBaseUrl, setCloudBaseUrl] = useState('https://api.siliconflow.cn/v1');
  const [cloudModel, setCloudModel] = useState('deepseek-ai/DeepSeek-V3');
  const [cloudCustomModel, setCloudCustomModel] = useState('');
  const [cloudTranslationModel, setCloudTranslationModel] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [cloudSettingsOpen, setCloudSettingsOpen] = useState(true);
  const [cloudTesting, setCloudTesting] = useState(false);
  const [cloudResult, setCloudResult] = useState(null);

  // Per-row quick test state for each local agent
  const [agentTestStates, setAgentTestStates] = useState({});

  const [detecting, setDetecting] = useState(false);
  const [agentsDetected, setAgentsDetected] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [bridge, setBridge] = useState(null);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);

  const syncCloudFieldsForProvider = (providerList, providerId, {
    baseUrl: savedBaseUrl = '', model: savedModel = '', translationModel = '',
  } = {}) => {
    const preset = getProviderById(providerList, providerId);
    const models = Array.isArray(preset.models) ? preset.models : [];
    setCloudProvider(preset.id);
    setCloudTranslationModel(translationModel);
    setCloudBaseUrl(savedBaseUrl || preset.baseUrl || '');
    if (!models.length) {
      setCloudModel(CUSTOM_MODEL_SENTINEL);
      setCloudCustomModel(savedModel || preset.defaultModel || '');
    } else if (savedModel && !models.includes(savedModel)) {
      setCloudModel(CUSTOM_MODEL_SENTINEL);
      setCloudCustomModel(savedModel);
    } else {
      setCloudModel(savedModel || preset.defaultModel || models[0]);
      setCloudCustomModel('');
    }
  };

  const syncDeepseekFields = (providerList, {
    baseUrl: savedBaseUrl = '', model: savedModel = '', translationModel = '',
  } = {}) => {
    setDeepseekTranslationModel(translationModel);
    const preset = getProviderById(providerList, 'deepseek');
    const models = Array.isArray(preset.models) ? preset.models : ['deepseek-chat', 'deepseek-reasoner'];
    setDeepseekBaseUrl(savedBaseUrl || preset.baseUrl || 'https://api.deepseek.com/v1');
    if (savedModel && !models.includes(savedModel)) {
      setDeepseekModel(CUSTOM_MODEL_SENTINEL);
      setDeepseekCustomModel(savedModel);
    } else {
      setDeepseekModel(savedModel || preset.defaultModel || 'deepseek-chat');
      setDeepseekCustomModel('');
    }
  };

  const detectEngines = async () => {
    if (!api?.aiDetectEngines) return;
    setDetecting(true);
    setError('');
    try {
      const res = await api.aiDetectEngines();
      if (res?.success) {
        const list = Array.isArray(res.agents) ? res.agents : [];
        setAgents(list);
        setAgentsDetected(true);
        if (Array.isArray(res.providers) && res.providers.length) setProviders(res.providers);
      } else {
        setError(res?.error || '检测本机 AI 引擎失败');
      }
    } catch (err) {
      setError(err?.message || '检测本机 AI 引擎失败');
    } finally {
      setDetecting(false);
    }
  };

  useEffect(() => {
    let active = true;
    api?.aiGetConfig?.().then((res) => {
      if (!active || !res?.success) return;
      const providerList = Array.isArray(res.providers) && res.providers.length ? res.providers : FALLBACK_PROVIDERS;
      if (Array.isArray(res.providers) && res.providers.length) setProviders(res.providers);
      if (Array.isArray(res.localAgents) && res.localAgents.length) setAgents(res.localAgents);
      if (res.engineSummary) setActiveSummary(res.engineSummary);
      if (res.config) {
        setConfig(prev => ({ ...prev, ...res.config }));
        const savedKeys = res.config.saved_keys || {};
        const savedFields = (id) => {
          const current = res.config.provider === id;
          if (current && res.config.mode === 'cloud') return res.config;
          // A custom server without a key has no saved_keys entry, but its address is still in the config.
          return savedKeys[id] || (current ? { baseUrl: res.config.baseUrl } : {});
        };
        // Already configured -> keep drawer collapsed cleanly; open only when user clicks "设置"
        syncDeepseekFields(providerList, savedFields('deepseek'));
        setDeepseekOpen(false);
        const cloudId = res.config.provider && res.config.provider !== 'deepseek'
          ? res.config.provider
          : Object.keys(savedKeys).find(id => id !== 'deepseek') || 'siliconflow';
        syncCloudFieldsForProvider(providerList, cloudId, savedFields(cloudId));
        setCloudSettingsOpen(!savedKeys[cloudId]);
        if (res.config.mode === 'cloud' && res.config.provider !== 'deepseek') setActiveTab('cloud');
      }
    }).catch(() => {});
    api?.localBridgeStatus?.().then((res) => {
      if (active && res?.success) setBridge(res);
    }).catch(() => {});
    const offBridge = api?.onLocalBridgeStatus?.((next) => {
      if (active) setBridge(next);
    });
    void detectEngines();
    return () => { active = false; offBridge?.(); };
  }, []);

  useEffect(() => {
    if (typeof onEngineStateChange !== 'function') return;
    let isReady = null;
    if (config.mode === 'cloud') {
      isReady = Boolean(config.api_key_set);
    } else if (agentsDetected || agents.length > 0) {
      const hit = agents.find(item => item.id === config.agentId);
      isReady = hit ? hit.status === 'ready' : false;
    }
    const readyAgentNames = agents.filter(item => item.status === 'ready').map(item => item.name);
    onEngineStateChange({
      config,
      activeSummary,
      isReady,
      readyAgentNames,
      detecting,
    });
  }, [config, activeSummary, agents, agentsDetected, detecting, onEngineStateChange]);

  const deepseekPreset = getProviderById(providers, 'deepseek');
  const deepseekModels = Array.isArray(deepseekPreset.models) && deepseekPreset.models.length
    ? deepseekPreset.models
    : ['deepseek-chat', 'deepseek-reasoner'];
  const effectiveDeepseekModel = deepseekModel === CUSTOM_MODEL_SENTINEL
    ? deepseekCustomModel.trim()
    : deepseekModel;

  const currentProvider = getProviderById(providers, cloudProvider);
  const currentCloudModels = Array.isArray(currentProvider?.models) ? currentProvider.models : [];
  const effectiveCloudModel = cloudModel === CUSTOM_MODEL_SENTINEL
    ? cloudCustomModel.trim()
    : cloudModel;

  const deepseekSelected = config.mode === 'cloud' && config.provider === 'deepseek';
  const savedKeys = config.saved_keys || {};
  const deepseekKeySaved = Boolean(savedKeys.deepseek);
  // "custom" can point to any server, so a saved entry only matches the server in the form.
  const matchesForm = saved => Boolean(saved) && (cloudProvider !== 'custom' || sameOrigin(saved.baseUrl, cloudBaseUrl));
  const otherCloudSelected = config.mode === 'cloud' && config.provider === cloudProvider
    && cloudProvider !== 'deepseek' && matchesForm(config);
  const otherCloudKeySaved = cloudProvider !== 'deepseek' && matchesForm(savedKeys[cloudProvider]);

  const selectDeepseekRow = async () => {
    setError('');
    setNotice('');
    setDeepseekResult(null);
    // Not configured yet -> open inline setup drawer so user can paste Key and test
    if (!deepseekKeySaved) {
      setDeepseekOpen(true);
      return;
    }
    // Already configured & verified -> switch directly to DeepSeek without opening the drawer!
    if (!deepseekSelected && api?.aiSaveConfig) {
      try {
        const res = await api.aiSaveConfig({
          mode: 'cloud',
          agentId: config.agentId,
          provider: 'deepseek',
          baseUrl: deepseekBaseUrl.trim() || deepseekPreset.baseUrl,
          model: effectiveDeepseekModel || deepseekPreset.defaultModel,
          translationModel: deepseekTranslationModel,
          strategyHubUrl: config.strategyHubUrl,
        });
        if (res?.success) {
          setConfig(prev => ({ ...prev, ...res.config }));
          if (res.engineSummary) setActiveSummary(res.engineSummary);
          setNotice(t('已切换自检引擎为：{0}', ['DeepSeek']));
        }
      } catch {}
    }
  };

  const testAndAutoSaveDeepseek = async () => {
    if (!api?.aiTestEngine || !api?.aiSaveConfig || deepseekTesting) return;
    const typedKey = deepseekKeyInput.trim();
    if (!typedKey && !deepseekKeySaved) {
      setDeepseekResult({ ok: false, error: '请先输入你的 DeepSeek API Key' });
      return;
    }
    const resolvedModel = effectiveDeepseekModel || deepseekPreset.defaultModel;
    const resolvedUrl = deepseekBaseUrl.trim() || deepseekPreset.baseUrl;
    if (!resolvedModel) {
      setDeepseekResult({ ok: false, error: '请选择或填写模型名称' });
      return;
    }
    setDeepseekTesting(true);
    setDeepseekResult(null);
    setError('');
    setNotice('');
    try {
      const draft = {
        mode: 'cloud',
        agentId: config.agentId,
        provider: 'deepseek',
        baseUrl: resolvedUrl,
        model: resolvedModel,
        translationModel: deepseekTranslationModel,
        strategyHubUrl: config.strategyHubUrl,
        ...(typedKey ? { api_key: typedKey } : {}),
      };
      const tested = await api.aiTestEngine(draft);
      if (!tested?.ok) {
        setDeepseekResult({ ok: false, error: tested?.error || 'DeepSeek 连接测试失败，未保存' });
        return;
      }
      const saved = await api.aiSaveConfig(draft);
      if (!saved?.success) {
        setDeepseekResult({ ok: false, error: saved?.error || '连接成功但保存配置失败' });
        return;
      }
      setConfig(prev => ({ ...prev, ...saved.config }));
      if (saved.engineSummary) setActiveSummary(saved.engineSummary);
      setDeepseekKeyInput('');
      setDeepseekOpen(false); // Collapse automatically after verified save!
      setNotice(t('DeepSeek 连接成功（{0}ms），已加密保存并设为当前诊断引擎。', [tested.elapsedMs || 0]));
    } catch (err) {
      setDeepseekResult({ ok: false, error: err?.message || 'DeepSeek 测试失败' });
    } finally {
      setDeepseekTesting(false);
    }
  };

  // A local server has no default model, so use the first one it reports.
  const modelsForAgent = (agentId) => {
    const inUse = config.mode === 'local-agent' && config.agentId === agentId;
    const saved = config.agent_models?.[agentId] || (inUse ? config : {});
    return {
      model: saved.model || agents.find(a => a.id === agentId)?.models?.[0] || '',
      translationModel: saved.translationModel || '',
    };
  };

  const clearSavedApiKey = async (providerId) => {
    if (!api?.aiSaveConfig) return;
    setError('');
    setNotice('');
    try {
      const nextFallbackAgent = agents.find(a => a.status === 'ready')?.id || config.agentId || 'codex';
      const inUse = config.mode === 'cloud' && config.provider === providerId;
      const saved = await api.aiSaveConfig({
        mode: inUse ? 'local-agent' : config.mode,
        agentId: inUse ? nextFallbackAgent : config.agentId,
        provider: config.provider,
        baseUrl: inUse ? '' : config.baseUrl,
        ...(inUse ? modelsForAgent(nextFallbackAgent) : { model: config.model, translationModel: config.translationModel }),
        strategyHubUrl: config.strategyHubUrl,
        clear_api_key: true,
        clear_api_key_provider: providerId,
      });
      if (!saved?.success) throw new Error(saved?.error || '清除密钥失败');
      setConfig(prev => ({ ...prev, ...saved.config }));
      if (saved.engineSummary) setActiveSummary(saved.engineSummary);
      setDeepseekKeyInput('');
      setApiKeyInput('');
      setDeepseekResult(null);
      setCloudResult(null);
      if (providerId === 'deepseek') setDeepseekOpen(false);
      else setCloudSettingsOpen(true);
      setNotice('已清除保存的 API Key。');
    } catch (err) {
      setError(err?.message || '清除密钥失败');
    }
  };

  const testAndAutoSaveCloud = async () => {
    if (!api?.aiTestEngine || !api?.aiSaveConfig || cloudTesting) return;
    const typedKey = apiKeyInput.trim();
    const resolvedModel = effectiveCloudModel || currentProvider?.defaultModel || '';
    const resolvedUrl = cloudBaseUrl.trim() || currentProvider?.baseUrl || '';
    if (!resolvedUrl) {
      setCloudResult({ ok: false, error: '请填写接口地址 (Base URL)' });
      return;
    }
    if (!resolvedModel) {
      setCloudResult({ ok: false, error: '请选择或填写模型名称' });
      return;
    }
    setCloudTesting(true);
    setCloudResult(null);
    setError('');
    setNotice('');
    try {
      const draft = {
        mode: 'cloud',
        agentId: config.agentId,
        provider: cloudProvider,
        baseUrl: resolvedUrl,
        model: resolvedModel,
        translationModel: cloudTranslationModel,
        strategyHubUrl: config.strategyHubUrl,
        ...(typedKey ? { api_key: typedKey } : {}),
      };
      const tested = await api.aiTestEngine(draft);
      if (!tested?.ok) {
        setCloudResult({ ok: false, error: tested?.error || '引擎连接测试失败，未保存' });
        return;
      }
      const saved = await api.aiSaveConfig(draft);
      if (!saved?.success) {
        setCloudResult({ ok: false, error: saved?.error || '连接成功但保存配置失败' });
        return;
      }
      setConfig(prev => ({ ...prev, ...saved.config }));
      if (saved.engineSummary) setActiveSummary(saved.engineSummary);
      setApiKeyInput('');
      setCloudSettingsOpen(false); // Collapse automatically into ready row + "设置" button!
      setNotice(t('连接成功（{0}，耗时 {1}ms），已加密保存并设为当前诊断引擎。', [tested.model || resolvedModel, tested.elapsedMs || 0]));
    } catch (err) {
      setCloudResult({ ok: false, error: err?.message || '引擎连接测试失败' });
    } finally {
      setCloudTesting(false);
    }
  };

  const activateSavedCloudProvider = async () => {
    if (!otherCloudKeySaved || otherCloudSelected || !api?.aiSaveConfig) return;
    try {
      const res = await api.aiSaveConfig({
        mode: 'cloud',
        agentId: config.agentId,
        provider: cloudProvider,
        baseUrl: cloudBaseUrl.trim() || currentProvider?.baseUrl || '',
        model: effectiveCloudModel || currentProvider?.defaultModel || '',
        translationModel: cloudTranslationModel,
        strategyHubUrl: config.strategyHubUrl,
      });
      if (res?.success) {
        setConfig(prev => ({ ...prev, ...res.config }));
        if (res.engineSummary) setActiveSummary(res.engineSummary);
        setNotice(t('已切换自检引擎为：{0}', [t(currentProvider?.name || cloudProvider)]));
      }
    } catch {}
  };

  const handleToggleBridge = async (enabled) => {
    if (bridgeBusy) return;
    setBridgeBusy(true);
    setError('');
    setNotice('');
    try {
      const res = enabled ? await api?.localBridgeStart?.() : await api?.localBridgeStop?.();
      if (!res?.success) throw new Error(res?.error || '操作本机 Agent 桥接失败');
      setBridge(res);
      setNotice(res.running ? '本机 Agent 受控桥接已开启（仅监听 127.0.0.1）。' : '本机 Agent 受控桥接已关闭。');
    } catch (err) {
      setError(err?.message || '操作本机 Agent 桥接失败');
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleRotateToken = async () => {
    if (bridgeBusy || !api?.localBridgeRotateToken) return;
    setBridgeBusy(true);
    setError('');
    try {
      const res = await api.localBridgeRotateToken();
      if (!res?.success) throw new Error(res?.error || '轮换令牌失败');
      setBridge(res);
      setNotice('已生成新的一次性访问令牌，旧令牌立即失效。');
    } catch (err) {
      setError(err?.message || '轮换令牌失败');
    } finally {
      setBridgeBusy(false);
    }
  };

  const copyText = async (value, successMsg) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(successMsg);
    } catch {
      setError('复制到剪贴板失败，请手动选中复制。');
    }
  };

  const selectLocalEngine = async (agent, models = modelsForAgent(agent.id)) => {
    const nextConfig = {
      ...config,
      mode: 'local-agent',
      agentId: agent.id,
      ...models,
    };
    setConfig(nextConfig);
    setDeepseekOpen(false);
    setError('');
    if (!api?.aiSaveConfig) return;
    try {
      const res = await api.aiSaveConfig({
        mode: nextConfig.mode,
        agentId: nextConfig.agentId,
        provider: nextConfig.provider,
        baseUrl: nextConfig.baseUrl,
        model: nextConfig.model,
        translationModel: nextConfig.translationModel,
        strategyHubUrl: nextConfig.strategyHubUrl,
      });
      if (res?.success) {
        setConfig(prev => ({ ...prev, ...res.config }));
        if (res.engineSummary) setActiveSummary(res.engineSummary);
        setNotice(t('已切换自检引擎为：{0}', [agent.name]));
      }
    } catch {}
  };

  const testLocalAgentRow = async (agent) => {
    if (!api?.aiTestEngine || agentTestStates[agent.id]?.status === 'testing') return;
    setAgentTestStates(prev => ({ ...prev, [agent.id]: { status: 'testing' } }));
    try {
      const res = await api.aiTestEngine({
        ...config,
        mode: 'local-agent',
        agentId: agent.id,
        model: agent.kind === 'local-api' ? (agent.models?.[0] || '') : '',
      });
      if (res?.ok) {
        setAgentTestStates(prev => ({
          ...prev,
          [agent.id]: { status: 'ok', detail: res.detail || `${agent.name} 已就绪`, elapsedMs: res.elapsedMs || 0 },
        }));
      } else {
        setAgentTestStates(prev => ({
          ...prev,
          [agent.id]: { status: 'fail', error: res?.error || '连接测试失败' },
        }));
      }
    } catch (err) {
      setAgentTestStates(prev => ({
        ...prev,
        [agent.id]: { status: 'fail', error: err?.message || '连接测试失败' },
      }));
    }
  };

  const statusText = (agent) => {
    if (agent.status === 'ready') return t('已就绪');
    if (agent.status === 'offline') return t('未启动');
    return t('未安装');
  };

  return (
    <section id="ai-engine-section" className="settings-card source-pack-settings ai-engine-card" aria-labelledby="ai-engine-title">
      <div className="ai-engine-head">
        <div className="source-pack-heading" style={{ marginBottom: 0 }}>
          <Sparkles size={18} />
          <h3 id="ai-engine-title">{t('AI 与 Agent 引擎')}</h3>
        </div>
        <button type="button" className="btn btn-outline btn-sm" disabled={detecting} onClick={detectEngines}>
          <RefreshCw size={14} />
          {t(detecting ? '检测中…' : '重新检测引擎')}
        </button>
      </div>
      <p className="settings-hint" style={{ marginTop: 6, marginBottom: 12 }}>
        {t('选中任意可用引擎后，在页面顶部点击「AI 自检修复」即可排查故障；发往 AI 的诊断数据已自动脱敏。')}
      </p>

      <div className="ai-mode-tabs" role="tablist" aria-label={t('AI 引擎模式')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'primary'}
          className={`ai-mode-tab${activeTab === 'primary' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('primary')}
        >
          {t('本机 Agent 与 DeepSeek')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cloud'}
          className={`ai-mode-tab${activeTab === 'cloud' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('cloud')}
        >
          {t('更多云端 OpenAI 兼容 API')}
        </button>
      </div>

      {activeTab === 'primary' ? (
        <div className="ai-agent-section">
          <ul className="ai-agent-list" aria-label={t('本机 Agent 列表')}>
            <li className={deepseekSelected ? 'is-selected' : ''}>
              <div className="ai-agent-row-wrap">
                <button
                  type="button"
                  className="ai-agent-row"
                  aria-pressed={deepseekSelected}
                  onClick={selectDeepseekRow}
                >
                  <span className={`ai-agent-radio${deepseekSelected ? ' is-checked' : ''}`} aria-hidden="true">
                    {deepseekSelected && <Check size={11} />}
                  </span>
                  <span className={`ai-agent-dot ${deepseekKeySaved ? 'is-ready' : 'is-offline'}`} aria-hidden="true" />
                  <span className="ai-agent-main">
                    <strong>DeepSeek</strong>
                    <small>
                      {deepseekKeySaved
                        ? `${t('官方云端 API')} · ${effectiveDeepseekModel || deepseekPreset.defaultModel} · ${t('已安全加密保存 API Key')}`
                        : t('官方云端 API · deepseek-chat（输入你自己的 API Key，测通即自动保存）')}
                    </small>
                  </span>
                </button>
                <div className="ai-agent-row-actions">
                  {deepseekSelected ? (
                    <span className="ai-agent-selected-tag">
                      <Check size={11} />
                      {t('已选择')}
                    </span>
                  ) : deepseekKeySaved ? (
                    <button type="button" className="ai-agent-pick-btn" onClick={selectDeepseekRow}>
                      {t('点击选择')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`source-order-test${deepseekOpen ? ' is-ok' : ''}`}
                    aria-expanded={deepseekOpen}
                    onClick={() => { setDeepseekOpen(v => !v); setDeepseekResult(null); }}
                  >
                    <Settings size={12} />
                    <span>{t(deepseekKeySaved ? '设置' : '配置 Key')}</span>
                  </button>
                  <span className={`ai-agent-badge ${deepseekKeySaved ? 'is-ready' : 'is-offline'}`}>
                    {t(deepseekKeySaved ? '已就绪' : '待填 Key')}
                  </span>
                </div>
              </div>
              {deepseekOpen && (
                <div className="ai-inline-drawer">
                  <div className="ai-field-grid" style={{ marginBottom: 8 }}>
                    <label className="ai-field">
                      <span>{t('模型名称')}</span>
                      <select
                        className="input-field"
                        value={deepseekModel}
                        onChange={(e) => setDeepseekModel(e.target.value)}
                      >
                        {deepseekModels.map(m => <option key={m} value={m}>{m}</option>)}
                        <option value={CUSTOM_MODEL_SENTINEL}>{t('自定义模型…')}</option>
                      </select>
                    </label>
                    <label className="ai-field">
                      <span>{t('接口地址 (Base URL)')}</span>
                      <input
                        type="text"
                        className="input-field"
                        value={deepseekBaseUrl}
                        onChange={(e) => setDeepseekBaseUrl(e.target.value)}
                      />
                    </label>
                  </div>
                  {deepseekModel === CUSTOM_MODEL_SENTINEL && (
                    <label className="ai-field" style={{ marginBottom: 8 }}>
                      <span>{t('自定义模型名')}</span>
                      <input
                        type="text"
                        className="input-field"
                        value={deepseekCustomModel}
                        placeholder="deepseek-chat"
                        onChange={(e) => setDeepseekCustomModel(e.target.value)}
                      />
                    </label>
                  )}
                  <div style={{ marginBottom: 8 }}>
                    <ModelSelect
                      label={t('翻译模型')}
                      value={deepseekTranslationModel}
                      models={deepseekModels.map(id => ({ id, label: id }))}
                      emptyLabel={t('与诊断模型相同')}
                      onChange={setDeepseekTranslationModel}
                    />
                  </div>
                  <div className="ai-key-row">
                    <input
                      type="password"
                      className="input-field"
                      value={deepseekKeyInput}
                      autoComplete="off"
                      placeholder={deepseekKeySaved ? t('已加密保存 DeepSeek Key，可直接测试或输入新 Key 替换') : t('输入你的 DeepSeek API Key (sk-...)，测通后自动加密保存')}
                      onChange={(e) => setDeepseekKeyInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={deepseekTesting}
                      onClick={testAndAutoSaveDeepseek}
                    >
                      {t(deepseekTesting ? '测试中…' : '测试并自动保存')}
                    </button>
                    {deepseekKeySaved && (
                      <button type="button" className="btn btn-outline btn-sm" disabled={deepseekTesting} onClick={() => clearSavedApiKey('deepseek')}>
                        {t('清除密钥')}
                      </button>
                    )}
                  </div>
                  {deepseekResult && (
                    <div className={`proxy-test-result ${deepseekResult.ok ? 'ok' : 'fail'}`} role="status" style={{ marginTop: 8 }}>
                      {deepseekResult.ok ? <Check size={14} /> : <AlertCircle size={14} />}
                      <span>{t(deepseekResult.ok ? deepseekResult.detail : deepseekResult.error)}</span>
                    </div>
                  )}
                </div>
              )}
            </li>

            {agents.map((agent) => {
              const selected = config.mode !== 'cloud' && config.agentId === agent.id;
              const probe = agentTestStates[agent.id];
              const isTesting = probe?.status === 'testing';
              return (
                <li key={agent.id} className={selected ? 'is-selected' : ''}>
                  <div className="ai-agent-row-wrap">
                    <button
                      type="button"
                      className="ai-agent-row"
                      aria-pressed={selected}
                      onClick={() => selectLocalEngine(agent)}
                    >
                      <span className={`ai-agent-radio${selected ? ' is-checked' : ''}`} aria-hidden="true">
                        {selected && <Check size={11} />}
                      </span>
                      <span className={`ai-agent-dot is-${agent.status}`} aria-hidden="true" />
                      <span className="ai-agent-main">
                        <strong>{agent.name}</strong>
                        <small>
                          {agent.kind === 'local-api'
                            ? `${t('本地接口')} · ${agent.endpoint}`
                            : agent.executablePath
                              ? `${t('本机 CLI')} · ${agent.version || t('已检测到可执行文件')}`
                              : t('本机 CLI（未在常用 PATH 中检测到）')}
                        </small>
                        {probe?.status === 'ok' && probe.detail && (
                          <small className="ai-agent-probe-ok" role="status">{t(probe.detail)}</small>
                        )}
                        {probe?.status === 'fail' && probe.error && (
                          <small className="source-order-probe-error" role="status">{t(probe.error)}</small>
                        )}
                      </span>
                    </button>
                    <div className="ai-agent-row-actions">
                      {selected ? (
                        <span className="ai-agent-selected-tag">
                          <Check size={11} />
                          {t('已选择')}
                        </span>
                      ) : agent.status === 'ready' ? (
                        <button type="button" className="ai-agent-pick-btn" onClick={() => selectLocalEngine(agent)}>
                          {t('点击选择')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={`source-order-test${probe?.status === 'ok' ? ' is-ok' : probe?.status === 'fail' ? ' is-fail' : ''}`}
                        disabled={isTesting}
                        aria-label={`${t('测试连接')} ${agent.name}`}
                        onClick={() => testLocalAgentRow(agent)}
                      >
                        {probe?.status === 'ok' && <span className="source-order-dot ok" aria-hidden="true" />}
                        {probe?.status === 'fail' && <span className="source-order-dot fail" aria-hidden="true" />}
                        <span>{t(isTesting ? '测试中…' : probe?.status === 'ok' ? '可用' : probe?.status === 'fail' ? '失败' : '测试连接')}</span>
                      </button>
                      <span className={`ai-agent-badge is-${agent.status}`}>{statusText(agent)}</span>
                    </div>
                  </div>
                  {selected && (
                    <AiEngineModels
                      agent={agent}
                      model={config.model}
                      translationModel={config.translationModel}
                      onChange={models => selectLocalEngine(agent, models)}
                    />
                  )}
                </li>
              );
            })}
            {!agents.length && (
              <li className="ai-agent-empty">{t(detecting ? '正在扫描本机 Agent 与本地模型服务…' : '暂无检测结果，点击右上角「重新检测引擎」')}</li>
            )}
          </ul>
        </div>
      ) : (
        <div className="ai-cloud-section">
          {otherCloudKeySaved && (
            <ul className="ai-agent-list" style={{ marginBottom: cloudSettingsOpen ? 10 : 0 }}>
              <li className={otherCloudSelected ? 'is-selected' : ''}>
                <div className="ai-agent-row-wrap">
                  <button
                    type="button"
                    className="ai-agent-row"
                    aria-pressed={otherCloudSelected}
                    onClick={activateSavedCloudProvider}
                  >
                    <span className={`ai-agent-radio${otherCloudSelected ? ' is-checked' : ''}`} aria-hidden="true">
                      {otherCloudSelected && <Check size={11} />}
                    </span>
                    <span className="ai-agent-dot is-ready" aria-hidden="true" />
                    <span className="ai-agent-main">
                      <strong>{t(currentProvider?.name || cloudProvider)}</strong>
                      <small>{`${effectiveCloudModel || currentProvider?.defaultModel || ''} · ${cloudBaseUrl || currentProvider?.baseUrl || ''}`}</small>
                    </span>
                  </button>
                  <div className="ai-agent-row-actions">
                    {otherCloudSelected ? (
                      <span className="ai-agent-selected-tag">
                        <Check size={11} />
                        {t('已选择')}
                      </span>
                    ) : (
                      <button type="button" className="ai-agent-pick-btn" onClick={activateSavedCloudProvider}>
                        {t('点击选择')}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`source-order-test${cloudSettingsOpen ? ' is-ok' : ''}`}
                      aria-expanded={cloudSettingsOpen}
                      onClick={() => { setCloudSettingsOpen(v => !v); setCloudResult(null); }}
                    >
                      <Settings size={12} />
                      <span>{t('设置')}</span>
                    </button>
                    <span className="ai-agent-badge is-ready">{t('已就绪')}</span>
                  </div>
                </div>
              </li>
            </ul>
          )}

          {(!otherCloudKeySaved || cloudSettingsOpen) && (
            <div className={otherCloudKeySaved ? 'ai-cloud-drawer' : ''}>
              <div className="ai-field-grid">
                <label className="ai-field">
                  <span>{t('服务商预设')}</span>
                  <select
                    className="input-field"
                    value={cloudProvider}
                    onChange={(e) => {
                      syncCloudFieldsForProvider(providers, e.target.value, savedKeys[e.target.value]);
                      setApiKeyInput('');
                      setCloudResult(null);
                    }}
                  >
                    {providers.map((item) => (
                      <option key={item.id} value={item.id}>{t(item.name)}</option>
                    ))}
                  </select>
                </label>
                <label className="ai-field">
                  <span>{t('模型名称')}</span>
                  {currentCloudModels.length > 0 ? (
                    <select
                      className="input-field"
                      value={cloudModel}
                      onChange={(e) => setCloudModel(e.target.value)}
                    >
                      {currentCloudModels.map(m => <option key={m} value={m}>{m}</option>)}
                      <option value={CUSTOM_MODEL_SENTINEL}>{t('自定义模型…')}</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      className="input-field"
                      value={cloudCustomModel}
                      placeholder="gpt-4o-mini"
                      onChange={(e) => setCloudCustomModel(e.target.value)}
                    />
                  )}
                </label>
              </div>
              {currentCloudModels.length > 0 && cloudModel === CUSTOM_MODEL_SENTINEL && (
                <label className="ai-field" style={{ marginTop: 8 }}>
                  <span>{t('自定义模型名')}</span>
                  <input
                    type="text"
                    className="input-field"
                    value={cloudCustomModel}
                    placeholder={currentProvider?.defaultModel || 'gpt-4o-mini'}
                    onChange={(e) => setCloudCustomModel(e.target.value)}
                  />
                </label>
              )}
              <div style={{ marginTop: 8 }}>
                <ModelSelect
                  key={cloudProvider}
                  label={t('翻译模型')}
                  value={cloudTranslationModel}
                  models={currentCloudModels.map(id => ({ id, label: id }))}
                  emptyLabel={t('与诊断模型相同')}
                  onChange={setCloudTranslationModel}
                />
              </div>
              <label className="ai-field" style={{ marginTop: 8 }}>
                <span>{t('接口地址 (Base URL)')}</span>
                <input
                  type="text"
                  className="input-field"
                  value={cloudBaseUrl}
                  placeholder="https://api.example.com/v1"
                  onChange={(e) => {
                    setCloudBaseUrl(e.target.value);
                    setCloudSettingsOpen(true); // keep the form open when the address matches a saved key
                  }}
                />
              </label>
              <div className="ai-field" style={{ marginTop: 8 }}>
                <span className="ai-key-label">
                  <Lock size={13} />
                  {t('API Key（测试通过后系统安全加密自动保存）')}
                  {otherCloudKeySaved && <em className="ai-key-saved">{t('已加密保存')}</em>}
                </span>
                <div className="ai-key-row">
                  <input
                    type="password"
                    className="input-field"
                    value={apiKeyInput}
                    autoComplete="off"
                    placeholder={otherCloudKeySaved ? t('已加密保存，留空保持不变；输入新密钥可覆盖') : t('输入你的 API Key，测试可用后自动加密保存')}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                  />
                  <button type="button" className="btn btn-primary btn-sm" disabled={cloudTesting} onClick={testAndAutoSaveCloud}>
                    {t(cloudTesting ? '测试中…' : '测试并自动保存')}
                  </button>
                  {otherCloudKeySaved && (
                    <button type="button" className="btn btn-outline btn-sm" disabled={cloudTesting} onClick={() => clearSavedApiKey(cloudProvider)}>
                      {t('清除密钥')}
                    </button>
                  )}
                </div>
                {config.api_key_warning && (
                  <small className="source-order-probe-error">{t(config.api_key_warning)}</small>
                )}
              </div>
              {cloudResult && (
                <div className={`proxy-test-result ${cloudResult.ok ? 'ok' : 'fail'}`} role="status" style={{ marginTop: 10 }}>
                  {cloudResult.ok ? <Check size={14} /> : <AlertCircle size={14} />}
                  <span>{t(cloudResult.ok ? cloudResult.detail : cloudResult.error)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="ai-bridge-section">
        <div className="ai-bridge-head">
          <label className="proxy-switch-row" style={{ marginTop: 0 }}>
            <input
              type="checkbox"
              checked={Boolean(bridge?.running)}
              disabled={bridgeBusy}
              onChange={(e) => handleToggleBridge(e.target.checked)}
            />
            <span className="proxy-switch-text">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Link2 size={14} />
                {t('本机 Agent 受控桥接（供 CodexHost / Claude Code / Codex / Cursor 连接）')}
              </span>
              <em>{t('默认关闭。开启后仅监听 127.0.0.1 随机端口，强制 256 位一次性令牌校验并拦截跨站 Origin，30 分钟无活动自动关闭。')}</em>
            </span>
          </label>
        </div>

        {bridge?.running && (
          <div className="ai-bridge-box">
            <div className="ai-bridge-meta">
              <div>
                <span>{t('监听地址')}</span>
                <code>{bridge.baseUrl}</code>
              </div>
              <div>
                <span>{t('一次性令牌')}</span>
                <code className="ai-bridge-token">
                  {showToken ? bridge.token : `${bridge.token?.slice(0, 8) || ''}••••••••••••`}
                </code>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  aria-label={t(showToken ? '隐藏令牌' : '显示令牌')}
                  onClick={() => setShowToken(v => !v)}
                >
                  <Eye size={13} />
                </button>
              </div>
            </div>
            <div className="source-pack-actions" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => copyText(bridge.promptTemplate, '已复制本机 Agent 连接提示词，可直接粘贴给你的 Agent 开始排查。')}
              >
                <Copy size={13} />
                {t('一键复制连接提示词')}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => copyText(bridge.curlExample, '已复制 curl 探测示例。')}
              >
                <Copy size={13} />
                {t('复制 curl 示例')}
              </button>
              <button type="button" className="btn btn-outline btn-sm" disabled={bridgeBusy} onClick={handleRotateToken}>
                {t('轮换令牌')}
              </button>
            </div>
          </div>
        )}
      </div>

      {notice && <p className="source-pack-message" role="status">{t(notice)}</p>}
      {error && <p className="alert alert-error" role="alert" style={{ marginTop: 10 }}>{t(error)}</p>}
    </section>
  );
}
