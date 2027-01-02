// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const axios = require('axios');
const { safeErrorText } = require('./error-text');

const LOCAL_AGENTS = Object.freeze([
  Object.freeze({ id: 'codex', name: 'Codex', kind: 'cli', binary: 'codex', versionArgs: ['--version'] }),
  Object.freeze({ id: 'claude', name: 'Claude Code', kind: 'cli', binary: 'claude', versionArgs: ['--version'] }),
  Object.freeze({ id: 'agy', name: 'Antigravity CLI', kind: 'cli', binary: 'agy', versionArgs: ['--version'] }),
  Object.freeze({ id: 'gemini', name: 'Gemini CLI', kind: 'cli', binary: 'gemini', versionArgs: ['--version'] }),
  Object.freeze({ id: 'opencode', name: 'OpenCode', kind: 'cli', binary: 'opencode', versionArgs: ['--version'] }),
  Object.freeze({ id: 'ollama', name: 'Ollama', kind: 'local-api', binary: 'ollama', appName: 'Ollama', endpoint: 'http://127.0.0.1:11434', defaultModel: 'qwen2.5:7b' }),
  Object.freeze({ id: 'lmstudio', name: 'LM Studio', kind: 'local-api', binary: 'lms', appName: 'LM Studio', endpoint: 'http://127.0.0.1:1234', defaultModel: 'local-model' }),
]);

// `efforts` lists only levels that the provider's own documentation gives for a model.
// Models without an entry, such as gpt-4.1 or glm-4.5, get no effort choice.
const CLOUD_PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: Object.freeze(['deepseek-chat', 'deepseek-reasoner']),
    efforts: { 'deepseek-flash': ['none', 'low', 'high', 'max'], 'deepseek-v4-pro': ['none', 'low', 'high', 'max'] },
  }),
  Object.freeze({
    id: 'siliconflow',
    name: '硅基流动 (SiliconFlow)',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: Object.freeze(['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen2.5-72B-Instruct', 'Qwen/Qwen2.5-32B-Instruct']),
  }),
  Object.freeze({
    id: 'dashscope',
    name: '通义千问 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: Object.freeze(['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen2.5-72b-instruct']),
  }),
  Object.freeze({
    id: 'volcengine',
    name: '豆包（火山方舟）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-1-5-pro-32k-250115',
    models: Object.freeze(['doubao-1-5-pro-32k-250115', 'doubao-1-5-lite-32k-250115', 'doubao-seed-1-6-250615']),
  }),
  Object.freeze({
    id: 'moonshot',
    name: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    models: Object.freeze(['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0711-preview']),
    efforts: { 'kimi-k3': ['low', 'high', 'max'], 'kimi-k3.2-flash': ['low', 'medium', 'high', 'xhigh', 'max'] },
  }),
  Object.freeze({
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    models: Object.freeze(['glm-4-flash', 'glm-4-plus', 'glm-4-air', 'glm-4.5']),
    efforts: { 'glm-5.3': ['low', 'high', 'max'], 'glm-5.4': ['low', 'high', 'max'] },
  }),
  Object.freeze({
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    models: Object.freeze(['openai/gpt-4o-mini', 'google/gemini-3.5-flash-lite', 'anthropic/claude-sonnet-4.6', 'deepseek/deepseek-chat-v3-0324']),
  }),
  Object.freeze({
    id: 'gemini',
    name: 'Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    models: Object.freeze(['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']),
    efforts: { 'gemini-2.5-flash': ['none', 'low', 'medium', 'high'], 'gemini-2.5-pro': ['low', 'medium', 'high'] },
  }),
  Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: Object.freeze(['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1']),
  }),
  Object.freeze({
    id: 'custom',
    name: '自定义兼容接口',
    baseUrl: '',
    defaultModel: '',
    models: Object.freeze([]),
  }),
]);

