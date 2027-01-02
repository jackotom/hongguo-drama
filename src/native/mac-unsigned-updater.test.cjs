const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { test } = require('node:test');
const {
  createMacUnsignedUpdater,
  resolveAppBundlePath,
  hasValidTeamSignature,
  normalizeVersion,
  resolveBundleExecutable,
} = require('./mac-unsigned-updater');

test('resolveAppBundlePath accepts installed .app paths and rejects DMG or AppTranslocation', () => {
  assert.equal(resolveAppBundlePath('/Applications/红果短剧.app/Contents/MacOS/红果短剧'), '/Applications/红果短剧.app');
  assert.equal(resolveAppBundlePath('/Users/demo/My Apps/Hongguo.app/Contents/MacOS/红果短剧'), '/Users/demo/My Apps/Hongguo.app');
  assert.equal(resolveAppBundlePath('/Volumes/红果短剧/红果短剧.app/Contents/MacOS/红果短剧'), '');
  assert.equal(resolveAppBundlePath('/private/var/folders/xx/AppTranslocation/ABC/d/红果短剧.app/Contents/MacOS/红果短剧'), '');
  assert.equal(resolveAppBundlePath('/usr/local/bin/node'), '');
});

test('hasValidTeamSignature distinguishes Developer ID from adhoc/unsigned bundles', () => {
  assert.equal(hasValidTeamSignature('Signature=adhoc\nTeamIdentifier=not set\n'), false);
  assert.equal(hasValidTeamSignature('TeamIdentifier=not set\n'), false);
  assert.equal(hasValidTeamSignature(''), false);
  assert.equal(hasValidTeamSignature('Authority=Developer ID Application: Example\nTeamIdentifier=ABCD123456\n'), true);
});

test('normalizeVersion preserves three-part semver and canonicalizes legacy two-part versions', () => {
  assert.equal(normalizeVersion('v10.8.0'), '10.8.0');
  assert.equal(normalizeVersion('10.8.0'), '10.8.0');
  assert.equal(normalizeVersion('v8.8.0'), '8.8.0');
  assert.equal(normalizeVersion('8.8.0'), '8.8.0');
  assert.equal(normalizeVersion('8.8'), '8.8.0');
});

test('bundle executable must be one direct child of Contents/MacOS', () => {
  const app = path.join(os.tmpdir(), 'Hongguo.app');
  assert.equal(resolveBundleExecutable(app, '红果短剧'), path.join(app, 'Contents', 'MacOS', '红果短剧'));
  for (const value of ['', '../escape', 'sub/binary', '/tmp/binary', 'bad\0name']) {
    assert.throws(() => resolveBundleExecutable(app, value), /可执行文件路径无效/);
  }
});

