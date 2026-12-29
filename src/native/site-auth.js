// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const { Readable } = require('node:stream');

/**
 * 海外内置来源（ReelShort / DramaBox）的独立 Chromium 网络层与可选登录会话管理。
 *
 * 1. ReelShort 与 DramaBox 各自使用独立持久化 partition，保存用户本人的官网登录态（仅本机隔离保存，不接触明文密码）。
 * 2. 海外会话独立调用 session.setProxy，绝不修改全局 proxyManager.activeAuth，且严格尊重用户显式「强制直连」。
 * 3. 仅用于用户正常访问自己有权限观看的官方内容；不破解、不绕过付费墙。
 */

const OAUTH_ALLOWED_HOSTS = Object.freeze([
  'accounts.google.com',
  'apis.google.com',
  'appleid.apple.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'login.microsoftonline.com',
  'login.live.com',
]);

const SITE_CONFIGS = Object.freeze({
  reelshort: Object.freeze({
    id: 'reelshort',
    label: 'ReelShort',
    supportsLogin: true,
    partition: 'persist:site-auth-reelshort',
    origin: 'https://www.reelshort.com',
    loginUrl: 'https://www.reelshort.com/',
    allowedSuffixes: Object.freeze(['reelshort.com']),
    anonymousCookies: new Set([
      'acw_tc', 'cdn_sec_tc', 'acw_sc__v2', 'acw_sc__v3',
      '_ga', '_gid', '_gat', '_fbp', '_fbc', '_tt_enable_cookie', '_ttp',
      'next-i18next', 'NEXT_LOCALE', 'lang', 'locale', 'language',
      'cf_clearance', '__cf_bm', '_cfuvid',
    ]),
    guestCookiePattern: /(?:^|[_-])(?:guest|anon|anonymous|visitor|device|client|trace|track|distinct)(?:[_-]|$)/i,
    authCookiePattern: /(?:token|session|auth|uid|user|login|member|vip|account|passport|jwt|sid)/i,
  }),
  dramabox: Object.freeze({
    id: 'dramabox',
    label: 'DramaBox',
    supportsLogin: true,
    partition: 'persist:site-auth-dramabox',
    origin: 'https://www.dramabox.com',
    loginUrl: 'https://www.dramabox.com/',
    allowedSuffixes: Object.freeze(['dramabox.com', 'dramaboxdb.com']),
    anonymousCookies: new Set([
      'acw_tc', 'cdn_sec_tc', 'acw_sc__v2', 'acw_sc__v3',
      '_ga', '_gid', '_gat', '_fbp', '_fbc', '_tt_enable_cookie', '_ttp',
      'next-i18next', 'NEXT_LOCALE', 'lang', 'locale', 'language',
      'cf_clearance', '__cf_bm', '_cfuvid',
    ]),
    guestCookiePattern: /(?:^|[_-])(?:guest|anon|anonymous|visitor|device|client|trace|track|distinct)(?:[_-]|$)/i,
    authCookiePattern: /(?:token|session|auth|uid|user|login|member|vip|account|passport|jwt|sid)/i,
  }),
});

const SITE_IDS = Object.freeze(Object.keys(SITE_CONFIGS));
const LOGIN_SITE_IDS = Object.freeze(SITE_IDS.filter(id => SITE_CONFIGS[id].supportsLogin));
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const LOCAL_STORAGE_AUTH_PROBE = `(() => {
  try {
    const authRe = /(?:token|session|auth|uid|user|login|member|vip|account|passport|jwt)/i;
    const guestRe = /(?:^|[_-])(?:guest|anon|anonymous|visitor|device|client|trace|track|distinct)(?:[_-]|$)/i;
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = String(window.localStorage.key(i) || '');
      if (!authRe.test(k) || guestRe.test(k)) continue;
      const v = String(window.localStorage.getItem(k) || '').trim();
      if (v && v !== 'null' && v !== 'undefined' && v !== 'false' && v !== '0' && v !== '{}' && v !== '[]') return true;
    }
  } catch (_) {}
  return false;
})()`;