const DEFAULT_AI_CONFIG = Object.freeze({
  mode: 'local-agent',
  agentId: 'codex',
  provider: 'deepseek',
  baseUrl: '',
  model: '',
  effort: '',
  translationModel: '',
  translationEffort: '',
  strategyHubUrl: 'https://jaoktom.cv',
});

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_CLI_STDOUT_BYTES = 512 * 1024;
const MAX_LISTED_MODELS = 300;
const CLI_MODEL_NAME = /^[A-Za-z0-9._:/-]{1,120}$/;
// Lowest to highest. Each model supports some of these, or none.
// "on" is for local models that can only turn reasoning off or on.
const EFFORT_LEVELS = Object.freeze(['none', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const sortEfforts = list => EFFORT_LEVELS.filter(level => list.includes(level));
// An approval request is refused automatically because nobody can answer it in "opencode run".
// "deny" would remove the tools, and the free OpenCode models reject requests without tools.
const OPENCODE_PERMISSION = JSON.stringify(Object.fromEntries(
  ['*', 'read', 'edit', 'bash', 'webfetch', 'websearch', 'task', 'skill', 'external_directory'].map(tool => [tool, 'ask']),
));
const DEFAULT_SANDBOX_DIR = path.join(os.tmpdir(), 'hongguo-ai-sandbox');

function redactSecrets(text, extraSecrets = []) {
  let out = safeErrorText(text, 800);
  for (const secret of extraSecrets) {
    const token = String(secret || '').trim();
    if (token.length >= 6) out = out.split(token).join('[密钥已隐藏]');
  }
  out = out
    .replace(/\b(?:sk|rk|pk|AIza|ghp|gho|xox[baprs])-[A-Za-z0-9._-]{10,}\b/g, '[密钥已隐藏]')
    .replace(/\b(api[_-]?key|authorization|x-api-key)\s*[:=]\s*\S+/gi, '$1=[已隐藏]')
    .replace(/([A-Za-z]:\\Users\\[^\\\s"']+|\/(?:Users|home)\/[^/\s"']+)/g, '[路径已隐藏]');
  return out;
}

function getProviderPreset(providerId) {
  return CLOUD_PROVIDERS.find(item => item.id === providerId) || CLOUD_PROVIDERS[0];
}

function getLocalAgentMeta(agentId) {
  return LOCAL_AGENTS.find(item => item.id === agentId) || LOCAL_AGENTS[0];
}

function describeEngine(engineConfig = {}) {
  const config = normalizeAiConfig(engineConfig);
  if (config.mode === 'cloud') {
    const preset = getProviderPreset(config.provider);
    const model = config.model || preset.defaultModel || '自定义模型';
    return {
      mode: 'cloud',
      id: preset.id,
      name: preset.name,
      kind: 'cloud',
      kindLabel: '云端 API',
      model,
      commandSummary: `${preset.name} · ${model}`,
    };
  }
  const meta = getLocalAgentMeta(config.agentId);
  if (meta.kind === 'local-api' || config.mode === 'local-api') {
    const model = config.model || meta.defaultModel || 'local-model';
    return {
      mode: 'local-api',
      id: meta.id,
      name: meta.name,
      kind: 'local-api',
      kindLabel: '本地服务',
      model,
      commandSummary: `${meta.name} (${meta.endpoint}) · ${model}`,
    };
  }
  const model = config.model || '默认模型';
  const readonlyFlag = meta.id === 'codex' ? '只读沙盒'
    : meta.id === 'claude' ? '禁工具纯文本'
      : meta.id === 'agy' ? '只读 Plan 模式'
        : '隔离空目录';
  return {
    mode: 'local-agent',
    id: meta.id,
    name: meta.name,
    kind: 'cli',
    kindLabel: `本机 CLI · ${readonlyFlag}`,
    model,
    commandSummary: `${meta.binary}（${readonlyFlag}）${config.model ? ` · ${config.model}` : ''}`,
  };
}

function normalizeAiConfig(raw = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mode = ['local-agent', 'cloud', 'local-api'].includes(input.mode) ? input.mode : DEFAULT_AI_CONFIG.mode;
  const agentId = LOCAL_AGENTS.some(a => a.id === input.agentId) ? input.agentId : DEFAULT_AI_CONFIG.agentId;
  const provider = CLOUD_PROVIDERS.some(p => p.id === input.provider) ? input.provider : DEFAULT_AI_CONFIG.provider;
  const baseUrl = String(input.baseUrl || '').trim().slice(0, 300);
  const model = String(input.model || '').trim().slice(0, 160);
  // Empty means the same model as `model`.
  const translationModel = String(input.translationModel || '').trim().slice(0, 160);
  // Empty means the default of the engine or model.
  const effort = EFFORT_LEVELS.includes(input.effort) ? input.effort : '';
  const translationEffort = EFFORT_LEVELS.includes(input.translationEffort) ? input.translationEffort : '';
  const strategyHubUrl = String(input.strategyHubUrl || DEFAULT_AI_CONFIG.strategyHubUrl).trim().slice(0, 300)
    || DEFAULT_AI_CONFIG.strategyHubUrl;
  return { mode, agentId, provider, baseUrl, model, effort, translationModel, translationEffort, strategyHubUrl };
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function validateEndpointUrl(rawUrl, { allowLoopbackHttp = true } = {}) {
  const text = String(rawUrl || '').trim();
  if (!text || /[\r\n\0]/.test(text)) throw new Error('接口地址无效');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('接口地址格式无效，请填写完整 URL');
  }
  if (parsed.username || parsed.password) throw new Error('接口地址不能包含内嵌账号密码');
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp = allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (!isHttps && !isLocalHttp) {
    throw new Error('仅支持 HTTPS 接口地址（本地服务允许 http://127.0.0.1 或 localhost）');
  }
  parsed.hash = '';
  return parsed.href.replace(/\/+$/, '');
}

function resolveOpenAiEndpoint(baseUrl) {
  const clean = validateEndpointUrl(baseUrl, { allowLoopbackHttp: true });
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return `${clean}/chat/completions`;
}

function buildAugmentedPath({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fsModule = fs,
} = {}) {
  const pathLib = platform === 'win32' ? path.win32 : path.posix;
  const sep = platform === 'win32' ? ';' : ':';
  const rawPath = env.PATH || env.Path || '';
  const entries = rawPath.split(sep).map(s => s.trim()).filter(Boolean);
  const seen = new Set(entries.map(item => (platform === 'win32' ? item.toLowerCase() : item)));
  const append = (dir) => {
    if (!dir) return;
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (!seen.has(key)) {
      seen.add(key);
      entries.push(dir);
    }
  };

  if (platform === 'win32') {
    const appData = env.APPDATA || (homeDir ? pathLib.join(homeDir, 'AppData', 'Roaming') : '');
    const localAppData = env.LOCALAPPDATA || (homeDir ? pathLib.join(homeDir, 'AppData', 'Local') : '');
    const userProfile = env.USERPROFILE || homeDir || '';
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    if (appData) append(pathLib.join(appData, 'npm'));
    if (localAppData) append(pathLib.join(localAppData, 'Programs'));
    if (userProfile) {
      append(pathLib.join(userProfile, '.local', 'bin'));
      append(pathLib.join(userProfile, '.bun', 'bin'));
      append(pathLib.join(userProfile, '.volta', 'bin'));
      append(pathLib.join(userProfile, '.cargo', 'bin'));
    }
    append(pathLib.join(programFiles, 'nodejs'));
  } else {
    append('/opt/homebrew/bin');
    append('/opt/homebrew/sbin');
    append('/usr/local/bin');
    append('/usr/bin');
    if (homeDir) {
      append(pathLib.join(homeDir, '.local', 'bin'));
      append(pathLib.join(homeDir, '.npm-global', 'bin'));
      append(pathLib.join(homeDir, '.volta', 'bin'));
      append(pathLib.join(homeDir, '.bun', 'bin'));
      append(pathLib.join(homeDir, '.cargo', 'bin'));
      // Discover nvm node bin directories (sorted newest first)
      const nvmDir = pathLib.join(homeDir, '.nvm', 'versions', 'node');
      try {
        if (fsModule.existsSync(nvmDir)) {
          const versions = fsModule.readdirSync(nvmDir)
            .filter(name => /^v?\d+\./.test(name))
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
          for (const version of versions.slice(0, 3)) {
            append(pathLib.join(nvmDir, version, 'bin'));
          }
        }
      } catch {}
    }
  }
  return entries.join(sep);
}

function findExecutableInPath(binary, augmentedPath, { platform = process.platform, fsModule = fs } = {}) {
  if (!binary || /[\\/]/.test(binary)) return '';
  const pathLib = platform === 'win32' ? path.win32 : path.posix;
  const sep = platform === 'win32' ? ';' : ':';
  const dirs = String(augmentedPath || '').split(sep).filter(Boolean);
  const candidates = platform === 'win32'
    ? [`${binary}.exe`, `${binary}.cmd`, `${binary}.bat`]
    : [binary];
  for (const dir of dirs) {
    for (const file of candidates) {
      const full = pathLib.join(dir, file);
      try {
        const stat = fsModule.statSync(full);
        if (!stat.isFile()) continue;
        if (platform !== 'win32') {
          fsModule.accessSync(full, fs.constants.X_OK);
        }
        return full;
      } catch {}
    }
  }
  return '';
}

function ensureSandboxCwd(sandboxDir = DEFAULT_SANDBOX_DIR, fsModule = fs) {
  const resolved = path.resolve(sandboxDir);
  fsModule.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  return resolved;
}

function parseNpmCmdShimScript(cmdPath, fsModule = fs) {
  try {
    const content = fsModule.readFileSync(cmdPath, 'utf8');
    const match = content.match(/["']?%(?:~dp0|dp0%)[\\/]([^"'\r\n]+?\.(?:c?js|mjs))["']?/i);
    if (!match?.[1]) return '';
    const rel = match[1].replace(/[\\/]+/g, path.win32.sep);
    const scriptPath = path.win32.join(path.win32.dirname(cmdPath), rel);
    return fsModule.statSync(scriptPath).isFile() ? scriptPath : '';
  } catch {
    return '';
  }
}

function resolveCliCommand(executablePath, args, {
  platform = process.platform,
  augmentedPath = '',
  env = process.env,
  fsModule = fs,
} = {}) {
  const safeArgs = Array.isArray(args) ? args.map(String) : [];
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(String(executablePath || ''))) {
    return { command: executablePath, args: safeArgs };
  }
  const scriptPath = parseNpmCmdShimScript(executablePath, fsModule);
  if (scriptPath) {
    const bundledNode = path.win32.join(path.win32.dirname(executablePath), 'node.exe');
    let nodeBin = '';
    try {
      if (fsModule.statSync(bundledNode).isFile()) nodeBin = bundledNode;
    } catch {}
    if (!nodeBin) {
      nodeBin = findExecutableInPath('node', augmentedPath, { platform: 'win32', fsModule });
    }
    if (nodeBin) {
      return { command: nodeBin, args: [scriptPath, ...safeArgs] };
    }
  }
  if (safeArgs.some(arg => /[\r\n\0&|<>^%!"]/.test(arg))) {
    throw new Error('Windows 批处理包装脚本不支持在命令行直接传递多行提示词，请改用支持标准输入的 Agent 或云端 API');
  }
  const comspec = String(env.ComSpec || env.COMSPEC || 'cmd.exe').trim() || 'cmd.exe';
  return { command: comspec, args: ['/d', '/c', executablePath, ...safeArgs] };
}

function execCli(executablePath, args, {
  execFile = childProcess.execFile,
  env,
  cwd,
  platform = process.platform,
  augmentedPath = '',
  fsModule = fs,
  timeoutMs = 2500,
  maxBuffer = 64 * 1024,
} = {}) {
  return new Promise((resolve, reject) => {
    const resolved = resolveCliCommand(executablePath, args, { platform, augmentedPath, env, fsModule });
    execFile(resolved.command, resolved.args, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      shell: false,
    }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve(String(stdout || stderr || ''));
    });
  });
}

async function probeCliVersion(executablePath, versionArgs, options) {
  try {
    const raw = await execCli(executablePath, versionArgs || ['--version'], options);
    const firstLine = raw.split(/\r?\n/).find(line => line.trim()) || '';
    return firstLine.trim().slice(0, 80);
  } catch {
    return '';
  }
}

// Returns [{ id, label, loaded }]. Throws if the server does not answer.
// Ollama reports off and on as false and true. Both servers call "off" "none" in requests.
function localEfforts(values) {
  const names = { false: 'none', off: 'none', true: 'on' };
  const levels = sortEfforts((Array.isArray(values) ? values : []).map(value => names[value] || value));
  const named = levels.filter(level => level !== 'on');
  const efforts = named.some(level => level !== 'none') ? named : levels;
  return efforts.length > 1 ? efforts : [];
}

// Ollama gives the levels of one model at a time.
async function addOllamaEfforts(agent, models, post) {
  return Promise.all(models.map(async (model) => {
    const res = await post(`${agent.endpoint}/api/show`, { model: model.id }, {
      timeout: 5000, maxContentLength: MAX_RESPONSE_BYTES, proxy: false,
    }).catch(() => null);
    return { ...model, efforts: localEfforts(res?.data?.thinking?.values) };
  }));
}

async function listLocalApiModels(agent, { request = axios.get, timeoutMs = 1800 } = {}) {
  const get = async (route) => {
    const res = await request(`${agent.endpoint}${route}`, {
      timeout: timeoutMs,
      maxContentLength: MAX_RESPONSE_BYTES,
      proxy: false,
    });
    return res?.data;
  };
  const clean = list => list.filter(item => item.id).slice(0, MAX_LISTED_MODELS);

  if (agent.id === 'ollama') {
    const [tags, running] = await Promise.all([get('/api/tags'), get('/api/ps').catch(() => null)]);
    const names = data => (Array.isArray(data?.models) ? data.models.map(m => String(m?.name || '').trim()) : []);
    const loaded = new Set(names(running));
    return clean(names(tags).map(id => ({ id, label: id, loaded: loaded.has(id) })));
  }

  // LM Studio 0.4 and later reports the model type and load state. Older versions only have /v1/models.
  const native = await get('/api/v1/models').catch(() => null);
  if (Array.isArray(native?.models)) {
    return clean(native.models.filter(m => m?.type === 'llm').map(m => ({
      id: String(m.key || '').trim(),
      label: String(m.display_name || m.key || '').trim(),
      loaded: Array.isArray(m.loaded_instances) && m.loaded_instances.length > 0,
      efforts: localEfforts(m.capabilities?.reasoning?.allowed_options),
    })));
  }
  const compatible = await get('/v1/models');
  return clean((Array.isArray(compatible?.data) ? compatible.data : [])
    .map(m => String(m?.id || '').trim())
    .filter(id => !id.startsWith('text-embedding-'))
    .map(id => ({ id, label: id, loaded: false })));
}

// Loads an installed model into memory, so the first request does not have to wait for it.
async function loadLocalModel(agentId, model, { request = axios.get, post = axios.post, timeoutMs = 300000 } = {}) {
  const agent = LOCAL_AGENTS.find(item => item.id === agentId && item.kind === 'local-api');
  if (!agent) throw new Error(`不支持的本机 Agent: ${agentId}`);
  const installed = (await listLocalApiModels(agent, { request, timeoutMs: 5000 })).find(m => m.id === model);
  if (!installed) throw new Error('未找到该模型，请重新检测引擎');
  // LM Studio would start a second copy of a model that is already loaded.
  if (installed.loaded) return;
  const route = agent.id === 'ollama' ? '/api/generate' : '/api/v1/models/load';
  try {
    await post(`${agent.endpoint}${route}`, { model }, {
      timeout: timeoutMs,
      maxContentLength: MAX_RESPONSE_BYTES,
      proxy: false,
    });
  } catch (error) {
    const detail = error?.response?.data?.error;
    throw new Error(detail?.message || (typeof detail === 'string' && detail) || error?.message || '载入模型失败');
  }
}

// Tells a stopped server from one that is not installed.
function isLocalServerInstalled(agent, { augmentedPath, env, platform, homeDir, fsModule }) {
  const pathLib = platform === 'win32' ? path.win32 : path.posix;
  const sep = platform === 'win32' ? ';' : ':';
  // LM Studio puts its command here, which is not always on PATH.
  const searchPath = [augmentedPath, pathLib.join(homeDir, '.lmstudio', 'bin')].join(sep);
  if (findExecutableInPath(agent.binary, searchPath, { platform, fsModule })) return true;
  const apps = {
    darwin: ['/Applications', pathLib.join(homeDir, 'Applications')].map(dir => pathLib.join(dir, `${agent.appName}.app`)),
    win32: [pathLib.join(env.LOCALAPPDATA || pathLib.join(homeDir, 'AppData', 'Local'), 'Programs', agent.appName)],
  }[platform] || [];
  return apps.some(app => fsModule.existsSync(app));
}

async function probeLocalApiAgent(agent, { request = axios.get, timeoutMs = 1800, ...system } = {}) {
  const base = { id: agent.id, name: agent.name, kind: agent.kind, executablePath: '', endpoint: agent.endpoint };
  try {
    const models = (await listLocalApiModels(agent, { request, timeoutMs })).map(m => m.id);
    return {
      ...base,
      installed: true,
      status: 'ready',
      version: models.length ? `${models.length} 个模型` : '运行中',
      models,
    };
  } catch {
    const installed = isLocalServerInstalled(agent, system);
    return { ...base, installed, status: installed ? 'offline' : 'not_installed', version: '', models: [] };
  }
}

const CLI_MODEL_LISTS = Object.freeze({
  codex: {
    args: ['debug', 'models'],
    parse: text => (JSON.parse(text).models || [])
      .filter(m => m?.visibility === 'list')
      .map(m => ({
        id: String(m.slug || ''),
        label: String(m.display_name || m.slug || ''),
        description: String(m.description || ''),
        efforts: sortEfforts((m.supported_reasoning_levels || []).map(level => level?.effort)),
      })),
  },
  agy: {
    args: ['models'],
    // Each level is its own line: "name-low<tab>Name (Low)". Group them into one model with levels.
    parse: (text) => {
      const models = new Map();
      for (const line of text.split(/\r?\n/).filter(item => item.includes('\t'))) {
        const [fullId, fullLabel] = line.split('\t').map(part => part.trim());
        // Both columns must name the level. Models with a fixed budget have no level.
        const named = fullLabel?.match(/\(([^()]+)\)$/)?.[1].toLowerCase();
        const level = EFFORT_LEVELS.find(item => item === named && fullId.endsWith(`-${item}`));
        const id = level ? fullId.slice(0, -level.length - 1) : fullId;
        const label = level ? fullLabel.replace(/\s*\([^()]*\)$/, '') : fullLabel;
        const model = models.get(id) || { id, label: label || id, efforts: [] };
        if (level) model.efforts = sortEfforts([...model.efforts, level]);
        models.set(id, model);
      }
      return [...models.values()];
    },
  },
  opencode: {
    args: ['models', '--verbose'],
    // Each "provider/model" line is followed by a JSON object.
    parse: text => text.split(/^(?=[\w.-]+\/\S+\s*$)/m).filter(block => block.includes('{')).map((block) => {
      const id = block.slice(0, block.indexOf('\n')).trim();
      const details = JSON.parse(block.slice(block.indexOf('{')));
      return { id, label: String(details.name || id), efforts: sortEfforts(Object.keys(details.variants || {})) };
    }),
  },
});
// These names always point to the latest version of each model.
const CLAUDE_MODELS = Object.freeze([
  { id: 'opus', label: 'Opus', description: '适合复杂工作和日常任务' },
  { id: 'sonnet', label: 'Sonnet', description: '处理较简单的任务最高效' },
  { id: 'fable', label: 'Fable', description: '适合最困难的问题' },
  { id: 'haiku', label: 'Haiku', description: '最快，适合简短回答' },
].map(model => ({ ...model, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] })));

// OpenRouter: null means every level, a missing list means no choice, mandatory means "none" is rejected.
function openRouterEfforts(reasoning) {
  if (reasoning?.supported_efforts === undefined) return [];
  return sortEfforts(reasoning.supported_efforts || EFFORT_LEVELS)
    .filter(level => level !== 'on' && (level !== 'none' || !reasoning.mandatory));
}

// OpenRouter publishes the supported levels of every model. The list needs no API key.
async function listOpenRouterModels({ request = axios.get } = {}) {
  const preset = getProviderPreset('openrouter');
  const res = await request(`${preset.baseUrl}/models`, { timeout: 15000, maxContentLength: 8 * 1024 * 1024 });
  const models = (Array.isArray(res?.data?.data) ? res.data.data : [])
    .filter(m => m?.id && !m.id.endsWith(':batch') && (m.architecture?.output_modalities || ['text']).includes('text'))
    .map(m => ({ id: m.id, label: String(m.name || m.id), efforts: openRouterEfforts(m.reasoning) }));
  const presets = preset.models.map(id => models.find(m => m.id === id)).filter(Boolean);
  return [...presets, ...models.filter(m => !presets.includes(m))];
}

async function listAgentModels(agentId, {
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fsModule = fs,
  execFile = childProcess.execFile,
  request = axios.get,
  post = axios.post,
  sandboxDir = DEFAULT_SANDBOX_DIR,
} = {}) {
  const agent = LOCAL_AGENTS.find(item => item.id === agentId);
  if (!agent) throw new Error(`不支持的本机 Agent: ${agentId}`);
  if (agent.kind === 'local-api') {
    const models = await listLocalApiModels(agent, { request, timeoutMs: 5000 });
    return agentId === 'ollama' ? addOllamaEfforts(agent, models, post) : models;
  }
  if (agentId === 'claude') return CLAUDE_MODELS;
  const source = CLI_MODEL_LISTS[agentId];
  if (!source) return [];

  const augmentedPath = buildAugmentedPath({ env, platform, homeDir, fsModule });
  const executablePath = findExecutableInPath(agent.binary, augmentedPath, { platform, fsModule });
  if (!executablePath) throw new Error(`未检测到本机 ${agent.name} 可执行文件`);
  const childEnv = { ...env, PATH: augmentedPath };
  if (platform === 'win32') childEnv.Path = augmentedPath;
  const run = () => execCli(executablePath, source.args, {
    execFile,
    env: childEnv,
    cwd: ensureSandboxCwd(sandboxDir, fsModule),
    platform,
    augmentedPath,
    fsModule,
    timeoutMs: 20000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const text = await run().catch(async (error) => {
    // OpenCode cannot run two commands at the same moment.
    if (!/database is locked/.test(error?.message)) throw error;
    await new Promise(resolve => setTimeout(resolve, 500));
    return run();
  });
  return source.parse(text).filter(m => CLI_MODEL_NAME.test(m.id)).slice(0, MAX_LISTED_MODELS);
}

async function detectLocalAgents({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fsModule = fs,
  execFile = childProcess.execFile,
  request = axios.get,
  sandboxDir = DEFAULT_SANDBOX_DIR,
} = {}) {
  const augmentedPath = buildAugmentedPath({ env, platform, homeDir, fsModule });
  const childEnv = { ...env, PATH: augmentedPath };
  if (platform === 'win32') childEnv.Path = augmentedPath;
  const cwd = ensureSandboxCwd(sandboxDir, fsModule);

  return Promise.all(LOCAL_AGENTS.map(async (agent) => {
    if (agent.kind === 'local-api') {
      return probeLocalApiAgent(agent, { request, augmentedPath, env, platform, homeDir, fsModule });
    }
    const executablePath = findExecutableInPath(agent.binary, augmentedPath, { platform, fsModule });
    if (!executablePath) {
      return {
        id: agent.id,
        name: agent.name,
        kind: agent.kind,
        installed: false,
        status: 'not_installed',
        version: '',
        executablePath: '',
        endpoint: '',
        models: [],
      };
    }
    const version = await probeCliVersion(executablePath, agent.versionArgs, {
      execFile,
      env: childEnv,
      cwd,
      platform,
      augmentedPath,
      fsModule,
    });
    return {
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      installed: true,
      status: 'ready',
      version,
      executablePath,
      endpoint: '',
      models: [],
    };
  }));
}

function buildCliInvocation(agentId, promptText, { model = '', effort = '', plainText = false } = {}) {
  const cleanPrompt = String(promptText || '');
  const cleanModel = String(model || '').trim();
  if (cleanModel && !CLI_MODEL_NAME.test(cleanModel)) {
    throw new Error('模型名称包含不受支持的字符');
  }
  const level = EFFORT_LEVELS.includes(effort) ? effort : '';
  switch (agentId) {
    case 'codex':
      return {
        args: [
          'exec',
          '--sandbox', 'read-only',
          '--skip-git-repo-check',
          ...(cleanModel ? ['-m', cleanModel] : []),
          ...(level ? ['-c', `model_reasoning_effort=${level}`] : []),
          '-',
        ],
        stdin: cleanPrompt,
      };
    case 'claude':
      return {
        args: [
          '-p',
          '--tools', '',
          '--output-format', 'text',
          ...(cleanModel ? ['--model', cleanModel] : []),
          ...(level ? ['--effort', level] : []),
        ],
        stdin: cleanPrompt,
      };
    case 'agy':
      return {
        // --print takes the prompt as its value. --disable-slash-commands would turn plan mode off.
        args: [
          '--mode', 'plan',
          '--output-format', 'text',
          // With a model, the level is part of the listed name. Without one, it applies to the default model.
          ...(cleanModel ? ['--model', level ? `${cleanModel}-${level}` : cleanModel] : []),
          ...(level && !cleanModel ? ['--effort', level] : []),
          `--print=${cleanPrompt}`,
        ],
        stdin: null,
      };
    case 'gemini':
      return {
        args: [
          ...(cleanModel ? ['-m', cleanModel] : []),
          '-p',
          plainText
            ? '请仅输出上述要求的文本，不要执行任何文件或命令操作。'
            : '请严格仅输出符合上述要求的纯 JSON，不要执行任何文件或命令操作。',
        ],
        stdin: cleanPrompt,
      };
    case 'opencode':
      return {
        args: [
          'run',
          ...(cleanModel ? ['-m', cleanModel] : []),
          ...(level ? ['--variant', level] : []),
          cleanPrompt,
        ],
        stdin: null,
        env: { OPENCODE_PERMISSION },
      };
    default:
      throw new Error(`不支持的本机 CLI Agent: ${agentId}`);
  }
}

function runCliAgent({
  agentId,
  executablePath,
  promptText,
  model = '',
  effort = '',
  plainText = false,
  timeoutMs = 60000,
  signal,
  onOutputBytes,
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fsModule = fs,
  spawn = childProcess.spawn,
  sandboxDir = DEFAULT_SANDBOX_DIR,
}) {
  const augmentedPath = buildAugmentedPath({ env, platform, homeDir, fsModule });
  const resolvedPath = executablePath || findExecutableInPath(getLocalAgentMeta(agentId).binary, augmentedPath, { platform, fsModule });
  if (!resolvedPath) {
    return Promise.reject(new Error(`未检测到本机 ${getLocalAgentMeta(agentId).name}，请先安装或在「AI 与 Agent 引擎」中选择其他引擎`));
  }
  const cwd = ensureSandboxCwd(sandboxDir, fsModule);
  const invocation = buildCliInvocation(agentId, promptText, { model, effort, plainText });
  const childEnv = { ...env, ...invocation.env, PATH: augmentedPath };
  if (platform === 'win32') childEnv.Path = augmentedPath;
  const resolvedCommand = resolveCliCommand(resolvedPath, invocation.args, {
    platform,
    augmentedPath,
    env: childEnv,
    fsModule,
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;

    const child = spawn(resolvedCommand.command, resolvedCommand.args, {
      cwd,
      env: childEnv,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };
    const finish = (err, text) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(text);
    };

    const killChild = () => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1000).unref?.();
    };

    const onAbort = () => {
      killChild();
      finish(Object.assign(new Error('AI 诊断已取消'), { code: 'ABORT_ERR' }));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      killChild();
      finish(Object.assign(new Error(`${getLocalAgentMeta(agentId).name} 响应超时`), { code: 'ETIMEDOUT' }));
    }, Math.max(5000, Number(timeoutMs) || 60000));
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      if (stdoutBytes >= MAX_CLI_STDOUT_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const slice = buf.subarray(0, MAX_CLI_STDOUT_BYTES - stdoutBytes);
      stdoutBytes += slice.length;
      stdout += slice.toString('utf8');
      try { onOutputBytes?.(stdoutBytes); } catch {}
    });
    child.stderr?.on('data', (chunk) => {
      if (stderrBytes >= 64 * 1024) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const slice = buf.subarray(0, 64 * 1024 - stderrBytes);
      stderrBytes += slice.length;
      stderr += slice.toString('utf8');
    });
    child.on('error', (error) => {
      finish(new Error(redactSecrets(error?.message || '无法启动本机 Agent')));
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code === 0 && stdout.trim()) {
        finish(null, stdout.trim());
        return;
      }
      const detail = redactSecrets(stderr.trim() || stdout.trim() || `退出码 ${code}`);
      finish(new Error(`${getLocalAgentMeta(agentId).name} 执行失败：${detail.slice(0, 240)}`));
    });

    try {
      if (invocation.stdin != null) {
        child.stdin?.write(invocation.stdin);
      }
      child.stdin?.end();
    } catch {}
  });
}

