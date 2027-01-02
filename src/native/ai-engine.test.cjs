const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const aiEngine = require('./ai-engine');
const store = require('../store');

test('buildAugmentedPath adds macOS/Linux and Windows common CLI paths including nvm', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-path-'));
  try {
    const nvmV22 = path.join(dir, '.nvm', 'versions', 'node', 'v22.14.0', 'bin');
    fs.mkdirSync(nvmV22, { recursive: true });
    const posixPath = aiEngine.buildAugmentedPath({
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      homeDir: dir,
    });
    assert.ok(posixPath.includes('/opt/homebrew/bin'));
    assert.ok(posixPath.includes('/usr/local/bin'));
    assert.ok(posixPath.includes(path.join(dir, '.local', 'bin')));
    assert.ok(posixPath.includes(path.join(dir, '.bun', 'bin')));
    assert.ok(posixPath.includes(nvmV22));

    const winPath = aiEngine.buildAugmentedPath({
      env: { PATH: 'C:\\Windows\\System32', APPDATA: 'C:\\Users\\demo\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', USERPROFILE: 'C:\\Users\\demo' },
      platform: 'win32',
      homeDir: 'C:\\Users\\demo',
    });
    assert.ok(winPath.includes('AppData\\Roaming\\npm') || winPath.includes('AppData/Roaming/npm'));
    assert.ok(winPath.includes('AppData\\Local\\Programs') || winPath.includes('AppData/Local/Programs'));
    assert.ok(winPath.includes('.local\\bin') || winPath.includes('.local/bin'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('detectLocalAgents finds installed CLI and probes local Ollama/LM Studio endpoints', async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-bin-'));
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-sandbox-'));
  try {
    const fakeCodex = path.join(binDir, 'codex');
    fs.writeFileSync(fakeCodex, '#!/bin/sh\necho codex 0.1.0\n', { mode: 0o755 });
    const agents = await aiEngine.detectLocalAgents({
      env: { PATH: binDir },
      platform: 'darwin',
      homeDir: binDir,
      sandboxDir,
      execFile: (exe, args, opts, cb) => {
        assert.equal(opts.shell, false);
        assert.equal(opts.cwd, sandboxDir);
        cb(null, 'codex-cli 0.99.0\n', '');
      },
      request: async (url) => {
        if (url.includes('11434/api/tags')) return { data: { models: [{ name: 'qwen2.5:7b' }] } };
        throw new Error('ECONNREFUSED');
      },
    });
    const codex = agents.find(a => a.id === 'codex');
    assert.equal(codex.installed, true);
    assert.equal(codex.status, 'ready');
    assert.equal(codex.version, 'codex-cli 0.99.0');
    assert.equal(codex.executablePath, fakeCodex);

    const ollama = agents.find(a => a.id === 'ollama');
    assert.equal(ollama.installed, true);
    assert.equal(ollama.status, 'ready');
    assert.deepEqual(ollama.models, ['qwen2.5:7b']);

    const lmstudio = agents.find(a => a.id === 'lmstudio');
    assert.notEqual(lmstudio.status, 'ready');
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
});

test('CLI agent execution enforces read-only flags, empty sandbox cwd, shell=false, and rejects bad model names', async () => {
  const codexInv = aiEngine.buildCliInvocation('codex', 'diagnose json');
  assert.ok(codexInv.args.includes('--sandbox'));
  assert.ok(codexInv.args.includes('read-only'));
  assert.equal(codexInv.stdin, 'diagnose json');

  const claudeInv = aiEngine.buildCliInvocation('claude', 'diagnose json');
  assert.ok(claudeInv.args.includes('--tools'));
  assert.equal(claudeInv.args[claudeInv.args.indexOf('--tools') + 1], '');

  const agyInv = aiEngine.buildCliInvocation('agy', 'diagnose json');
  assert.deepEqual(agyInv.args, ['--mode', 'plan', '--output-format', 'text', '--print=diagnose json']);

  assert.throws(() => aiEngine.buildCliInvocation('codex', 'hi', { model: 'bad;rm -rf /' }), /不受支持的字符/);

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-run-'));
  try {
    let captured = null;
    const output = await aiEngine.runCliAgent({
      agentId: 'codex',
      executablePath: '/usr/local/bin/codex',
      promptText: 'test prompt',
      sandboxDir,
      spawn: (exe, args, opts) => {
        captured = { exe, args, opts, stdinData: '' };
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdin = {
          write: (chunk) => { captured.stdinData += String(chunk); },
          end: () => {
            process.nextTick(() => {
              child.stdout.emit('data', Buffer.from('{"diagnosis":"ok","suggestions":[],"candidateRoutes":[]}'));
              child.emit('close', 0);
            });
          },
        };
        child.kill = () => {};
        return child;
      },
    });
    assert.equal(captured.opts.shell, false);
    assert.equal(captured.opts.cwd, sandboxDir);
    assert.equal(captured.stdinData, 'test prompt');
    assert.match(output, /"diagnosis":"ok"/);
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
});

test('OpenAI-compatible API validates endpoint URLs and redacts API keys from errors', async () => {
  assert.throws(() => aiEngine.validateEndpointUrl('http://api.example.com/v1'), /HTTPS/);
  assert.throws(() => aiEngine.validateEndpointUrl('https://user:pass@api.example.com/v1'), /内嵌账号密码/);
  assert.equal(aiEngine.resolveOpenAiEndpoint('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(aiEngine.resolveOpenAiEndpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');

  const secretKey = 'sk-live-supersecret987654321';
  const okRes = await aiEngine.callOpenAiCompatible({
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: secretKey,
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'ping' }],
    request: async (url, body, opts) => {
      assert.equal(url, 'https://api.deepseek.com/v1/chat/completions');
      assert.equal(opts.headers.Authorization, `Bearer ${secretKey}`);
      assert.equal(body.model, 'deepseek-chat');
      return { data: { model: 'deepseek-chat', choices: [{ message: { content: 'OK' } }] } };
    },
  });
  assert.equal(okRes.text, 'OK');

  await assert.rejects(
    aiEngine.callOpenAiCompatible({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: secretKey,
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'ping' }],
      request: async () => {
        const err = new Error(`Request failed with Authorization Bearer ${secretKey} and ${secretKey}`);
        err.response = { status: 401, data: { error: { message: `Invalid key ${secretKey}` } } };
        throw err;
      },
    }),
    (err) => {
      assert.ok(!err.message.includes(secretKey), `API key leaked: ${err.message}`);
      assert.match(err.message, /HTTP 401/);
      return true;
    },
  );
});

test('store encrypts AI API key via safeStorage and isolates aiConfig from saveSettings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-store-'));
  const filePath = path.join(dir, 'data.json');
  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (text) => Buffer.from(`ENC:${text}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('bad cipher');
      return s.slice(4);
    },
  };
  try {
    store.init(filePath, { safeStorage: fakeSafeStorage });
    store.saveAiConfig({ mode: 'cloud', provider: 'deepseek', api_key: 'sk-secret-abc123456' });

    const diskRaw = fs.readFileSync(filePath, 'utf8');
    assert.ok(!diskRaw.includes('sk-secret-abc123456'), 'plaintext API key must never be written to disk');
    assert.ok(JSON.parse(diskRaw).aiConfig.ai_api_keys.deepseek.ciphertext);

    const publicCfg = store.getAiConfig();
    assert.equal(publicCfg.api_key_set, true);
    assert.equal(Object.hasOwn(publicCfg, 'api_key'), false);

    // Normal saveSettings must not wipe aiConfig or localStrategyOverride
    store.saveLocalStrategyOverride({ source: 'ai-heal', label: 'test', policy: { revision: 2, routes: [{ id: 'video_tab', order: 1 }] } });
    store.saveSettings({ download_quality: '1080p' });

    // Re-init from disk and verify decryption round-trip
    store.init(filePath, { safeStorage: fakeSafeStorage });
    assert.equal(store.getAiConfig({ includeSecret: true }).api_key, 'sk-secret-abc123456');
    assert.equal(store.getLocalStrategyOverride()?.source, 'ai-heal');

    // Clear API key
    store.saveAiConfig({}, { clearApiKey: true });
    assert.equal(store.getAiConfig().api_key_set, false);
    assert.equal(store.getAiConfig({ includeSecret: true }).api_key, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (text) => Buffer.from(`ENC:${text}`, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').slice(4),
  };
}

function withStoreFile(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-keys-'));
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  let result;
  try { result = run(path.join(dir, 'data.json')); } catch (error) { done(); throw error; }
  return result?.finally ? result.finally(done) : done();
}

const OPENROUTER_URL = 'https://openrouter.ai/api/v1';

test('each cloud provider keeps its own API key, address and model', () => withStoreFile((file) => {
  store.init(file, { safeStorage: fakeStorage() });
  store.saveAiConfig({ mode: 'cloud', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', api_key: 'key-deepseek' });
  store.saveAiConfig({ mode: 'cloud', provider: 'openrouter', baseUrl: OPENROUTER_URL, model: 'vendor/model', effort: 'high', translationModel: 'vendor/small', translationEffort: 'low', api_key: 'key-openrouter' });
  store.init(file, { safeStorage: fakeStorage() });

  assert.equal(store.getAiApiKey({ provider: 'deepseek' }), 'key-deepseek');
  assert.equal(store.getAiApiKey({ provider: 'openrouter' }), 'key-openrouter');
  assert.equal(store.getAiApiKey({ provider: 'moonshot' }), '');
  assert.deepEqual(store.getAiConfig().saved_keys, {
    deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', effort: '', translationModel: '', translationEffort: '' },
    openrouter: { baseUrl: OPENROUTER_URL, model: 'vendor/model', effort: 'high', translationModel: 'vendor/small', translationEffort: 'low' },
  });
  assert.ok(!JSON.stringify(store.getAiConfig()).includes('ciphertext'));

  // A provider without a key is not shown as ready because of another provider's key.
  assert.equal(store.saveAiConfig({ mode: 'cloud', provider: 'moonshot' }).api_key_set, false);

  // Selecting a local engine must not overwrite the saved cloud model.
  store.saveAiConfig({ mode: 'local-agent', provider: 'openrouter', baseUrl: OPENROUTER_URL, model: 'local-model' });
  assert.equal(store.getAiConfig().saved_keys.openrouter.model, 'vendor/model');

  store.saveAiConfig({}, { clearApiKey: true, clearProvider: 'deepseek' });
  assert.equal(store.getAiApiKey({ provider: 'deepseek' }), '');
  assert.equal(store.getAiApiKey({ provider: 'openrouter' }), 'key-openrouter');
}));

test('each local engine keeps its own diagnosis and translation model', () => withStoreFile((file) => {
  store.init(file, { safeStorage: fakeStorage() });
  const save = config => store.saveAiConfig(aiEngine.normalizeAiConfig({ mode: 'local-agent', ...config }));
  save({ agentId: 'claude', model: 'sonnet', effort: 'high', translationModel: 'haiku', translationEffort: 'bad value' });
  save({ agentId: 'lmstudio', model: 'big-model' });
  store.init(file, { safeStorage: fakeStorage() });
  const config = store.getAiConfig();
  assert.equal(config.model, 'big-model');
  assert.equal(config.translationModel, '', 'the previous engine\'s translation model must not carry over');
  assert.deepEqual(config.agent_models, {
    claude: { model: 'sonnet', effort: 'high', translationModel: 'haiku', translationEffort: '' },
    lmstudio: { model: 'big-model', effort: '', translationModel: '', translationEffort: '' },
  });
}));

test('listAgentModels reads CLI lists and drops names the CLI call would reject', async () => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-models-'));
  const output = {
    codex: JSON.stringify({ models: [
      { slug: 'model-a', display_name: 'Model A', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }] },
      { slug: 'internal', display_name: 'Internal', visibility: 'hide' },
    ] }),
    agy: 'Fetching available models...\nmodel-high\tModel (High)\nmodel-low\tModel (Low)\nfixed-high\tFixed (Thinking)\nbad;name\tBad\n',
    opencode: 'vendor/one\n{\n  "name": "One",\n  "variants": { "max": {}, "low": {} }\n}\nvendor/two\n{\n  "variants": {}\n}\n',
  };
  const list = (agentId, execFile) => aiEngine.listAgentModels(agentId, {
    env: { PATH: binDir }, platform: 'darwin', homeDir: binDir, sandboxDir: path.join(binDir, 'cwd'),
    execFile: execFile || ((exe, args, opts, cb) => {
      assert.equal(opts.shell, false);
      cb(null, output[path.basename(exe)], '');
    }),
  });
  try {
    for (const name of Object.keys(output)) fs.writeFileSync(path.join(binDir, name), '', { mode: 0o755 });
    assert.deepEqual(await list('codex'), [{ id: 'model-a', label: 'Model A', description: '', efforts: ['low', 'high'] }]);
    assert.deepEqual(await list('agy'), [
      { id: 'model', label: 'Model', efforts: ['low', 'high'] },
      { id: 'fixed-high', label: 'Fixed (Thinking)', efforts: [] },
    ]);
    assert.deepEqual(await list('opencode'), [{ id: 'vendor/one', label: 'One', efforts: ['low', 'max'] }, { id: 'vendor/two', label: 'vendor/two', efforts: [] }]);
    assert.ok((await list('claude')).some(m => m.id === 'haiku'));
    assert.deepEqual(await list('gemini'), []);
    await assert.rejects(list('codex', (exe, args, opts, cb) => cb(new Error('not logged in'), '', '')), /not logged in/);
    let calls = 0;
    assert.equal((await list('opencode', (exe, args, opts, cb) => {
      calls += 1;
      if (calls === 1) cb(new Error('database is locked'), '', '');
      else cb(null, 'vendor/one\n{}\n', '');
    })).length, 1);
    await assert.rejects(list('unknown'), /不支持/);
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('a local server that is not installed is not reported as stopped', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-servers-'));
  const sandboxDir = path.join(home, 'sandbox');
  const local = path.join(home, 'AppData', 'Local');
  const request = async () => { throw new Error('ECONNREFUSED'); };
  // Hides what is really installed on the computer that runs the test.
  const fsModule = {
    ...fs,
    statSync: (file, ...rest) => fs.statSync(String(file).startsWith(home) ? file : path.join(home, 'nothing'), ...rest),
    existsSync: file => String(file).startsWith(home) && fs.existsSync(file),
  };
  const deps = platform => ({ env: { PATH: '', LOCALAPPDATA: local }, platform, homeDir: home, fsModule, request, sandboxDir });
  const status = async (platform, id) => (await aiEngine.detectLocalAgents(deps(platform))).find(a => a.id === id).status;
  try {
    for (const id of ['ollama', 'lmstudio']) assert.equal(await status('darwin', id), 'not_installed');
    const config = { mode: 'local-agent', agentId: 'ollama' };
    assert.match((await aiEngine.testEngineConnection(config, { deps: deps('darwin') })).error, /未检测到本机 Ollama，请先安装/);

    fs.mkdirSync(path.join(home, 'Applications', 'Ollama.app'), { recursive: true });
    fs.mkdirSync(path.join(home, '.lmstudio', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.lmstudio', 'bin', 'lms'), '', { mode: 0o755 });
    for (const id of ['ollama', 'lmstudio']) assert.equal(await status('darwin', id), 'offline');
    assert.equal(await status('linux', 'lmstudio'), 'offline');
    assert.equal(await status('linux', 'ollama'), 'not_installed');
    assert.match((await aiEngine.testEngineConnection(config, { deps: deps('darwin') })).error, /Ollama 本地服务未启动/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('listAgentModels marks loaded models and leaves out LM Studio embedding models', async () => {
  const list = (agentId, routes) => aiEngine.listAgentModels(agentId, {
    request: async (url) => {
      const route = new URL(url).pathname;
      if (!Object.hasOwn(routes, route)) throw new Error('404');
      return { data: routes[route] };
    },
    post: async (url, { model }) => {
      assert.match(url, /\/api\/show$/);
      if (model === 'c:7b') throw new Error('too old');
      return { data: { thinking: { values: model === 'a:7b' ? [false, true, 'low', 'high'] : [false] } } };
    },
  });
  assert.deepEqual(await list('ollama', {
    '/api/tags': { models: [{ name: 'a:7b' }, { name: 'b:7b' }, { name: 'c:7b' }] },
    '/api/ps': { models: [{ name: 'b:7b' }] },
  }), [
    { id: 'a:7b', label: 'a:7b', loaded: false, efforts: ['none', 'low', 'high'] },
    { id: 'b:7b', label: 'b:7b', loaded: true, efforts: [] },
    { id: 'c:7b', label: 'c:7b', loaded: false, efforts: [] },
  ]);
  assert.deepEqual(await list('lmstudio', { '/api/v1/models': { models: [
    { type: 'embedding', key: 'embed', loaded_instances: [] },
    { type: 'llm', key: 'vendor/chat', display_name: 'Chat', loaded_instances: [{ id: 'vendor/chat' }],
      capabilities: { reasoning: { allowed_options: ['off', 'on'], default: 'on' } } },
  ] } }), [{ id: 'vendor/chat', label: 'Chat', loaded: true, efforts: ['none', 'on'] }]);
  // Older LM Studio versions only have the OpenAI-compatible list.
  assert.deepEqual(await list('lmstudio', { '/v1/models': { data: [{ id: 'text-embedding-x' }, { id: 'chat' }] } }),
    [{ id: 'chat', label: 'chat', loaded: false }]);
  await assert.rejects(list('ollama', {}), /404/);
});

test('the effort level reaches each CLI and the cloud request, and the test covers the translation model', async () => {
  const args = (agentId, effort) => aiEngine.buildCliInvocation(agentId, 'hi', { model: 'm', effort }).args.join(' ');
  assert.match(args('codex', 'low'), /-m m -c model_reasoning_effort=low/);
  assert.match(args('claude', 'low'), /--model m --effort low/);
  assert.match(args('agy', 'low'), /--model m-low --print=hi/);
  assert.match(args('opencode', 'low'), /-m m --variant low hi/);
  for (const id of ['codex', 'claude', 'agy', 'opencode']) assert.doesNotMatch(args(id, 'bad value'), /bad|effort|variant/);

  const bodies = [];
  const config = { mode: 'cloud', provider: 'openai', model: 'big', translationModel: 'small', translationEffort: 'low' };
  const post = async (url, body) => {
    bodies.push(body);
    if (body.model === 'broken') throw new Error('no such model');
    return { data: { choices: [{ message: { content: 'OK' } }] } };
  };
  assert.equal((await aiEngine.testEngineConnection(config, { apiKey: 'key', deps: { post } })).ok, true);
  assert.deepEqual(bodies.map(({ model, temperature, reasoning_effort: effort }) => ({ model, temperature, effort })), [
    { model: 'big', temperature: 0.2, effort: undefined },
    { model: 'small', temperature: undefined, effort: 'low' },
  ]);
  bodies.length = 0;
  await aiEngine.testEngineConnection({ mode: 'cloud', provider: 'openai', model: 'big', effort: 'on' }, { apiKey: 'key', deps: { post } });
  assert.equal(bodies[0].reasoning_effort, 'medium');
  // Every kind of HTTP engine must send the level, not only the cloud providers.
  for (const engine of [
    { mode: 'cloud', provider: 'openai' },
    { mode: 'local-agent', agentId: 'lmstudio' },
    { mode: 'local-agent', agentId: 'ollama' },
    { mode: 'local-api', agentId: 'lmstudio' },
  ]) {
    bodies.length = 0;
    await aiEngine.runDiagnosticsPrompt({ engineConfig: { ...engine, model: 'big', effort: 'none' }, apiKey: 'key', userPrompt: 'hi', deps: { post } });
    assert.equal(bodies[0].reasoning_effort, 'none', JSON.stringify(engine));
  }
  const failed = await aiEngine.testEngineConnection({ ...config, translationModel: 'broken' }, { apiKey: 'key', deps: { post } });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /翻译模型测试失败：no such model/);
});

test('OpenRouter models come with their own levels, presets first', async () => {
  const models = await aiEngine.listOpenRouterModels({ request: async () => ({ data: { data: [
    { id: 'vendor/new', name: 'New', reasoning: { supported_efforts: ['max', 'low'] } },
    { id: 'vendor/new:batch', name: 'New (batch)' },
    { id: 'vendor/any', name: 'Any', reasoning: { supported_efforts: null, mandatory: true } },
    { id: 'vendor/fixed', name: 'Fixed', reasoning: { mandatory: false } },
    { id: 'vendor/image', name: 'Image', architecture: { output_modalities: ['image'] } },
    { id: 'openai/gpt-4o-mini', name: 'Mini' },
  ] } }) });
  assert.deepEqual(models, [
    { id: 'openai/gpt-4o-mini', label: 'Mini', efforts: [] },
    { id: 'vendor/new', label: 'New', efforts: ['low', 'max'] },
    { id: 'vendor/any', label: 'Any', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'vendor/fixed', label: 'Fixed', efforts: [] },
  ]);
});

test('loadLocalModel loads an installed model once and only on the two fixed local servers', async () => {
  const posts = [];
  const load = (agentId, model, loaded = false) => aiEngine.loadLocalModel(agentId, model, {
    request: async (url) => {
      if (url.endsWith('/api/tags')) return { data: { models: [{ name: 'a:7b' }] } };
      if (url.endsWith('/api/v1/models')) return { data: { models: [{ type: 'llm', key: 'vendor/chat', loaded_instances: loaded ? [{}] : [] }] } };
      throw new Error('404');
    },
    post: async (url, body) => { posts.push([url, body]); return { data: {} }; },
  });
  await load('ollama', 'a:7b');
  await load('lmstudio', 'vendor/chat');
  assert.deepEqual(posts, [
    ['http://127.0.0.1:11434/api/generate', { model: 'a:7b' }],
    ['http://127.0.0.1:1234/api/v1/models/load', { model: 'vendor/chat' }],
  ]);
  await load('lmstudio', 'vendor/chat', true);
  await assert.rejects(load('ollama', 'not-installed'), /未找到该模型/);
  await assert.rejects(load('codex', 'a:7b'), /不支持/);
  assert.equal(posts.length, 2);
});

test('a custom endpoint key is only used for the server it was saved for', () => withStoreFile((file) => {
  store.init(file, { safeStorage: fakeStorage() });
  store.saveAiConfig({ mode: 'cloud', provider: 'custom', baseUrl: 'https://one.example/v1', api_key: 'key-one' });
  assert.equal(store.getAiApiKey({ provider: 'custom', baseUrl: 'https://one.example/other' }), 'key-one');
  assert.equal(store.getAiApiKey({ provider: 'custom', baseUrl: 'https://two.example/v1' }), '');
  assert.equal(store.saveAiConfig({ mode: 'cloud', provider: 'custom', baseUrl: 'https://two.example/v1' }).api_key_set, false);
  assert.equal(store.getAiConfig().saved_keys.custom.baseUrl, 'https://one.example/v1');
}));

test('the shared key from older versions moves to the provider it was saved for', () => withStoreFile((file) => {
  const cipher = Buffer.from('ENC:key-old').toString('base64');
  fs.writeFileSync(file, JSON.stringify({
    tasks: [], settings: {},
    aiConfig: { mode: 'cloud', provider: 'openrouter', baseUrl: OPENROUTER_URL, model: 'vendor/model', ai_api_key_ciphertext: cipher },
  }));
  store.init(file, { safeStorage: fakeStorage() });
  const { aiConfig } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.hasOwn(aiConfig, 'ai_api_key_ciphertext'), false);
  assert.deepEqual(aiConfig.ai_api_keys, { openrouter: { ciphertext: cipher, baseUrl: OPENROUTER_URL, model: 'vendor/model' } });
  assert.equal(store.getAiApiKey({ provider: 'openrouter' }), 'key-old');
  assert.equal(store.getAiApiKey({ provider: 'deepseek' }), '');
}));

test('a failed migration write does not stop startup and is repeated by the next save', () => withStoreFile((file) => {
  const cipher = Buffer.from('ENC:key-old').toString('base64');
  fs.writeFileSync(file, JSON.stringify({ tasks: [], settings: {}, aiConfig: { mode: 'cloud', provider: 'openai', ai_api_key_ciphertext: cipher } }));
  const disk = () => JSON.parse(fs.readFileSync(file, 'utf8')).aiConfig;
  const { renameSync } = fs;
  fs.renameSync = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try {
    store.init(file, { safeStorage: fakeStorage() });
  } finally {
    fs.renameSync = renameSync;
  }
  assert.equal(store.getAiApiKey({ provider: 'openai' }), 'key-old');
  assert.equal(disk().ai_api_key_ciphertext, cipher, 'the old key must stay on disk');
  store.saveAiConfig({ model: 'gpt' });
  assert.equal(disk().ai_api_keys.openai.ciphertext, cipher);
  assert.equal(Object.hasOwn(disk(), 'ai_api_key_ciphertext'), false);
}));

test('a failed save or clear keeps the previous keys', () => withStoreFile((file) => {
  store.init(file, { safeStorage: fakeStorage() });
  store.saveAiConfig({ mode: 'cloud', provider: 'openai', api_key: 'key-first' });
  const { renameSync } = fs;
  fs.renameSync = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try {
    assert.throws(() => store.saveAiConfig({ provider: 'openai', api_key: 'key-second' }), /disk full/);
    assert.throws(() => store.saveAiConfig({}, { clearApiKey: true }), /disk full/);
  } finally {
    fs.renameSync = renameSync;
  }
  assert.equal(store.getAiApiKey({ provider: 'openai' }), 'key-first');
}));

test('without secure storage, keys stay in memory only and are saved once it is available', () => withStoreFile((file) => {
  const safeStorage = fakeStorage({ available: false });
  store.init(file, { safeStorage });
  const saved = store.saveAiConfig({ mode: 'cloud', provider: 'deepseek', api_key: 'key-memory' });
  assert.equal(saved.api_key_set, true);
  assert.match(saved.api_key_warning, /安全存储不可用/);
  assert.equal(store.getAiApiKey({ provider: 'deepseek' }), 'key-memory');
  const disk = () => JSON.parse(fs.readFileSync(file, 'utf8')).aiConfig;
  assert.equal(Object.hasOwn(disk(), 'ai_api_keys'), false);

  safeStorage.isEncryptionAvailable = () => true;
  assert.equal(store.saveAiConfig({ mode: 'cloud', provider: 'deepseek' }).api_key_warning, undefined);
  assert.ok(disk().ai_api_keys.deepseek.ciphertext);
}));

test('AI IPC never sends one provider\'s saved key to another provider', () => withStoreFile(async (file) => {
  store.init(file, { safeStorage: fakeStorage() });
  const handlers = {};
  const frame = {};
  const webContents = { mainFrame: frame };
  const { createStrategyHubController } = require('./strategy-hub-ipc');
  const strategyDiagnose = require('./strategy-diagnose');
  const controller = createStrategyHubController({
    ipcMain: { handle: (name, handler) => { handlers[name] = handler; } },
    store,
    getMainWindow: () => ({ webContents }),
  });
  controller.registerIpc();
  const call = (name, payload) => handlers[name]({ sender: webContents, senderFrame: frame }, payload);

  const sent = [];
  const original = [aiEngine.testEngineConnection, strategyDiagnose.runAiStrategyDiagnosis];
  aiEngine.testEngineConnection = async (config, { apiKey }) => { sent.push([config.provider, apiKey]); return { ok: true }; };
  strategyDiagnose.runAiStrategyDiagnosis = async ({ engineConfig, apiKey }) => { sent.push([engineConfig.provider, apiKey]); return { success: true }; };
  try {
    const saved = await call('ai-save-config', { mode: 'cloud', provider: 'deepseek', api_key: 'key-deepseek' });
    assert.deepEqual(Object.keys(saved.config.saved_keys), ['deepseek']);
    await call('ai-test-engine', { mode: 'cloud', provider: 'openrouter', baseUrl: OPENROUTER_URL });
    await call('ai-diagnose-strategy', { engineConfig: { mode: 'cloud', provider: 'openrouter', baseUrl: OPENROUTER_URL } });
    await call('ai-test-engine', { mode: 'cloud', provider: 'openrouter', api_key: ' key-typed ' });
    await call('ai-test-engine', { mode: 'cloud', provider: 'deepseek' });
    await call('ai-diagnose-strategy');
    assert.deepEqual(sent, [
      ['openrouter', ''], ['openrouter', ''], ['openrouter', 'key-typed'],
      ['deepseek', 'key-deepseek'], ['deepseek', 'key-deepseek'],
    ]);

    // Every provider follows the same rules: own key only, and clearing one leaves the others.
    const ids = aiEngine.CLOUD_PROVIDERS.map(p => p.id);
    const config = provider => ({ mode: 'cloud', provider, baseUrl: `https://${provider}.example/v1` });
    for (const id of ids) await call('ai-save-config', { ...config(id), api_key: `key-${id}` });
    store.init(file, { safeStorage: fakeStorage() });
    sent.length = 0;
    for (const id of ids) await call('ai-test-engine', config(id));
    assert.deepEqual(sent, ids.map(id => [id, `key-${id}`]));
    const cleared = await call('ai-save-config', { ...config('openai'), clear_api_key: true, clear_api_key_provider: 'zhipu' });
    assert.deepEqual(Object.keys(cleared.config.saved_keys), ids.filter(id => id !== 'zhipu'));
  } finally {
    [aiEngine.testEngineConnection, strategyDiagnose.runAiStrategyDiagnosis] = original;
    controller.dispose();
  }
}));

