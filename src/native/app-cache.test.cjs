const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const {
  listBrowserCacheDirs,
  measureDirectory,
  getAppCacheStatus,
  clearAppCache,
} = require('./app-cache');

function writeSized(filePath, size, byte = 65) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(size, byte));
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-app-cache-'));
  const userDataDir = path.join(root, 'userData');
  const compatDir = path.join(userDataDir, 'compat-cache');
  const externalDir = path.join(root, 'external');

  // Whitelisted browser caches
  writeSized(path.join(userDataDir, 'Cache', 'Cache_Data', 'data_0'), 1000);
  writeSized(path.join(userDataDir, 'Code Cache', 'js', 'index'), 500);
  writeSized(path.join(userDataDir, 'GPUCache', 'data_1'), 250);
  writeSized(path.join(userDataDir, 'Partitions', 'site-auth-reelshort', 'Cache', 'entry'), 300);

  // Compat cache + sidecar/part files
  writeSized(path.join(compatDir, 'series_001.mp4'), 2000);
  writeSized(path.join(compatDir, 'series_001.mp4.source.json'), 100);
  writeSized(path.join(compatDir, 'series_002.mp4.part'), 400);

  // Sensitive user files that must never be counted or removed
  const protectedFiles = [
    path.join(userDataDir, 'data.json'),
    path.join(userDataDir, 'hongguo.db'),
    path.join(userDataDir, 'Cookies'),
    path.join(userDataDir, 'Local Storage', 'leveldb', '000001.log'),
    path.join(userDataDir, 'account-session.bin'),
  ];
  for (const file of protectedFiles) writeSized(file, 777);

  // External file pointed to by symlink inside Cache
  const externalTarget = path.join(externalDir, 'keep-me.bin');
  writeSized(externalTarget, 999);
  const linkPath = path.join(userDataDir, 'Cache', 'symlink-file');
  fs.symlinkSync(externalTarget, linkPath);

  const externalSubdir = path.join(externalDir, 'keep-dir');
  writeSized(path.join(externalSubdir, 'secret.txt'), 888);
  const dirLinkPath = path.join(userDataDir, 'Cache', 'symlink-dir');
  fs.symlinkSync(externalSubdir, dirLinkPath);

  return { root, userDataDir, compatDir, protectedFiles, externalTarget, externalSubdir, linkPath, dirLinkPath };
}

test('getAppCacheStatus measures whitelisted caches and excludes user data and symlinks', async (t) => {
  const fx = makeFixture();
  t.after(() => fs.rmSync(fx.root, { recursive: true, force: true }));

  const dirs = await listBrowserCacheDirs(fx.userDataDir);
  assert.equal(dirs.length, 4);

  const status = await getAppCacheStatus({
    userDataDir: fx.userDataDir,
    compatCacheStatus: () => ({ dir: fx.compatDir, files: 1, bytes: 2000 }),
    onlineCacheStatus: () => ({ count: 2, bytes: 600 }),
    mediaStreamCacheStats: { cachedBytes: 150, cachedBlocks: 3 },
    translationCacheStatus: async () => ({ bytes: 40, files: 1 }),
  });

  assert.equal(status.success, true);
  const byId = Object.fromEntries(status.categories.map(item => [item.id, item]));
  assert.equal(byId.browser.bytes, 1000 + 500 + 250 + 300);
  assert.equal(byId.browser.files, 4);
  assert.equal(byId.compat.bytes, 2000 + 100 + 400);
  assert.equal(byId.compat.files, 1);
  assert.equal(byId.online.bytes, 750);
  assert.equal(byId.online.files, 3);
  assert.equal(status.totalBytes, 2050 + 2500 + 750 + 40);
  assert.deepEqual(byId.translation, { id: 'translation', bytes: 40, files: 1 });

  // Direct measureDirectory check ensures symlinks never inflate bytes
  const cacheMeasure = await measureDirectory(path.join(fx.userDataDir, 'Cache'));
  assert.equal(cacheMeasure.bytes, 1000);
});

