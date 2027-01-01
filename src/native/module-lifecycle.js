/**
 * Phase 2 主进程模块生命周期深度断电协调器。
 *
 * 铁律：
 * 1. 关闭任意模块绝不删除任何本地文件/数据库/登录态/配置，只停后台轮询、热键、托盘、本地服务与网络预热；
 * 2. 开关切换完全幂等（重复关闭或重复开启均安全无泄漏）；
 * 3. 与 main.js 解耦，通过依赖注入测试全部启停路径。
 */

const VALID_MODULE_IDS = Object.freeze([
  'discover_browse',
  'hot_feed',
  'new_dramas',
  'immersive_feed',
  'search_resolve',
  'watch_history',
  'danmaku_community',
  'playback_enhance',
  'dlna_cast',
  'stealth_desk',
  'my_library_nav',
  'sidebar_quick_tools',
  'download_suite',
  'hongguo_account',
  'multi_sources',
  'diagnostics_ai',
  'updates_announcements',
]);

const VALID_MODULE_SET = new Set(VALID_MODULE_IDS);

function normalizeDisabledModules(value) {
  if (!value) return [];
  const list = value instanceof Set ? [...value] : Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item === 'string' && VALID_MODULE_SET.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function createModuleLifecycle({
  getSettings,
  isProxyFallback = () => false,
  // watch_history
  refreshWatchHistory = () => {},
  // diagnostics_ai (source packs + local bridge + AI diagnose)
  getSourcePacks = () => null,
  onSourcePackChecked = () => {},
  getStrategyHub = () => null,
  // stealth_desk
  getStealth = () => null,
  getDesktopUx = () => null,
  getBossKey = () => null,
  syncMainWindowScale = () => {},
  // dlna_cast
  closeCasting = () => {},
  // updates_announcements
  cancelAppUpdate = () => {},
  // download_suite
  pauseActiveDownloads = () => {},
  // timers (injectable for deterministic unit tests)
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  let watchInitialTimer = null;
  let watchIntervalTimer = null;
  let sourcePackIntervalTimer = null;
  let sourcePackStarted = false;
  let watchHistoryStarted = false;
  let stealthDeskStarted = false;

  function disabledSetFrom(settingsOverride) {
    const s = settingsOverride || getSettings?.() || {};
    return new Set(normalizeDisabledModules(s.disabled_modules));
  }

  function isDisabled(moduleId, settingsOverride) {
    return disabledSetFrom(settingsOverride).has(moduleId);
  }

  function isEnabled(moduleId, settingsOverride) {
    return !isDisabled(moduleId, settingsOverride);
  }

  // ---- watch_history ----
  function startWatchHistorySchedule() {
    if (watchHistoryStarted || isProxyFallback() || isDisabled('watch_history')) return false;
    watchHistoryStarted = true;
    watchInitialTimer = setTimeoutFn(() => {
      watchInitialTimer = null;
      if (!isProxyFallback() && !isDisabled('watch_history')) {
        void Promise.resolve(refreshWatchHistory()).catch(() => {});
      }
    }, 10000);
    watchInitialTimer?.unref?.();
    watchIntervalTimer = setIntervalFn(() => {
      if (!isProxyFallback() && !isDisabled('watch_history')) {
        void Promise.resolve(refreshWatchHistory()).catch(() => {});
      }
    }, 15 * 60 * 1000);
    watchIntervalTimer?.unref?.();
    return true;
  }

  function stopWatchHistorySchedule() {
    let stopped = false;
    if (watchInitialTimer) {
      clearTimeoutFn(watchInitialTimer);
      watchInitialTimer = null;
      stopped = true;
    }
    if (watchIntervalTimer) {
      clearIntervalFn(watchIntervalTimer);
      watchIntervalTimer = null;
      stopped = true;
    }
    if (watchHistoryStarted) {
      watchHistoryStarted = false;
      stopped = true;
    }
    return stopped;
  }

  // ---- diagnostics_ai (sourcePack polling + local bridge + AI diagnose) ----
  function startSourcePackSchedule() {
    const sp = getSourcePacks?.();
    if (!sp || sourcePackStarted || isProxyFallback() || isDisabled('diagnostics_ai')) return false;
    sourcePackStarted = true;
    void Promise.resolve(sp.check()).then(res => onSourcePackChecked(res)).catch(() => {});
    sourcePackIntervalTimer = setIntervalFn(() => {
      if (!isProxyFallback() && !isDisabled('diagnostics_ai')) {
        const currentSp = getSourcePacks?.();
        if (currentSp) void Promise.resolve(currentSp.check()).then(res => onSourcePackChecked(res)).catch(() => {});
      }
    }, 6 * 60 * 60 * 1000);
    sourcePackIntervalTimer?.unref?.();
    return true;
  }

  function stopSourcePackSchedule() {
    let stopped = false;
    if (sourcePackIntervalTimer) {
      clearIntervalFn(sourcePackIntervalTimer);
      sourcePackIntervalTimer = null;
      stopped = true;
    }
    if (sourcePackStarted) {
      sourcePackStarted = false;
      stopped = true;
    }
    return stopped;
  }

  function shutdownDiagnosticsAi() {
    const stoppedPoll = stopSourcePackSchedule();
    const hub = getStrategyHub?.();
    if (hub) {
      try { hub.stopBridge?.(); } catch (_) {}
      try { hub.cancelDiagnose?.(); } catch (_) {}
    }
    return stoppedPoll;
  }

  // ---- stealth_desk (stealth window + passthrough + bossKey + tray) ----
  function startStealthDesk() {
    if (isDisabled('stealth_desk')) return false;
    if (stealthDeskStarted) return false;
    stealthDeskStarted = true;
    try { getBossKey?.()?.start?.(); } catch (_) {}
    try { getDesktopUx?.()?.start?.(); } catch (_) {}
    return true;
  }

  function stopStealthDesk() {
    const stealth = getStealth?.();
    const desktopUx = getDesktopUx?.();
    const bossKey = getBossKey?.();
    try {
      if (stealth?.enabled) {
        stealth.setEnabled(false);
        syncMainWindowScale();
      }
    } catch (_) {}
    try {
      if (bossKey?.hidden) bossKey.restore?.();
    } catch (_) {}
    try { bossKey?.dispose?.(); } catch (_) {}
    try {
      if (desktopUx?.getPortraitFit?.()?.fitted) desktopUx.restorePortraitWindow?.();
    } catch (_) {}
    try {
      const currentOpacity = desktopUx?.getOpacity?.()?.opacity;
      if (currentOpacity !== undefined && currentOpacity !== 1) desktopUx.setOpacity?.(1);
      else if (typeof desktopUx?.setOpacity === 'function' && currentOpacity === undefined) desktopUx.setOpacity(1);
    } catch (_) {}
    try {
      if (desktopUx?.getMousePassthrough?.()?.enabled) desktopUx.setMousePassthrough?.(false);
    } catch (_) {}
    try { desktopUx?.dispose?.(); } catch (_) {}
    const wasStarted = stealthDeskStarted;
    stealthDeskStarted = false;
    return wasStarted;
  }

  function ensureBackgroundSchedules() {
    if (isProxyFallback()) return { watchHistory: false, sourcePack: false };
    return {
      watchHistory: startWatchHistorySchedule(),
      sourcePack: startSourcePackSchedule(),
    };
  }

  function startDeferred() {
    startStealthDesk();
  }

  function sync(prevDisabledList = [], nextDisabledList = []) {
    const prevSet = new Set(normalizeDisabledModules(prevDisabledList));
    const nextSet = new Set(normalizeDisabledModules(nextDisabledList));
    const actions = [];

    // 1. watch_history
    if (!prevSet.has('watch_history') && nextSet.has('watch_history')) {
      stopWatchHistorySchedule();
      actions.push('stop:watch_history');
    } else if (prevSet.has('watch_history') && !nextSet.has('watch_history')) {
      if (startWatchHistorySchedule()) actions.push('start:watch_history');
    }

    // 2. diagnostics_ai
    if (!prevSet.has('diagnostics_ai') && nextSet.has('diagnostics_ai')) {
      shutdownDiagnosticsAi();
      actions.push('stop:diagnostics_ai');
    } else if (prevSet.has('diagnostics_ai') && !nextSet.has('diagnostics_ai')) {
      if (startSourcePackSchedule()) actions.push('start:diagnostics_ai');
    }

    // 3. stealth_desk
    if (!prevSet.has('stealth_desk') && nextSet.has('stealth_desk')) {
      stopStealthDesk();
      actions.push('stop:stealth_desk');
    } else if (prevSet.has('stealth_desk') && !nextSet.has('stealth_desk')) {
      if (startStealthDesk()) actions.push('start:stealth_desk');
    }

    // 4. dlna_cast
    if (!prevSet.has('dlna_cast') && nextSet.has('dlna_cast')) {
      try { closeCasting(); } catch (_) {}
      actions.push('stop:dlna_cast');
    }

    // 5. updates_announcements
    if (!prevSet.has('updates_announcements') && nextSet.has('updates_announcements')) {
      try { cancelAppUpdate(); } catch (_) {}
      actions.push('stop:updates_announcements');
    }

    // 6. download_suite
    if (!prevSet.has('download_suite') && nextSet.has('download_suite')) {
      try { pauseActiveDownloads(); } catch (_) {}
      actions.push('stop:download_suite');
    }

    return { actions };
  }

  function dispose() {
    stopWatchHistorySchedule();
    stopSourcePackSchedule();
    stealthDeskStarted = false;
  }

  return {
    VALID_MODULE_IDS,
    normalizeDisabledModules,
    isDisabled,
    isEnabled,
    startDeferred,
    ensureBackgroundSchedules,
    sync,
    dispose,
    getState: () => ({
      watchHistoryStarted,
      sourcePackStarted,
      stealthDeskStarted,
    }),
  };
}

module.exports = {
  VALID_MODULE_IDS,
  normalizeDisabledModules,
  createModuleLifecycle,
};