async function callOpenAiCompatible({
  baseUrl,
  apiKey = '',
  model,
  effort = '',
  messages,
  timeoutMs = 45000,
  signal,
  request = axios.post,
  extraHeaders = {},
}) {
  const endpoint = resolveOpenAiEndpoint(baseUrl);
  const resolvedModel = String(model || '').trim();
  if (!resolvedModel) throw new Error('请填写模型名称');
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...extraHeaders,
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const startedAt = Date.now();
  try {
    const response = await request(endpoint, {
      model: resolvedModel,
      messages,
      // Models with effort levels often reject a custom temperature.
      // Local servers do not accept "on", but any level turns reasoning on.
      ...(effort ? { reasoning_effort: effort === 'on' ? 'medium' : effort } : { temperature: 0.2 }),
    }, {
      headers,
      timeout: Math.max(3000, Number(timeoutMs) || 45000),
      maxContentLength: MAX_RESPONSE_BYTES,
      maxBodyLength: MAX_RESPONSE_BYTES,
      signal,
      ...(isLoopbackHost(new URL(endpoint).hostname) ? { proxy: false } : {}),
    });
    const data = typeof response?.data === 'string' ? JSON.parse(response.data) : response?.data;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('模型未返回有效文本内容');
    }
    return {
      text: content.trim(),
      model: String(data?.model || resolvedModel),
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    const status = Number(error?.response?.status || 0);
    const apiMsg = error?.response?.data?.error?.message || error?.response?.data?.message || error?.message || 'AI 接口请求失败';
    const prefix = status ? `HTTP ${status}：` : '';
    throw new Error(redactSecrets(`${prefix}${apiMsg}`, [apiKey]));
  }
}