test('clearAppCache rejects invalid targets and clears each category safely', async (t) => {
  const fx = makeFixture();
  t.after(() => fs.rmSync(fx.root, { recursive: true, force: true }));

  const bad = await clearAppCache({ target: 'cookies', userDataDir: fx.userDataDir });
  assert.equal(bad.success, false);
  assert.match(bad.error, /不支持/);

  const sessionCalls = [];
  const fakeSession = {
    clearCache: async () => { sessionCalls.push({ fn: 'clearCache' }); },
    clearCodeCaches: async (opts) => { sessionCalls.push({ fn: 'clearCodeCaches', opts }); },
    clearStorageData: async (opts) => { sessionCalls.push({ fn: 'clearStorageData', opts }); },
  };
  let onlineState = { count: 2, bytes: 600 };
  let streamState = { cachedBytes: 150, cachedBlocks: 3 };
  let compatCleared = 0;
  let translationBytes = 40;

  const common = {
    userDataDir: fx.userDataDir,
    getSessions: () => [fakeSession, fakeSession, null],
    compatCacheStatus: () => ({
      dir: fx.compatDir,
      files: fs.existsSync(fx.compatDir) ? fs.readdirSync(fx.compatDir).filter(f => f.endsWith('.mp4')).length : 0,
      bytes: 0,
    }),
    clearCompatCache: async () => {
      compatCleared += 1;
      for (const name of fs.readdirSync(fx.compatDir)) fs.unlinkSync(path.join(fx.compatDir, name));
      return { success: true };
    },
    onlineCacheStatus: () => onlineState,
    clearOnlineCache: () => {
      onlineState = { count: 0, bytes: 0 };
      streamState = { cachedBytes: 0, cachedBlocks: 0 };
      return { success: true };
    },
    mediaStreamCacheStats: () => streamState,
    translationCacheStatus: async () => ({ bytes: translationBytes, files: 1 }),
    clearTranslationCache: async () => { translationBytes = 0; },
  };

  // Clear translations only
  const translationRes = await clearAppCache(Object.create(common, { target: { value: 'translation', enumerable: true } }));
  assert.deepEqual([translationRes.success, translationRes.freed, translationRes.remainingBytes], [true, 40, 0]);
  assert.equal(compatCleared, 0);
  translationBytes = 40;

  // Clear online only
  const onlineRes = await clearAppCache(Object.create(common, { target: { value: 'online', enumerable: true } }));
  assert.equal(onlineRes.success, true);
  assert.equal(onlineRes.freed, 750);
  assert.equal(onlineRes.remainingBytes, 0);
  assert.equal(translationBytes, 40);
  assert.equal(compatCleared, 0);
  assert.equal(sessionCalls.length, 0);

  // Clear browser only
  const browserRes = await clearAppCache(Object.create(common, { target: { value: 'browser', enumerable: true } }));
  assert.equal(browserRes.success, true);
  assert.equal(browserRes.freed, 2050);
  assert.equal(browserRes.remainingBytes, 0);
  // Deduplicated session calls
  assert.equal(sessionCalls.length, 3);
  assert.deepEqual(sessionCalls[2], { fn: 'clearStorageData', opts: { storages: ['cachestorage', 'shadercache'] } });
  // Symlinks removed without touching external targets
  assert.equal(fs.existsSync(fx.linkPath), false);
  assert.equal(fs.existsSync(fx.dirLinkPath), false);
  assert.equal(fs.existsSync(fx.externalTarget), true);
  assert.equal(fs.existsSync(path.join(fx.externalSubdir, 'secret.txt')), true);

  // Clear compat only
  const compatRes = await clearAppCache(Object.create(common, { target: { value: 'compat', enumerable: true } }));
  assert.equal(compatRes.success, true);
  assert.equal(compatRes.freed, 2500);
  assert.equal(compatRes.remainingBytes, 0);
  assert.equal(compatCleared, 1);

  // Protected user data remains completely intact
  for (const file of fx.protectedFiles) {
    assert.equal(fs.existsSync(file), true, `protected file must remain: ${file}`);
    assert.equal(fs.statSync(file).size, 777);
  }
});

