const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const {
  resolvePortableExePath,
  resolvePortableDirTarget,
  resolvePortableUpdateTarget,
  buildR2PortablePlan,
  selectPortableAsset,
  parseSha256ForAsset,
  canonicalStagedFilename,
  readZipEntryNames,
  validatePortableDirZip,
  extractPortableDirZip,
  assertAllowedRedirect,
  buildWindowsReplaceScript,
  buildWindowsReplaceCmdScript,
  buildWindowsDirReplaceScript,
  buildWindowsDirReplaceCmdScript,
  createWinPortableUpdater,
  UPDATE_LOG_FILENAME,
} = require('./win-portable-updater');
const { registerAppUpdateIpc } = require('./app-update-ipc');
const { makePortableZip, PORTABLE_MARKER } = require('../../scripts/make-zip');

/** Minimal ZIP builder supporting Store (0) and Deflate (8) + optional externalAttrs & CRC32. */
function buildTestZip(entries, { method = 0, withCrc = false } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const rawBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data || '');
    const entryMethod = item.method ?? method;
    const bodyBuf = entryMethod === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const crc = item.crc32 !== undefined
      ? item.crc32
      : (withCrc && typeof zlib.crc32 === 'function' ? (zlib.crc32(rawBuf) >>> 0) : 0);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(entryMethod, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bodyBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, bodyBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // version made by: Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(entryMethod, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(bodyBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((item.externalAttrs || 0) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + bodyBuf.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

test('resolvePortableExePath only accepts win32 .exe paths', () => {
  assert.equal(resolvePortableExePath({ platform: 'darwin', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\hongguo.exe' } }), '');
  assert.equal(resolvePortableExePath({ platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\hongguo.zip' } }), '');
  assert.equal(
    resolvePortableExePath({ platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Tools\\hongguo.exe' } }),
    'C:\\Tools\\hongguo.exe',
  );
});

test('buildR2PortablePlan builds official R2 URLs for exe and dir modes', () => {
  const dirPlan = buildR2PortablePlan('10.5.0', 'dir');
  assert.equal(dirPlan?.assetName, 'hongguo-downloader-10.5-win-x64.zip');
  assert.equal(dirPlan?.assetUrl, 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.5/hongguo-downloader-10.5-win-x64.zip');
  assert.equal(dirPlan?.checksumUrl, 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.5/SHA256SUMS.txt');

  const exePlan = buildR2PortablePlan('10.4.9', 'exe');
  assert.equal(exePlan?.assetName, 'hongguo-downloader-10.4.9-win-x64.exe');
  assert.equal(exePlan?.assetUrl, 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.4.9/hongguo-downloader-10.4.9-win-x64.exe');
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

test('createWinPortableUpdater prefers R2 mirror for exe download, verifies SHA-256 + PE, and spawns replace script', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-win-portable-'));
  try {
    const fakeExePath = path.join(tmpDir, 'hongguo.exe');
    fs.writeFileSync(fakeExePath, Buffer.from('MZold-binary'));
    const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('new-portable-binary-content')]);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');

    const states = [];
    const seenUrls = [];
    let spawned = null;
    let quitCalled = false;

    const axios = {
      async get(url, opts = {}) {
        seenUrls.push(url);
        if (url === 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.0.2/SHA256SUMS.txt') {
          return { data: `${sha256}  hongguo-downloader-10.0.2-win-x64.exe\n` };
        }
        if (url === 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.0.2/hongguo-downloader-10.0.2-win-x64.exe'
          && opts.responseType === 'stream') {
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
    assert.ok(seenUrls.every((u) => u.startsWith('https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/')));
    assert.equal(path.basename(updater._getStagedInfo().stagedFile), canonicalStagedFilename('10.0.2', 'exe'));

    const inst = updater.install();
    assert.equal(inst.success, true);
    await waitFor(() => quitCalled);
    assert.equal(spawned?.cmd, 'powershell.exe');
    assert.equal(spawned?.opts?.env?.HG_TARGET_EXE, path.win32.resolve(fakeExePath));
    assert.equal(spawned?.opts?.env?.HG_OLD_PID, '43210');
    assert.equal(spawned?.opts?.cwd, tmpDir);
    assert.ok(spawned?.opts?.env?.HG_READY_FILE);
    assert.ok(spawned?.opts?.env?.HG_LOG_FILE?.endsWith(UPDATE_LOG_FILENAME));
    assert.ok(fs.existsSync(spawned.args.at(-1)));
    assert.match(buildWindowsReplaceScript(), /Move-Item -LiteralPath \$target -Destination \$backup/);
    assert.match(buildWindowsReplaceScript(), /HG_PARENT_PID/);
    assert.match(buildWindowsReplaceScript(), /Remove-Item Env:PORTABLE_EXECUTABLE_FILE/);
    assert.match(buildWindowsReplaceScript(), /Start-Process -FilePath \$exePath -WorkingDirectory \$workDir/);
    assert.equal(spawned?.opts?.windowsHide, true);
    assert.ok(states.includes('downloaded'));
    assert.ok(states.includes('installing'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createWinPortableUpdater falls back to GitHub when R2 returns 404, and falls back to cmd.exe when PowerShell exits early before handshake', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-win-portable-fallback-'));
  try {
    const fakeExePath = path.join(tmpDir, 'hongguo.exe');
    fs.writeFileSync(fakeExePath, Buffer.from('MZold-binary'));
    const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('new-portable-fallback-content')]);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');

    const spawns = [];
    const seenUrls = [];
    let quitCalled = false;
    const axios = {
      async get(url, opts = {}) {
        seenUrls.push(url);
        if (url.includes('.r2.dev/')) {
          throw Object.assign(new Error('HTTP 404'), { status: 404 });
        }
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
      readyTimeoutMs: 400,
      readyPollMs: 10,
      quitApp: () => { quitCalled = true; },
      spawnProcess: (cmd, args, opts) => {
        const ee = new EventEmitter();
        ee.unref = () => {};
        ee.kill = () => {};
        spawns.push({ cmd, args, opts });
        if (spawns.length === 1) {
          // Simulate PowerShell spawning successfully, then getting killed / failing with exit 1 BEFORE writing HG_READY_FILE.
          queueMicrotask(() => {
            ee.emit('spawn');
            setTimeout(() => ee.emit('exit', 1, null), 10);
          });
        } else {
          // Simulate cmd.exe writing HG_READY_FILE cleanly.
          queueMicrotask(() => {
            ee.emit('spawn');
            fs.writeFileSync(opts.env.HG_READY_FILE, 'ready');
          });
        }
        return ee;
      },
    });

    const dl = await updater.download('10.0.2');
    assert.equal(dl.success, true);
    assert.ok(seenUrls[0].includes('.r2.dev/'), 'must try R2 first');
    assert.ok(seenUrls.some((u) => u.includes('api.github.com')), 'must fall back to GitHub after R2 404');

    const inst = updater.install();
    assert.equal(inst.success, true);
    await waitFor(() => quitCalled);
    assert.equal(spawns.length, 2);
    assert.equal(spawns[0].opts.env.HG_PARENT_PID, '12345');
    assert.equal(spawns[0].opts.cwd, tmpDir);
    assert.match(spawns[1].cmd, /cmd\.exe$/i);
    assert.equal(spawns[1].args[0], '/d');
    assert.equal(spawns[1].args[1], '/c');
    assert.ok(fs.existsSync(spawns[1].args[2]));
    const logContent = fs.readFileSync(path.join(tmpDir, UPDATE_LOG_FILENAME), 'utf8');
    assert.match(logContent, /PowerShell failed \(exited_1\), falling back to cmd\.exe/);
    assert.match(logContent, /cmd\.exe ready \(handshake\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('assertAllowedRedirect trusts R2 mirror and GitHub hosts, rejects untrusted hosts and non-https', () => {
  assert.doesNotThrow(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev' }));
  assert.doesNotThrow(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'objects.githubusercontent.com' }));
  assert.throws(() => assertAllowedRedirect({ protocol: 'http:', hostname: 'github.com' }));
  assert.throws(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'evil.example.com' }));
});

test('createWinPortableUpdater uses sessionFetch, follows trusted redirects, and blocks untrusted redirects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-portable-session-'));
  try {
    const exePath = path.join(dir, 'Hongguo.exe');
    fs.writeFileSync(exePath, Buffer.from('MZold'));
    const newBytes = Buffer.from('MZ' + 'session-fetch-ok'.repeat(16));
    const expectedHash = crypto.createHash('sha256').update(newBytes).digest('hex');

    const seenUrls = [];
    const sessionFetch = async (url) => {
      seenUrls.push(url);
      if (url.includes('.r2.dev/')) {
        return { ok: false, status: 404, headers: new Headers(), body: { cancel: async () => {} } };
      }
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
    assert.equal(seenUrls.some((u) => u.startsWith('https://objects.githubusercontent.com/')), true);

    // Parallel 206 Range download via sessionFetch respects getConcurrency() and verifies SHA-256 + PE
    const parallelPayload = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(320 * 1024, 0x5a)]);
    for (let i = 2; i < parallelPayload.length; i += 1) parallelPayload[i] = (i * 13) & 0xff;
    const parallelHash = crypto.createHash('sha256').update(parallelPayload).digest('hex');
    const seenRanges = [];
    const parallelUpdater = createWinPortableUpdater({
      axios: { get: async () => { throw new Error('unused'); } },
      sessionFetch: async (url, opts = {}) => {
        if (url.endsWith('SHA256SUMS.txt')) {
          return { ok: true, status: 200, headers: new Headers(), text: async () => `${parallelHash}  hongguo-downloader-10.0.7-win-x64.exe\n` };
        }
        if (url.endsWith('hongguo-downloader-10.0.7-win-x64.exe')) {
          const range = opts.headers?.Range || '';
          seenRanges.push(range);
          const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(range);
          const start = Number(s);
          const end = Math.min(parallelPayload.length - 1, Number(e));
          const slice = parallelPayload.subarray(start, end + 1);
          let sent = false;
          return {
            ok: true,
            status: 206,
            url,
            headers: new Headers({
              'content-range': `bytes ${start}-${end}/${parallelPayload.length}`,
              'content-length': String(slice.length),
              etag: '"portable-r2-etag"',
            }),
            body: {
              getReader: () => ({
                read: async () => {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: new Uint8Array(slice) };
                },
                cancel: async () => {},
              }),
            },
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      currentVersion: '10.0.6',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: { PORTABLE_EXECUTABLE_FILE: exePath },
      pid: 2229,
      platform: 'win32',
      getConcurrency: () => 4,
      parallelDownloadOptions: { chunkSize: 64 * 1024, minParallelBytes: 128 * 1024, probeSize: 64 * 1024 },
    });
    const parallelRes = await parallelUpdater.download('10.0.7');
    assert.equal(parallelRes.success, true);
    assert.ok(seenRanges.length >= 5, `expected multi-chunk Range download, got ${seenRanges.length}`);
    assert.deepEqual(fs.readFileSync(parallelUpdater._getStagedInfo().stagedFile), parallelPayload);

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

test('resolvePortableDirTarget & resolvePortableUpdateTarget distinguish exe, dir, and standard installs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-dir-target-'));
  try {
    const exePath = path.join(tmpDir, '红果短剧.exe');
    fs.writeFileSync(exePath, Buffer.from('MZold'));

    assert.equal(resolvePortableDirTarget({ platform: 'win32', env: {}, execPath: exePath }), null);
    assert.equal(resolvePortableUpdateTarget({ platform: 'win32', env: {}, execPath: exePath }), null);

    fs.writeFileSync(path.join(tmpDir, PORTABLE_MARKER), 'portable');
    const dirTarget = resolvePortableUpdateTarget({ platform: 'win32', env: {}, execPath: exePath });
    assert.equal(dirTarget?.mode, 'dir');
    assert.equal(dirTarget?.fsDir, tmpDir);

    const exeTarget = resolvePortableUpdateTarget({
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_FILE: 'D:\\Apps\\hongguo.exe' },
      execPath: exePath,
    });
    assert.equal(exeTarget?.mode, 'exe');
    assert.equal(exeTarget?.targetExe, 'D:\\Apps\\hongguo.exe');

    assert.equal(resolvePortableDirTarget({ platform: 'darwin', env: {}, execPath: exePath }), null);
    assert.equal(resolvePortableDirTarget({ platform: 'win32', env: {}, execPath: 'C:\\红果短剧.exe', existsSync: () => true }), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('selectPortableAsset(assets, "dir") picks win-x64.zip and ignores mac/source zips', () => {
  const assets = [
    { name: 'hongguo-downloader-10.2.7-mac-arm64.zip', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.2.7/mac-arm64.zip' },
    { name: 'hongguo-downloader-10.2.7-windows-source.zip', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.2.7/windows-source.zip' },
    { name: 'hongguo-downloader-10.2.7-win-x64.exe', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.2.7/win-x64.exe' },
    { name: 'hongguo-downloader-10.2.7-win-x64.zip', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.2.7/win-x64.zip', size: 1234 },
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.2.7/SHA256SUMS.txt' },
  ];
  const picked = selectPortableAsset(assets, 'dir');
  assert.equal(picked.asset?.name, 'hongguo-downloader-10.2.7-win-x64.zip');
  assert.equal(picked.zipAsset?.name, 'hongguo-downloader-10.2.7-win-x64.zip');
  assert.equal(picked.exeAsset, null);
  assert.equal(picked.checksumAsset?.name, 'SHA256SUMS.txt');
});

test('makePortableZip produces an unpacked directory portable ZIP that passes validatePortableDirZip and leaves win-unpacked clean', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-make-zip-'));
  try {
    const fakeRoot = path.join(tmpDir, 'repo');
    const unpacked = path.join(fakeRoot, 'dist', 'win-unpacked');
    fs.mkdirSync(path.join(unpacked, 'resources', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'package.json'), JSON.stringify({
      name: 'hongguo-downloader',
      version: '10.2.6',
      build: { productName: '红果短剧' },
    }));
    fs.writeFileSync(path.join(unpacked, '红果短剧.exe'), Buffer.from('MZ-fake-electron'));
    fs.writeFileSync(path.join(unpacked, 'resources', 'app.asar'), Buffer.from('fake-asar'));
    fs.writeFileSync(path.join(unpacked, 'resources', 'bin', 'ffmpeg.exe'), Buffer.from('MZ-ffmpeg'));

    const outZip = path.join(fakeRoot, 'dist', 'windows-release', 'hongguo-downloader-10.2.6-win-x64.zip');
    const res = makePortableZip({
      root: fakeRoot,
      srcDir: unpacked,
      outPath: outZip,
      sevenZip: null,
    });
    assert.equal(res.zipPath, outZip);
    assert.equal(res.folderName, '');
    assert.ok(fs.existsSync(outZip));
    assert.ok(fs.existsSync(unpacked));
    assert.equal(fs.existsSync(path.join(unpacked, PORTABLE_MARKER)), false);

    const validated = validatePortableDirZip(outZip);
    assert.equal(validated.ok, true);
    assert.equal(validated.exeName, '红果短剧.exe');
    const names = readZipEntryNames(outZip);
    assert.ok(names.entries.includes(PORTABLE_MARKER));
    assert.ok(names.entries.includes('红果短剧.exe'));
    assert.ok(names.entries.every((name) => !name.startsWith('红果短剧-10.2.6/')));

    assert.throws(() => makePortableZip({ root: fakeRoot, srcDir: unpacked, outPath: outZip, folderName: '../escape', sevenZip: null }), /无效的压缩顶层目录名/);
    assert.throws(() => makePortableZip({ root: fakeRoot, srcDir: unpacked, outPath: outZip, folderName: 'win-unpacked', sevenZip: null }), /重名/);
    assert.throws(() => makePortableZip({ root: fakeRoot, srcDir: unpacked, outPath: path.join(unpacked, 'inside.zip'), sevenZip: null }), /待压缩目录内部/);

    fs.mkdirSync(path.join(unpacked, 'data'), { recursive: true });
    assert.throws(() => makePortableZip({ root: fakeRoot, srcDir: unpacked, outPath: outZip, sevenZip: null }), /data 目录/);
    assert.ok(fs.existsSync(unpacked));
    assert.equal(fs.existsSync(path.join(unpacked, PORTABLE_MARKER)), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validatePortableDirZip & extractPortableDirZip support deflated UTF-8 zips, rename target exe, skip data, and block unsafe entries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-zip-extract-'));
  try {
    const deflatedZip = path.join(tmpDir, 'deflated.zip');
    fs.writeFileSync(deflatedZip, buildTestZip([
      { name: '红果短剧-10.5/portable.marker', data: 'portable\n' },
      { name: '红果短剧-10.5/红果短剧.exe', data: 'MZnew-electron-exe-payload' },
      { name: '红果短剧-10.5/resources/app.asar', data: 'deflated-asar-data-'.repeat(50) },
      { name: '红果短剧-10.5/data/should-not-extract.json', data: '{}' },
    ], { method: 8, withCrc: true }));

    const outDir = path.join(tmpDir, 'extracted');
    const extracted = await extractPortableDirZip(deflatedZip, outDir, { targetExeName: 'hongguo.exe' });
    assert.equal(extracted.payloadDir, outDir);
    assert.equal(extracted.exeName, 'hongguo.exe');
    assert.equal(fs.readFileSync(path.join(outDir, 'hongguo.exe'), 'utf8'), 'MZnew-electron-exe-payload');
    assert.equal(fs.existsSync(path.join(outDir, '红果短剧.exe')), false);
    assert.equal(fs.readFileSync(path.join(outDir, 'resources', 'app.asar'), 'utf8'), 'deflated-asar-data-'.repeat(50));
    assert.equal(fs.existsSync(path.join(outDir, 'data')), false, 'data/ must never be extracted from archive');

    // Corrupt CRC32 must fail extraction
    const badCrcZip = path.join(tmpDir, 'bad-crc.zip');
    fs.writeFileSync(badCrcZip, buildTestZip([
      { name: '红果短剧-10.5/portable.marker', data: 'portable\n', crc32: 0xdeadbeef },
      { name: '红果短剧-10.5/红果短剧.exe', data: 'MZok' },
      { name: '红果短剧-10.5/resources/app.asar', data: 'ok' },
    ], { method: 8 }));
    await assert.rejects(() => extractPortableDirZip(badCrcZip, path.join(tmpDir, 'out-bad-crc')), /校验失败/);

    // Legacy single-exe zip rejected
    const legacyZip = path.join(tmpDir, 'legacy.zip');
    fs.writeFileSync(legacyZip, buildTestZip([
      { name: 'hongguo-downloader-10.2.6-win-x64.exe', data: 'MZsingle' },
    ]));
    assert.deepEqual(validatePortableDirZip(legacyZip), { ok: false, reason: 'not_directory_portable' });

    // Zip-slip entry rejected
    const traversalZip = path.join(tmpDir, 'evil.zip');
    fs.writeFileSync(traversalZip, buildTestZip([
      { name: '红果短剧-10.2.7/portable.marker', data: 'ok' },
      { name: '红果短剧-10.2.7/resources/app.asar', data: 'ok' },
      { name: '红果短剧-10.2.7/红果短剧.exe', data: 'MZok' },
      { name: '../outside.dll', data: 'evil' },
    ]));
    assert.deepEqual(validatePortableDirZip(traversalZip), { ok: false, reason: 'unsafe_entry' });

    // Symlink entry rejected
    const symlinkZip = path.join(tmpDir, 'symlink.zip');
    fs.writeFileSync(symlinkZip, buildTestZip([
      { name: '红果短剧-10.2.7/portable.marker', data: 'ok' },
      { name: '红果短剧-10.2.7/resources/app.asar', data: 'ok' },
      { name: '红果短剧-10.2.7/红果短剧.exe', data: 'MZok' },
      { name: '红果短剧-10.2.7/link.dll', data: '../target', externalAttrs: (0o120777 << 16) },
    ]));
    assert.deepEqual(validatePortableDirZip(symlinkZip), { ok: false, reason: 'unsafe_entry' });

    // Case-insensitive duplicate entry rejected
    const duplicateZip = path.join(tmpDir, 'dup.zip');
    fs.writeFileSync(duplicateZip, buildTestZip([
      { name: '红果短剧-10.2.7/portable.marker', data: 'ok' },
      { name: '红果短剧-10.2.7/resources/app.asar', data: 'ok' },
      { name: '红果短剧-10.2.7/红果短剧.exe', data: 'MZok' },
      { name: '红果短剧-10.2.7/红果短剧.EXE', data: 'MZdup' },
    ]));
    assert.deepEqual(validatePortableDirZip(duplicateZip), { ok: false, reason: 'duplicate_entry' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createWinPortableUpdater directory mode pre-extracts in Node, reuses verified cache across restarts, and handles fallback/blocked helpers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-win-dir-updater-'));
  try {
    const appDir = path.join(tmpDir, '红果短剧-10.4.9');
    fs.mkdirSync(path.join(appDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(appDir, '.hongguo-update-stage-111-1'), { recursive: true });
    // Uncommitted non-empty backup (e.g. failed rollback) must be preserved
    fs.mkdirSync(path.join(appDir, '.hongguo-update-backup-111-1'), { recursive: true });
    fs.writeFileSync(path.join(appDir, '.hongguo-update-backup-111-1', 'old.dll'), 'keep-me');
    // Committed backup residual (with .ok marker) should be cleaned
    fs.mkdirSync(path.join(appDir, '.hongguo-update-backup-111-2'), { recursive: true });
    fs.writeFileSync(path.join(appDir, '.hongguo-update-backup-111-2', 'stale.dll'), 'remove-me');
    fs.writeFileSync(path.join(appDir, '.hongguo-update-backup-111-2.ok'), 'ok');
    // Empty backup directory and orphan .ok marker should be cleaned
    fs.mkdirSync(path.join(appDir, '.hongguo-update-backup-111-3'), { recursive: true });
    fs.writeFileSync(path.join(appDir, '.hongguo-update-backup-111-4.ok'), 'ok');
    const exePath = path.join(appDir, '红果短剧.exe');
    fs.writeFileSync(exePath, Buffer.from('MZold'));
    fs.writeFileSync(path.join(appDir, PORTABLE_MARKER), 'portable');

    const validZipBuf = buildTestZip([
      { name: '红果短剧-10.5/portable.marker', data: 'portable\n' },
      { name: '红果短剧-10.5/红果短剧.exe', data: 'MZnew-electron-exe' },
      { name: '红果短剧-10.5/resources/app.asar', data: 'new-asar' },
    ], { method: 8, withCrc: true });
    const validSha = crypto.createHash('sha256').update(validZipBuf).digest('hex');

    let zipDownloads = 0;
    const makeR2Axios = (zipBytes, sha) => ({
      async get(url, opts = {}) {
        if (url === 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.5/SHA256SUMS.txt') {
          return { data: `${sha}  hongguo-downloader-10.5-win-x64.zip\n` };
        }
        if (url === 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.5/hongguo-downloader-10.5-win-x64.zip'
          && opts.responseType === 'stream') {
          zipDownloads += 1;
          return { headers: { 'content-length': String(zipBytes.length) }, data: Readable.from([zipBytes]) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    // Reject legacy single-exe zip before quitting the app
    const legacyZipBuf = buildTestZip([{ name: 'hongguo-downloader-10.5-win-x64.exe', data: 'MZlegacy' }]);
    const legacySha = crypto.createHash('sha256').update(legacyZipBuf).digest('hex');
    const legacyUpdater = createWinPortableUpdater({
      axios: makeR2Axios(legacyZipBuf, legacySha),
      currentVersion: '10.4.9',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: {},
      execPath: exePath,
      pid: 55501,
      platform: 'win32',
      tempDir: tmpDir,
    });
    const legacyRes = await legacyUpdater.download('10.5');
    assert.equal(legacyRes.success, false);
    assert.match(legacyRes.error, /不是目录便携版格式/);

    // 1) First download via R2 mirror -> caches as .hongguo-update-v10.5.new.zip
    zipDownloads = 0;
    const spawns = [];
    let quitCalled = false;
    const updater = createWinPortableUpdater({
      axios: makeR2Axios(validZipBuf, validSha),
      currentVersion: '10.4.9',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: {},
      execPath: exePath,
      pid: 55502,
      platform: 'win32',
      tempDir: tmpDir,
      readyTimeoutMs: 400,
      readyPollMs: 10,
      quitApp: () => { quitCalled = true; },
      spawnProcess: (cmd, args, opts) => {
        const ee = new EventEmitter();
        ee.unref = () => {};
        ee.kill = () => {};
        spawns.push({ cmd, args, opts });
        if (spawns.length === 1) {
          queueMicrotask(() => ee.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })));
        } else {
          queueMicrotask(() => {
            ee.emit('spawn');
            fs.writeFileSync(opts.env.HG_READY_FILE, 'ready');
          });
        }
        return ee;
      },
    });

    const dl = await updater.download('10.5');
    assert.equal(dl.success, true);
    assert.equal(dl.state.status, 'downloaded');
    assert.equal(zipDownloads, 1);
    assert.equal(updater._getStagedInfo().stagedMode, 'dir');
    assert.equal(path.basename(updater._getStagedInfo().stagedFile), '.hongguo-update-v10.5.new.zip');
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-stage-111-1')), false);
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-backup-111-1', 'old.dll')), true);
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-backup-111-2')), false);
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-backup-111-2.ok')), false);
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-backup-111-3')), false);
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-backup-111-4.ok')), false);

    // 2) Simulated app restart: fresh updater instance MUST reuse the verified .new.zip without re-downloading!
    const restartedStates = [];
    let blockedQuitCalled = false;
    const restartedUpdater = createWinPortableUpdater({
      axios: makeR2Axios(validZipBuf, validSha),
      currentVersion: '10.4.9',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: (s) => restartedStates.push(s),
      env: {},
      execPath: exePath,
      pid: 55503,
      platform: 'win32',
      tempDir: tmpDir,
      readyTimeoutMs: 120,
      readyPollMs: 10,
      quitApp: () => { blockedQuitCalled = true; },
      spawnProcess: () => {
        // Simulate BOTH PowerShell and cmd.exe blocked by AV (never write HG_READY_FILE)
        const ee = new EventEmitter();
        ee.unref = () => {};
        ee.kill = () => {};
        queueMicrotask(() => {
          ee.emit('spawn');
          setTimeout(() => ee.emit('exit', 5, null), 10);
        });
        return ee;
      },
    });
    const reusedDl = await restartedUpdater.download('10.5');
    assert.equal(reusedDl.success, true);
    assert.equal(reusedDl.state.status, 'downloaded');
    assert.equal(zipDownloads, 1, 'verified local .new.zip must be reused without downloading again');

    // When BOTH PowerShell and cmd.exe fail handshake, app MUST NOT quit and must show an error while retaining .new.zip
    const blockedInst = restartedUpdater.install();
    assert.equal(blockedInst.success, true);
    await waitFor(() => restartedUpdater.getState().status === 'error');
    assert.equal(blockedQuitCalled, false, 'app must not quit if both PowerShell and cmd.exe fail to start');
    assert.equal(restartedUpdater.getState().downloaded, true, 'retained downloaded state allows retry');
    assert.match(restartedUpdater.getState().error, /安全软件拦截/);
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-v10.5.new.zip')), true, 'staged zip preserved for reuse');

    // 3) Also verify legacy PID-named .hongguo-update-9740-1.new.zip is automatically reused & normalized
    fs.renameSync(path.join(appDir, '.hongguo-update-v10.5.new.zip'), path.join(appDir, '.hongguo-update-9740-1.new.zip'));
    const legacyReuseUpdater = createWinPortableUpdater({
      axios: makeR2Axios(validZipBuf, validSha),
      currentVersion: '10.4.9',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: {},
      execPath: exePath,
      pid: 55504,
      platform: 'win32',
      tempDir: tmpDir,
    });
    const legacyReuseRes = await legacyReuseUpdater.download('10.5');
    assert.equal(legacyReuseRes.success, true);
    assert.equal(zipDownloads, 1, 'legacy PID-named verified zip must also be reused without re-downloading');
    assert.equal(fs.existsSync(path.join(appDir, '.hongguo-update-v10.5.new.zip')), true);

    // 4) Full install on first updater: pre-extracts in Node before quitting, then spawns PS -> CMD fallback
    const inst = updater.install();
    assert.equal(inst.success, true);
    await waitFor(() => quitCalled);
    assert.equal(spawns.length, 2);
    assert.equal(spawns[0].opts.env.HG_OLD_PID, '55502');
    assert.equal(spawns[0].opts.env.HG_TARGET_EXE, path.win32.resolve(exePath));
    assert.match(spawns[0].opts.env.HG_STAGED_ZIP, /\.hongguo-update-v10\.5\.new\.zip$/);
    assert.match(spawns[0].opts.env.HG_PAYLOAD_DIR, /\.hongguo-update-stage-55502-/);
    assert.equal(spawns[0].opts.env.HG_PAYLOAD_DIR, spawns[0].opts.env.HG_EXTRACT_DIR);
    assert.match(spawns[0].opts.env.HG_BACKUP_DIR, /\.hongguo-update-backup-55502-/);
    // Pre-extracted payload MUST already exist on disk before PowerShell/CMD runs!
    const preExtractedDir = path.join(appDir, path.win32.basename(spawns[0].opts.env.HG_PAYLOAD_DIR));
    assert.equal(fs.existsSync(path.join(preExtractedDir, 'portable.marker')), true);
    assert.equal(fs.existsSync(path.join(preExtractedDir, 'resources', 'app.asar')), true);
    assert.equal(fs.existsSync(path.join(preExtractedDir, '红果短剧.exe')), true);
    assert.match(spawns[1].cmd, /cmd\.exe$/i);
    assert.ok(fs.existsSync(spawns[1].args[2]));

    // Verify PowerShell dir replace script is ConstrainedLanguage-safe (no Add-Type / .NET static calls)
    const psScript = buildWindowsDirReplaceScript();
    assert.doesNotMatch(psScript, /Add-Type/);
    assert.doesNotMatch(psScript, /\[System\.IO\./);
    assert.doesNotMatch(psScript, /New-Object/);
    assert.match(psScript, /\$env:HG_PAYLOAD_DIR/);
    assert.match(psScript, /\$env:HG_READY_FILE/);
    assert.match(psScript, /\$env:HG_LOG_FILE/);
    assert.match(psScript, /portable\.marker/);
    assert.match(psScript, /resources\\app\.asar/);
    assert.match(psScript, /-ieq "data"/);
    assert.match(psScript, /Start-TargetApp \$targetExe \$targetDirFull/);
    assert.ok(
      psScript.indexOf('$placed += $name') < psScript.indexOf('Move-PathRetry $item.FullName $dest'),
      '$placed must be recorded before Move-PathRetry so rollback cleans half-copied destinations',
    );
    assert.ok(
      psScript.indexOf('Set-Content -LiteralPath $backupCommitted -Value "ok"') > psScript.indexOf('exit 1\r\n  }')
        && psScript.indexOf('Set-Content -LiteralPath $backupCommitted -Value "ok"') < psScript.indexOf('Remove-PathRetry $backupDir 10'),
      'PS1 script must mark backup committed only after replace succeeds and before removing backupDir',
    );

    const cmdScript = buildWindowsDirReplaceCmdScript();
    assert.match(cmdScript, /chcp 65001/);
    assert.match(cmdScript, /DisableDelayedExpansion/);
    assert.doesNotMatch(cmdScript, /tar\.exe/);
    assert.match(cmdScript, /HG_READY_FILE/);
    assert.match(cmdScript, /HG_LOG_FILE/);
    assert.match(cmdScript, /PLACED_LIST=%HG_EXTRACT_DIR%\.placed\.list/);
    assert.match(cmdScript, /call :replace_item/);
    assert.match(cmdScript, /call :remove_placed/);
    assert.match(cmdScript, /if \/I "%ITEM%"=="data" exit \/b 0/);
    assert.match(
      cmdScript,
      /if not "%FAILED%"=="0" goto rollback\r\n> "%BACKUP_OK%" echo ok\r\nrd \/s \/q "%HG_BACKUP_DIR%" >nul 2>nul\r\nif not exist "%HG_BACKUP_DIR%" del \/f \/q "%BACKUP_OK%" >nul 2>nul/,
      'CMD script must mark backup committed only after replace succeeds and before removing backupDir',
    );
    assert.match(cmdScript, /\r\nrd "%HG_BACKUP_DIR%" >nul 2>nul\r\n:fail_clean/);
    assert.match(buildWindowsReplaceCmdScript(), /chcp 65001/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('registerAppUpdateIpc enables in-app updates for directory portable builds with portable.marker', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-ipc-dir-portable-'));
  try {
    const exePath = path.join(tmpDir, '红果短剧.exe');
    fs.writeFileSync(exePath, Buffer.from('MZapp'));
    fs.writeFileSync(path.join(tmpDir, PORTABLE_MARKER), 'portable');

    const handlers = new Map();
    const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
    let installerRef = null;
    const api = registerAppUpdateIpc({
      ipcMain,
      app: { isPackaged: true, quit: () => {} },
      shell: { openExternal: async () => {} },
      axios: {},
      availableRelease: () => null,
      APP_VERSION: '10.2.6',
      IS_PREVIEW: false,
      getPortableConfig: () => ({ mode: 'portable', portableDir: tmpDir }),
      proc: { platform: 'win32', env: {}, execPath: exePath, pid: 1001, ppid: 1000, arch: 'x64' },
      getMainWindow: () => null,
      getCurrentSettings: () => ({ app_updates_enabled: true }),
      getProxyStartupFallback: () => false,
      matchesProxyAuth: () => false,
      proxyManager: {},
      resolveProxyConfig: () => ({}),
      applyProxyToSession: async () => {},
      sendToRenderer: () => {},
      getAppUpdateInstallerRef: () => installerRef,
      setAppUpdateInstallerRef: (v) => { installerRef = v; },
      getAppUpdaterRef: () => null,
      setAppUpdaterRef: () => {},
      loadAutoUpdater: () => { throw new Error('autoUpdater must not be used for directory portable'); },
      getLatestAppRelease: () => null,
      setLatestAppRelease: () => {},
      getUpdateDownloadGeneration: () => 1,
      bumpUpdateDownloadGeneration: () => {},
      getInstallBlocker: () => '',
    });

    assert.deepEqual(api.appUpdateSupport(), { supported: true, reason: '' });

    fs.unlinkSync(path.join(tmpDir, PORTABLE_MARKER));
    const unsupported = api.appUpdateSupport();
    assert.equal(unsupported.supported, false);
    assert.match(unsupported.reason, /便携版需手动更新/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PowerShell 5.1 & CMD scripts avoid unsupported -LiteralPath on New-Item and quote special-character paths', () => {
  const exePs = buildWindowsReplaceScript();
  const dirPs = buildWindowsDirReplaceScript();
  const exeCmd = buildWindowsReplaceCmdScript();
  const dirCmd = buildWindowsDirReplaceCmdScript();

  assert.doesNotMatch(dirPs, /New-Item[^\r\n]*-LiteralPath/i);
  assert.match(dirPs, /New-Item -ItemType Directory -Path \$backupDir -Force \| Out-Null/);
  assert.match(dirPs, /throw "Failed to create backup directory"/);

  for (const [label, script] of [['exePs', exePs], ['dirPs', dirPs]]) {
    for (const line of script.split(/\r?\n/)) {
      if (/\bNew-Item\b/i.test(line)) {
        assert.doesNotMatch(line, /-LiteralPath/i, `${label} New-Item must not use -LiteralPath: ${line}`);
      }
      if (/Start-Process\s+-FilePath\s+"cmd\.exe"/i.test(line)) {
        assert.doesNotMatch(line, /-ArgumentList\s+@\(/, `${label} cmd.exe relaunch must pass a quoted string, not an array`);
        assert.match(line, /-ArgumentList\s+\('\/d \/c start "" \/D "' \+ \$workDir \+ '" "' \+ \$exePath \+ '"'\)/, `${label} cmd.exe relaunch must quote $workDir and $exePath`);
      }
    }
  }

  assert.match(exeCmd, /setlocal EnableExtensions DisableDelayedExpansion/);
  assert.doesNotMatch(exeCmd, /PLACED_LIST/);
  assert.match(dirCmd, /mkdir "%HG_BACKUP_DIR%" >nul 2>nul\r\nif not exist "%HG_BACKUP_DIR%" goto fail_clean/);
  assert.match(dirCmd, /dir \/a \/b "%HG_PAYLOAD_DIR%"/);
  assert.match(dirCmd, /dir \/a \/b "%HG_BACKUP_DIR%"/);
  assert.match(dirCmd, /del \/a \/f \/q "%HG_TARGET_DIR%\\%~1"/);
});

test('directory mode pre-creates backupDir in special-char path, cleans both temp dirs on launch failure, and resets state when staged zip disappears', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-win-special-'));
  try {
    const appDir = path.join(tmpDir, '红果短剧 [1] & (测试) !v10');
    fs.mkdirSync(path.join(appDir, 'data'), { recursive: true });
    const exePath = path.join(appDir, '红果短剧.exe');
    fs.writeFileSync(exePath, Buffer.from('MZold'));
    fs.writeFileSync(path.join(appDir, PORTABLE_MARKER), 'portable');

    const validZipBuf = buildTestZip([
      { name: '红果短剧-10.5.3/portable.marker', data: 'portable\n' },
      { name: '红果短剧-10.5.3/红果短剧.exe', data: 'MZnew' },
      { name: '红果短剧-10.5.3/resources/app.asar', data: 'new-asar' },
    ], { method: 8, withCrc: true });
    const validSha = crypto.createHash('sha256').update(validZipBuf).digest('hex');

    const axios = {
      async get(url, opts = {}) {
        if (url === 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.5.3/SHA256SUMS.txt') {
          return { data: `${validSha}  hongguo-downloader-10.5.3-win-x64.zip\n` };
        }
        if (url === 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.5.3/hongguo-downloader-10.5.3-win-x64.zip'
          && opts.responseType === 'stream') {
          return { headers: { 'content-length': String(validZipBuf.length) }, data: Readable.from([validZipBuf]) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    };

    // 1) Pre-created backupDir exists before PowerShell handshake completes
    let capturedBackupDir = '';
    let capturedExtractDir = '';
    let backupExistedAtSpawn = false;
    let quitCalled = false;
    const okUpdater = createWinPortableUpdater({
      axios,
      currentVersion: '10.5.2',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: {},
      execPath: exePath,
      pid: 66101,
      platform: 'win32',
      tempDir: tmpDir,
      readyTimeoutMs: 300,
      readyPollMs: 10,
      quitApp: () => { quitCalled = true; },
      spawnProcess: (_cmd, _args, opts) => {
        const ee = new EventEmitter();
        ee.unref = () => {};
        ee.kill = () => {};
        capturedBackupDir = path.join(appDir, path.win32.basename(opts.env.HG_BACKUP_DIR));
        capturedExtractDir = path.join(appDir, path.win32.basename(opts.env.HG_EXTRACT_DIR));
        backupExistedAtSpawn = fs.existsSync(capturedBackupDir) && fs.statSync(capturedBackupDir).isDirectory();
        queueMicrotask(() => {
          ee.emit('spawn');
          fs.writeFileSync(opts.env.HG_READY_FILE, 'ready');
        });
        return ee;
      },
    });
    assert.equal((await okUpdater.download('10.5.3')).success, true);
    assert.equal(okUpdater.install().success, true);
    await waitFor(() => quitCalled);
    assert.equal(backupExistedAtSpawn, true, 'Node must pre-create backupDir before spawning helper');
    assert.equal(fs.existsSync(capturedExtractDir), true);
    assert.equal(fs.existsSync(capturedBackupDir), true);

    // 2) Both helpers fail handshake -> extractDir and backupDir must both be cleaned
    let failBackupDir = '';
    let failExtractDir = '';
    const failUpdater = createWinPortableUpdater({
      axios,
      currentVersion: '10.5.2',
      isEnabled: () => true,
      installBlocker: () => '',
      emit: () => {},
      env: {},
      execPath: exePath,
      pid: 66102,
      platform: 'win32',
      tempDir: tmpDir,
      readyTimeoutMs: 120,
      readyPollMs: 10,
      quitApp: () => { throw new Error('must not quit on double failure'); },
      spawnProcess: (_cmd, _args, opts) => {
        const ee = new EventEmitter();
        ee.unref = () => {};
        ee.kill = () => {};
        failBackupDir = path.join(appDir, path.win32.basename(opts.env.HG_BACKUP_DIR));
        failExtractDir = path.join(appDir, path.win32.basename(opts.env.HG_EXTRACT_DIR));
        queueMicrotask(() => {
          ee.emit('spawn');
          setTimeout(() => ee.emit('exit', 1, null), 10);
        });
        return ee;
      },
    });
    assert.equal((await failUpdater.download('10.5.3')).success, true);
    assert.equal(failUpdater.install().success, true);
    await waitFor(() => failUpdater.getState().status === 'error');
    assert.equal(fs.existsSync(failExtractDir), false, 'extractDir must be cleaned after double failure');
    assert.equal(fs.existsSync(failBackupDir), false, 'backupDir must be cleaned after double failure');

    // 3) Staged zip removed before install -> state resets so UI can re-download
    const stagedZip = failUpdater._getStagedInfo().stagedFile;
    fs.unlinkSync(stagedZip);
    const missingRes = failUpdater.install();
    assert.equal(missingRes.success, false);
    assert.match(missingRes.error, /更新文件已失效/);
    assert.equal(failUpdater.getState().status, 'error');
    assert.equal(failUpdater.getState().downloaded, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Windows PowerShell 5.1 & CMD dir replace scripts run end-to-end in special-char directories', {
  skip: process.platform !== 'win32',
}, () => {
  const runScenario = (mode, precreateBackup) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `hg-win-e2e-${mode}-`));
    try {
      const targetDir = path.join(tmpDir, '红果短剧 [1] & (测试) !v10');
      const targetExe = path.join(targetDir, '红果短剧.exe');
      const extractDir = path.join(targetDir, '.hongguo-update-stage-999-1');
      const backupDir = path.join(targetDir, '.hongguo-update-backup-999-1');
      const stagedZip = path.join(targetDir, '.hongguo-update-v10.5.3.new.zip');
      const readyFile = path.join(tmpDir, 'ready.ok');
      const logFile = path.join(targetDir, UPDATE_LOG_FILENAME);

      fs.mkdirSync(path.join(targetDir, 'resources'), { recursive: true });
      fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, PORTABLE_MARKER), 'old-marker');
      fs.writeFileSync(targetExe, 'MZold');
      fs.writeFileSync(path.join(targetDir, 'resources', 'app.asar'), 'old-asar');
      fs.writeFileSync(path.join(targetDir, 'data', 'keep.json'), '{"ok":true}');

      fs.mkdirSync(path.join(extractDir, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(extractDir, PORTABLE_MARKER), 'new-marker');
      fs.writeFileSync(path.join(extractDir, '红果短剧.exe'), 'MZnew');
      fs.writeFileSync(path.join(extractDir, 'resources', 'app.asar'), 'new-asar');
      fs.writeFileSync(stagedZip, 'dummy-zip');
      if (precreateBackup) fs.mkdirSync(backupDir, { recursive: true });

      const env = {
        ...process.env,
        HG_OLD_PID: '999999',
        HG_TARGET_DIR: targetDir,
        HG_TARGET_EXE: targetExe,
        HG_STAGED_ZIP: stagedZip,
        HG_PAYLOAD_DIR: extractDir,
        HG_EXTRACT_DIR: extractDir,
        HG_BACKUP_DIR: backupDir,
        HG_RELAUNCH: '0',
        HG_READY_FILE: readyFile,
        HG_LOG_FILE: logFile,
      };

      if (mode === 'ps') {
        const scriptPath = path.join(tmpDir, 'dir-replace.ps1');
        fs.writeFileSync(scriptPath, `\uFEFF${buildWindowsDirReplaceScript()}`, 'utf8');
        const psBin = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const res = spawnSync(psBin, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
          env,
          encoding: 'utf8',
          timeout: 30000,
        });
        assert.equal(res.status, 0, `PS 5.1 failed (precreate=${precreateBackup}): ${res.stderr || res.stdout}`);
        assert.equal(fs.existsSync(scriptPath), false, 'PS script must self-delete');
      } else {
        const scriptPath = path.join(tmpDir, 'dir-replace.cmd');
        fs.writeFileSync(scriptPath, buildWindowsDirReplaceCmdScript(), 'ascii');
        const cmdBin = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
        const res = spawnSync(cmdBin, ['/d', '/c', scriptPath], {
          env,
          encoding: 'utf8',
          timeout: 30000,
        });
        assert.equal(res.status, 0, `CMD failed: ${res.stderr || res.stdout}`);
        assert.equal(fs.existsSync(scriptPath), false, 'CMD script must self-delete');
      }

      assert.equal(fs.readFileSync(path.join(targetDir, PORTABLE_MARKER), 'utf8'), 'new-marker');
      assert.equal(fs.readFileSync(targetExe, 'utf8'), 'MZnew');
      assert.equal(fs.readFileSync(path.join(targetDir, 'resources', 'app.asar'), 'utf8'), 'new-asar');
      assert.equal(fs.readFileSync(path.join(targetDir, 'data', 'keep.json'), 'utf8'), '{"ok":true}');
      assert.equal(fs.existsSync(extractDir), false);
      assert.equal(fs.existsSync(backupDir), false);
      assert.equal(fs.existsSync(`${backupDir}.ok`), false);
      assert.equal(fs.existsSync(stagedZip), false);
      assert.equal(fs.existsSync(readyFile), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };

  runScenario('ps', true);
  runScenario('ps', false);
  runScenario('cmd', false);
});

test('install reports specific prep phase/code error and falls back to target dir when tempDir rejects script write', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-portable-prep-'));
  try {
    const appDir = path.join(tmpDir, 'app');
    const blockedTemp = path.join(tmpDir, 'blocked-temp');
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(blockedTemp, { recursive: true });
    const exePath = path.join(appDir, '红果短剧.exe');
    fs.writeFileSync(exePath, Buffer.from('MZold'));
    fs.writeFileSync(path.join(appDir, PORTABLE_MARKER), 'portable');

    const zipBytes = buildTestZip([
      { name: 'portable.marker', data: 'portable\n' },
      { name: 'resources/app.asar', data: 'new-asar' },
      { name: '红果短剧.exe', data: 'MZnew' },
    ]);
    const zipHash = crypto.createHash('sha256').update(zipBytes).digest('hex');
    const checksumText = `${zipHash}  hongguo-downloader-10.5.5-win-x64.zip\n`;

    const makeUpdater = (spawns, onQuit) => createWinPortableUpdater({
      currentVersion: '10.5.4',
      isEnabled: () => true,
      emit: () => {},
      execPath: exePath,
      platform: 'win32',
      pid: 77701,
      tempDir: blockedTemp,
      readyTimeoutMs: 500,
      readyPollMs: 10,
      quitApp: onQuit,
      sessionFetch: async (url) => {
        if (url.endsWith('SHA256SUMS.txt')) {
          return new Response(checksumText, { status: 200, headers: { 'content-type': 'text/plain' } });
        }
        return new Response(zipBytes, {
          status: 200,
          headers: { 'content-length': String(zipBytes.length), 'content-type': 'application/zip' },
        });
      },
      spawnProcess: (cmd, args, opts) => {
        spawns.push({ cmd, args, opts });
        const emitter = new EventEmitter();
        emitter.unref = () => {};
        emitter.kill = () => {};
        if (opts.env?.HG_READY_FILE) {
          setImmediate(() => {
            fs.writeFileSync(opts.env.HG_READY_FILE, 'ready');
          });
        }
        return emitter;
      },
    });

    // 1) Simulate backup mkdir failure (ENOSPC) -> error must describe phase & code, not generic spawn error
    const origMkdirSync = fs.mkdirSync;
    const origWriteFileSync = fs.writeFileSync;
    const spawns1 = [];
    const u1 = makeUpdater(spawns1, () => {});
    assert.equal((await u1.download('10.5.5')).success, true);
    fs.mkdirSync = (targetPath, opts) => {
      if (String(targetPath).includes('.hongguo-update-backup-')) {
        const err = new Error('No space left on device');
        err.code = 'ENOSPC';
        throw err;
      }
      return origMkdirSync(targetPath, opts);
    };
    try {
      u1.install();
      await waitFor(() => u1.getState().status === 'error');
      assert.match(u1.getState().error, /准备备份目录/);
      assert.match(u1.getState().error, /ENOSPC/);
      assert.match(u1.getState().error, /\.hongguo-update-last\.log/);
    } finally {
      fs.mkdirSync = origMkdirSync;
    }

    // 2) Simulate tempDir script write EACCES -> falls back to appDir/.hongguo-update-helper-*.ps1 and succeeds
    const spawns2 = [];
    let quit2 = false;
    const u2 = makeUpdater(spawns2, () => { quit2 = true; });
    assert.equal((await u2.download('10.5.5')).success, true);
    fs.writeFileSync = (filePath, data, opts) => {
      if (String(filePath).startsWith(blockedTemp) && String(filePath).endsWith('.ps1')) {
        const err = new Error('Permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return origWriteFileSync(filePath, data, opts);
    };
    try {
      u2.install();
      await waitFor(() => quit2);
      assert.equal(spawns2.length, 1);
      const scriptArg = spawns2[0].args[spawns2[0].args.length - 1];
      assert.equal(path.dirname(scriptArg), appDir);
      assert.match(path.basename(scriptArg), /^\.hongguo-update-helper-77701-\d+\.ps1$/);
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('win-portable-updater prefers original-fs when running inside Electron', async () => {
  const Module = require('node:module');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-original-fs-'));
  const zipPath = path.join(tmpDir, 'dir-portable.zip');
  const extractDir = path.join(tmpDir, 'extract');
  const peExe = Buffer.alloc(64);
  peExe[0] = 0x4d;
  peExe[1] = 0x5a;
  const asarBuf = Buffer.from('fake-asar-payload-not-real-archive');
  fs.writeFileSync(zipPath, buildTestZip([
    { name: '红果短剧.exe', data: peExe },
    { name: PORTABLE_MARKER, data: 'portable' },
    { name: 'resources/app.asar', data: asarBuf },
  ], { withCrc: true }));

  const origLoad = Module._load;
  const origFsCalls = [];
  const rawFsProxy = new Proxy(fs, {
    get(target, prop) {
      const value = target[prop];
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (args.some(arg => typeof arg === 'string' && arg.endsWith('app.asar'))) {
          origFsCalls.push(String(prop));
        }
        return value.apply(target, args);
      };
    },
  });
  const updaterPath = require.resolve('./win-portable-updater');
  const savedCache = require.cache[updaterPath];
  delete require.cache[updaterPath];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'original-fs') return rawFsProxy;
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const isolatedUpdater = require('./win-portable-updater');
    await isolatedUpdater.extractPortableDirZip(zipPath, extractDir, { targetExeName: '红果短剧.exe' });
    assert.ok(origFsCalls.includes('createWriteStream'), 'app.asar must be written via original-fs');
    assert.ok(origFsCalls.includes('existsSync'), 'app.asar existence check must use original-fs');
    assert.deepEqual(fs.readFileSync(path.join(extractDir, 'resources', 'app.asar')), asarBuf);
  } finally {
    Module._load = origLoad;
    if (savedCache) require.cache[updaterPath] = savedCache;
    else delete require.cache[updaterPath];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('portable bridge outlives its launcher and clears Electron Node mode before launching the helper', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg bridge '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const exe = path.join(dir, 'runtime.exe');
  fs.copyFileSync(process.execPath, exe);
  for (const name of ['icudtl.dat', 'v8_context_snapshot.bin']) fs.writeFileSync(path.join(dir, name), '');
  const launcher = path.join(dir, 'launcher.cjs');
  const helper = path.join(dir, 'helper.cjs');
  const done = path.join(dir, 'done');
  const log = path.join(dir, 'log');
  fs.writeFileSync(helper, `
    const fs = require('node:fs');
    const [pid, result] = process.argv.slice(2);
    const deadline = Date.now() + 5000;
    const timer = setInterval(() => {
      if (Date.now() > deadline) process.exit(2);
      try { process.kill(Number(pid), 0); } catch (e) {
        if (e.code !== 'ESRCH') throw e;
        clearInterval(timer);
        fs.writeFileSync(result, JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, process.env.HG_UPDATE_BRIDGE_DIR]));
      }
    }, 40);
  `);
  fs.writeFileSync(launcher, `
    const [modulePath, exe, helper, result, log] = process.argv.slice(2);
    require(modulePath).preparePortableBridge(exe, __dirname).then(({ launch }) => {
      const child = launch(process.execPath, [helper, String(process.pid), result],
        { cwd: __dirname, env: { ...process.env, HG_LOG_FILE: log } });
      child.unref();
    });
  `);
  const result = spawnSync(process.execPath, [launcher, require.resolve('./win-portable-updater'), exe, helper, done, log],
    { timeout: 15000, windowsHide: true });
  assert.equal(result.status, 0, String(result.stderr));
  await waitFor(() => fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('exit=0'), 10000);
  const [nodeMode, folder] = JSON.parse(fs.readFileSync(done, 'utf8'));
  assert.equal(nodeMode, null);
  assert.match(folder, /^hongguo-bridge-[a-zA-Z0-9]{6}$/);
});

test('missing Electron runtime file cleans the incomplete bridge without touching other files', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-incomplete-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exe = path.join(dir, 'runtime.exe');
  fs.writeFileSync(exe, 'test');
  await assert.rejects(require('./win-portable-updater').preparePortableBridge(exe, dir), { code: 'ENOENT' });
  assert.deepEqual(fs.readdirSync(dir), ['runtime.exe']);
});

test('cleanupPreviousBridge deletes injected env var, removes named bridge, sweeps aged bridges, and keeps fresh or unrelated dirs', async t => {
  const { cleanupPreviousBridge } = require('./win-portable-updater');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-bridge-sweep-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const namedName = 'hongguo-bridge-Aa1Bb2';
  const namedDir = path.join(tmpDir, namedName);
  fs.mkdirSync(namedDir);
  fs.writeFileSync(path.join(namedDir, 'bridge.cjs'), '');

  const staleDir = path.join(tmpDir, 'hongguo-bridge-Stale1');
  fs.mkdirSync(staleDir);
  fs.writeFileSync(path.join(staleDir, 'bridge.exe'), '');
  const oldDate = new Date(Date.now() - 60_000);
  fs.utimesSync(staleDir, oldDate, oldDate);

  const freshDir = path.join(tmpDir, 'hongguo-bridge-Fresh1');
  fs.mkdirSync(freshDir);
  fs.writeFileSync(path.join(freshDir, 'bridge.exe'), '');

  const unrelatedDir = path.join(tmpDir, 'keep-me-dir');
  fs.mkdirSync(unrelatedDir);

  const fakeEnv = { HG_UPDATE_BRIDGE_DIR: namedName };
  cleanupPreviousBridge({ env: fakeEnv, tempDir: tmpDir, delays: [10], sweepDelayMs: 10, staleMs: 5000 });
  assert.equal('HG_UPDATE_BRIDGE_DIR' in fakeEnv, false);

  await waitFor(() => !fs.existsSync(namedDir) && !fs.existsSync(staleDir), 2000);
  assert.equal(fs.existsSync(freshDir), true);
  assert.equal(fs.existsSync(unrelatedDir), true);
});

test('install reports bridge preparation phase error when Electron runtime files are missing', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-bridge-err-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const appDir = path.join(tmpDir, 'app');
  const tempDir = path.join(tmpDir, 'temp');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, PORTABLE_MARKER), 'portable\n');
  const exePath = path.join(appDir, '红果短剧.exe');
  fs.writeFileSync(exePath, 'MZfake');

  const zipBytes = buildTestZip([
    { name: 'portable.marker', data: 'portable\n' },
    { name: 'resources/app.asar', data: 'new-asar' },
    { name: '红果短剧.exe', data: 'MZnew' },
  ]);
  const zipHash = crypto.createHash('sha256').update(zipBytes).digest('hex');
  const checksumText = `${zipHash}  hongguo-downloader-10.6-win-x64.zip\n`;

  const updater = createWinPortableUpdater({
    currentVersion: '10.5.9',
    isEnabled: () => true,
    emit: () => {},
    execPath: exePath,
    platform: 'win32',
    pid: 88801,
    tempDir,
    sessionFetch: async (url) => {
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(checksumText, { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      return new Response(zipBytes, {
        status: 200,
        headers: { 'content-length': String(zipBytes.length), 'content-type': 'application/zip' },
      });
    },
  });

  assert.equal((await updater.download('10.6')).success, true);
  updater.install();
  await waitFor(() => updater.getState().status === 'error', 5000);
  assert.match(updater.getState().error, /准备更新中转环境/);
  assert.match(updater.getState().error, /ENOENT/);
  assert.deepEqual(fs.readdirSync(tempDir).filter((n) => n.startsWith('hongguo-bridge-')), []);
});

test('cancel during install disposes the prepared portable bridge directory without leaking it', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-bridge-cancel-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const appDir = path.join(tmpDir, 'app');
  const tempDir = path.join(tmpDir, 'temp');
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, PORTABLE_MARKER), 'portable\n');
  const exePath = path.join(appDir, '红果短剧.exe');
  fs.copyFileSync(process.execPath, exePath);
  for (const name of ['icudtl.dat', 'v8_context_snapshot.bin']) {
    fs.writeFileSync(path.join(appDir, name), '');
  }
  if (process.platform !== 'win32') {
    const fakePs = path.join(binDir, 'powershell.exe');
    fs.writeFileSync(fakePs, '#!/bin/sh\nsleep 1\n');
    fs.chmodSync(fakePs, 0o755);
  }

  const zipBytes = buildTestZip([
    { name: 'portable.marker', data: 'portable\n' },
    { name: 'resources/app.asar', data: 'new-asar' },
    { name: '红果短剧.exe', data: 'MZnew' },
  ]);
  const zipHash = crypto.createHash('sha256').update(zipBytes).digest('hex');
  const checksumText = `${zipHash}  hongguo-downloader-10.6-win-x64.zip\n`;

  const updater = createWinPortableUpdater({
    currentVersion: '10.5.9',
    isEnabled: () => true,
    emit: () => {},
    env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`, SystemRoot: '' },
    execPath: exePath,
    platform: 'win32',
    pid: 88802,
    tempDir,
    readyTimeoutMs: 5000,
    readyPollMs: 25,
    sessionFetch: async (url) => {
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(checksumText, { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      return new Response(zipBytes, {
        status: 200,
        headers: { 'content-length': String(zipBytes.length), 'content-type': 'application/zip' },
      });
    },
  });

  assert.equal((await updater.download('10.6')).success, true);
  updater.install();
  await waitFor(() => fs.readdirSync(tempDir).some((n) => /^hongguo-bridge-[a-zA-Z0-9]{6}$/.test(n)), 5000);
  updater.cancel();
  assert.equal(updater.getState().status, 'idle');
  await waitFor(() => !fs.readdirSync(tempDir).some((n) => /^hongguo-bridge-[a-zA-Z0-9]{6}$/.test(n)), 10000);
});

test('portable dir incremental Range update reuses unchanged files, verifies CRC32, caches payload, and installs without extraction', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-inc-update-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const appDir = path.join(tmpDir, 'app');
  fs.mkdirSync(path.join(appDir, 'resources', 'bin'), { recursive: true });
  const bigBin = crypto.randomBytes(240 * 1024); // unchanged incompressible ~240KB binary (>75% of zip)
  const oldAsar = Buffer.from('old-app-asar-v10.6.1');
  const newAsar = Buffer.from('new-app-asar-v10.6.2-updated-payload');
  const exeBuf = Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(64 * 1024)]);
  const markerBuf = Buffer.from('portable\n');

  const exePath = path.join(appDir, '红果短剧.exe');
  fs.writeFileSync(exePath, exeBuf);
  fs.writeFileSync(path.join(appDir, PORTABLE_MARKER), markerBuf);
  fs.writeFileSync(path.join(appDir, 'resources', 'bin', 'ffmpeg.exe'), bigBin);
  fs.writeFileSync(path.join(appDir, 'resources', 'app.asar'), oldAsar);

  const zipBuf = buildTestZip([
    { name: 'portable.marker', data: markerBuf },
    { name: 'resources/bin/ffmpeg.exe', data: bigBin },
    { name: '红果短剧.exe', data: exeBuf },
    { name: 'resources/app.asar', data: newAsar },
  ], { method: 8, withCrc: true });
  const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const checksumText = `${zipSha}  hongguo-downloader-10.6.2-win-x64.zip\n`;

  let bytesServed = 0;
  let fullDownloads = 0;
  let etagValue = '"etag-v10.6.2"';
  let forceNoRange = false;
  let changeEtagAfterProbe = false;
  let probeCount = 0;

  const makeFetch = () => async (url, init = {}) => {
    if (url.endsWith('SHA256SUMS.txt')) {
      return new Response(checksumText, { status: 200 });
    }
    const rangeHeader = init?.headers?.Range || init?.headers?.range || '';
    if (!rangeHeader || forceNoRange) {
      fullDownloads += 1;
      bytesServed += zipBuf.length;
      return new Response(zipBuf, { status: 200, headers: { 'content-length': String(zipBuf.length) } });
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
    assert.ok(m, `unexpected Range header: ${rangeHeader}`);
    const start = Number(m[1]);
    const end = Math.min(zipBuf.length - 1, Number(m[2]));
    const slice = zipBuf.subarray(start, end + 1);
    bytesServed += slice.length;
    probeCount += 1;
    const responseEtag = changeEtagAfterProbe && probeCount === 2 ? '"etag-changed"' : etagValue;
    return new Response(slice, {
      status: 206,
      headers: {
        'content-range': `bytes ${start}-${end}/${zipBuf.length}`,
        'content-length': String(slice.length),
        etag: responseEtag,
      },
    });
  };

  // 1) Incremental succeeds and downloads far less than full archive
  let quitCalled = false;
  const spawns = [];
  const updater = createWinPortableUpdater({
    currentVersion: '10.6.1',
    isEnabled: () => true,
    installBlocker: () => '',
    emit: () => {},
    env: {},
    execPath: exePath,
    pid: 77701,
    platform: 'win32',
    tempDir: tmpDir,
    readyTimeoutMs: 400,
    readyPollMs: 10,
    sessionFetch: makeFetch(),
    quitApp: () => { quitCalled = true; },
    spawnProcess: (cmd, args, opts) => {
      const ee = new EventEmitter();
      ee.unref = () => {};
      ee.kill = () => {};
      spawns.push({ cmd, args, opts });
      queueMicrotask(() => {
        ee.emit('spawn');
        fs.writeFileSync(opts.env.HG_READY_FILE, 'ready');
      });
      return ee;
    },
  });
  const dl1 = await updater.download('10.6.2');
  assert.equal(dl1.success, true);
  assert.equal(fullDownloads, 0, 'incremental Range update should avoid full zip download');
  assert.ok(bytesServed < zipBuf.length * 0.5, `expected bytesServed (${bytesServed}) << zip size (${zipBuf.length})`);
  const staged1 = updater._getStagedInfo();
  assert.equal(staged1.stagedKind, 'payload');
  assert.equal(fs.readFileSync(path.join(staged1.stagedFile, 'resources', 'app.asar'), 'utf8'), newAsar.toString('utf8'));
  assert.deepEqual(fs.readFileSync(path.join(staged1.stagedFile, 'resources', 'bin', 'ffmpeg.exe')), bigBin);

  // 2) Simulated restart reuses cached .payload without any archive requests
  const bytesBeforeReuse = bytesServed;
  const updaterReuse = createWinPortableUpdater({
    currentVersion: '10.6.1',
    isEnabled: () => true,
    installBlocker: () => '',
    emit: () => {},
    env: {},
    execPath: exePath,
    pid: 77702,
    platform: 'win32',
    tempDir: tmpDir,
    sessionFetch: makeFetch(),
  });
  const dlReuse = await updaterReuse.download('10.6.2');
  assert.equal(dlReuse.success, true);
  assert.equal(updaterReuse._getStagedInfo().stagedKind, 'payload');
  assert.equal(bytesServed, bytesBeforeReuse, 'cached verified payload must be reused with zero zip downloads');

  // 3) Install from payload moves directly to stage dir and launches helper
  const inst = updater.install();
  assert.equal(inst.success, true);
  await waitFor(() => quitCalled);
  assert.equal(spawns.length, 1);
  const stageDir = path.join(appDir, path.win32.basename(spawns[0].opts.env.HG_PAYLOAD_DIR));
  assert.equal(fs.readFileSync(path.join(stageDir, 'resources', 'app.asar'), 'utf8'), newAsar.toString('utf8'));

  // Clean payload before testing fallback & CRC tamper cases
  fs.rmSync(path.join(appDir, '.hongguo-update-v10.6.2.payload.json'), { force: true });
  fs.rmSync(stageDir, { recursive: true, force: true });

  // 4) Same-size local file with tampered content (CRC mismatch) must NOT be reused
  const tamperedBin = Buffer.alloc(bigBin.length, 0x7f);
  fs.writeFileSync(path.join(appDir, 'resources', 'bin', 'ffmpeg.exe'), tamperedBin);
  bytesServed = 0;
  fullDownloads = 0;
  const updaterTampered = createWinPortableUpdater({
    currentVersion: '10.6.1',
    isEnabled: () => true,
    installBlocker: () => '',
    emit: () => {},
    env: {},
    execPath: exePath,
    pid: 77703,
    platform: 'win32',
    tempDir: tmpDir,
    sessionFetch: makeFetch(),
  });
  const dlTampered = await updaterTampered.download('10.6.2');
  assert.equal(dlTampered.success, true);
  assert.ok(bytesServed >= zipBuf.length, `tampered local file must force full archive fetch (${bytesServed} vs ${zipBuf.length})`);
  assert.equal(updaterTampered._getStagedInfo().stagedKind, 'zip');
  const tamperedExtractDir = path.join(tmpDir, 'tampered-check');
  await extractPortableDirZip(updaterTampered._getStagedInfo().stagedFile, tamperedExtractDir);
  assert.deepEqual(fs.readFileSync(path.join(tamperedExtractDir, 'resources', 'bin', 'ffmpeg.exe')), bigBin, 'must never reuse tampered local bytes');

  // Restore valid local ffmpeg.exe, clear staged zip
  fs.writeFileSync(path.join(appDir, 'resources', 'bin', 'ffmpeg.exe'), bigBin);
  fs.rmSync(updaterTampered._getStagedInfo().stagedFile, { force: true });

  // 5) ETag change mid-download safely falls back to full archive download
  changeEtagAfterProbe = true;
  probeCount = 0;
  bytesServed = 0;
  const updaterEtag = createWinPortableUpdater({
    currentVersion: '10.6.1',
    isEnabled: () => true,
    installBlocker: () => '',
    emit: () => {},
    env: {},
    execPath: exePath,
    pid: 77704,
    platform: 'win32',
    tempDir: tmpDir,
    sessionFetch: makeFetch(),
  });
  const dlEtag = await updaterEtag.download('10.6.2');
  assert.equal(dlEtag.success, true);
  assert.ok(bytesServed >= zipBuf.length, 'ETag change must fall back to full archive fetch');
  assert.equal(updaterEtag._getStagedInfo().stagedKind, 'zip');
  fs.rmSync(updaterEtag._getStagedInfo().stagedFile, { force: true });

  // 6) Server ignoring Range (HTTP 200) reuses single response seamlessly without double GET
  changeEtagAfterProbe = false;
  forceNoRange = true;
  fullDownloads = 0;
  const updaterNoRange = createWinPortableUpdater({
    currentVersion: '10.6.1',
    isEnabled: () => true,
    installBlocker: () => '',
    emit: () => {},
    env: {},
    execPath: exePath,
    pid: 77705,
    platform: 'win32',
    tempDir: tmpDir,
    sessionFetch: makeFetch(),
  });
  const dlNoRange = await updaterNoRange.download('10.6.2');
  assert.equal(dlNoRange.success, true);
  assert.equal(fullDownloads, 1, 'HTTP 200 response must reuse single GET without redundant second request');
  assert.equal(updaterNoRange._getStagedInfo().stagedKind, 'zip');
});
