const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const target = path.join(__dirname, '../src/native/app-update-installer.js');
assert.ok(fs.existsSync(target), 'application update installer must exist');
const { createUpdateInstaller } = require(target);
const { MacUpdater } = require('electron-updater/out/MacUpdater');

function fixture() {
  const updater = new EventEmitter();
  let enabled = true, blocker = '', checks = 0, downloads = 0, installs = 0;
  let finishCheck, rejectCheck, finishDownload;
  const feeds = [];
  const token = { cancelled: false, cancel() { this.cancelled = true; } };
  updater.setFeedURL = feed => { updater.feed = feed; feeds.push(feed); };
  updater.checkForUpdates = () => {
    checks++;
    return new Promise((resolve, reject) => {
      finishCheck = (version = '1.81.0') => resolve({ updateInfo: { version }, cancellationToken: token });
      rejectCheck = error => { updater.emit('error', error); reject(error); };
    });
  };
  updater.downloadUpdate = received => {
    downloads++;
    assert.equal(received, token);
    return new Promise((resolve, reject) => {
      finishDownload = error => {
        if (error) { updater.emit('error', error); reject(error); }
        else { updater.emit('update-downloaded', { version: '1.81.0' }); resolve(['/synthetic/update.zip']); }
      };
    });
  };
  updater.quitAndInstall = () => { installs++; };
  const events = [];
  const controller = createUpdateInstaller({ updater, currentVersion: '1.80.0', isEnabled: () => enabled, installBlocker: () => blocker, emit: state => events.push(state) });
  return {
    updater, controller, events, feeds, token,
    checked: version => finishCheck(version),
    checkFailed: error => rejectCheck(error),
    downloaded: error => finishDownload(error),
    counts: () => ({ checks, downloads, installs }),
    enable: value => { enabled = value; },
    block: value => { blocker = value; },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

function macFixture() {
  const f = fixture(), native = new EventEmitter();
  let checks = 0, quits = 0;
  f.updater.nativeUpdater = native;
  f.updater.squirrelDownloadedUpdate = false;
  f.updater.autoRunAppAfterInstall = true;
  f.updater.closeServerIfExists = () => {};
  f.updater.handleUpdateDownloaded = MacUpdater.prototype.handleUpdateDownloaded;
  f.updater.quitAndInstall = MacUpdater.prototype.quitAndInstall;
  // Match the listeners registered by the real MacUpdater constructor.
  native.on('error', error => f.updater.emit('error', error));
  native.on('update-downloaded', () => { f.updater.squirrelDownloadedUpdate = true; });
  native.checkForUpdates = () => { checks++; };
  native.quitAndInstall = () => { quits++; };
  return { ...f, native, nativeCounts: () => ({ checks, quits }), ready: async () => {
    const pending = f.controller.download('1.81'); f.checked(); await tick(); f.downloaded();
    assert.equal((await pending).success, true);
  } };
}

(async () => {
  const f = fixture();
  assert.equal(f.updater.autoDownload, false);
  assert.equal(f.updater.autoInstallOnAppQuit, false);
  assert.equal(f.updater.allowDowngrade, false);
  assert.equal(f.updater.allowPrerelease, false);
  assert.equal(f.updater.disableWebInstaller, true);
  assert.equal(f.updater.disableDifferentialDownload, true);
  assert.equal(f.updater.feed.provider, 'github');
  assert.equal(f.updater.feed.owner, 'jackotom');
  assert.equal(f.updater.feed.repo, 'hongguo-drama');
  assert.equal(f.controller.install().success, false);
  const first = f.controller.download('1.81');
  const duplicate = f.controller.download('1.81');
  assert.equal(f.counts().checks, 1);
  assert.equal(f.updater.feed.provider, 'generic', 'download must prefer R2 generic mirror first');
  assert.equal(f.updater.feed.url, 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v1.81/');
  assert.equal(f.updater.feed.useMultipleRangeRequest, false);
  f.checked(); await tick();
  assert.equal(f.counts().downloads, 1);
  assert.equal(f.controller.getState().source, 'r2');
  assert.equal(f.controller.getState().fallbackFrom, '');
  f.updater.emit('download-progress', { percent: 46.7, bytesPerSecond: 12500000.4 });
  assert.equal(f.controller.getState().percent, 46);
  assert.equal(f.controller.getState().bytesPerSecond, 12500000);
  f.updater.emit('download-progress', { percent: 48.2, bytesPerSecond: NaN });
  assert.equal(f.controller.getState().percent, 48);
  assert.equal(f.controller.getState().bytesPerSecond, 0);
  f.downloaded();
  assert.equal((await first).success, true);
  assert.equal((await duplicate).success, true);
  assert.equal(f.controller.getState().status, 'downloaded');
  assert.equal(f.controller.getState().source, 'r2');
  assert.equal(f.controller.getState().bytesPerSecond, 0);
  assert.equal(f.counts().installs, 0, 'download completion must never install');
  f.block('请先暂停下载');
  assert.equal(f.controller.install().success, false);
  assert.equal(f.controller.getState().status, 'downloaded');
  assert.equal(f.counts().installs, 0);
  f.block('');
  assert.equal(f.controller.install().success, true);
  assert.equal(f.controller.install().success, false, 'double click must not install twice');
  await tick(); assert.equal(f.counts().installs, 1);
  f.updater.emit('error', Error('PRIVATE_NATIVE_DIAGNOSTIC'));
  assert.equal(f.controller.getState().status, 'error');
  assert.ok(!f.controller.getState().error.includes('PRIVATE_NATIVE_DIAGNOSTIC'));
  console.log('PASS update flow: R2-first feed, explicit download/install, progress, deduplication, busy guard and native installation error');

  // R2 mirror check failure (e.g. 404 during sync window) seamlessly falls back to GitHub without emitting error state.
  const fbCheck = fixture();
  const fbCheckPending = fbCheck.controller.download('1.81');
  assert.equal(fbCheck.updater.feed.provider, 'generic');
  assert.equal(fbCheck.controller.getState().source, 'r2');
  fbCheck.checkFailed(Error('HTTP 404 Not Found'));
  await tick();
  assert.equal(fbCheck.updater.feed.provider, 'github', 'R2 check failure must fall back to GitHub');
  assert.equal(fbCheck.controller.getState().source, 'github');
  assert.equal(fbCheck.controller.getState().fallbackFrom, 'r2');
  assert.ok(!fbCheck.events.some(e => e.status === 'error'), 'intermediate R2 failure must not flash error UI before GitHub fallback');
  fbCheck.checked(); await tick();
  fbCheck.updater.emit('download-progress', { percent: 35, bytesPerSecond: 1048576 });
  assert.equal(fbCheck.controller.getState().source, 'github');
  assert.equal(fbCheck.controller.getState().fallbackFrom, 'r2');
  assert.equal(fbCheck.controller.getState().bytesPerSecond, 1048576);
  fbCheck.downloaded();
  assert.equal((await fbCheckPending).success, true);
  assert.equal(fbCheck.counts().checks, 2);
  assert.equal(fbCheck.counts().downloads, 1);

  // R2 mirror download failure seamlessly falls back to GitHub and succeeds.
  const fbDl = fixture();
  const fbDlPending = fbDl.controller.download('1.81');
  fbDl.checked(); await tick();
  fbDl.updater.emit('download-progress', { percent: 55, bytesPerSecond: 2048000 });
  assert.equal(fbDl.controller.getState().source, 'r2');
  fbDl.downloaded(Error('R2 connection reset'));
  await tick();
  assert.equal(fbDl.updater.feed.provider, 'github', 'R2 download failure must fall back to GitHub');
  assert.equal(fbDl.controller.getState().source, 'github');
  assert.equal(fbDl.controller.getState().fallbackFrom, 'r2');
  assert.equal(fbDl.controller.getState().bytesPerSecond, 0);
  assert.ok(!fbDl.events.some(e => e.status === 'error'), 'R2 download error must not flash error before fallback');
  fbDl.checked(); await tick(); fbDl.downloaded();
  assert.equal((await fbDlPending).success, true);
  assert.equal(fbDl.counts().checks, 2);
  assert.equal(fbDl.counts().downloads, 2);
  console.log('PASS R2 fallback: check and download failures seamlessly fall back to GitHub without premature error');

  for (const version of ['1.80.0', '1.79.0', '1.82.0', '1.81.0-beta.1']) {
    const f = fixture(), pending = f.controller.download('1.81');
    f.checked(version);
    assert.equal((await pending).success, false, version);
    assert.equal(f.counts().downloads, 0);
  }
  const failure = fixture(), pending = failure.controller.download('1.81');
  failure.checked(); await tick(); failure.downloaded(Error('sha512 mismatch: PRIVATE_URL'));
  await tick();
  failure.checked(); await tick(); failure.downloaded(Error('sha512 mismatch: PRIVATE_URL'));
  assert.equal((await pending).success, false);
  assert.equal(failure.controller.install().success, false);
  assert.equal(failure.counts().installs, 0);
  assert.ok(!JSON.stringify(failure.events).includes('PRIVATE_URL'));
  console.log('PASS validation: downgrade, prerelease, changed release and failed checksum cannot install');

  const disabled = fixture(); disabled.enable(false);
  assert.equal((await disabled.controller.download('1.81')).success, false);
  assert.equal(disabled.counts().checks, 0);
  const cancelled = fixture(), operation = cancelled.controller.download('1.81');
  cancelled.enable(false); cancelled.controller.cancel(); cancelled.checked();
  assert.equal((await operation).success, false);
  assert.equal(cancelled.counts().downloads, 0);
  assert.equal(cancelled.controller.getState().status, 'idle');
  const inFlight = fixture(), downloading = inFlight.controller.download('1.81');
  inFlight.checked(); await tick(); inFlight.enable(false); inFlight.controller.cancel();
  assert.equal(inFlight.token.cancelled, true);
  inFlight.downloaded();
  assert.equal((await downloading).success, false);
  assert.equal(inFlight.controller.getState().status, 'idle');
  assert.equal(inFlight.controller.install().success, false);
  console.log('PASS preference: disabled, check cancellation and late download completion never install');

  const manual = fixture(), oldDownload = manual.controller.download('1.81');
  manual.checked(); await tick();
  assert.equal(manual.controller.cancel()?.success, true, 'manual cancellation must return its idle state');
  assert.equal(manual.token.cancelled, true);
  const retry = manual.controller.download('1.81');
  manual.updater.emit('download-progress', { percent: 99 });
  manual.updater.emit('update-downloaded', { version: '1.81.0' });
  assert.equal(manual.controller.getState().status, 'idle');
  assert.equal(manual.controller.install().success, false);
  assert.equal(manual.counts().checks, 1, 'retry waits for cancelled updater work to drain');
  manual.downloaded(Error('cancelled'));
  assert.equal((await oldDownload).success, false); await tick();
  assert.equal(manual.counts().checks, 2, 'cancelled operation must allow a new download');
  manual.checked(); await tick();
  manual.updater.emit('update-downloaded', { version: '1.81.0' });
  assert.equal(manual.controller.getState().status, 'downloading', 'late event alone must not mark a retry ready');
  assert.equal(manual.controller.install().success, false);
  manual.downloaded(); assert.equal((await retry).success, true);
  assert.equal(manual.controller.getState().status, 'downloaded');
  console.log('PASS manual cancellation: late events cannot install and queued retry completes independently');

  const queued = fixture(), checking = queued.controller.download('1.81');
  queued.controller.cancel();
  const queuedRetry = queued.controller.download('1.81');
  queued.controller.cancel(); queued.checked();
  assert.equal((await checking).success, false); await tick();
  assert.equal(queued.counts().checks, 1, 'cancelling a queued retry must not start it later');
  assert.equal((await queuedRetry).success, false);
  assert.equal(queued.token.cancelled, true, 'late check tokens must be cancelled');
  console.log('PASS queued cancellation: cancelled retry never restarts after an old check resolves');

  const mac = macFixture();
  await mac.ready(); mac.controller.install(); await tick();
  assert.equal(mac.nativeCounts().quits, 0, 'Mac must wait for native signature verification');
  mac.native.emit('error', Error('native preparation failed'));
  assert.equal(mac.controller.getState().status, 'error');
  await mac.ready(); mac.controller.install(); await tick();
  mac.native.emit('update-downloaded');
  assert.equal(mac.nativeCounts().checks, 2);
  assert.equal(mac.nativeCounts().quits, 1, 'native installation retry must quit exactly once');
  console.log('PASS Mac: real updater methods retry native preparation without duplicate installation');

  const blockedMac = macFixture();
  await blockedMac.ready(); blockedMac.controller.install(); await tick();
  blockedMac.block('正在保存设置'); blockedMac.native.emit('update-downloaded');
  assert.equal(blockedMac.nativeCounts().quits, 0, 'native readiness must recheck outstanding work');
  assert.equal(blockedMac.controller.getState().status, 'downloaded');
  blockedMac.block(''); blockedMac.controller.install(); await tick();
  assert.equal(blockedMac.nativeCounts().checks, 1, 'already verified update need not prepare again');
  assert.equal(blockedMac.nativeCounts().quits, 1);
  const cancelledMac = macFixture();
  await cancelledMac.ready(); cancelledMac.controller.install(); await tick();
  cancelledMac.enable(false); cancelledMac.controller.cancel();
  cancelledMac.native.emit('update-downloaded');
  assert.equal(cancelledMac.nativeCounts().quits, 0, 'late native readiness must not install after cancellation');
  assert.equal(cancelledMac.controller.getState().status, 'idle');
  const throwingMac = macFixture();
  await throwingMac.ready();
  throwingMac.native.checkForUpdates = () => { throw Error('native preparation unavailable'); };
  throwingMac.controller.install(); await tick(); throwingMac.native.emit('update-downloaded');
  assert.equal(throwingMac.controller.getState().status, 'error');
  assert.equal(throwingMac.nativeCounts().quits, 0, 'synchronous native failure must revoke deferred installation');
  console.log('PASS Mac guards: busy state at native readiness, cancellation and synchronous native errors cannot quit');

  const syncFailure = fixture(); let syncChecks = 0;
  syncFailure.updater.checkForUpdates = () => { syncChecks++; throw Error('synchronous check failure'); };
  assert.equal((await syncFailure.controller.download('1.81')).success, false);
  assert.equal((await syncFailure.controller.download('1.81')).success, false);
  assert.equal(syncChecks, 4, 'each attempt tries R2 then GitHub and releases operation before retry');
  console.log('PASS retry: synchronous updater checks cannot leave a completed operation locked');

  // Unsigned macOS self-replace path: bypasses Squirrel.Mac and passes verified downloadedFile.
  const selfMac = new EventEmitter();
  const selfCalls = [];
  let serverClosed = 0, nativeChecked = 0, nativeQuit = 0;
  selfMac.setFeedURL = () => {};
  selfMac.closeServerIfExists = () => { serverClosed++; };
  selfMac.nativeUpdater = new EventEmitter();
  selfMac.nativeUpdater.checkForUpdates = () => { nativeChecked++; };
  selfMac.nativeUpdater.quitAndInstall = () => { nativeQuit++; };
  selfMac.checkForUpdates = async () => ({ updateInfo: { version: '1.81.0' }, cancellationToken: { cancel() {} } });
  selfMac.downloadUpdate = async () => {
    selfMac.emit('update-downloaded', { version: '1.81.0', downloadedFile: '/tmp/verified-1.81.zip' });
    return [];
  };
  let failSelfOnce = true;
  const selfController = createUpdateInstaller({
    updater: selfMac,
    currentVersion: '1.80.0',
    isEnabled: () => true,
    installBlocker: () => '',
    emit: () => {},
    macSelfReplace: {
      shouldUse: () => true,
      install: async payload => {
        selfCalls.push({ zipPath: payload.zipPath, expectedVersion: payload.expectedVersion });
        if (failSelfOnce) {
          failSelfOnce = false;
          const err = new Error('PRIVATE_PATH_LEAK');
          err.userMessage = '当前安装目录没有写入权限，请前往发布页手动下载安装。';
          throw err;
        }
        assert.equal(payload.canProceed(), true);
        return { handedOff: true };
      },
    },
  });
  assert.equal((await selfController.download('1.81')).success, true);
  assert.equal(selfController.install().success, true);
  await tick(); await tick();
  assert.equal(selfController.getState().status, 'error');
  assert.equal(selfController.getState().error, '当前安装目录没有写入权限，请前往发布页手动下载安装。');
  assert.ok(!selfController.getState().error.includes('PRIVATE_PATH_LEAK'));
  assert.equal(selfController.install().success, true);
  await tick(); await tick();
  assert.deepEqual(selfCalls, [
    { zipPath: '/tmp/verified-1.81.zip', expectedVersion: '1.81' },
    { zipPath: '/tmp/verified-1.81.zip', expectedVersion: '1.81' },
  ]);
  assert.equal(serverClosed, 2);
  assert.equal(nativeChecked, 0, 'unsigned macOS self-replace must never invoke Squirrel.Mac');
  assert.equal(nativeQuit, 0);
  console.log('PASS unsigned Mac self-replace: bypasses Squirrel.Mac, passes verified zip, sanitizes errors, and supports retry');
})().catch(error => { console.error(error); process.exitCode = 1; });