test('Windows CLI discovery skips bare POSIX shim and resolves npm .cmd shim to node.exe with shell=false', async () => {
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ai-winsb-'));
  try {
    const npmDir = 'C:\\Users\\demo\\AppData\\Roaming\\npm';
    const nodeDir = 'C:\\Program Files\\nodejs';
    const barePosix = `${npmDir}\\codex`;
    const cmdPath = `${npmDir}\\codex.cmd`;
    const scriptPath = `${npmDir}\\node_modules\\@openai\\codex\\bin\\codex.js`;
    const nodeExe = `${nodeDir}\\node.exe`;
    const virtualFiles = new Map([
      [barePosix, '#!/bin/sh\nexec node ...\n'],
      [cmdPath, '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n'],
      [scriptPath, 'console.log("ok");\n'],
      [nodeExe, 'MZ'],
    ]);
    const winFs = {
      existsSync: (p) => virtualFiles.has(p) || fs.existsSync(p),
      mkdirSync: (...args) => fs.mkdirSync(...args),
      statSync: (p) => {
        if (virtualFiles.has(p)) return { isFile: () => true };
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      },
      readFileSync: (p) => {
        if (virtualFiles.has(p)) return virtualFiles.get(p);
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      },
    };

    const winPath = `${npmDir};${nodeDir}`;
    const detected = aiEngine.findExecutableInPath('codex', winPath, { platform: 'win32', fsModule: winFs });
    assert.equal(detected, cmdPath);

    let spawned = null;
    const output = await aiEngine.runCliAgent({
      agentId: 'codex',
      promptText: 'diagnose',
      platform: 'win32',
      env: { PATH: winPath },
      homeDir: 'C:\\Users\\demo',
      fsModule: winFs,
      sandboxDir,
      spawn: (exe, args, opts) => {
        spawned = { exe, args, opts };
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdin = {
          write: () => {},
          end: () => {
            process.nextTick(() => {
              child.stdout.emit('data', Buffer.from('{"diagnosis":"win ok","suggestions":[],"candidateRoutes":[]}'));
              child.emit('close', 0);
            });
          },
        };
        child.kill = () => {};
        return child;
      },
    });
    assert.equal(spawned.opts.shell, false);
    assert.equal(spawned.exe, nodeExe);
    assert.equal(spawned.args[0], scriptPath);
    assert.ok(spawned.args.includes('read-only'));
    assert.match(output, /win ok/);
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
});

test('OpenCode must ask before it uses a tool, and the setting reaches the process', async () => {
  const permission = JSON.parse(aiEngine.buildCliInvocation('opencode', 'hi').env.OPENCODE_PERMISSION);
  for (const tool of ['*', 'read', 'edit', 'bash', 'webfetch', 'external_directory']) assert.equal(permission[tool], 'ask');

  let options;
  await assert.rejects(aiEngine.runCliAgent({
    agentId: 'opencode',
    executablePath: '/opencode',
    promptText: 'hi',
    env: { OPENCODE_PERMISSION: '{"*":"allow"}' },
    platform: 'linux',
    spawn: (command, args, spawnOptions) => { options = spawnOptions; throw new Error('stop'); },
  }), /stop/);
  assert.deepEqual(JSON.parse(options.env.OPENCODE_PERMISSION), permission);
});
