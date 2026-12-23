const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  resolvePortableExePath,
  selectPortableAsset,
  parseSha256ForAsset,
  assertAllowedRedirect,
  buildWindowsReplaceScript,
  createWinPortableUpdater,
} = require('./win-portable-updater');

test('resolvePortableExePath only accepts win32 .exe paths', () => {
  assert.equal(resolvePortableExePath({ platform: 'darwin', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\hongguo.exe' } }), '');
  assert.equal(resolvePortableExePath({ platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\hongguo.zip' } }), '');
  assert.equal(
    resolvePortableExePath({ platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\hongguo.exe' } }),
    'C:\\Tools\\hongguo.exe'
  );
});

test('selectPortableAsset picks release win-x64.exe or Chinese portable exe and SHA256SUMS.txt', () => {
  const assets = [
    { name: 'hongguo-downloader-10.0.2-win-x64-setup.exe', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/hongguo-downloader-10.0.2-win-x64-setup.exe' },
    { name: '红果短剧-10.0.2-便携版.exe', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/%E7%BA%A2%E6%9E%9C%E7%9F%AD%E5%89%A7-10.0.2-%E4%BE%BF%E6%90%BA%E7%89%88.exe', size: 100 },
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/SHA256SUMS.txt' },
  ];
  const { exeAsset, checksumAsset } = selectPortableAsset(assets);
  assert.equal(exeAsset?.name, '红果短剧-10.0.2-便携版.exe');
  assert.equal(checksumAsset?.name, 'SHA256SUMS.txt');

  const releaseAssets = [
    { name: 'hongguo-downloader-10.0.2-win-x64-setup.exe', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/hongguo-downloader-10.0.2-win-x64-setup.exe' },
    { name: 'hongguo-downloader-10.0.2-win-x64.exe', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/hongguo-downloader-10.0.2-win-x64.exe', size: 100 },
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/SHA256SUMS.txt' },
  ];
  const picked = selectPortableAsset(releaseAssets);
  assert.equal(picked.exeAsset?.name, 'hongguo-downloader-10.0.2-win-x64.exe');
  assert.equal(picked.checksumAsset?.name, 'SHA256SUMS.txt');
});

test('parseSha256ForAsset matches basename case-insensitively', () => {
  const digest = 'a'.repeat(64);
  const text = `${digest}  dist/红果短剧-10.0.2-便携版.exe\n`;
  assert.equal(parseSha256ForAsset(text, '红果短剧-10.0.2-便携版.exe'), digest);
});

test('createWinPortableUpdater downloads, verifies SHA-256 + PE header, and spawns replace script', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-win-portable-'));
  try {
    const fakeExePath = path.join(tmpDir, 'hongguo.exe');
    fs.writeFileSync(fakeExePath, Buffer.from('MZold-binary'));
    const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('new-portable-binary-content')]);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');

    const states = [];
    let spawned = null;
    let quitCalled = false;

    const axios = {
      async get(url, opts = {}) {
        if (url.includes('/releases/tags/v10.0.2')) {
          return {
            data: {
              tag_name: 'v10.0.2',
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: '红果短剧-10.0.2-便携版.exe',
                  size: payload.length,
                  browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/portable.exe',
                },
                {
                  name: 'SHA256SUMS.txt',
                  browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/SHA256SUMS.txt',
                },
              ],
            },
          };
        }
        if (url.endsWith('SHA256SUMS.txt')) {
          return { data: `${sha256}  红果短剧-10.0.2-便携版.exe\n` };
        }
        if (opts.responseType === 'stream') {
          return {
            headers: { 'content-length': String(payload.length) },
            data: Readable.from([payload.subarray(0, 10), payload.subarray(10)]),
          };
        }
        throw new Error(`unexpected url ${url}`);
      },
    };

    const updater = createWinPortableUpdater({
      axios,
      currentVersion: '10.0.1',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: (s) => states.push(s.status),
      env: { PORTABLE_EXECUTABLE_FILE: fakeExePath },
      pid: 43210,
      platform: 'win32',
      tempDir: tmpDir,
      quitApp: () => { quitCalled = true; },
      spawnProcess: (cmd, args, opts) => {
        spawned = { cmd, args, opts };
        return { unref() {} };
      },
    });

    const dl = await updater.download('10.0.2');
    assert.equal(dl.success, true);
    assert.equal(dl.state.status, 'downloaded');
    assert.equal(dl.state.percent, 100);

    const inst = updater.install();
    assert.equal(inst.success, true);
    assert.equal(spawned?.cmd, 'powershell.exe');
    assert.equal(spawned?.opts?.env?.HG_TARGET_EXE, path.win32.resolve(fakeExePath));
    assert.equal(spawned?.opts?.env?.HG_OLD_PID, '43210');
    assert.equal(spawned?.opts?.cwd, tmpDir);
    assert.ok(fs.existsSync(spawned.args.at(-1)));
    assert.match(buildWindowsReplaceScript(), /Move-Item -LiteralPath \$target -Destination \$backup/);
    assert.match(buildWindowsReplaceScript(), /HG_PARENT_PID/);
    assert.match(buildWindowsReplaceScript(), /Remove-Item Env:PORTABLE_EXECUTABLE_FILE/);
    assert.match(buildWindowsReplaceScript(), /Start-Process -FilePath \$target -WorkingDirectory \$targetDir/);
    assert.equal(spawned?.opts?.windowsHide, true);
    await new Promise((r) => setImmediate(r));
    assert.equal(quitCalled, true);
    assert.ok(states.includes('downloaded'));
    assert.ok(states.includes('installing'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createWinPortableUpdater falls back to cmd.exe helper when PowerShell fails to spawn', async () => {
  const { EventEmitter } = require('node:events');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-win-portable-fallback-'));
  try {
    const fakeExePath = path.join(tmpDir, 'hongguo.exe');
    fs.writeFileSync(fakeExePath, Buffer.from('MZold-binary'));
    const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('new-portable-fallback-content')]);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');

    const spawns = [];
    let quitCalled = false;
    const axios = {
      async get(url, opts = {}) {
        if (url.includes('/releases/tags/v10.0.2')) {
          return {
            data: {
              tag_name: 'v10.0.2',
              draft: false,
              prerelease: false,
              assets: [
                { name: '红果短剧-10.0.2-便携版.exe', size: payload.length, browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/portable.exe' },
                { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.2/SHA256SUMS.txt' },
              ],
            },
          };
        }
        if (url.endsWith('SHA256SUMS.txt')) return { data: `${sha256}  红果短剧-10.0.2-便携版.exe\n` };
        if (opts.responseType === 'stream') {
          return { headers: { 'content-length': String(payload.length) }, data: Readable.from([payload]) };
        }
        throw new Error(`unexpected url ${url}`);
      },
    };

    const updater = createWinPortableUpdater({
      axios,
      currentVersion: '10.0.1',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: { PORTABLE_EXECUTABLE_FILE: fakeExePath },
      pid: 43210,
      ppid: 12345,
      platform: 'win32',
      tempDir: tmpDir,
      quitApp: () => { quitCalled = true; },
      spawnProcess: (cmd, args, opts) => {
        const ee = new EventEmitter();
        ee.unref = () => {};
        spawns.push({ cmd, args, opts });
        if (spawns.length === 1) {
          queueMicrotask(() => ee.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })));
        } else {
          queueMicrotask(() => ee.emit('spawn'));
        }
        return ee;
      },
    });

    const dl = await updater.download('10.0.2');
    assert.equal(dl.success, true);
    const inst = updater.install();
    assert.equal(inst.success, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(spawns.length, 2);
    assert.equal(spawns[0].opts.env.HG_PARENT_PID, '12345');
    assert.equal(spawns[0].opts.cwd, tmpDir);
    assert.match(spawns[1].cmd, /cmd\.exe$/i);
    assert.equal(spawns[1].args[0], '/d');
    assert.equal(spawns[1].args[1], '/c');
    assert.ok(fs.existsSync(spawns[1].args[2]));
    assert.equal(quitCalled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('assertAllowedRedirect rejects untrusted hosts and non-https protocols', () => {
  assert.doesNotThrow(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'objects.githubusercontent.com' }));
  assert.throws(() => assertAllowedRedirect({ protocol: 'http:', hostname: 'github.com' }));
  assert.throws(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'evil.example.com' }));
});

test('createWinPortableUpdater uses sessionFetch (system proxy path), follows trusted redirects, and blocks untrusted redirects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-portable-session-'));
  try {
    const exePath = path.join(dir, 'Hongguo.exe');
    fs.writeFileSync(exePath, Buffer.from('MZold'));
    const newBytes = Buffer.from('MZ' + 'session-fetch-ok'.repeat(16));
    const expectedHash = crypto.createHash('sha256').update(newBytes).digest('hex');

    const seenUrls = [];
    const sessionFetch = async (url) => {
      seenUrls.push(url);
      if (url.includes('/releases/tags/v10.0.6')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({
            tag_name: 'v10.0.6',
            assets: [
              { name: '红果短剧-10.0.6-便携版-win-x64.exe', size: newBytes.length, browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.6/portable.exe' },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.0.6/SHA256SUMS.txt' },
            ],
          }),
        };
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => `${expectedHash}  红果短剧-10.0.6-便携版-win-x64.exe\n`,
        };
      }
      if (url.startsWith('https://github.com/') && url.endsWith('/portable.exe')) {
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: 'https://objects.githubusercontent.com/github-production-release-asset/portable.exe' }),
          body: { cancel: async () => {} },
        };
      }
      if (url.startsWith('https://objects.githubusercontent.com/')) {
        let sent = false;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(newBytes.length) }),
          body: {
            getReader: () => ({
              read: async () => {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: new Uint8Array(newBytes) };
              },
              cancel: async () => {},
            }),
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const updater = createWinPortableUpdater({
      axios: { get: async () => { throw new Error('axios should not be called when sessionFetch is provided'); } },
      sessionFetch,
      currentVersion: '10.0.5',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: { PORTABLE_EXECUTABLE_FILE: exePath },
      pid: 2222,
      platform: 'win32',
    });

    const result = await updater.download('10.0.6');
    assert.equal(result.success, true);
    assert.equal(result.state.status, 'downloaded');
    assert.equal(seenUrls.some(u => u.startsWith('https://objects.githubusercontent.com/')), true);

    // Untrusted redirect must be blocked
    const evilUpdater = createWinPortableUpdater({
      axios: { get: async () => { throw new Error('unused'); } },
      sessionFetch: async () => ({
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://evil.example.com/payload.exe' }),
        body: { cancel: async () => {} },
      }),
      currentVersion: '10.0.5',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: { PORTABLE_EXECUTABLE_FILE: exePath },
      pid: 2223,
      platform: 'win32',
    });
    const blocked = await evilUpdater.download('10.0.6');
    assert.equal(blocked.success, false);
    assert.match(blocked.error, /不受信任域名/);

    // Final followed URL on untrusted host must also be blocked, and redirect:'follow' must be used
    const evilFollowed = createWinPortableUpdater({
      axios: { get: async () => { throw new Error('unused'); } },
      sessionFetch: async (_url, opts) => {
        if (opts?.redirect === 'manual') throw new Error('Redirect was cancelled');
        return {
          ok: true,
          status: 200,
          url: 'https://evil.example.com/payload.exe',
          headers: new Headers(),
          body: { cancel: async () => {} },
          text: async () => '{}',
        };
      },
      currentVersion: '10.0.5',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: { PORTABLE_EXECUTABLE_FILE: exePath },
      pid: 2224,
      platform: 'win32',
    });
    const blockedFollow = await evilFollowed.download('10.0.6');
    assert.equal(blockedFollow.success, false);
    assert.match(blockedFollow.error, /不受信任域名/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