function getSiteConfig(siteId) {
  return SITE_CONFIGS[String(siteId || '').trim().toLowerCase()] || null;
}

function isHostInSuffixes(hostname, suffixes) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return suffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function isAllowedSiteAuthUrl(siteId, rawUrl) {
  const cfg = getSiteConfig(siteId);
  if (!cfg || !cfg.supportsLogin) return false;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (isHostInSuffixes(host, cfg.allowedSuffixes)) return true;
    if (OAUTH_ALLOWED_HOSTS.includes(host)) return true;
    if (host.endsWith('.google.com') && /^(?:accounts|apis|ogs|consent)\./.test(host)) return true;
    if (host.endsWith('.apple.com') && /^(?:appleid|idmsa|gsa)\./.test(host)) return true;
    return false;
  } catch (_) {
    return false;
  }
}

function inspectSiteCookies(siteId, cookies) {
  const cfg = getSiteConfig(siteId);
  if (!cfg || !cfg.supportsLogin || !Array.isArray(cookies) || !cookies.length) {
    return { signedIn: false, hasSessionData: false };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  let hasAnySiteCookie = false;
  let hasAuthCookie = false;
  for (const cookie of cookies) {
    if (!cookie || !cookie.name || !cookie.value) continue;
    if (cookie.expirationDate && Number(cookie.expirationDate) > 0 && Number(cookie.expirationDate) < nowSec) {
      continue;
    }
    const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
    if (!isHostInSuffixes(domain, cfg.allowedSuffixes)) continue;
    const name = String(cookie.name);
    if (!cfg.anonymousCookies.has(name) && !/^_(?:ga|gid|gat|fb|tt|hj|cl|pk)/i.test(name)) {
      hasAnySiteCookie = true;
      if (cfg.authCookiePattern.test(name) && !cfg.guestCookiePattern.test(name)) {
        hasAuthCookie = true;
      }
    }
  }
  return { signedIn: hasAuthCookie, hasSessionData: hasAnySiteCookie };
}

function detectSignedInFromCookies(siteId, cookies) {
  return inspectSiteCookies(siteId, cookies).signedIn;
}

/**
 * 为海外站隔离会话计算 Chromium setProxy 参数（绝不触碰全局 proxyManager.activeAuth）：
 * - 若代理启动已降级，或用户显式开启了代理并选择「强制直连」，严格返回 { mode: 'direct' }；
 * - 若用户配置了有效的自定义代理，返回 { mode: 'fixed_servers', proxyRules }；
 * - 其余情况（默认未开代理或选择跟随系统）返回 { mode: 'system' }，自动跟随系统代理、无代理时直连。
 */
function resolveOverseasSessionProxy({ settings = {}, resolved = null, ruleForSession = null, startupFallback = false } = {}) {
  if (startupFallback) return { mode: 'direct' };
  if (settings?.proxy_enabled === true && settings?.proxy_mode === 'direct') {
    return { mode: 'direct' };
  }
  if (resolved?.mode === 'custom' && resolved.url) {
    const built = typeof ruleForSession === 'function' ? ruleForSession(resolved) : null;
    if (built?.rule) return { mode: 'fixed_servers', proxyRules: built.rule };
  }
  return { mode: 'system' };
}

function attachWindowGuards(siteId, ses, targetWin) {
  if (!targetWin?.webContents) return;
  try { targetWin.webContents.setUserAgent?.(BROWSER_UA); } catch (_) {}
  for (const eventName of ['will-navigate', 'will-redirect']) {
    targetWin.webContents.on(eventName, (event, targetUrl) => {
      if (!isAllowedSiteAuthUrl(siteId, targetUrl)) event.preventDefault();
    });
  }
  targetWin.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedSiteAuthUrl(siteId, url)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 560,
        height: 720,
        webPreferences: {
          session: ses,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });
  targetWin.webContents.on('did-create-window', (childWin) => {
    attachWindowGuards(siteId, ses, childWin);
  });
}

