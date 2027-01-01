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
    assert.equal(lmstudio.installed, false);
    assert.equal(lmstudio.status, 'offline');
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
  assert.ok(agyInv.args.includes('--mode'));
  assert.ok(agyInv.args.includes('plan'));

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
    assert.ok(diskRaw.includes('ai_api_key_ciphertext'));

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
