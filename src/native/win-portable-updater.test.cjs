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
    assert.ok(fs.existsSync(spawned.args.at(-1)));
    assert.match(buildWindowsReplaceScript(), /Move-Item -LiteralPath \$target -Destination \$backup/);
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

test('assertAllowedRedirect rejects untrusted hosts and non-https protocols', () => {
  assert.doesNotThrow(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'objects.githubusercontent.com' }));
  assert.throws(() => assertAllowedRedirect({ protocol: 'http:', hostname: 'github.com' }));
  assert.throws(() => assertAllowedRedirect({ protocol: 'https:', hostname: 'evil.example.com' }));
});
