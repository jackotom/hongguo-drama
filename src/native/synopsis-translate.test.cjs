'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MAX_CACHE_ENTRIES, findBuiltinHelper, createSynopsisTranslator } = require('./synopsis-translate');
const { DATA_FILES } = require('./portable-data');
const aiEngine = require('./ai-engine');

const engineConfig = { mode: 'cloud', provider: 'deepseek', model: 'main', effort: 'high' };

function setup(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-synopsis-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const cacheFile = path.join(directory, 'synopsis-translations.json');
  const prompts = [];
  const create = () => createSynopsisTranslator({
    cacheFile,
    helperPath: '',
    runPrompt: async prompt => { prompts.push(prompt); return { text: `T${prompts.length}` }; },
    ...options,
  });
  return { cacheFile, prompts, create };
}

test('the built-in translation needs macOS 26 and the helper file', () => {
  const find = (release, platform = 'darwin', exists = true) => findBuiltinHelper({
    platform, release, arch: 'arm64', resourcesPath: '/app/Resources', fsModule: { existsSync: () => exists },
  });
  assert.equal(find('25.0.0'), path.join('/app/Resources', 'bin', 'hongguo-translate'));
  assert.equal(find('24.6.0'), '');
  assert.equal(find('25.0.0', 'darwin', false), '');
  assert.equal(find('10.0.26100', 'win32'), '');
  assert.equal(find('26.1.0', 'linux'), '');
});

test('a translation is saved, shared while it runs, and separate for each language and model', async (t) => {
  const { cacheFile, prompts, create } = setup(t);
  const service = create();
  const request = { text: ' 简介 ', language: 'en', engineConfig, apiKey: 'k' };
  assert.deepEqual(await Promise.all([service.translate(request), service.translate(request)]), ['T1', 'T1']);
  assert.equal(await service.translate(request), 'T1');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].userPrompt, '简介');
  assert.equal(prompts[0].plainText, true);
  assert.deepEqual([prompts[0].engineConfig.model, prompts[0].engineConfig.effort], ['main', 'high']);

  assert.equal(await service.translate({ ...request, language: 'vi' }), 'T2');
  const translation = { ...engineConfig, translationModel: 'small', translationEffort: 'none' };
  assert.equal(await service.translate({ ...request, engineConfig: translation }), 'T3');
  assert.deepEqual([prompts[2].engineConfig.model, prompts[2].engineConfig.effort], ['small', 'none']);

  await service.flush();
  assert.equal(await create().translate(request), 'T1');
  assert.equal(prompts.length, 3);
  assert.equal(JSON.stringify(fs.readFileSync(cacheFile, 'utf8')).includes('简介'), false);
});

test('clearing removes the saved translations, also when a save is still running', async (t) => {
  const { cacheFile, prompts, create } = setup(t);
  const service = create();
  const request = { text: '简介', language: 'en', engineConfig };
  await service.translate(request);
  assert.equal((await service.cacheStatus()).files, 1);
  await service.translate({ ...request, language: 'vi' });
  await service.clearCache();
  await service.flush();
  assert.equal(fs.existsSync(cacheFile), false);
  assert.deepEqual(await service.cacheStatus(), { bytes: 0, files: 0 });
  assert.equal(await service.translate(request), 'T3');
  assert.equal(prompts.length, 3);
});

test('the cache keeps the newest entries and survives a damaged file', async (t) => {
  const { cacheFile, prompts, create } = setup(t);
  fs.writeFileSync(cacheFile, '{broken');
  const service = create();
  await service.translate({ text: 'first', language: 'en', engineConfig });
  await service.flush();
  const [first] = Object.keys(JSON.parse(fs.readFileSync(cacheFile, 'utf8')));

  const full = Object.fromEntries(Array.from({ length: MAX_CACHE_ENTRIES - 1 }, (_, i) => [`k${i}`, 'x']));
  fs.writeFileSync(cacheFile, JSON.stringify({ [first]: 'T1', ...full }));
  const restarted = create();
  await restarted.translate({ text: 'newest', language: 'en', engineConfig });
  await restarted.flush();
  const keys = Object.keys(JSON.parse(fs.readFileSync(cacheFile, 'utf8')));
  assert.equal(keys.length, MAX_CACHE_ENTRIES);
  assert.equal(keys.includes(first), false);
  assert.equal(prompts.length, 2);
});