async function runDiagnosticsPrompt({
  engineConfig,
  apiKey = '',
  systemPrompt = '',
  userPrompt = '',
  messages = null,
  promptPayload = null,
  plainText = false,
  signal,
  timeoutMs = 60000,
  onOutputBytes,
  deps = {},
}) {
  const config = normalizeAiConfig(engineConfig);
  const fullUserPrompt = userPrompt || (promptPayload ? JSON.stringify(promptPayload, null, 2) : '');
  const normalizedMessages = Array.isArray(messages) && messages.length > 0
    ? [
      ...(systemPrompt && messages[0]?.role !== 'system' ? [{ role: 'system', content: systemPrompt }] : []),
      ...messages.map(m => ({ role: String(m?.role || 'user'), content: String(m?.content || '') })),
    ]
    : [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      { role: 'user', content: fullUserPrompt },
    ];
  const combinedPrompt = Array.isArray(messages) && messages.length > 0
    ? normalizedMessages.map(m => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n')
    : (systemPrompt ? `${systemPrompt}\n\n${fullUserPrompt}` : fullUserPrompt);

  if (config.mode === 'local-agent') {
    const meta = getLocalAgentMeta(config.agentId);
    if (meta.kind === 'local-api') {
      const endpointBase = meta.id === 'ollama' ? `${meta.endpoint}/v1` : `${meta.endpoint}/v1`;
      const model = config.model || meta.defaultModel;
      return callOpenAiCompatible({
        baseUrl: endpointBase,
        apiKey: '',
        model,
        effort: config.effort,
        messages: normalizedMessages,
        timeoutMs,
        signal,
        request: deps.post || axios.post,
      }).catch((error) => {
        throw /ECONNREFUSED/.test(error?.message) ? new Error(`${meta.name} 本地服务未启动（${meta.endpoint}）`) : error;
      });
    }
    const startedAt = Date.now();
    const text = await runCliAgent({
      agentId: config.agentId,
      executablePath: engineConfig?.executablePath || '',
      promptText: combinedPrompt,
      model: config.model,
      effort: config.effort,
      plainText,
      timeoutMs,
      signal,
      onOutputBytes,
      env: deps.env,
      platform: deps.platform,
      homeDir: deps.homeDir,
      fsModule: deps.fsModule,
      spawn: deps.spawn,
      sandboxDir: deps.sandboxDir,
    });
    return { text, model: config.model || meta.name, elapsedMs: Date.now() - startedAt };
  }

  if (config.mode === 'local-api') {
    const meta = getLocalAgentMeta(config.agentId === 'lmstudio' ? 'lmstudio' : 'ollama');
    const baseUrl = config.baseUrl || `${meta.endpoint}/v1`;
    const model = config.model || meta.defaultModel;
    return callOpenAiCompatible({
      baseUrl,
      apiKey: '',
      model,
      effort: config.effort,
      messages: normalizedMessages,
      timeoutMs,
      signal,
      request: deps.post || axios.post,
    });
  }

  const preset = getProviderPreset(config.provider);
  const baseUrl = config.provider === 'custom' ? config.baseUrl : (config.baseUrl || preset.baseUrl);
  const model = config.model || preset.defaultModel;
  if (!baseUrl) throw new Error('请填写自定义兼容接口的 Base URL');
  if (!apiKey && !isLoopbackHost(new URL(validateEndpointUrl(baseUrl)).hostname)) {
    throw new Error('请先填写云端 API Key');
  }
  return callOpenAiCompatible({
    baseUrl,
    apiKey,
    model,
    effort: config.effort,
    messages: normalizedMessages,
    timeoutMs,
    signal,
    request: deps.post || axios.post,
  });
}

async function testEngineConnection(engineConfig, { apiKey = '', deps = {} } = {}) {
  const config = normalizeAiConfig(engineConfig);
  const startedAt = Date.now();
  try {
    if (config.mode === 'local-agent') {
      const agents = await detectLocalAgents(deps);
      const found = agents.find(item => item.id === config.agentId);
      if (!found || !found.installed || found.status !== 'ready') {
        return {
          ok: false,
          elapsedMs: Date.now() - startedAt,
          error: found?.kind === 'local-api'
            ? (found.installed
              ? `${found.name} 本地服务未启动（${found.endpoint}）`
              : `未检测到本机 ${found.name}，请先安装或在「AI 与 Agent 引擎」中选择其他引擎`)
            : `未检测到本机 ${getLocalAgentMeta(config.agentId).name} 可执行文件`,
        };
      }
      return {
        ok: true,
        elapsedMs: Date.now() - startedAt,
        provider: found.name,
        model: found.version || found.models?.[0] || '已就绪',
        detail: found.kind === 'local-api'
          ? `${found.name} 在线（${found.models?.length || 0} 个模型）`
          : `${found.name} 已就绪${found.version ? `（${found.version}）` : ''}`,
      };
    }

    const ping = engineConfig => runDiagnosticsPrompt({
      engineConfig,
      apiKey,
      systemPrompt: 'Reply with OK only.',
      userPrompt: 'ping',
      timeoutMs: engineConfig.effort ? 45000 : 15000,
      deps,
    });
    const res = await ping(config);
    const { translationModel, translationEffort } = config;
    if (translationModel && (translationModel !== config.model || translationEffort !== config.effort)) {
      await ping({ ...config, model: translationModel, effort: translationEffort }).catch((error) => {
        throw new Error(`翻译模型测试失败：${error?.message || ''}`);
      });
    }
    return {
      ok: true,
      elapsedMs: res.elapsedMs || (Date.now() - startedAt),
      provider: config.mode === 'local-api' ? getLocalAgentMeta(config.agentId).name : getProviderPreset(config.provider).name,
      model: res.model,
      detail: `连接成功（${res.model}，耗时 ${res.elapsedMs || (Date.now() - startedAt)}ms）`,
    };
  } catch (error) {
    return {
      ok: false,
      elapsedMs: Date.now() - startedAt,
      error: redactSecrets(error?.message || '引擎连接测试失败', [apiKey]),
    };
  }
}

module.exports = {
  LOCAL_AGENTS,
  CLOUD_PROVIDERS,
  DEFAULT_AI_CONFIG,
  DEFAULT_SANDBOX_DIR,
  redactSecrets,
  getProviderPreset,
  getLocalAgentMeta,
  describeEngine,
  normalizeAiConfig,
  validateEndpointUrl,
  resolveOpenAiEndpoint,
  buildAugmentedPath,
  findExecutableInPath,
  ensureSandboxCwd,
  detectLocalAgents,
  listAgentModels,
  listOpenRouterModels,
  loadLocalModel,
  buildCliInvocation,
  runCliAgent,
  callOpenAiCompatible,
  runDiagnosticsPrompt,
  testEngineConnection,
};