test('shouldUse checks codesign stderr and skips self-replace for Developer ID builds', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-sig-test-'));
  try {
    const appDir = path.join(tmp, '红果短剧.app');
    fs.mkdirSync(path.join(appDir, 'Contents', 'MacOS'), { recursive: true });
    const execPath = path.join(appDir, 'Contents', 'MacOS', '红果短剧');

    const unsignedUpdater = createMacUnsignedUpdater({
      execPath,
      platform: 'darwin',
      runSpawnSync: () => ({ status: 0, stdout: '', stderr: 'Signature=adhoc\nTeamIdentifier=not set\n' }),
    });
    assert.equal(unsignedUpdater.shouldUse(), true);

    const signedUpdater = createMacUnsignedUpdater({
      execPath,
      platform: 'darwin',
      runSpawnSync: () => ({ status: 0, stdout: '', stderr: 'Authority=Developer ID\nTeamIdentifier=TEAM123456\n' }),
    });
    assert.equal(signedUpdater.shouldUse(), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function createFakeMacApp(dir, { name = '红果短剧.app', bundleId = 'io.github.jackotom.hongguo-drama-mac', version = '8.7.0', marker = 'old' }) {
  const appDir = path.join(dir, name);
  const macosDir = path.join(appDir, 'Contents', 'MacOS');
  const resourcesDir = path.join(appDir, 'Contents', 'Resources');
  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>红果短剧</string>
</dict></plist>
`;
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), plist, 'utf8');
  fs.copyFileSync('/bin/echo', path.join(macosDir, '红果短剧'));
  fs.chmodSync(path.join(macosDir, '红果短剧'), 0o755);
  fs.writeFileSync(path.join(resourcesDir, 'marker.txt'), marker, 'utf8');
  return appDir;
}

if (process.platform === 'darwin') {
  test('macOS unsigned updater atomically replaces installed .app after old PID exits and cleans staging', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-mac-replace-'));
    const installRoot = path.join(root, 'Apps With Space');
    const sourceRoot = path.join(root, 'new-build');
    fs.mkdirSync(installRoot, { recursive: true });
    fs.mkdirSync(sourceRoot, { recursive: true });

    const oldApp = createFakeMacApp(installRoot, { version: '8.7.0', marker: 'version-8.7' });
    const newApp = createFakeMacApp(sourceRoot, { version: '8.8.0', marker: 'version-8.8' });
    const zipPath = path.join(root, 'hongguo-downloader-8.8-mac.zip');
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', newApp, zipPath]);

    const dummyOldProc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    let quitCalled = false;
    try {
      const updater = createMacUnsignedUpdater({
        execPath: path.join(oldApp, 'Contents', 'MacOS', '红果短剧'),
        pid: dummyOldProc.pid,
        platform: 'darwin',
        arch: process.arch,
        relaunch: false,
        quitApp: () => {
          quitCalled = true;
          dummyOldProc.kill('SIGTERM');
        },
      });
      assert.equal(updater.shouldUse(), true);
      const result = await updater.install({ zipPath, expectedVersion: '8.8' });
      assert.equal(result.handedOff, true);
      assert.equal(quitCalled, true);

      const markerFile = path.join(oldApp, 'Contents', 'Resources', 'marker.txt');
      let swapped = false;
      for (let i = 0; i < 60; i++) {
        if (fs.existsSync(markerFile) && fs.readFileSync(markerFile, 'utf8') === 'version-8.8') {
          const leftover = fs.readdirSync(installRoot).filter(n => n.startsWith('.hongguo-update-'));
          if (leftover.length === 0) { swapped = true; break; }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(swapped, true, 'App bundle should be atomically swapped to 8.8 and staging cleaned');
      const installedVersion = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(oldApp, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
      assert.equal(installedVersion, '8.8.0');
    } finally {
      try { dummyOldProc.kill('SIGKILL'); } catch {}
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('macOS unsigned updater rejects mismatched bundle ID, mismatched version, or cancelled handoff without touching original app', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-mac-guards-'));
    const installRoot = path.join(root, 'Apps');
    const badIdRoot = path.join(root, 'bad-id');
    const badVerRoot = path.join(root, 'bad-ver');
    const goodRoot = path.join(root, 'good');
    for (const d of [installRoot, badIdRoot, badVerRoot, goodRoot]) fs.mkdirSync(d, { recursive: true });

    try {
      const oldApp = createFakeMacApp(installRoot, { version: '8.7.0', marker: 'original' });
      const badIdApp = createFakeMacApp(badIdRoot, { bundleId: 'com.evil.other', version: '8.8.0', marker: 'evil' });
      const badVerApp = createFakeMacApp(badVerRoot, { version: '8.9.0', marker: 'wrong-ver' });
      const goodApp = createFakeMacApp(goodRoot, { version: '8.8.0', marker: 'good' });

      const badIdZip = path.join(root, 'bad-id.zip');
      const badVerZip = path.join(root, 'bad-ver.zip');
      const goodZip = path.join(root, 'good.zip');
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', badIdApp, badIdZip]);
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', badVerApp, badVerZip]);
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', goodApp, goodZip]);

      let quits = 0;
      const updater = createMacUnsignedUpdater({
        execPath: path.join(oldApp, 'Contents', 'MacOS', '红果短剧'),
        pid: process.pid,
        platform: 'darwin',
        arch: process.arch,
        relaunch: false,
        quitApp: () => { quits++; },
      });

      await assert.rejects(() => updater.install({ zipPath: badIdZip, expectedVersion: '8.8' }), /应用标识/);
      await assert.rejects(() => updater.install({ zipPath: badVerZip, expectedVersion: '8.8' }), /版本与预期不一致/);

      const symlinkRoot = path.join(root, 'symlink-exec');
      fs.mkdirSync(symlinkRoot, { recursive: true });
      const symlinkApp = createFakeMacApp(symlinkRoot, { version: '8.8.0', marker: 'symlink' });
      const symlinkExec = path.join(symlinkApp, 'Contents', 'MacOS', '红果短剧');
      fs.unlinkSync(symlinkExec);
      fs.symlinkSync('/bin/echo', symlinkExec);
      const symlinkZip = path.join(root, 'symlink-exec.zip');
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', symlinkApp, symlinkZip]);
      await assert.rejects(() => updater.install({ zipPath: symlinkZip, expectedVersion: '8.8' }), /可执行文件/);

      const symlinkDirRoot = path.join(root, 'symlink-dir');
      fs.mkdirSync(symlinkDirRoot, { recursive: true });
      const symlinkDirApp = createFakeMacApp(symlinkDirRoot, { version: '8.8.0', marker: 'symlink-dir' });
      const macosDir = path.join(symlinkDirApp, 'Contents', 'MacOS');
      const realMacosDir = path.join(symlinkDirApp, 'Contents', 'RealMacOS');
      fs.renameSync(macosDir, realMacosDir);
      fs.symlinkSync(realMacosDir, macosDir);
      const symlinkDirZip = path.join(root, 'symlink-dir.zip');
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', symlinkDirApp, symlinkDirZip]);
      await assert.rejects(() => updater.install({ zipPath: symlinkDirZip, expectedVersion: '8.8' }), /可执行文件/);

      const symlinkPlistRoot = path.join(root, 'symlink-plist');
      fs.mkdirSync(symlinkPlistRoot, { recursive: true });
      const symlinkPlistApp = createFakeMacApp(symlinkPlistRoot, { version: '8.8.0', marker: 'symlink-plist' });
      const plistPath = path.join(symlinkPlistApp, 'Contents', 'Info.plist');
      const realPlistPath = path.join(symlinkPlistRoot, 'Info.plist');
      fs.renameSync(plistPath, realPlistPath);
      fs.symlinkSync(realPlistPath, plistPath);
      const symlinkPlistZip = path.join(root, 'symlink-plist.zip');
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', symlinkPlistApp, symlinkPlistZip]);
      await assert.rejects(() => updater.install({ zipPath: symlinkPlistZip, expectedVersion: '8.8' }), /清单文件/);

      const aborted = await updater.install({ zipPath: goodZip, expectedVersion: '8.8', canProceed: () => false });
      assert.equal(aborted.handedOff, false);
      assert.equal(quits, 0);
      assert.equal(fs.readFileSync(path.join(oldApp, 'Contents', 'Resources', 'marker.txt'), 'utf8'), 'original');
      assert.deepEqual(fs.readdirSync(installRoot).filter(n => n.startsWith('.hongguo-update-')), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