test('the built-in translation is the default where it exists and never falls back to the AI engine', async (t) => {
  const { prompts, create } = setup(t, { helperPath: '/helper', runHelper: async () => { throw new Error('尚未下载'); } });
  const request = { text: '简介', language: 'en', engineConfig };
  await assert.rejects(create().translate(request), /尚未下载/);
  assert.equal(prompts.length, 0);
  assert.equal(await create().translate({ ...request, method: 'ai' }), 'T1');

  const other = setup(t);
  await assert.rejects(other.create().translate({ ...request, method: 'builtin' }), /不可用/);
  assert.equal(other.prompts.length, 0);
});

test('a new AI request cancels the older one', async (t) => {
  const signals = [];
  const { create } = setup(t, {
    runPrompt: ({ signal, userPrompt }) => new Promise((resolve, reject) => {
      signals.push(signal);
      signal.addEventListener('abort', () => reject(new Error('aborted')));
      if (userPrompt === '乙') resolve({ text: 'B' });
    }),
  });
  const service = create();
  const first = assert.rejects(service.translate({ text: '甲', language: 'en', engineConfig }), /aborted/);
  assert.equal(await service.translate({ text: '乙', language: 'en', engineConfig }), 'B');
  await first;
  assert.deepEqual(signals.map(signal => signal.aborted), [true, false]);
});

test('bad requests and empty answers are errors and are not saved', async (t) => {
  let answer = '<think>hm</think>\n Hello ';
  const { create } = setup(t, { runPrompt: async () => ({ text: answer }) });
  const service = create();
  assert.equal(await service.translate({ text: '你好', language: 'en', engineConfig }), 'Hello');
  answer = '<think>hm</think>';
  const request = { text: '再见', language: 'en', engineConfig };
  await assert.rejects(service.translate(request), /为空/);
  answer = 'Bye';
  assert.equal(await service.translate(request), 'Bye');
  await assert.rejects(service.translate({ ...request, language: 'constructor' }), /不支持/);
  await assert.rejects(service.translate({ ...request, text: '' }), /没有/);
  await assert.rejects(service.translate({ ...request, text: '长'.repeat(4001) }), /过长/);
});

test('the built-in helper gets the text on stdin and its errors become messages', { skip: process.platform === 'win32' }, async (t) => {
  const { cacheFile, create } = setup(t);
  const helperPath = path.join(path.dirname(cacheFile), 'helper');
  const run = (script) => {
    fs.writeFileSync(helperPath, `#!${process.execPath}\n${script}`, { mode: 0o755 });
    return createSynopsisTranslator({ cacheFile, helperPath }).translate({ text: '简介', language: 'th', engineConfig });
  };
  await assert.rejects(run("console.log('{\"error\":\"not_installed\"}')"), /尚未下载翻译语言/);
  await assert.rejects(run('process.exit(1)'), /内置翻译失败/);
  assert.equal(await run("process.stdin.on('data', d => { const r = JSON.parse(d); console.log(JSON.stringify({ text: r.target + r.text })); })"), 'th简介');
});

test('the cache file moves with the portable version', () => {
  assert.ok(DATA_FILES.includes('synopsis-translations.json'));
  assert.match(fs.readFileSync(path.join(__dirname, '../../main.js'), 'utf8'), /synopsisCacheFile: path\.join\(app\.getPath\('userData'\), 'synopsis-translations\.json'\)/);
});

test('Gemini is not told to return JSON for a translation', () => {
  assert.doesNotMatch(aiEngine.buildCliInvocation('gemini', 'hi', { plainText: true }).args.join(' '), /JSON/);
  assert.match(aiEngine.buildCliInvocation('gemini', 'hi').args.join(' '), /JSON/);
});

test('a local server that is not running gives a clear message', async () => {
  const post = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:11434'); };
  await assert.rejects(
    aiEngine.runDiagnosticsPrompt({ engineConfig: { mode: 'local-agent', agentId: 'ollama' }, userPrompt: 'hi', deps: { post } }),
    /^Error: Ollama 本地服务未启动/,
  );
});
