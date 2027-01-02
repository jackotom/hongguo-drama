/**
 * IPC handlers for in-app update checking, downloading, cancellation, and installation.
 */
const {
  DOWNLOAD_PAGE_URL,
  R2_LATEST_MANIFEST_URL,
  R2_MIRROR_ORIGIN,
  extractDownloadPageVersion,
} = require('./app-update');
function registerAppUpdateIpc({
  ipcMain,
  app,
  shell,
  axios,
  availableRelease,
  APP_VERSION,
  IS_PREVIEW,
  portableConfig,
  getPortableConfig = () => portableConfig,
  proc = process,
  getMainWindow,
  getDefaultSession = () => null,
  getCurrentSettings,
  getProxyStartupFallback,
  matchesProxyAuth,
  proxyManager,
  resolveProxyConfig,
  applyProxyToSession,
  sendToRenderer,
  getAppUpdateInstallerRef,
  setAppUpdateInstallerRef,
  getAppUpdaterRef,
  setAppUpdaterRef,
  loadAutoUpdater,
  getLatestAppRelease,
  setLatestAppRelease,
  getUpdateDownloadGeneration,
  bumpUpdateDownloadGeneration,
  getInstallBlocker,
}) {
  if (proc.platform === 'win32') {
    require('./win-portable-updater').cleanupPreviousBridge({ env: proc.env });
  }
  let updateRequest = null;

  function isWinPortableSelfReplace() {
    if (proc.platform !== 'win32') return false;
    const { resolvePortableUpdateTarget } = require('./win-portable-updater');
    return Boolean(resolvePortableUpdateTarget({ platform: proc.platform, env: proc.env, execPath: proc.execPath }));
  }

  function appUpdateSupport() {
    let reason = '';
    const currentPortable = getPortableConfig();
    if (IS_PREVIEW || !app.isPackaged) {
      reason = '开发或预览版本不支持应用内安装，请使用正式安装版。';
    } else if (proc.platform === 'win32' && !isWinPortableSelfReplace() && (currentPortable.mode === 'portable' || currentPortable.portableDir
      || proc.env.PORTABLE_EXECUTABLE_FILE || proc.env.PORTABLE_EXECUTABLE_DIR)) {
      reason = '便携版需手动更新。请先退出旧程序，再运行发布页中的 setup 安装包，并从安装后生成的快捷方式启动；安装版支持后续应用内更新。若仍用便携版，请完整解压新版并直接运行新版文件。';
    } else if (!['darwin', 'win32'].includes(proc.platform)) {
      reason = '当前系统请前往发布页手动更新。';
    } else if (proc.platform === 'darwin' && (proc.execPath.startsWith('/Volumes/') || proc.execPath.includes('/AppTranslocation/'))) {
      reason = '请先将应用放入“应用程序”文件夹后重新打开，再使用应用内更新。';
    }
    return { supported: !reason, reason };
  }

  function appUpdateState() {
    return getAppUpdateInstallerRef()?.getState() || {
      ...appUpdateSupport(),
      status: 'idle',
      version: null,
      percent: 0,
      error: '',
      source: '',
      fallbackFrom: '',
      bytesPerSecond: 0,
    };
  }

  function getSessionFetch() {
    const ses = getDefaultSession?.();
    if (ses && typeof ses.fetch === 'function') {
      return (url, options) => ses.fetch(url, options);
    }
    return null;
  }

  async function syncSessionProxy(targetSession) {
    if (!targetSession) return;
    await applyProxyToSession(proxyManager.desired || resolveProxyConfig(getCurrentSettings()), [targetSession]);
  }

  function getAppUpdateInstaller() {
    let installer = getAppUpdateInstallerRef();
    if (!installer) {
      if (isWinPortableSelfReplace()) {
        const { createWinPortableUpdater } = require('./win-portable-updater');
        installer = createWinPortableUpdater({
          axios,
          sessionFetch: getSessionFetch(),
          currentVersion: APP_VERSION,
          isEnabled: () => !IS_PREVIEW && getCurrentSettings().app_updates_enabled !== false,
          installBlocker: getInstallBlocker,
          emit: state => sendToRenderer('app-update-state', state),
          env: proc.env,
          execPath: proc.execPath,
          pid: proc.pid,
          ppid: proc.ppid,
          platform: proc.platform,
          quitApp: () => app.quit(),
          getConcurrency: () => getCurrentSettings().app_update_concurrency,
        });
        setAppUpdateInstallerRef(installer);
        return installer;
      }
      const updater = loadAutoUpdater();
      setAppUpdaterRef(updater);
      updater.on('login', (authInfo, callback) => {
        if (matchesProxyAuth(authInfo)) callback(proxyManager.activeAuth.username, proxyManager.activeAuth.password);
        else callback();
      });
      const macSelfReplace = proc.platform === 'darwin'
        ? require('./mac-unsigned-updater').createMacUnsignedUpdater({
          execPath: proc.execPath,
          pid: proc.pid,
          platform: proc.platform,
          arch: proc.arch,
          quitApp: () => app.quit(),
        })
        : null;
      installer = require('./app-update-installer').createUpdateInstaller({
        updater,
        currentVersion: APP_VERSION,
        isEnabled: () => !IS_PREVIEW && getCurrentSettings().app_updates_enabled !== false,
        installBlocker: getInstallBlocker,
        emit: state => sendToRenderer('app-update-state', state),
        macSelfReplace,
        getConcurrency: () => getCurrentSettings().app_update_concurrency,
      });
      setAppUpdateInstallerRef(installer);
    }
    return installer;
  }

  ipcMain.handle('get-app-update-state', () => appUpdateState());
  ipcMain.handle('download-app-update', async () => {
    const support = appUpdateSupport();
    if (!support.supported) return { success: false, error: support.reason };
    const release = getLatestAppRelease();
    if (!release || getCurrentSettings().app_updates_enabled === false) {
      return { success: false, error: '更新信息已失效，请重新检查更新。' };
    }
    try {
      const request = getUpdateDownloadGeneration();
      const installer = getAppUpdateInstaller();
      const targetSession = isWinPortableSelfReplace() ? getDefaultSession?.() : getAppUpdaterRef()?.netSession;
      if (targetSession && !['checking', 'downloading', 'downloaded', 'installing'].includes(installer.getState().status)) {
        await syncSessionProxy(targetSession);
      }
      if (request !== getUpdateDownloadGeneration()) return { success: false, error: '更新已取消。', state: installer.getState() };
      return await installer.download(release.version);
    } catch (_) {
      return { success: false, error: '无法准备应用内更新，请重试或前往发布页下载安装。' };
    }
  });
  ipcMain.handle('cancel-app-update', () => {
    const installer = getAppUpdateInstallerRef();
    if (installer?.getState().status === 'installing') {
      return { success: false, error: '正在安装更新，无法取消。', state: appUpdateState() };
    }
    bumpUpdateDownloadGeneration();
    if (!installer) return { success: true, state: appUpdateState() };
    return installer.cancel();
  });
  ipcMain.handle('install-app-update', () => {
    const installer = getAppUpdateInstallerRef();
    if (!installer) return { success: false, error: '请先完成更新下载。' };
    return installer.install();
  });
  ipcMain.handle('check-app-update', async event => {
    const mainWindow = getMainWindow();
    if (getProxyStartupFallback()) return { enabled: false, release: null, error: '请先修复或明确关闭代理。' };
    if (IS_PREVIEW || !mainWindow || event.sender !== mainWindow.webContents) return { enabled: false, release: null };
    if (getCurrentSettings().app_updates_enabled === false) {
      setLatestAppRelease(null);
      return { enabled: false, release: null };
    }
    if (!updateRequest) {
      const fetchViaSession = async (url, headers, { redirect = 'manual' } = {}) => {
        const ses = getDefaultSession?.();
        if (!ses || typeof ses.fetch !== 'function') return null;
        await syncSessionProxy(ses);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        timer.unref?.();
        try {
          const res = await ses.fetch(url, { method: 'GET', headers, redirect, signal: controller.signal });
          return res;
        } finally {
          clearTimeout(timer);
        }
      };
      const isTrustedMirrorManifestUrl = rawUrl => {
        if (!rawUrl) return true;
        try {
          const parsed = new URL(String(rawUrl));
          return parsed.origin === R2_MIRROR_ORIGIN && parsed.pathname === '/latest.json';
        } catch {
          return false;
        }
      };
      const isTrustedDownloadPageUrl = rawUrl => {
        if (!rawUrl) return true;
        try {
          const parsed = new URL(String(rawUrl));
          return parsed.protocol === 'https:' && parsed.hostname === 'jaoktom.cv'
            && (parsed.pathname === '/' || parsed.pathname === '/index.html');
        } catch {
          return false;
        }
      };
      const isValidManifestObject = data => Boolean(
        data && typeof data === 'object' && !Array.isArray(data)
        && (typeof data.tag_name === 'string' || data.draft === true || data.prerelease === true),
      );
      const checkLatest = async () => {
        const apiUrl = 'https://api.github.com/repos/jackotom/hongguo-drama/releases/latest';
        const webUrl = 'https://github.com/jackotom/hongguo-drama/releases/latest';
        const mirrorHeaders = { Accept: 'application/json', 'User-Agent': 'Hongguo-Drama-Update-Check' };
        const pageHeaders = { Accept: 'text/html', 'User-Agent': 'Hongguo-Drama-Update-Check' };
        const apiHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'Hongguo-Drama-Update-Check' };
        const webHeaders = { Accept: 'application/json', 'User-Agent': 'Hongguo-Drama-Update-Check' };
        if (getSessionFetch()) {
          try {
            const mirrorRes = await fetchViaSession(R2_LATEST_MANIFEST_URL, mirrorHeaders);
            if (mirrorRes && mirrorRes.ok && isTrustedMirrorManifestUrl(mirrorRes.url)) {
              const text = await mirrorRes.text();
              if (text.length <= 256 * 1024) {
                const parsed = JSON.parse(text);
                if (isValidManifestObject(parsed)) return { data: parsed };
              }
            }
          } catch {}
          try {
            const pageRes = await fetchViaSession(DOWNLOAD_PAGE_URL, pageHeaders);
            if (pageRes && pageRes.ok && isTrustedDownloadPageUrl(pageRes.url)) {
              const html = await pageRes.text();
              if (html.length <= 1024 * 1024) {
                const parsed = extractDownloadPageVersion(html);
                if (parsed) return { data: parsed };
              }
            }
          } catch {}
          try {
            const apiRes = await fetchViaSession(apiUrl, apiHeaders);
            if (apiRes && apiRes.ok) {
              const text = await apiRes.text();
              if (text.length <= 1024 * 1024) return { data: JSON.parse(text) };
            }
          } catch {}
          // Electron session.fetch throws "Redirect was cancelled" on 302 when redirect is 'manual'.
          const webRes = await fetchViaSession(webUrl, webHeaders, { redirect: 'follow' });
          if (!webRes) throw new Error('Session fetch unavailable');
          if (webRes.status === 302) {
            const loc = webRes.headers?.get?.('location') || '';
            const tag = /^https:\/\/github\.com\/jackotom\/hongguo-drama\/releases\/tag\/(v?\d+\.\d+(?:\.\d+)?)$/.exec(loc);
            if (!tag) throw new Error('Unexpected update redirect');
            return { data: { tag_name: tag[1] } };
          }
          if (webRes.ok) {
            if (webRes.url && webRes.url !== webUrl
              && !/^https:\/\/github\.com\/jackotom\/hongguo-drama\/releases\/tag\/v?\d+\.\d+(?:\.\d+)?$/.test(webRes.url)) {
              throw new Error('Unexpected update redirect');
            }
            const text = await webRes.text();
            if (text.length <= 1024 * 1024) return { data: JSON.parse(text) };
          }
          throw new Error(`Unexpected status ${webRes.status}`);
        }
        try {
          const mirrorRes = await axios.get(R2_LATEST_MANIFEST_URL, {
            timeout: 10000, maxRedirects: 0, maxContentLength: 256 * 1024,
            headers: mirrorHeaders,
          });
          if (isValidManifestObject(mirrorRes?.data)) return { data: mirrorRes.data };
        } catch {}
        try {
          const pageRes = await axios.get(DOWNLOAD_PAGE_URL, {
            timeout: 10000, maxRedirects: 0, maxContentLength: 1024 * 1024,
            responseType: 'text',
            headers: pageHeaders,
          });
          if (typeof pageRes?.data === 'string') {
            const parsed = extractDownloadPageVersion(pageRes.data);
            if (parsed) return { data: parsed };
          }
        } catch {}
        return axios.get(apiUrl, {
          timeout: 10000, maxRedirects: 0, maxContentLength: 1024 * 1024,
          headers: apiHeaders,
        }).catch(() => axios.get(webUrl, {
          // GitHub's public release endpoint does not consume the anonymous API quota.
          timeout: 10000, maxRedirects: 0, maxContentLength: 1024 * 1024,
          headers: webHeaders,
          validateStatus: status => status === 200 || status === 302,
        }).then(response => {
          if (response.status !== 302) return response;
          const tag = /^https:\/\/github\.com\/jackotom\/hongguo-drama\/releases\/tag\/(v?\d+\.\d+(?:\.\d+)?)$/.exec(response.headers.location || '');
          if (!tag) throw new Error('Unexpected update redirect');
          return { data: { tag_name: tag[1] } };
        }));
      };
      updateRequest = checkLatest()
        .then(response => ({ release: availableRelease(response.data, APP_VERSION), error: '' }))
        .catch(() => ({ release: null, error: '暂时无法检查更新，请检查网络后重试。' }))
        .finally(() => { updateRequest = null; });
    }
    const result = await updateRequest;
    const enabled = getCurrentSettings().app_updates_enabled !== false;
    const nextRelease = enabled ? result.release : null;
    setLatestAppRelease(nextRelease);
    return { enabled, release: nextRelease, error: enabled ? result.error : '' };
  });
  ipcMain.handle('open-app-update', async event => {
    const mainWindow = getMainWindow();
    if (IS_PREVIEW || !mainWindow || event.sender !== mainWindow.webContents || getCurrentSettings().app_updates_enabled === false) {
      return { success: false, error: '更新信息已失效，请稍后重试' };
    }
    try { await shell.openExternal(getLatestAppRelease()?.url || 'https://github.com/jackotom/hongguo-drama/releases/latest'); return { success: true }; }
    catch { return { success: false, error: '无法打开浏览器，请稍后重试' }; }
  });
  ipcMain.handle('open-download-page', async event => {
    const mainWindow = getMainWindow();
    if (IS_PREVIEW || !mainWindow || event.sender !== mainWindow.webContents) {
      return { success: false, error: '无法打开浏览器，请稍后重试' };
    }
    try { await shell.openExternal(DOWNLOAD_PAGE_URL); return { success: true }; }
    catch { return { success: false, error: '无法打开浏览器，请稍后重试' }; }
  });
  return { appUpdateSupport, appUpdateState };
}

module.exports = { registerAppUpdateIpc };
