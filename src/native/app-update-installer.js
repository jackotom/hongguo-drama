const { availableRelease, sameReleaseVersion, r2ReleaseBaseUrl } = require('./app-update');
const {
  DEFAULT_UPDATE_CONCURRENCY,
  normalizeBytesPerSecond,
  attachParallelUpdateDownload,
} = require('./update-parallel-download');

const GITHUB_FEED = Object.freeze({ provider: 'github', owner: 'jackotom', repo: 'hongguo-drama' });

function buildCandidateFeeds(expectedVersion) {
  const mirrorUrl = r2ReleaseBaseUrl(expectedVersion);
  if (!mirrorUrl) return [{ ...GITHUB_FEED }];
  return [
    { provider: 'generic', url: mirrorUrl, useMultipleRangeRequest: false },
    { ...GITHUB_FEED },
  ];
}

function createUpdateInstaller({
  updater,
  currentVersion,
  isEnabled,
  installBlocker,
  emit,
  macSelfReplace = null,
  getConcurrency = () => DEFAULT_UPDATE_CONCURRENCY,
  parallelDownloadOptions = {},
}) {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.disableWebInstaller = true;
  // Release ZIPs are rebuilt after notarization; their old blockmaps are invalid.
  updater.disableDifferentialDownload = true;
  updater.logger = null;
  updater.setFeedURL({ ...GITHUB_FEED });
  attachParallelUpdateDownload(updater, {
    ...parallelDownloadOptions,
    getConcurrency,
  });
  let state = {
    supported: true,
    reason: '',
    status: 'idle',
    version: null,
    percent: 0,
    error: '',
    downloaded: false,
    source: '',
    fallbackFrom: '',
    bytesPerSecond: 0,
  };
  let operation = null, cancellationToken = null, generation = 0, operationGeneration = 0;
  let nativeInstallListener = null, nativeReadyVersion = null, downloadedFile = '', suppressFallbackError = false;
  let lastSpeedEmitAt = 0;
  const getState = () => ({ ...state });
  const update = patch => { state = { ...state, ...patch }; emit(getState()); };
  const fail = error => ({ success: false, error, state: getState() });
  updater.on('download-progress', progress => {
    if (state.status !== 'downloading' || !isEnabled()) return;
    const percent = Math.max(0, Math.min(100, Math.floor(Number(progress?.percent) || 0)));
    const hasSpeed = progress && Object.prototype.hasOwnProperty.call(progress, 'bytesPerSecond');
    const bytesPerSecond = hasSpeed ? normalizeBytesPerSecond(progress.bytesPerSecond) : state.bytesPerSecond;
    const now = Date.now();
    if (percent !== state.percent || (hasSpeed && bytesPerSecond !== state.bytesPerSecond && now - lastSpeedEmitAt >= 400)) {
      lastSpeedEmitAt = now;
      update({ percent, bytesPerSecond });
    }
  });
  updater.on('update-downloaded', info => {
    if (state.status !== 'downloading' || operationGeneration !== generation || !isEnabled()) return;
    if (typeof info?.downloadedFile === 'string' && info.downloadedFile) downloadedFile = info.downloadedFile;
  });
  updater.on('error', () => {
    if (suppressFallbackError) return;
    if (!['checking', 'downloading', 'installing'].includes(state.status) || !isEnabled()) return;
    clearNativeInstall();
    nativeReadyVersion = null;
    update({ status: 'error', bytesPerSecond: 0, error: state.status === 'installing'
      ? '安装更新失败，当前版本仍可使用。请重试或前往发布页下载安装。'
      : '更新下载或校验失败，请检查网络后重试。' });
  });
  function cancel() {
    generation++;
    suppressFallbackError = false;
    clearNativeInstall();
    nativeReadyVersion = null;
    downloadedFile = '';
    lastSpeedEmitAt = 0;
    update({ status: 'idle', version: null, percent: 0, error: '', downloaded: false, source: '', fallbackFrom: '', bytesPerSecond: 0 });
    cancellationToken?.cancel();
    return { success: true, state: getState() };
  }
  function download(expectedVersion) {
    if (!isEnabled()) return Promise.resolve(fail('自动检测更新已关闭，请先在设置中开启。'));
    if (state.status === 'installing') return Promise.resolve(fail('正在安装更新。'));
    // The updater shares request state; finish cancelled work before starting a retry.
    if (operation) {
      if (operationGeneration === generation) return operation;
      const queuedGeneration = generation;
      return operation.then(() => queuedGeneration === generation ? download(expectedVersion) : fail('更新已取消。'));
    }
    if (state.downloaded && state.version === expectedVersion) return Promise.resolve({ success: true, state: getState() });
    const request = ++generation;
    operationGeneration = request;
    downloadedFile = '';
    lastSpeedEmitAt = 0;
    const feeds = buildCandidateFeeds(expectedVersion);
    const initialSource = feeds[0]?.provider === 'generic' ? 'r2' : 'github';
    update({
      status: 'checking',
      version: expectedVersion,
      percent: 0,
      error: '',
      downloaded: false,
      source: initialSource,
      fallbackFrom: '',
      bytesPerSecond: 0,
    });
    operation = (async () => {
      for (let i = 0; i < feeds.length; i += 1) {
        const isLastFeed = i === feeds.length - 1;
        const source = feeds[i]?.provider === 'generic' ? 'r2' : 'github';
        const fallbackFrom = i > 0 && feeds[0]?.provider === 'generic' ? 'r2' : '';
        suppressFallbackError = !isLastFeed;
        downloadedFile = '';
        cancellationToken = null;
        lastSpeedEmitAt = 0;
        if (i > 0) {
          update({
            status: 'checking',
            version: expectedVersion,
            percent: 0,
            error: '',
            downloaded: false,
            source,
            fallbackFrom,
            bytesPerSecond: 0,
          });
        }
        try {
          updater.setFeedURL(feeds[i]);
          const result = await updater.checkForUpdates();
          if (request !== generation || !isEnabled()) { result?.cancellationToken?.cancel(); return fail('更新已取消。'); }
          const release = availableRelease({ tag_name: result?.updateInfo?.version }, currentVersion);
          if (!release || !sameReleaseVersion(release.version, expectedVersion)) {
            suppressFallbackError = false;
            update({ status: 'error', bytesPerSecond: 0, error: '新版信息已变化，请重新检查更新。' });
            return fail(state.error);
          }
          cancellationToken = result.cancellationToken;
          update({ status: 'downloading', percent: 0, source, fallbackFrom, bytesPerSecond: 0 });
          const files = await updater.downloadUpdate(cancellationToken);
          if (request !== generation || !isEnabled()) return fail('更新已取消。');
          if (!downloadedFile && Array.isArray(files) && typeof files[0] === 'string') downloadedFile = files[0];
          suppressFallbackError = false;
          // Only this operation's verified completion can make the update installable.
          update({ status: 'downloaded', percent: 100, error: '', downloaded: true, source, fallbackFrom, bytesPerSecond: 0 });
          return { success: true, state: getState() };
        } catch (_) {
          if (request !== generation || !isEnabled()) return fail('更新已取消。');
          cancellationToken?.cancel?.();
          cancellationToken = null;
          downloadedFile = '';
          if (!isLastFeed) continue;
          suppressFallbackError = false;
          update({ status: 'error', bytesPerSecond: 0, error: '更新下载或校验失败，请检查网络后重试。' });
          return fail(state.error);
        }
      }
      return fail('更新下载或校验失败，请检查网络后重试。');
    })().finally(() => { suppressFallbackError = false; operation = null; cancellationToken = null; });
    return operation;
  }
  function clearNativeInstall() {
    if (nativeInstallListener) updater.nativeUpdater.removeListener('update-downloaded', nativeInstallListener);
    nativeInstallListener = null;
  }
  function finishInstall() {
    clearNativeInstall();
    if (!isEnabled() || state.status !== 'installing') return;
    const blocked = installBlocker();
    if (blocked) { update({ status: 'downloaded', error: blocked }); return; }
    if (macSelfReplace && macSelfReplace.shouldUse?.()) {
      const installGen = generation;
      const version = state.version;
      updater.closeServerIfExists?.();
      Promise.resolve().then(() => macSelfReplace.install({
        zipPath: downloadedFile,
        expectedVersion: version,
        canProceed: () => {
          if (installGen !== generation || !isEnabled() || state.status !== 'installing') return false;
          const lateBlock = installBlocker();
          if (lateBlock) { update({ status: 'downloaded', error: lateBlock }); return false; }
          return true;
        },
      })).catch(err => {
        if (installGen !== generation || !isEnabled() || state.status !== 'installing') return;
        const message = typeof err?.userMessage === 'string' && err.userMessage
          ? err.userMessage
          : '安装更新失败，当前版本仍可使用。请重试或前往发布页下载安装。';
        update({ status: 'error', error: message });
      });
      return;
    }
    try {
      if (updater.nativeUpdater && nativeReadyVersion !== state.version) {
        const version = state.version;
        // MacUpdater's implicit deferred quit listener survives errors; own its lifetime instead.
        nativeInstallListener = () => { nativeReadyVersion = version; finishInstall(); };
        updater.nativeUpdater.once('update-downloaded', nativeInstallListener);
        updater.nativeUpdater.checkForUpdates();
      } else updater.quitAndInstall(false, true);
    } catch (_) {
      clearNativeInstall();
      update({ status: 'error', error: '无法启动更新安装，请重试或前往发布页下载安装。' });
    }
  }
  function install() {
    if (!isEnabled() || !state.downloaded || !['downloaded', 'error'].includes(state.status)) return fail('请先完成更新下载。');
    const blocked = installBlocker();
    if (blocked) return fail(blocked);
    update({ status: 'installing', error: '' });
    // Finish the IPC response before starting native preparation or quitting.
    setImmediate(finishInstall);
    return { success: true, state: getState() };
  }
  return { getState, download, install, cancel };
}

module.exports = { createUpdateInstaller };
