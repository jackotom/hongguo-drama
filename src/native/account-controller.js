const path = require('node:path');
const watchHistory = require('./watch-history');

function isAllowedLoginUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    if (url.hostname === 'hongguoduanju.com' || url.hostname.endsWith('.hongguoduanju.com')) return true;
    return url.hostname === 'open.douyin.com' && url.pathname.startsWith('/platform/oauth/');
  } catch {
    return false;
  }
}

function createAccountController({
  ipcMain,
  app,
  session,
  safeStorage,
  BrowserWindow,
  createAccountService,
  safeMessage,
  hongguo,
  getSeriesRegistry,
  getPlayback = () => ({}),
  upsertSeriesRegistry,
  saveSeriesRegistry,
  navigateToPlayer,
  send,
  applyProxyToSession = async () => {},
}) {
  let service = null;
  let webSession = null;
  let webSessionReady = Promise.resolve();
  let cookieCleanup = null;
  let loginWindow = null;
  let openingLoginWindow = null;
  const resumePositions = new Map();

  function getWebSession() {
    if (!webSession) {
      webSession = session.fromPartition('hongguo-account-login', { cache: false });
      webSessionReady = applyProxyToSession(webSession);
    }
    return webSession;
  }

  async function clearCookies() {
    await getWebSession().clearStorageData({ storages: ['cookies'] });
    await webSessionReady;
    const cookies = await session.defaultSession.cookies.get({});
    await Promise.all(cookies
      .filter(cookie => /(?:^|\.)hongguoduanju\.com$/i.test(String(cookie.domain || '')))
      .map(async cookie => {
        const host = String(cookie.domain || '').replace(/^\./, '');
        if (!host) return;
        try { await session.defaultSession.cookies.remove(`https://${host}${cookie.path || '/'}`, cookie.name); } catch {}
      }));
  }

  function getService() {
    if (!service) {
      cookieCleanup = clearCookies().catch(error => console.warn('[Account] 清除旧登录 Cookie 失败:', safeMessage(error)));
      service = createAccountService({
        filePath: path.join(app.getPath('userData'), 'account-session.bin'), safeStorage,
        webRequest: webRequest,
        onProgress: progress => send('account-progress', progress),
        onProfileUpdated: account => send('account-updated', { signedIn: true, profileOnly: true, account }),
        onAccountExpired: () => {
          clearCookies().catch(error => console.warn('[Account] 清除登录 Cookie 失败:', safeMessage(error)));
          send('account-updated', { signedIn: false });
        },
      });
    }
    return service;
  }

  async function webRequest(url, options = {}) {
    await webSessionReady;
    const response = await getWebSession().fetch(url, {
      method: options.method || 'GET', headers: options.headers || {}, redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });
    const headers = {};
    for (const [name, value] of response.headers) headers[name] = value;
    const cookies = response.headers.getSetCookie?.();
    if (cookies?.length) headers['set-cookie'] = cookies;
    return { status: response.status, headers, data: await response.text() };
  }

  async function action(run) {
    try {
      const current = getService();
      await cookieCleanup;
      await webSessionReady;
      return await run(current);
    } catch (error) {
      const message = safeMessage(error);
      console.warn('[Account]', message);
      return { success: false, error: message };
    }
  }

  ipcMain.handle('open-account-web-login', async () => {
    if (loginWindow && !loginWindow.isDestroyed()) { loginWindow.focus(); return { success: true }; }
    if (openingLoginWindow) return openingLoginWindow;
    openingLoginWindow = (async () => {
      try {
        getService();
        await cookieCleanup;
        if (loginWindow && !loginWindow.isDestroyed()) { loginWindow.focus(); return { success: true }; }
        getService().cancelLogin();
        const accountSession = getWebSession();
        await webSessionReady;
        if (loginWindow && !loginWindow.isDestroyed()) { loginWindow.focus(); return { success: true }; }
        const win = new BrowserWindow({ width: 1000, height: 760, title: '红果官网登录', webPreferences: {
          session: accountSession, contextIsolation: true, nodeIntegration: false, sandbox: true,
        } });
        loginWindow = win;
        for (const name of ['will-navigate', 'will-redirect']) win.webContents.on(name, (event, url) => { if (!isAllowedLoginUrl(url)) event.preventDefault(); });
        win.webContents.setWindowOpenHandler(({ url }) => {
          if (isAllowedLoginUrl(url)) void win.loadURL(url).catch(() => {});
          return { action: 'deny' };
        });
        const observer = require('./account-web-login').createWebLoginObserver({
          readCookies: () => getWebSession().cookies.get({ url: 'https://hongguoduanju.com/' }),
          complete: cookie => action(current => current.completeWebLogin(cookie)),
          cancel: () => getService().cancelLogin(),
          onSignedIn: () => {
            send('account-updated', { signedIn: true });
            if (!win.isDestroyed()) win.close();
          },
          onError: error => {
            const message = safeMessage(error);
            console.warn('[Account]', message);
            send('account-updated', { error: message });
          },
        });
        const changed = () => { void observer.inspect(); };
        getWebSession().cookies.on('changed', changed);
        win.on('closed', () => {
          observer.close();
          getWebSession().cookies.removeListener('changed', changed);
          if (loginWindow === win) loginWindow = null;
        });
        win.webContents.on('did-finish-load', changed);
        await win.loadURL('https://hongguoduanju.com/');
        return { success: true };
      } catch (error) {
        if (loginWindow && !loginWindow.isDestroyed()) {
          try { loginWindow.close(); } catch {}
        }
        const message = safeMessage(error, '打开红果官网登录窗口失败');
        console.warn('[Account]', message);
        return { success: false, error: message };
      } finally {
        openingLoginWindow = null;
      }
    })();
    return openingLoginWindow;
  });

  ipcMain.handle('get-account-status', async () => action(current => current.status()));
  ipcMain.handle('start-account-login', async () => {
    if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    getService().cancelLogin();
    try { await clearCookies(); } catch (error) { console.warn('[Account] 清除旧登录 Cookie 失败:', safeMessage(error)); }
    return action(current => current.startLogin());
  });
  ipcMain.handle('poll-account-login', async (_event, loginId) => {
    const result = await action(current => current.pollLogin(String(loginId || '')));
    if (!result.success) {
      try { await clearCookies(); } catch (error) { console.warn('[Account] 清除登录 Cookie 失败:', safeMessage(error)); }
    }
    if (result.status === 'signed-in') send('account-updated', { signedIn: true });
    return result;
  });
  ipcMain.handle('cancel-account-login', async (_event, loginId) => {
    const result = await action(current => current.cancelLogin(String(loginId || '')));
    try { await clearCookies(); } catch (error) { console.warn('[Account] 清除登录 Cookie 失败:', safeMessage(error)); }
    return result;
  });
  ipcMain.handle('get-account-login-regions', async () => action(current => current.getLoginRegions()));
  ipcMain.handle('send-account-sms-code', async (_event, payload) => {
    if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    const regionCode = String(payload?.regionCode || '86');
    const phone = String(payload?.phone || '');
    return action(current => current.sendSmsCode({ regionCode, phone }));
  });
  ipcMain.handle('login-account-sms', async (_event, payload) => {
    if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    const regionCode = String(payload?.regionCode || '86');
    const phone = String(payload?.phone || '');
    const code = String(payload?.code || '');
    const result = await action(current => current.loginWithSms({ regionCode, phone, code }));
    if (result.status === 'signed-in') send('account-updated', { signedIn: true });
    return result;
  });
  ipcMain.handle('verify-account-sms-mfa', async () => {
    const result = await action(current => current.verifySmsMfa());
    if (result.status === 'signed-in') send('account-updated', { signedIn: true });
    return result;
  });
  ipcMain.handle('cancel-account-sms-login', async () => action(current => current.cancelSmsLogin()));
  ipcMain.handle('logout-account', async () => {
    if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    const result = await action(current => current.logout());
    if (result.success) {
      let warning = '';
      try { await clearCookies(); }
      catch (error) { warning = `账号已退出，但浏览器 Cookie 清理失败：${safeMessage(error)}`; }
      send('account-updated', { signedIn: false });
      if (warning) return { ...result, warning };
    }
    return result;
  });
  ipcMain.handle('set-progress-sync', (_event, accountId, enabled) =>
    action(async current => {
      await current.ensureRestored?.();
      return current.setProgressSync(accountId, enabled);
    }));
  ipcMain.handle('upload-local-history', (_event, accountId, options) =>
    action(async current => {
      const registry = getSeriesRegistry();
      const byId = new Map(registry.map(item => [String(item.series_id), item]));
      const localRows = watchHistory.listHistory(registry, getPlayback(), false);
      const items = [];
      for (const row of localRows) {
        const sid = String(row.series_id || '');
        if (!/^\d{6,30}$/.test(sid)) continue;
        const series = byId.get(sid);
        const episode = series?.episodes?.find(ep => Number(ep.vid_index) === Number(row.vid_index));
        const vid = String(episode?.vid || '');
        if (!/^\d{1,30}$/.test(vid)) continue;
        items.push({
          series_id: sid,
          series_title: row.series_title || series?.series_title || `剧集 ${sid}`,
          item_id: vid,
          vid_index: Number(row.vid_index),
          currentTime: Number(row.currentTime) || 0,
          duration: Number(episode?.duration) || 0,
          total: Number(row.total) || Number(series?.total) || series?.episodes?.length || Number(row.vid_index),
          updatedAt: Number(row.updatedAt) || 0,
        });
      }
      const favoriteIds = Array.isArray(options?.favoriteIds) ? options.favoriteIds : undefined;
      return favoriteIds
        ? current.uploadLocalHistory(String(accountId || ''), items, { favoriteIds })
        : current.uploadLocalHistory(String(accountId || ''), items);
    }));
  ipcMain.handle('get-account-history', async (_event, options) => action(current => current.history({ refresh: options?.refresh === true })));
  ipcMain.handle('delete-account-history', async (_event, seriesIds) => action(current => current.deleteHistory(seriesIds)));
  // 官方「我的 → 收藏」：读的是账号云端书架，不是本机收藏列表。
  ipcMain.handle('get-account-favorites', async () => action(current => current.favorites()));
  ipcMain.handle('get-account-folder-favorites', async (_event, folderId, folderName) => action(current => (
    current.favoriteFolder(String(folderId || ''), String(folderName || ''))
  )));
  ipcMain.handle('set-account-favorite', async (_event, seriesId, favorite) => action(current => (
    current.setFavorite(String(seriesId || ''), favorite !== false)
  )));
  // 官方「我的 → 追更」：仅读写账号云端追剧书架（bookshelf/video），与官方收藏夹（bookshelf_folder）分离。
  ipcMain.handle('get-account-follows', async (_event, options) => action(current => (
    current.follows(options && typeof options === 'object' ? options : {})
  )));
  ipcMain.handle('set-account-follow', async (_event, seriesId, following) => action(current => (
    current.setFollow(String(seriesId || ''), following !== false)
  )));
  ipcMain.handle('move-account-favorite', async (_event, options) => action(current => (
    current.moveFavorite(options && typeof options === 'object' ? options : {})
  )));
  ipcMain.handle('create-account-folder', async (_event, name) => action(current => current.createFolder(name)));
  ipcMain.handle('rename-account-folder', async (_event, folderId, name) => action(current => current.renameFolder(folderId, name)));
  ipcMain.handle('delete-account-folders', async (_event, folderIds) => action(current => current.deleteFolders(folderIds)));
  ipcMain.handle('get-account-likes', async (_event, options) => action(current => current.getLikes(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('set-series-like', async (_event, options) => action(current => current.setSeriesLike(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('get-account-reservations', async (_event, options) => action(current => current.getReservations(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('set-series-reservation', async (_event, options) => action(current => current.setReservation(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('delete-account-reservations', async (_event, itemIds) => action(current => current.deleteReservations(itemIds)));
  ipcMain.handle('publish-account-interaction', async (_event, options) => action(current => current.publishInteraction(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('like-account-interaction', async (_event, options) => action(current => current.likeInteraction(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('delete-account-interaction', async (_event, options) => action(current => current.deleteInteraction(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('get-account-message-unread', async () => action(current => current.getMessageUnread()));
  ipcMain.handle('get-account-messages', async (_event, options) => action(current => current.getMessages(options && typeof options === 'object' ? options : {})));
  ipcMain.handle('get-creator-profile', async (_event, userId) => action(current => current.getUserProfile(userId)));
  ipcMain.handle('get-creator-works', async (_event, userId, cursor) => action(current => current.getUserWorks(userId, cursor)));
  ipcMain.handle('set-follow-creator', async (_event, options) => action(current => current.setFollowUser(options && typeof options === 'object' ? options : {})));
  // 打开官方收藏里的剧：收藏接口只给剧号和封面，分集仍要走正常的取剧集流程。
  ipcMain.handle('play-account-favorite', async (_event, seriesId) => {
    try {
      const sid = String(seriesId || '');
      if (!/^\d{1,30}$/.test(sid)) return { success: false, error: '官方收藏剧号无效' };
      let entry = getSeriesRegistry().find(item => String(item.series_id) === sid);
      if (!entry || !entry.episodes?.length) entry = upsertSeriesRegistry(await hongguo.fetchEpisodeList(sid));
      if (!entry || !entry.episodes?.length) return { success: false, error: '暂时无法读取这部剧的分集' };
      if (entry.dismissed) {
        entry.dismissed = false;
        entry.forgotten = false;
        saveSeriesRegistry();
      }
      return navigateToPlayer({ seriesId: sid, vidIndex: 1 });
    } catch (error) {
      return { success: false, error: safeMessage(error, '打开官方收藏失败') };
    }
  });
  ipcMain.handle('play-account-history', async (_event, seriesId) => {
    try {
      const sid = String(seriesId || '');
      if (!/^\d{1,30}$/.test(sid)) return { success: false, error: 'APP 观看记录编号无效' };
      const current = getService();
      let row = current.row(sid);
      if (!row) {
        const refreshed = await current.refreshHistory();
        if (!refreshed.success) return refreshed;
        row = current.row(sid);
      }
      if (!row) return { success: false, error: 'APP 观看记录已变化，请刷新后重试' };
      let entry = getSeriesRegistry().find(item => String(item.series_id) === sid);
      if (!entry || !entry.episodes?.length) entry = upsertSeriesRegistry(await hongguo.fetchEpisodeList(sid));
      if (!entry || !entry.episodes?.length) return { success: false, error: '暂时无法读取这部剧的分集' };
      const episode = entry.episodes.find(item => String(item.vid) === String(row.episode_id))
        || (row.vid_index > 0 ? entry.episodes.find(item => Number(item.vid_index) === row.vid_index) : null);
      if (!episode) return { success: false, error: 'APP 进度对应的分集已变化，请先在 APP 中重新打开这部剧' };
      if (episode.locked) return { success: false, error: 'APP 进度对应的分集暂不可播放' };
      if (entry.dismissed) {
        entry.dismissed = false;
        entry.forgotten = false;
        saveSeriesRegistry();
      }
      resumePositions.set(sid, {
        vid_index: Number(episode.vid_index),
        currentTime: Math.max(0, Number(row.currentTime) || 0),
        updatedAt: Number(row.updatedAt) || Date.now(),
      });
      return navigateToPlayer({ seriesId: sid, vidIndex: episode.vid_index, resume: true });
    } catch (error) {
      resumePositions.delete(String(seriesId || ''));
      return { success: false, error: safeMessage(error, '打开 APP 观看记录失败') };
    }
  });

  function takeResumePosition(seriesId) {
    const sid = String(seriesId);
    const position = resumePositions.get(sid);
    if (position) resumePositions.delete(sid);
    return position || null;
  }

  async function readSignedJson(apiPath, params = {}, options = {}) {
    try {
      const current = getService();
      if (typeof current?.readSignedJson !== 'function') return null;
      return await current.readSignedJson(apiPath, params, options);
    } catch {
      return null;
    }
  }

  return {
    takeResumePosition,
    reportProgress: (...args) => service?.reportProgress(...args),
    readSignedJson,
    peekWebSession: () => webSession,
    ready: () => webSessionReady,
  };
}

module.exports = { createAccountController, isAllowedLoginUrl };