test('clearAppCache supports target all and reports compat failure accurately', async (t) => {
  const fx = makeFixture();
  t.after(() => fs.rmSync(fx.root, { recursive: true, force: true }));

  const res = await clearAppCache({
    target: 'all',
    userDataDir: fx.userDataDir,
    getSessions: () => [],
    compatCacheStatus: () => ({ dir: fx.compatDir, files: 1, bytes: 2000 }),
    clearCompatCache: async () => ({ success: false, error: '转码文件被占用' }),
    onlineCacheStatus: () => ({ count: 0, bytes: 0 }),
    clearOnlineCache: () => ({ success: true }),
    mediaStreamCacheStats: { cachedBytes: 0 },
  });

  assert.equal(res.success, false);
  assert.equal(res.error, '转码文件被占用');

  const failed = await clearAppCache({ target: 'all', userDataDir: fx.userDataDir, clearTranslationCache: async () => { throw new Error('EBUSY'); } });
  assert.deepEqual([failed.success, failed.error], [false, '简介译文缓存删除失败，请重试']);
  assert.equal(res.freed, 2050);
  assert.equal(res.remainingBytes, 2500);
});

test('Settings UI displays cache usage, clears single and all caches, and survives minimal stubs', async () => {
  const harnessPath = path.resolve(__dirname, '../../scripts/check-app-update-ui.cjs');
  const harnessSource = fs.readFileSync(harnessPath, 'utf8').split('\n(async () => {')[0];
  const harnessModule = { exports: {} };
  vm.runInNewContext(`${harnessSource}\nmodule.exports = { mount };`, {
    module: harnessModule,
    require: createRequire(harnessPath),
    __dirname: path.dirname(harnessPath),
    console,
  });
  const mount = harnessModule.exports.mount;

  // 1) Minimal stub returning { success: true } without categories/totalBytes must not crash
  const minimalUi = mount({
    getSettings: async () => ({}),
    appCacheStatus: async () => ({ success: true }),
    clearAppCache: async () => ({ success: true }),
  }, 'Settings');
  try {
    await minimalUi.flush();
    assert.ok(minimalUi.text().includes('缓存管理'));
    assert.ok(minimalUi.text().includes('0 B'));
  } finally {
    minimalUi.unmount();
  }

  // 2) Realistic flow: status -> single clear -> clear all
  let state = {
    browser: 2048,
    compat: 4096,
    online: 1024,
  };
  const makeStatus = () => ({
    success: true,
    totalBytes: state.browser + state.compat + state.online,
    totalFiles: (state.browser ? 2 : 0) + (state.compat ? 1 : 0) + (state.online ? 1 : 0),
    categories: [
      { id: 'browser', bytes: state.browser, files: state.browser ? 2 : 0 },
      { id: 'compat', bytes: state.compat, files: state.compat ? 1 : 0 },
      { id: 'online', bytes: state.online, files: state.online ? 1 : 0 },
    ],
  });
  const calls = [];
  const ui = mount({
    getSettings: async () => ({}),
    appCacheStatus: async () => makeStatus(),
    clearAppCache: async (target) => {
      calls.push(target);
      const before = makeStatus();
      const beforeBytes = target === 'all' ? before.totalBytes : state[target];
      if (target === 'all') state = { browser: 0, compat: 0, online: 0 };
      else state[target] = 0;
      const after = makeStatus();
      const afterBytes = target === 'all' ? after.totalBytes : state[target];
      return { success: true, target, freed: beforeBytes - afterBytes, remainingBytes: afterBytes, status: after };
    },
  }, 'Settings');

  try {
    await ui.flush();
    assert.ok(ui.text().includes('7.00 KB'), `expected total 7.00 KB, got: ${ui.text()}`);
    assert.ok(ui.text().includes('4.00 KB'));

    // Click single clear for browser (first category button with exact text '清理')
    const clearButtons = ui.nodes().filter(n => n.type === 'button' && n.children?.join('') === '清理');
    assert.equal(clearButtons.length, 4);
    await clearButtons[0].props.onClick();
    await ui.flush();
    assert.deepEqual(calls, ['browser']);
    assert.ok(ui.text().includes('已清理缓存，释放 2.00 KB'));
    assert.ok(ui.text().includes('5.00 KB'));

    await ui.button('清理全部缓存').props.onClick();
    await ui.flush();
    assert.deepEqual(calls, ['browser', 'all']);
    assert.ok(ui.text().includes('已清理缓存，释放 5.00 KB'));
    assert.ok(ui.text().includes('0 B'));
  } finally {
    ui.unmount();
  }
});