function createSiteAuthManager({
  session,
  BrowserWindow,
  safeMessage = err => String(err?.message || '操作失败'),
  send = () => {},
  ruleForSession = null,
  getProxyContext = () => ({ settings: {}, resolved: { mode: 'direct', url: null }, startupFallback: false }),
  onAuthChanged = () => {},
  loadPersistedFlags = () => ({}),
  savePersistedFlags = () => {},
} = {}) {
  const sessions = new Map();
  const appliedProxyKey = new WeakMap();
  const sessionInit = new Map();
  const windows = new Map();
  const opening = new Map();
  const statusCache = new Map();
  const storageAuthFlags = new Map();
  const touchedLoginSites = new Set();
  let flagsLoaded = false;

  // 懒加载纯布尔状态（store.init 在 app.whenReady 后才运行，不可在构造时同步读取）
  function ensureFlagsLoaded() {
    if (flagsLoaded) return;
    flagsLoaded = true;
    try {
      const initialFlags = loadPersistedFlags();
      if (initialFlags && typeof initialFlags === 'object') {
        for (const id of LOGIN_SITE_IDS) {
          const entry = initialFlags[id];
          if (entry?.storageSignedIn === true) storageAuthFlags.set(id, true);
          if (entry?.hasSessionData === true) touchedLoginSites.add(id);
        }
      }
    } catch (_) {}
  }

  function persistFlags() {
    try {
      const payload = {};
      for (const id of LOGIN_SITE_IDS) {
        const storageSignedIn = storageAuthFlags.get(id) === true;
        const hasSessionData = touchedLoginSites.has(id) || storageSignedIn;
        if (storageSignedIn || hasSessionData) {
          payload[id] = { storageSignedIn, hasSessionData };
        }
      }
      savePersistedFlags(payload);
    } catch (_) {}
  }

  async function applyProxyOnlyToSession(ses, proxyContext = getProxyContext()) {
    const proxy = resolveOverseasSessionProxy({ ...proxyContext, ruleForSession });
    const key = JSON.stringify(proxy);
    if (appliedProxyKey.get(ses) === key) return;
    await ses.setProxy(proxy);
    await ses.closeAllConnections?.();
    appliedProxyKey.set(ses, key);
  }

  function getSession(siteId) {
    const cfg = getSiteConfig(siteId);
    if (!cfg) throw new Error('不支持的来源站点');
    if (!sessions.has(cfg.id)) {
      const ses = session.fromPartition(cfg.partition, { cache: cfg.supportsLogin });
      try { ses.setUserAgent?.(BROWSER_UA); } catch (_) {}
      sessions.set(cfg.id, ses);
      const init = Promise.resolve(applyProxyOnlyToSession(ses)).catch(() => {});
      sessionInit.set(cfg.id, init);
    }
    return sessions.get(cfg.id);
  }

  async function ensureSessionReady(siteId) {
    const cfg = getSiteConfig(siteId);
    if (!cfg) return null;
    const ses = getSession(cfg.id);
    await sessionInit.get(cfg.id);
    return ses;
  }

  async function refreshStatus(siteId, { emit = false } = {}) {
    const cfg = getSiteConfig(siteId);
    if (!cfg || !cfg.supportsLogin) {
      return { siteId: String(siteId || ''), signedIn: false, hasSessionData: false };
    }
    ensureFlagsLoaded();
    try {
      const ses = getSession(cfg.id);
      const cookies = await ses.cookies.get({});
      const inspected = inspectSiteCookies(cfg.id, cookies);
      const storageSignedIn = storageAuthFlags.get(cfg.id) === true;
      const signedIn = inspected.signedIn || storageSignedIn;
      const hasSessionData = signedIn || inspected.hasSessionData || touchedLoginSites.has(cfg.id);
      const prev = statusCache.get(cfg.id);
      const next = { siteId: cfg.id, label: cfg.label, signedIn, hasSessionData };
      statusCache.set(cfg.id, next);
      const authToggled = prev === undefined ? next.signedIn : prev.signedIn !== next.signedIn;
      const uiChanged = prev === undefined || prev.signedIn !== next.signedIn || prev.hasSessionData !== next.hasSessionData;
      if (emit && uiChanged) {
        send('site-auth-updated', next);
      }
      if (emit && authToggled) {
        try { await onAuthChanged(cfg.id, next); } catch (_) {}
      }
      return next;
    } catch (_) {
      return statusCache.get(cfg.id) || { siteId: cfg.id, label: cfg.label, signedIn: false, hasSessionData: touchedLoginSites.has(cfg.id) };
    }
  }

  async function getAllStatus() {
    ensureFlagsLoaded();
    const entries = await Promise.all(LOGIN_SITE_IDS.map(id => refreshStatus(id)));
    const map = {};
    for (const item of entries) map[item.siteId] = item;
    return { success: true, sites: map };
  }

  function isSignedInSync(siteId) {
    ensureFlagsLoaded();
    const cfg = getSiteConfig(siteId);
    return cfg && cfg.supportsLogin ? (statusCache.get(cfg.id)?.signedIn === true || storageAuthFlags.get(cfg.id) === true) : false;
  }

  async function openLoginWindow(siteId) {
    const cfg = getSiteConfig(siteId);
    if (!cfg || !cfg.supportsLogin) return { success: false, error: '该来源暂不支持账号登录' };
    const existing = windows.get(cfg.id);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return { success: true, siteId: cfg.id };
    }
    if (opening.has(cfg.id)) return opening.get(cfg.id);
    const task = (async () => {
      try {
        ensureFlagsLoaded();
        const ses = await ensureSessionReady(cfg.id);
        await applyProxyOnlyToSession(ses);
        const win = new BrowserWindow({
          width: 1080,
          height: 780,
          title: `${cfg.label} 官网账号登录`,
          webPreferences: {
            session: ses,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        windows.set(cfg.id, win);
        attachWindowGuards(cfg.id, ses, win);
        const probeLocalStorage = async () => {
          if (win.isDestroyed()) return;
          try {
            const currentUrl = win.webContents.getURL?.() || '';
            const parsed = new URL(currentUrl);
            if (parsed.protocol === 'https:' && isHostInSuffixes(parsed.hostname, cfg.allowedSuffixes)) {
              const found = await win.webContents.executeJavaScript?.(LOCAL_STORAGE_AUTH_PROBE);
              const nextFlag = found === true;
              if (storageAuthFlags.get(cfg.id) !== nextFlag) {
                storageAuthFlags.set(cfg.id, nextFlag);
                persistFlags();
              }
            }
          } catch (_) {}
        };
        const syncState = async () => {
          await probeLocalStorage();
          await refreshStatus(cfg.id, { emit: true });
        };
        let cookieTimer = null;
        const onCookieChanged = () => {
          if (cookieTimer) clearTimeout(cookieTimer);
          cookieTimer = setTimeout(() => {
            cookieTimer = null;
            void refreshStatus(cfg.id, { emit: true });
          }, 150);
        };
        ses.cookies.on('changed', onCookieChanged);
        win.webContents.on('did-finish-load', () => { void syncState(); });
        win.webContents.on('did-navigate', () => { void syncState(); });
        win.webContents.on('did-navigate-in-page', () => { void syncState(); });
        win.on('closed', () => {
          if (cookieTimer) { clearTimeout(cookieTimer); cookieTimer = null; }
          ses.cookies.removeListener('changed', onCookieChanged);
          if (windows.get(cfg.id) === win) windows.delete(cfg.id);
          void refreshStatus(cfg.id, { emit: true });
        });
        await win.loadURL(cfg.loginUrl);
        touchedLoginSites.add(cfg.id);
        persistFlags();
        await refreshStatus(cfg.id, { emit: true });
        return { success: true, siteId: cfg.id };
      } catch (error) {
        const current = windows.get(cfg.id);
        if (current && !current.isDestroyed()) {
          try { current.close(); } catch (_) {}
        }
        return { success: false, error: safeMessage(error, `打开 ${cfg.label} 登录窗口失败`) };
      } finally {
        opening.delete(cfg.id);
      }
    })();
    opening.set(cfg.id, task);
    return task;
  }

  function closeLoginWindow(siteId) {
    const cfg = getSiteConfig(siteId);
    if (!cfg) return;
    const win = windows.get(cfg.id);
    if (win && !win.isDestroyed()) {
      try { win.close(); } catch (_) {}
    }
  }

  async function logout(siteId) {
    const cfg = getSiteConfig(siteId);
    if (!cfg || !cfg.supportsLogin) return { success: false, error: '该来源暂不支持账号登录' };
    ensureFlagsLoaded();
    try {
      const win = windows.get(cfg.id);
      if (win && !win.isDestroyed()) win.close();
      const ses = await ensureSessionReady(cfg.id);
      await ses.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'cachestorage', 'serviceworkers'],
      });
      storageAuthFlags.delete(cfg.id);
      touchedLoginSites.delete(cfg.id);
      persistFlags();
      const status = { siteId: cfg.id, label: cfg.label, signedIn: false, hasSessionData: false };
      statusCache.set(cfg.id, status);
      send('site-auth-updated', status);
      try { await onAuthChanged(cfg.id, status); } catch (_) {}
      return { success: true, ...status };
    } catch (error) {
      return { success: false, error: safeMessage(error, `清除 ${cfg.label} 登录状态失败`) };
    }
  }

  async function syncProxy(proxyContext = getProxyContext()) {
    const active = [...sessions.values()].filter(Boolean);
    if (!active.length) return;
    await Promise.all(active.map(ses => applyProxyOnlyToSession(ses, proxyContext).catch(() => {})));
  }

  function createTransport(siteId) {
    const cfg = getSiteConfig(siteId);
    if (!cfg) throw new Error('不支持的来源站点');
    const credentialsMode = cfg.supportsLogin ? 'include' : 'omit';
    return {
      isSignedIn: () => isSignedInSync(cfg.id),
      refreshSignedIn: async () => (cfg.supportsLogin ? (await refreshStatus(cfg.id)).signedIn : false),
      fetchText: async (url, { headers = {}, signal, maxContentLength = MAX_RESPONSE_BYTES, maxSameOriginRedirects = 2 } = {}) => {
        const ses = await ensureSessionReady(cfg.id);
        let currentUrl = String(url);
        for (let hops = 0; hops <= maxSameOriginRedirects; hops += 1) {
          const parsed = new URL(currentUrl);
          if (parsed.origin !== cfg.origin) {
            throw new Error(`${cfg.label} 请求目标不受支持`);
          }
          const response = await ses.fetch(currentUrl, {
            method: 'GET',
            headers: {
              'User-Agent': BROWSER_UA,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9',
              'Upgrade-Insecure-Requests': '1',
              'Sec-Fetch-Dest': 'document',
              'Sec-Fetch-Mode': 'navigate',
              'Sec-Fetch-Site': 'same-origin',
              ...headers,
            },
            redirect: 'manual',
            credentials: credentialsMode,
            signal,
          });
          if (response.status >= 300 && response.status < 400) {
            try { await response.body?.cancel?.(); } catch (_) {}
            const location = response.headers.get('location');
            if (!location || hops >= maxSameOriginRedirects) {
              const err = new Error(`${cfg.label} 页面重定向异常`);
              err.response = { status: response.status };
              throw err;
            }
            const nextUrl = new URL(location, currentUrl);
            if (nextUrl.origin !== cfg.origin) {
              const err = new Error(`${cfg.label} 页面跳转到非官方地址`);
              err.response = { status: response.status };
              throw err;
            }
            currentUrl = nextUrl.href;
            continue;
          }
          if (response.status >= 400) {
            try { await response.body?.cancel?.(); } catch (_) {}
            const err = new Error(`HTTP ${response.status}`);
            err.response = { status: response.status };
            throw err;
          }
          let buf;
          if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader();
            const chunks = [];
            let total = 0;
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                const chunk = Buffer.from(value);
                total += chunk.length;
                if (total > maxContentLength) {
                  await reader.cancel().catch(() => {});
                  throw new Error(`${cfg.label} 响应体积超出限制`);
                }
                chunks.push(chunk);
              }
            } finally {
              try { reader.releaseLock?.(); } catch (_) {}
            }
            buf = Buffer.concat(chunks, total);
          } else {
            buf = Buffer.from(await response.arrayBuffer());
            if (buf.length > maxContentLength) {
              throw new Error(`${cfg.label} 响应体积超出限制`);
            }
          }
          return { status: response.status, data: buf.toString('utf8') };
        }
        throw new Error(`${cfg.label} 请求重定向次数过多`);
      },
      fetchStream: async (url, {
        method = 'GET',
        headers = {},
        signal,
        cancelToken,
        timeoutMs = 60000,
        validateStatus,
        validateUrl,
        maxRedirects = 3,
      } = {}) => {
        const ses = await ensureSessionReady(cfg.id);
        const controller = new AbortController();
        let timedOut = false;
        let canceled = false;
        let activeStream = null;
        const onAbort = () => {
          canceled = true;
          controller.abort();
          if (activeStream && !activeStream.destroyed) {
            activeStream.destroy(Object.assign(new Error('已取消请求'), { code: 'ERR_CANCELED' }));
          }
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener?.('abort', onAbort, { once: true });
        if (cancelToken?.reason) onAbort();
        else cancelToken?.promise?.then?.(onAbort, () => {});
        const timeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : 60000;
        let timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
        const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
        let currentUrl = String(url);
        try {
          for (let hops = 0; hops <= maxRedirects; hops += 1) {
            if (typeof validateUrl === 'function') validateUrl(currentUrl);
            const response = await ses.fetch(currentUrl, {
              method,
              headers: {
                'User-Agent': BROWSER_UA,
                ...headers,
              },
              redirect: 'manual',
              credentials: credentialsMode,
              signal: controller.signal,
            });
            if (response.status >= 300 && response.status < 400) {
              try { await response.body?.cancel?.(); } catch (_) {}
              const location = response.headers.get('location');
              if (!location || hops >= maxRedirects) {
                const err = new Error(`${cfg.label} 媒体地址重定向异常`);
                err.response = { status: response.status };
                throw err;
              }
              currentUrl = new URL(location, currentUrl).href;
              continue;
            }
            clearTimer();
            const headerMap = {};
            for (const [k, v] of response.headers.entries()) headerMap[k.toLowerCase()] = v;
            const statusAllowed = typeof validateStatus === 'function'
              ? validateStatus(response.status)
              : (response.status >= 200 && response.status < 400);
            if (!statusAllowed) {
              const err = new Error(`HTTP ${response.status}`);
              err.response = { status: response.status, headers: headerMap };
              throw err;
            }
            const data = method === 'HEAD' || !response.body
              ? Readable.from(Buffer.alloc(0))
              : Readable.fromWeb(response.body);
            activeStream = data;
            data.once('close', () => signal?.removeEventListener?.('abort', onAbort));
            data.once('end', () => signal?.removeEventListener?.('abort', onAbort));
            return { status: response.status, headers: headerMap, data, url: currentUrl };
          }
          throw new Error(`${cfg.label} 媒体地址重定向次数过多`);
        } catch (error) {
          clearTimer();
          signal?.removeEventListener?.('abort', onAbort);
          if (timedOut) {
            throw Object.assign(new Error(`${cfg.label} 媒体加载超时，请重试`), { code: 'ETIMEDOUT' });
          }
          if (canceled || error?.name === 'AbortError') {
            throw Object.assign(new Error('已取消请求'), { code: 'ERR_CANCELED' });
          }
          throw error;
        }
      },
    };
  }

  return {
    SITE_IDS,
    LOGIN_SITE_IDS,
    getSession,
    getAllStatus,
    refreshStatus,
    isSignedInSync,
    openLoginWindow,
    closeLoginWindow,
    logout,
    syncProxy,
    createTransport,
    peekSessions: () => [...sessions.values()].filter(Boolean),
  };
}

module.exports = {
  SITE_IDS,
  LOGIN_SITE_IDS,
  BROWSER_UA,
  getSiteConfig,
  isAllowedSiteAuthUrl,
  inspectSiteCookies,
  detectSignedInFromCookies,
  resolveOverseasSessionProxy,
  attachWindowGuards,
  createSiteAuthManager,
};
