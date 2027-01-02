import { t, useLanguage } from './i18n';
// 红果短剧：版本及发行状态见 package.json 和 docs/release-6.4.md。
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { Film, Download, Settings, Play, Home, Search, Clock, User, Moon, Sun, Sparkles, Activity, Calendar, Bell } from './components/icons';
import HongguoDownload from './components/HongguoDownload';
import DownloadManager from './components/DownloadManager';
import SettingsPage from './components/Settings';
import DiagnosticsSettings from './components/DiagnosticsSettings';
import Player from './components/Player';
import Browse from './components/Browse';
import NewDramas from './components/NewDramas';
import PageMenu from './components/PageMenu';
import WatchHistory from './components/WatchHistory';
import { initializeTheme, setThemePreference } from './theme';
import useStealthWindow from './components/useStealthWindow';
import './components/StealthWindow.css';
import AppUpdateNotice from './components/AppUpdateNotice';
import AnnouncementNotice from './components/AnnouncementNotice';
import DramaFeed from './components/DramaFeed';
import ImmersiveFeed from './components/ImmersiveFeed';
import AccountManagement from './components/AccountManagement';
import * as sidebarModules from './sidebarModules.mjs';
import * as moduleContext from './moduleContext';
import * as downloadCompletionModel from './components/downloadCompletionModel.mjs';

const POST_DOWNLOAD_COUNTDOWN_SECONDS = downloadCompletionModel.POST_DOWNLOAD_COUNTDOWN_SECONDS || 10;
const normalizePostDownloadAction = (...args) => (typeof downloadCompletionModel.normalizePostDownloadAction === 'function' ? downloadCompletionModel.normalizePostDownloadAction(...args) : 'none');
const extractActiveDownloadCount = (...args) => (typeof downloadCompletionModel.extractActiveDownloadCount === 'function' ? downloadCompletionModel.extractActiveDownloadCount(...args) : null);
const extractRetryingDownloadCount = (...args) => (typeof downloadCompletionModel.extractRetryingDownloadCount === 'function' ? downloadCompletionModel.extractRetryingDownloadCount(...args) : 0);
const countActiveFromTaskList = (...args) => (typeof downloadCompletionModel.countActiveFromTaskList === 'function' ? downloadCompletionModel.countActiveFromTaskList(...args) : 0);
const countRetryingFromTaskList = (...args) => (typeof downloadCompletionModel.countRetryingFromTaskList === 'function' ? downloadCompletionModel.countRetryingFromTaskList(...args) : 0);
const formatDownloadBadgeCount = (...args) => (typeof downloadCompletionModel.formatDownloadBadgeCount === 'function' ? downloadCompletionModel.formatDownloadBadgeCount(...args) : '');
const createCompletionBatchState = () => (typeof downloadCompletionModel.createCompletionBatchState === 'function'
  ? downloadCompletionModel.createCompletionBatchState()
  : { batchActive: false, completedInBatch: 0, inFlightCount: 0, retryingCount: 0, lastEndedByStop: false });
const reduceCompletionBatch = (...args) => (typeof downloadCompletionModel.reduceCompletionBatch === 'function'
  ? downloadCompletionModel.reduceCompletionBatch(...args)
  : { state: args[0] || createCompletionBatchState(), shouldTrigger: false, cancelCountdown: false });
const playDownloadCompletionChime = (...args) => (typeof downloadCompletionModel.playDownloadCompletionChime === 'function'
  ? downloadCompletionModel.playDownloadCompletionChime(...args)
  : false);

const SIDEBAR_VISIBILITY_EVENT = sidebarModules.SIDEBAR_VISIBILITY_EVENT || 'hongguo-sidebar-visibility-changed';
const MODULES_CHANGED_EVENT = sidebarModules.MODULES_CHANGED_EVENT || 'hongguo-modules-changed';
const readHiddenSidebarItems = (...args) => (typeof sidebarModules.readHiddenSidebarItems === 'function' ? sidebarModules.readHiddenSidebarItems(...args) : new Set());
const writeHiddenSidebarItems = (...args) => (typeof sidebarModules.writeHiddenSidebarItems === 'function' ? sidebarModules.writeHiddenSidebarItems(...args) : new Set());
const readPureWatchMode = (...args) => (typeof sidebarModules.readPureWatchMode === 'function' ? sidebarModules.readPureWatchMode(...args) : false);
const writePureWatchMode = (...args) => (typeof sidebarModules.writePureWatchMode === 'function' ? sidebarModules.writePureWatchMode(...args) : false);
const isPureWatchHiddenPage = (...args) => (typeof sidebarModules.isPureWatchHiddenPage === 'function' ? sidebarModules.isPureWatchHiddenPage(...args) : false);
const readDisabledModulesMirror = (...args) => (typeof sidebarModules.readDisabledModulesMirror === 'function' ? sidebarModules.readDisabledModulesMirror(...args) : []);
const writeDisabledModulesMirror = (...args) => (typeof sidebarModules.writeDisabledModulesMirror === 'function' ? sidebarModules.writeDisabledModulesMirror(...args) : { disabledModules: [], preset: 'full' });
const normalizeDisabledModules = (...args) => (typeof sidebarModules.normalizeDisabledModules === 'function' ? sidebarModules.normalizeDisabledModules(...args) : []);
const resolvePresetFromDisabled = (...args) => (typeof sidebarModules.resolvePresetFromDisabled === 'function' ? sidebarModules.resolvePresetFromDisabled(...args) : 'full');
const migrateLegacyToDisabledModules = (...args) => (typeof sidebarModules.migrateLegacyToDisabledModules === 'function' ? sidebarModules.migrateLegacyToDisabledModules(...args) : []);
const isPageBlockedByModules = (...args) => (typeof sidebarModules.isPageBlockedByModules === 'function' ? sidebarModules.isPageBlockedByModules(...args) : false);
const getEffectiveHiddenSidebarItems = (hiddenIds, pure, disabledMods) => (
  typeof sidebarModules.getEffectiveHiddenSidebarItems === 'function'
    ? sidebarModules.getEffectiveHiddenSidebarItems(hiddenIds, pure, disabledMods)
    : new Set(hiddenIds || [])
);
const resolveInitialPage = (...args) => (typeof sidebarModules.resolveInitialPage === 'function' ? sidebarModules.resolveInitialPage(...args) : 'browse');
const setActiveModuleState = (...args) => (typeof moduleContext?.setActiveModuleState === 'function' ? moduleContext.setActiveModuleState(...args) : undefined);

const MENU = [
  { id: 'browse', label: '发现短剧', icon: Home },
  { id: 'feed', label: '热播推荐', icon: Film },
  { id: 'new-dramas', label: '新剧查询', icon: Calendar },
  { id: 'immersive', label: '沉浸刷剧', icon: Sparkles },
  { id: 'download', label: '搜索短剧', icon: Search },
  { id: 'player', label: '我的剧库', icon: Play },
  { id: 'history', label: '观看记录', icon: Clock },
  { id: 'manager', label: '下载管理', icon: Download },
  { id: 'account', label: '红果账号', icon: User },
  { id: 'diagnostics', label: '播放诊断', icon: Activity },
  { id: 'settings', label: '设置', icon: Settings },
];

export default function App({ platformPages = {} }) {
  useLanguage();
  const mobile = window.electronAPI.platform === 'android';
  const [moreOpen, setMoreOpen] = useState(false);
  const navigationHistory = useRef(['browse']);
  const backNavigation = useRef(false);
  useEffect(() => { if (mobile) console.info('HG:shared-react:ready'); }, [mobile]);
  const { stealthMode, toggleStealth, stealthError } = useStealthWindow();
  const [wakeRegionFocus, setWakeRegionFocus] = useState(0);
  const [playbackSettingsFocus, setPlaybackSettingsFocus] = useState(0);
  const [moduleCenterFocus, setModuleCenterFocus] = useState(0);
  const [wakeSettingsOpening, setWakeSettingsOpening] = useState(false);
  useLayoutEffect(() => initializeTheme(), []);
  const [layout, setLayout] = useState('landscape');
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [actionsHidden, setActionsHidden] = useState(false);
  const [borderless, setBorderless] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [lightsOffEnabled, setLightsOffEnabled] = useState(false);
  const [lightsDimmed, setLightsDimmed] = useState(false);
  const [isDarkTheme, setIsDarkTheme] = useState(() => typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark');
  useEffect(() => {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (!root) return undefined;
    const syncTheme = () => setIsDarkTheme(root.dataset.theme === 'dark');
    syncTheme();
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(syncTheme) : null;
    observer?.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    window.addEventListener?.('hongguo-theme-preference-changed', syncTheme);
    return () => {
      observer?.disconnect();
      window.removeEventListener?.('hongguo-theme-preference-changed', syncTheme);
    };
  }, []);
  const toggleThemeStyle = () => {
    const next = isDarkTheme ? 'light' : 'dark';
    try { setThemePreference(next); } catch {}
    setIsDarkTheme(next === 'dark');
  };
  const [hiddenSidebarItems, setHiddenSidebarItems] = useState(() => readHiddenSidebarItems());
  const [disabledModules, setDisabledModules] = useState(() => {
    const initial = readDisabledModulesMirror();
    setActiveModuleState(initial, resolvePresetFromDisabled(initial));
    return initial;
  });
  const [pureWatchMode, setPureWatchMode] = useState(() => readPureWatchMode());
  const disabledModulesRef = useRef(disabledModules);
  disabledModulesRef.current = disabledModules;
  const memo = (fn, deps) => (typeof useMemo === 'function' ? useMemo(fn, deps) : fn());
  const effectiveHiddenSidebarItems = memo(
    () => getEffectiveHiddenSidebarItems(hiddenSidebarItems, pureWatchMode, disabledModules),
    [hiddenSidebarItems, pureWatchMode, disabledModules],
  );
  const disabledSet = memo(() => new Set(disabledModules), [disabledModules]);
  const stealthDeskEnabled = !disabledSet.has('stealth_desk');
  const playbackEnhanceEnabled = !disabledSet.has('playback_enhance');
  const updatesAnnouncementsEnabled = !disabledSet.has('updates_announcements');
  const downloadSuiteEnabled = !disabledSet.has('download_suite');
  const [activeDownloadCount, setActiveDownloadCount] = useState(0);
  const [postDownloadAction, setPostDownloadActionState] = useState('none');
  const postDownloadActionRef = useRef('none');
  postDownloadActionRef.current = postDownloadAction;
  const [postDownloadCountdown, setPostDownloadCountdown] = useState(null); // number | null
  const [postDownloadNotice, setPostDownloadNotice] = useState('');
  const completionBatchRef = useRef(createCompletionBatchState());
  const setPostDownloadAction = useCallback((next) => {
    const normalized = normalizePostDownloadAction(next);
    postDownloadActionRef.current = normalized;
    setPostDownloadActionState(normalized);
    if (normalized === 'none' || normalized === 'chime') {
      setPostDownloadCountdown(null);
    }
  }, []);
  const triggerPostDownloadAction = useCallback(() => {
    const action = postDownloadActionRef.current;
    if (action === 'chime' || action === 'chime_quit') {
      playDownloadCompletionChime();
    }
    if (action === 'quit' || action === 'chime_quit') {
      setPostDownloadNotice('');
      setPostDownloadCountdown(POST_DOWNLOAD_COUNTDOWN_SECONDS);
    } else if (action === 'chime') {
      setPostDownloadNotice('本批次下载已全部完成。');
    }
  }, []);
  const cancelPostDownloadCountdown = useCallback(() => {
    setPostDownloadCountdown(null);
    setPostDownloadNotice('已取消自动关闭程序。');
  }, []);
  const executePostDownloadQuit = useCallback(async () => {
    setPostDownloadCountdown(null);
    try {
      const res = await window.electronAPI?.quitAppAfterDownloads?.();
      if (res && res.success === false) {
        setPostDownloadNotice(res.error || '当前仍有下载、自动重试或合并任务在进行，已取消自动关闭');
      }
    } catch (error) {
      setPostDownloadNotice(error?.message || '无法自动关闭程序，请手动退出');
    }
  }, []);
  useEffect(() => {
    if (!downloadSuiteEnabled) {
      setActiveDownloadCount(0);
      setPostDownloadCountdown(null);
      completionBatchRef.current = createCompletionBatchState();
      return undefined;
    }
    let cancelled = false;
    let syncTimer = null;
    const applyCount = (count, extra = {}) => {
      if (cancelled) return;
      const normalized = Math.max(0, Math.floor(Number(count) || 0));
      const retryingCount = Math.max(0, Math.floor(Number(extra.retryingCount) || 0));
      setActiveDownloadCount(normalized);
      const step = reduceCompletionBatch(completionBatchRef.current, {
        type: 'sync',
        inFlightCount: normalized,
        retryingCount,
        manualPause: Boolean(extra.manualPause),
      });
      completionBatchRef.current = step.state;
      if (step.cancelCountdown) setPostDownloadCountdown(null);
      if (step.shouldTrigger) triggerPostDownloadAction();
    };
    const fetchActiveCount = async (extra = {}) => {
      try {
        const q = await window.electronAPI?.getQueueStatus?.();
        const fromQueue = extractActiveDownloadCount(q);
        if (fromQueue !== null) {
          applyCount(fromQueue, { ...extra, retryingCount: extractRetryingDownloadCount(q) });
          return;
        }
        const list = await window.electronAPI?.getDownloadTasks?.({ verifyFiles: false });
        if (Array.isArray(list)) {
          applyCount(countActiveFromTaskList(list), { ...extra, retryingCount: countRetryingFromTaskList(list) });
        }
      } catch {}
    };
    const scheduleSync = (extra = {}) => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        void fetchActiveCount(extra);
      }, 120);
    };
    void fetchActiveCount();
    const cleanups = [
      window.electronAPI?.onDownloadQueueChanged?.((payload) => {
        const direct = extractActiveDownloadCount(payload);
        if (direct !== null) {
          if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
          applyCount(direct, {
            manualPause: Boolean(payload?.manualPause),
            retryingCount: extractRetryingDownloadCount(payload),
          });
        } else {
          scheduleSync({ manualPause: Boolean(payload?.manualPause) });
        }
      }),
      window.electronAPI?.onDownloadTaskAdded?.(() => {
        setPostDownloadCountdown(null);
        scheduleSync();
      }),
      window.electronAPI?.onDownloadCompleted?.(() => {
        const step = reduceCompletionBatch(completionBatchRef.current, { type: 'completed' });
        completionBatchRef.current = step.state;
        scheduleSync();
      }),
      window.electronAPI?.onDownloadStopped?.(() => {
        const step = reduceCompletionBatch(completionBatchRef.current, { type: 'stopped' });
        completionBatchRef.current = step.state;
        scheduleSync();
      }),
      window.electronAPI?.onDownloadFailed?.((payload) => {
        const step = reduceCompletionBatch(completionBatchRef.current, {
          type: 'failed',
          willRetry: Boolean(payload?.retryAt),
        });
        completionBatchRef.current = step.state;
        if (step.cancelCountdown) setPostDownloadCountdown(null);
        scheduleSync();
      }),
    ].filter(Boolean);
    return () => {
      cancelled = true;
      if (syncTimer) clearTimeout(syncTimer);
      cleanups.forEach(off => off());
    };
  }, [downloadSuiteEnabled, triggerPostDownloadAction]);
  useEffect(() => {
    if (postDownloadCountdown === null) return undefined;
    if (postDownloadCountdown <= 0) {
      void executePostDownloadQuit();
      return undefined;
    }
    const timer = setTimeout(() => {
      setPostDownloadCountdown(prev => (typeof prev === 'number' ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [postDownloadCountdown, executePostDownloadQuit]);
  useEffect(() => {
    if (!postDownloadNotice) return undefined;
    const timer = setTimeout(() => setPostDownloadNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [postDownloadNotice]);
  const downloadBadgeText = downloadSuiteEnabled ? formatDownloadBadgeCount(activeDownloadCount) : '';
  const legacyMigratedRef = useRef(false);
  useEffect(() => {
    setActiveModuleState(disabledModules, resolvePresetFromDisabled(disabledModules));
  }, [disabledModules]);
  useEffect(() => {
    const syncHidden = () => {
      setHiddenSidebarItems(readHiddenSidebarItems());
      const nextDisabled = readDisabledModulesMirror();
      setDisabledModules(nextDisabled);
      setPureWatchMode(readPureWatchMode());
    };
    const onModulesChanged = (event) => {
      const detail = event?.detail;
      if (detail && Array.isArray(detail.disabledModules)) {
        const norm = normalizeDisabledModules(detail.disabledModules);
        setDisabledModules(norm);
        setActiveModuleState(norm, detail.preset || resolvePresetFromDisabled(norm));
      } else {
        syncHidden();
      }
    };
    window.addEventListener?.(SIDEBAR_VISIBILITY_EVENT, syncHidden);
    window.addEventListener?.(MODULES_CHANGED_EVENT, onModulesChanged);
    window.addEventListener?.('storage', syncHidden);
    return () => {
      window.removeEventListener?.(SIDEBAR_VISIBILITY_EVENT, syncHidden);
      window.removeEventListener?.(MODULES_CHANGED_EVENT, onModulesChanged);
      window.removeEventListener?.('storage', syncHidden);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return window.localStorage.getItem('hongguo:sidebar-collapsed:v1') === '1'; }
    catch { return false; }
  });
  useEffect(() => {
    if (effectiveHiddenSidebarItems.has('collapse') && sidebarCollapsed) {
      setSidebarCollapsed(false);
      try { window.localStorage.setItem('hongguo:sidebar-collapsed:v1', '0'); } catch {}
    }
  }, [effectiveHiddenSidebarItems, sidebarCollapsed]);
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem('hongguo:sidebar-collapsed:v1', next ? '1' : '0'); } catch {}
      return next;
    });
  };
  const [lightsButtonSettled, setLightsButtonSettled] = useState(false);
  const layoutLock = useRef(false);
  const [page, setPage] = useState(() => resolveInitialPage(getEffectiveHiddenSidebarItems(readHiddenSidebarItems(), readPureWatchMode(), readDisabledModulesMirror())));
  const [immersiveStage, setImmersiveStage] = useState(false);
  const [playerWindowFill, setPlayerWindowFill] = useState(false);
  const pageRef = useRef(page);
  const calendarRequest = useRef(0);
  const calendarOpeningRef = useRef(false);
  const [calendarOpening, setCalendarOpening] = useState('');
  const [visited, setVisited] = useState(() => [resolveInitialPage(getEffectiveHiddenSidebarItems(readHiddenSidebarItems(), readPureWatchMode(), readDisabledModulesMirror()))]);
  const [storageError, setStorageError] = useState('');
  const [storageErrorRetryable, setStorageErrorRetryable] = useState(false);
  const [storageRetrying, setStorageRetrying] = useState(false);
  const [updateSummary, setUpdateSummary] = useState({
    hasUpdate: false,
    version: '',
    checking: false,
    downloading: false,
    downloaded: false,
    installing: false,
    percent: 0,
  });
  const [appInfo, setAppInfo] = useState(null); // { version, brand, appName }
  const [playerMounted, setPlayerMounted] = useState(false);
  const floatingPlayer = useRef(false);
  const setFloatingPlayer = useCallback(value => { floatingPlayer.current = value; }, []);
  const [playerTarget, setPlayerTarget] = useState(null); // 浏览页点播 -> 播放页选中
  const rememberPlayerSeries = useCallback((seriesId) => {
    // 保留命令时间戳避免重复初始化；重新挂载时只按当前系列的最新断点恢复。
    setPlayerTarget(target => ({ seriesId, resume: true, autoplay: false, ts: target?.ts }));
  }, []);

  useEffect(() => {
    window.electronAPI.getWindowLayout?.().then(setLayout);
    const offLayout = window.electronAPI.onWindowLayoutChanged?.(mode => {
      if (mode === 'portrait' || mode === 'landscape') setLayout(mode);
    });
    window.electronAPI.getAlwaysOnTop?.().then(setAlwaysOnTop);
    window.electronAPI.getSettings?.().then((settings) => {
      if (settings) {
        setLightsOffEnabled(!mobile && settings.lights_off_mode === true);
        const pure = settings.pure_watch_mode === true;
        if (Object.hasOwn(settings, 'pure_watch_mode')) {
          writePureWatchMode(pure);
          setPureWatchMode(pure);
        }
        if (Array.isArray(settings.disabled_modules)) {
          let nextDisabled = normalizeDisabledModules(settings.disabled_modules);
          let nextPreset = settings.module_preset || resolvePresetFromDisabled(nextDisabled);
          // 一次性平滑迁移：老用户若已有 localStorage 侧边栏隐藏项或 pure_watch_mode，且新字段为空，则自动写入 data.json 真源
          if (!legacyMigratedRef.current && nextDisabled.length === 0 && nextPreset === 'full') {
            legacyMigratedRef.current = true;
            const legacyHidden = readHiddenSidebarItems();
            if (legacyHidden.size > 0 || pure) {
              const migrated = migrateLegacyToDisabledModules({ legacyHiddenSidebar: legacyHidden, pureWatchMode: pure });
              if (migrated.length > 0) {
                nextDisabled = migrated;
                nextPreset = resolvePresetFromDisabled(migrated);
                writeHiddenSidebarItems([]);
                writePureWatchMode(false);
                setHiddenSidebarItems(new Set());
                setPureWatchMode(false);
                window.electronAPI.saveSettings?.({
                  disabled_modules: nextDisabled,
                  module_preset: nextPreset,
                  pure_watch_mode: false,
                }).catch(() => {});
              }
            }
          }
          writeDisabledModulesMirror(nextDisabled, nextPreset);
          setDisabledModules(nextDisabled);
          setActiveModuleState(nextDisabled, nextPreset);
        }
      }
    }).catch(() => {});
    window.electronAPI.getAppInfo().then((info) => {
      setAppInfo(info);
    });
    return () => { offLayout?.(); };
  }, [mobile]);

  useEffect(() => {
    if (mobile || page !== 'immersive') return undefined;
    let cancelled = false;
    window.electronAPI.setWindowLayout?.('immersive')
      .then(result => { if (!cancelled && result?.success) setLayout(result.mode || 'landscape'); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [mobile, page]);

  useEffect(() => {
    if (typeof window.addEventListener !== 'function') return undefined;
    const sync = (event) => {
      const s = event?.detail;
      if (!s || typeof s !== 'object') return;
      if (Object.hasOwn(s, 'lights_off_mode')) setLightsOffEnabled(!mobile && s.lights_off_mode === true);
      if (Object.hasOwn(s, 'pure_watch_mode')) {
        const pure = s.pure_watch_mode === true;
        writePureWatchMode(pure);
        setPureWatchMode(pure);
      }
      if (Array.isArray(s.disabled_modules)) {
        const nextDisabled = normalizeDisabledModules(s.disabled_modules);
        const nextPreset = s.module_preset || resolvePresetFromDisabled(nextDisabled);
        writeDisabledModulesMirror(nextDisabled, nextPreset);
        setDisabledModules(nextDisabled);
        setActiveModuleState(nextDisabled, nextPreset);
      }
    };
    window.addEventListener('hongguo-playback-settings', sync);
    return () => window.removeEventListener?.('hongguo-playback-settings', sync);
  }, [mobile]);

  useEffect(() => {
    setVisited(prev => {
      const filtered = prev.filter(id => !isPageBlockedByModules(id, disabledModules, pureWatchMode));
      return filtered.length === prev.length ? prev : filtered;
    });
    if (isPageBlockedByModules(page, disabledModules, pureWatchMode)) {
      const fallback = resolveInitialPage(getEffectiveHiddenSidebarItems(hiddenSidebarItems, pureWatchMode, disabledModules));
      navigate(fallback);
    }
  }, [pureWatchMode, page, hiddenSidebarItems, disabledModules]);

  useEffect(() => {
    if (page !== 'player' || !lightsOffEnabled || stealthMode) setLightsDimmed(false);
  }, [page, lightsOffEnabled, stealthMode]);

  useEffect(() => {
    if (!lightsDimmed) {
      setLightsButtonSettled(false);
      return undefined;
    }
    setLightsButtonSettled(false);
    const timer = setTimeout(() => setLightsButtonSettled(true), 1000);
    return () => clearTimeout(timer);
  }, [lightsDimmed]);

  const toggleLightsDimmed = useCallback((nextValue) => {
    setLightsDimmed(prev => (typeof nextValue === 'boolean' ? nextValue : !prev));
  }, []);

  useEffect(() => window.electronAPI.onStorageError?.((data) => {
    setStorageError(data === null ? '' : data?.error || '数据保存失败，请检查磁盘空间和目录权限后重试。');
  }), []);

  useEffect(() => {
    return window.electronAPI.onStorageError?.((data) => {
      setStorageErrorRetryable(Boolean(data && data.retryable));
      if (data === null) setStorageRetrying(false);
    });
  }, []);

  const handleRetrySaveStore = async () => {
    if (storageRetrying) return;
    setStorageRetrying(true);
    try {
      const result = await window.electronAPI.retrySaveStore?.();
      if (result?.success) {
        setStorageError('');
        setStorageErrorRetryable(false);
      } else if (result && result.success === false && result.error) {
        setStorageError(result.error);
      }
    } catch (error) {
      setStorageError(error?.message || '数据保存失败，请检查磁盘空间和目录权限后重试。');
    } finally {
      setStorageRetrying(false);
    }
  };

  // 主进程发来的导航指令（例如浏览页点「立即播放」）
  useEffect(() => {
    if (!window.electronAPI.onNavigate) return undefined;
    return window.electronAPI.onNavigate((data) => {
      if (!data || !data.page) return;
      if (data.page === 'player' && pageRef.current === 'immersive') {
        setPlayerTarget({ ...data.payload, ts: Date.now() });
        return;
      }
      if (data.payload) setPlayerTarget({ ...data.payload, ts: Date.now() });
      navigate(data.page);
    });
  }, []);

  const navigate = (nextPage) => {
    if (isPageBlockedByModules(nextPage, disabledModulesRef.current, pureWatchMode)) {
      nextPage = resolveInitialPage(getEffectiveHiddenSidebarItems(hiddenSidebarItems, pureWatchMode, disabledModulesRef.current));
    }
    setMoreOpen(false);
    if (mobile && nextPage !== pageRef.current) {
      if (!backNavigation.current) navigationHistory.current.push(nextPage);
      backNavigation.current = false;
    }
    if (nextPage !== pageRef.current) {
      calendarRequest.current++;
      calendarOpeningRef.current = false;
      setCalendarOpening('');
      pageRef.current = nextPage;
    }
    if (nextPage === 'immersive') setPlayerMounted(false);
    if (nextPage === 'player' || (nextPage === 'feed' && !floatingPlayer.current)) setPlayerMounted(nextPage === 'player');
    setVisited((pages) => pages.includes(nextPage) ? pages : [...pages, nextPage]);
    setPage(nextPage);
  };

  useEffect(() => {
    if (!mobile) return;
    window.appBack = () => {
      if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return true; }
      if (moreOpen) { setMoreOpen(false); return true; }
      if (episodesOpen) { setEpisodesOpen(false); return true; }
      if ([...document.querySelectorAll('[role="dialog"], .browse-drawer, .proxy-modal, .player-confirm')].some(element => element.getClientRects().length)) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true;
      }
      if (navigationHistory.current.length > 1) {
        navigationHistory.current.pop(); backNavigation.current = true;
        navigate(navigationHistory.current.at(-1)); return true;
      }
      return false;
    };
    return () => { delete window.appBack; };
  }, [mobile, moreOpen, episodesOpen]);

  const renderPage = (id) => {
    switch (id) {
      case 'browse':
        return <Browse active={page === id} onNavigate={navigate} />;
      case 'player':
        return playerMounted ? <Player portrait={layout === 'portrait'} episodesOpen={episodesOpen} setEpisodesOpen={setEpisodesOpen} actionsHidden={actionsHidden || (borderless && layout === 'portrait')} active={page === id} target={playerTarget} onSeriesSelected={rememberPlayerSeries} onFloatingChange={setFloatingPlayer} onWindowFillChange={setPlayerWindowFill} onNavigate={navigate} lightsOffEnabled={lightsOffEnabled} lightsDimmed={lightsDimmed} onToggleLightsOff={toggleLightsDimmed} /> : null;
      case 'feed':
        return page === 'feed' ? <DramaFeed onNavigate={navigate} /> : null;
      case 'new-dramas':
        return <NewDramas active={page === id} onNavigate={navigate} />;
      case 'immersive':
        return <ImmersiveFeed active={page === id} target={playerTarget} onNavigate={navigate}
          onStageChange={setImmersiveStage}
          onTargetChange={payload => {
            if (pageRef.current === 'immersive') setPlayerTarget(payload ? { ...payload, autoplay: true, ts: Date.now() } : null);
          }} />;
      case 'history':
        return <WatchHistory active={page === id} onNavigate={navigate} />;
      case 'account':
        return <AccountManagement active={page === id} opening={calendarOpening} onNavigate={navigate} onPlay={async ({ seriesId }) => {
          if (pageRef.current !== 'account' || calendarOpeningRef.current) return;
          const version = ++calendarRequest.current;
          calendarOpeningRef.current = true;
          setCalendarOpening(seriesId);
          try {
            const payload = { seriesId, resume: true };
            let result = await window.electronAPI.playSeries(payload);
            if (version !== calendarRequest.current) return;
            if (!result?.success && result?.code === 'SERIES_NOT_FOUND') {
              const resolved = await window.electronAPI.searchResolve(seriesId);
              if (version !== calendarRequest.current) return;
              if (!resolved?.success) throw new Error(resolved?.error || '加载剧集失败，请重试');
              result = await window.electronAPI.playSeries(payload);
            }
            if (!result?.success) throw new Error(result?.error || '打开播放失败，请重试');
          } catch (error) {
            if (version === calendarRequest.current) setStorageError(error.message);
          } finally {
            if (version === calendarRequest.current) { calendarOpeningRef.current = false; setCalendarOpening(''); }
          }
        }} />;
      case 'manager':
        return <DownloadManager
          active={page === id}
          onNavigate={navigate}
          postDownloadAction={postDownloadAction}
          onPostDownloadActionChange={setPostDownloadAction}
          onPreviewCompletionChime={() => playDownloadCompletionChime()}
        />;
      case 'diagnostics':
        return <DiagnosticsSettings standalone />;
      case 'settings':
        if (platformPages.settings) return React.createElement(platformPages.settings, { active: page === id, appInfo });
        return <SettingsPage active={page === id} preview={appInfo?.preview} appInfo={appInfo} wakeRegionFocus={wakeRegionFocus} playbackSettingsFocus={playbackSettingsFocus} moduleCenterFocus={moduleCenterFocus} />;
      case 'download':
      default:
        return <HongguoDownload active={page === id} onNavigate={navigate} />;
    }
  };

  const toggleLayout = async () => {
    if (layoutLock.current) return;
    layoutLock.current = true;
    setLayoutBusy(true);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      const mode = layout === 'portrait' ? 'landscape' : 'portrait';
      const result = await window.electronAPI.setWindowLayout(mode);
      if (!result.success) throw new Error(result.error);
      setLayout(result.mode);
    } catch (error) {
      setStorageError(error.message || '切换失败，请重试。');
    } finally {
      layoutLock.current = false;
      setLayoutBusy(false);
    }
  };

  const isMac = appInfo?.platform === 'darwin' || (!appInfo?.platform && /Mac/.test(navigator.platform));
  const hideWindowButtons = !stealthMode && (
    (page === 'immersive' && immersiveStage)
    || (page === 'player' && layout !== 'portrait' && playerWindowFill)
  );
  useEffect(() => {
    if (!isMac || typeof window.electronAPI.setWindowButtonsVisible !== 'function') return undefined;
    window.electronAPI.setWindowButtonsVisible(!hideWindowButtons).catch(() => {});
    return () => {
      if (hideWindowButtons) window.electronAPI.setWindowButtonsVisible(true).catch(() => {});
    };
  }, [hideWindowButtons, isMac]);
  const currentPage = MENU.find((item) => item.id === page);

  return (
    <div className={`app-layout ${mobile ? 'platform-android' : ''} ${!mobile && sidebarCollapsed ? 'sidebar-collapsed' : ''} ${stealthMode ? 'stealth-mode' : ''} ${isMac ? 'platform-mac' : ''} ${page === 'immersive' ? 'immersive-page' : ''} layout-${layout} ${page === 'player' ? 'player-focused' : ''} ${borderless && page === 'player' && layout === 'portrait' ? 'player-borderless' : ''}`}>
      <aside className="sidebar" aria-label={t("主导航")}>
        <div className="sidebar-window-drag" aria-hidden="true" />
        <div className="sidebar-brand" title={t(appInfo?.appName || '红果短剧')}>
          <div className="logo"><Play size={21} /></div>
          <div className="sidebar-brand-copy"><div className="brand-text">{t(appInfo?.appName || '红果短剧')}</div><div className="brand-sub">{t(appInfo?.preview ? '独立体验 · 本机保存' : '每一集，都值得期待')}</div></div>
        </div>
        <nav className="sidebar-menu">
          {MENU.filter((item) => item.id !== 'settings').map((item) => {
            if (effectiveHiddenSidebarItems.has(item.id)) return null;
            const Icon = item.icon;
            const badgeText = item.id === 'manager' ? downloadBadgeText : '';
            const accessibleLabel = badgeText ? t('{0}（{1} 项进行中）', [t(item.label), badgeText]) : t(item.label);
            return (
              <button key={item.id} className={`sidebar-item ${page === item.id ? 'active' : ''}`}
                title={accessibleLabel} aria-label={accessibleLabel}
                aria-current={page === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}>
                <span className="sidebar-item-icon">
                  <Icon size={19} />
                  {badgeText && <i className="sidebar-icon-badge" aria-hidden="true">{badgeText}</i>}
                </span>
                <span className="sidebar-item-label">{t(item.label)}</span>
                {badgeText && <span className="sidebar-badge" aria-hidden="true">{badgeText}</span>}
              </button>
            );
          })}
          {!mobile && !effectiveHiddenSidebarItems.has('collapse') && (
            <button
              type="button"
              className="sidebar-item sidebar-collapse-toggle"
              title={t(sidebarCollapsed ? '展开菜单' : '收起菜单')}
              aria-label={t(sidebarCollapsed ? '展开菜单' : '收起菜单')}
              aria-expanded={!sidebarCollapsed}
              onClick={toggleSidebarCollapsed}
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <line x1="9" y1="4" x2="9" y2="20" />
                {sidebarCollapsed ? <polyline points="13 9 16 12 13 15" /> : <polyline points="15 9 12 12 15 15" />}
              </svg>
              <span>{t(sidebarCollapsed ? '展开菜单' : '收起菜单')}</span>
            </button>
          )}
        </nav>
        <div className="sidebar-footer">
          {!effectiveHiddenSidebarItems.has('playback-settings') && (
            <button
              type="button"
              className="sidebar-item"
              title={t('模块中心')}
              aria-label={t('跳转功能模块中心')}
              onClick={() => {
                navigate('settings');
                setModuleCenterFocus(n => n + 1);
              }}
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7.5" height="7.5" rx="1.75" />
                <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.75" />
                <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.75" />
                <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.75" />
              </svg>
              <span>{t('模块中心')}</span>
            </button>
          )}
          {!effectiveHiddenSidebarItems.has('theme') && (
            <button
              type="button"
              className="sidebar-item"
              title={t(isDarkTheme ? '视觉风格：深色（点击切换浅色）' : '视觉风格：浅色（点击切换深色）')}
              aria-label={t(isDarkTheme ? '切换为浅色视觉风格' : '切换为深色视觉风格')}
              onClick={toggleThemeStyle}
            >
              {isDarkTheme ? <Sun size={19} /> : <Moon size={19} />}
              <span>{t("视觉风格")}</span>
            </button>
          )}
          {!mobile && !appInfo?.preview && updatesAnnouncementsEnabled && !effectiveHiddenSidebarItems.has('update') && (
            <button
              type="button"
              className={`sidebar-item sidebar-item-update ${updateSummary.hasUpdate ? 'sidebar-item-update-ready' : ''}`}
              title={updateSummary.downloaded
                ? t('新版 v{0} 已下载，点击重启并安装', [updateSummary.version])
                : updateSummary.downloading
                  ? t('正在下载新版 v{0}（{1}%）', [updateSummary.version, updateSummary.percent])
                  : updateSummary.hasUpdate
                    ? t('发现新版本 v{0}，点击下载更新', [updateSummary.version])
                    : t('检查并下载更新')}
              aria-label={updateSummary.downloaded
                ? t('重启并安装更新')
                : updateSummary.hasUpdate
                  ? t('下载更新')
                  : t('检查更新')}
              onClick={() => window.dispatchEvent(new Event('hongguo-check-app-update'))}
            >
              <span className="sidebar-update-icon">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v8" />
                  <path d="m8.5 12.5 3.5 3.5 3.5-3.5" />
                </svg>
                {updateSummary.hasUpdate && <i className="sidebar-update-dot" aria-hidden="true" />}
              </span>
              <span className="sidebar-item-label">
                {updateSummary.installing
                  ? t('正在重启…')
                  : updateSummary.downloaded
                    ? t('重启安装')
                    : updateSummary.downloading
                      ? t('下载中 {0}%', [updateSummary.percent])
                      : updateSummary.hasUpdate
                        ? t('下载更新')
                        : t('检查更新')}
              </span>
            </button>
          )}
          <button className={`sidebar-item ${page === 'settings' ? 'active' : ''}`}
            title={t("软件设置")} aria-label={t("软件设置")}
            aria-current={page === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}>
            <Settings size={19} /><span>{t("软件设置")}</span>
          </button>
          <div className="footer-note"><span className="footer-brand">{t(appInfo?.preview ? '功能预览' : '红果短剧')}</span><span>{t(appInfo?.version ? `v${appInfo.version.replace(/^(\d+\.\d+)\.0$/, '$1')}` : '')}</span></div>
        </div>
      </aside>
      <div className="main-wrapper">
        <header className="window-toolbar">
          {mobile ? <><button className="mobile-back btn btn-outline btn-sm" aria-label={t("返回上一页")} onClick={() => window.appBack?.()}>{t("返回")}</button><h1 className="toolbar-location">{t(currentPage?.label)}</h1></> : <span className="toolbar-location">{t(currentPage?.label)}</span>}
          {page === 'player' && layout === 'portrait' && <PageMenu items={MENU.filter((item) => item.id === 'settings' || !effectiveHiddenSidebarItems.has(item.id))} page={page} onNavigate={navigate} />}
          <div className="toolbar-actions">
            <span className="toolbar-caption">{t(appInfo?.preview ? '功能预览' : '红果短剧')}</span>
            {!mobile && stealthDeskEnabled && (page === 'player' || page === 'immersive') && <button className="btn btn-outline btn-sm" onClick={() => { setEpisodesOpen(false); toggleStealth(true); }} title={t("小窗置顶播放并在支持的系统上跨虚拟桌面可见；鼠标移开时暂停隐藏，移回继续；Esc 退出")}>{t("小窗模式")}</button>}
            {!mobile && page === 'player' && layout === 'portrait' && <button className="btn btn-outline btn-sm portrait-episodes-toggle" aria-expanded={episodesOpen}
              aria-controls="player-episode-panel" onClick={() => setEpisodesOpen(open => !open)}>{t(episodesOpen ? '收起选集' : '选集')}</button>}
            {page === 'player' && <button className="btn btn-outline btn-sm player-actions-toggle" aria-pressed={actionsHidden || borderless && layout === 'portrait'}
              onClick={() => {
                if (borderless && layout === 'portrait') { setBorderless(false); setActionsHidden(false); }
                else setActionsHidden(hidden => !hidden);
              }}>{t(actionsHidden || borderless && layout === 'portrait' ? '显示按钮' : '隐藏按钮')}</button>}
            {page === 'player' && layout === 'portrait' && <button className="btn btn-outline btn-sm borderless-toggle" aria-pressed={borderless}
              onClick={() => setBorderless(value => !value)}>{t(borderless ? '恢复边框' : '去掉边框')}</button>}
            {!mobile && page === 'player' && playbackEnhanceEnabled && lightsOffEnabled && <button type="button" className={`btn btn-outline btn-sm lights-toggle ${lightsDimmed ? 'lights-toggle-on' : ''} ${lightsDimmed && lightsButtonSettled ? 'lights-toggle-settled' : ''}`}
              aria-pressed={lightsDimmed} aria-label={t(lightsDimmed ? '开灯' : '关灯')}
              title={t(lightsDimmed ? '开灯（恢复周围亮度，也可按 Esc）' : '关灯：压暗周边界面，聚焦画面')}
              onClick={() => toggleLightsDimmed(!lightsDimmed)}>
              {lightsDimmed ? <Sun size={15} /> : <Moon size={15} />}{t(lightsDimmed ? '开灯' : '关灯')}
            </button>}
            <button className="btn btn-outline btn-sm pin-toggle" aria-pressed={alwaysOnTop} disabled={pinBusy}
              aria-label={t(alwaysOnTop ? '取消置顶' : '置顶')} title={t(alwaysOnTop ? '取消置顶' : '置顶')}
              onClick={async () => {
                setPinBusy(true);
                try { setAlwaysOnTop(await window.electronAPI.setAlwaysOnTop(!alwaysOnTop)); }
                catch { setStorageError('置顶切换失败，请重试。'); }
                finally { setPinBusy(false); }
              }}><svg width="17" height="17" viewBox="0 0 24 24" fill={alwaysOnTop ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3h8l-1 6 4 4v2H5v-2l4-4-1-6Z" /><path d="M12 15v6" /></svg></button>
            <button className="btn btn-outline btn-sm layout-toggle" onClick={toggleLayout}
              disabled={layoutBusy} aria-pressed={layout === 'portrait'}
              aria-label={t(layout === 'portrait' ? '切换横屏版' : '切换竖屏版')}
              title={t(layout === 'portrait' ? '恢复横屏窗口与布局' : '切换竖屏窗口，放大竖屏视频')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                {layout === 'portrait' ? <rect x="3" y="6" width="18" height="12" rx="2" /> : <rect x="6" y="3" width="12" height="18" rx="2" />}
              </svg>
              {t(layoutBusy ? '切换中…' : layout === 'portrait' ? '横屏版' : '竖屏版')}
            </button>
          </div>
        </header>
        <nav className="compact-navigation" aria-label={t("竖屏导航")}>
          {MENU.filter((item) => item.id === 'settings' || !effectiveHiddenSidebarItems.has(item.id)).map((item) => {
            const Icon = item.icon;
            const badgeText = item.id === 'manager' ? downloadBadgeText : '';
            return <button key={item.id} aria-current={page === item.id ? 'page' : undefined}
              onClick={() => navigate(item.id)} title={badgeText ? t('{0}（{1} 项进行中）', [t(item.label), badgeText]) : t(item.label)}>
              <span className="compact-nav-icon">
                <Icon size={18} />
                {badgeText && <i className="sidebar-icon-badge" aria-hidden="true">{badgeText}</i>}
              </span>
              <span>{t(item.label)}</span>
            </button>;
          })}
        </nav>
        {!mobile && !appInfo?.preview && updatesAnnouncementsEnabled && <AppUpdateNotice currentVersion={appInfo?.version} onStatusChange={setUpdateSummary} />}
        {!mobile && !appInfo?.preview && updatesAnnouncementsEnabled && <AnnouncementNotice />}
        {stealthMode && <div className="stealth-toolbar"><span>{t("移开暂停隐藏 · 移回继续")}</span><div className="stealth-toolbar-actions">
          <button className="btn btn-outline btn-sm" disabled={wakeSettingsOpening} onClick={async () => {
            if (wakeSettingsOpening) return;
            setWakeSettingsOpening(true);
            try {
              const result = await window.electronAPI.setStealthMode(false);
              if (!result?.success) throw new Error(result?.error || '小窗切换失败，请重试');
              setWakeRegionFocus(value => value + 1);
              navigate('settings');
            } catch (error) { setStorageError(error.message || '小窗切换失败，请重试'); }
            finally { setWakeSettingsOpening(false); }
          }}>{t('设置唤醒区域')}</button>
          <button className="btn btn-outline btn-sm" disabled={wakeSettingsOpening} onClick={() => toggleStealth(false)}>{t("退出小窗")}</button>
        </div></div>}
        {stealthError && <div className="app-storage-error" role="alert">{t(stealthError)}</div>}
        {postDownloadCountdown !== null && (
          <div className="app-post-download-banner" role="alertdialog" aria-live="assertive" aria-label={t('下载完成自动关闭倒计时')}>
            <span className="app-post-download-copy">
              <Bell size={16} />
              <span>{t('本批次下载已全部完成，程序将在 {0} 秒后自动关闭', [postDownloadCountdown])}</span>
            </span>
            <div className="app-post-download-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={cancelPostDownloadCountdown}>{t('立即取消')}</button>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void executePostDownloadQuit()}>{t('立即关闭')}</button>
            </div>
          </div>
        )}
        {postDownloadNotice && postDownloadCountdown === null && (
          <div className="app-post-download-notice" role="status">
            <span>{t(postDownloadNotice)}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setPostDownloadNotice('')}>{t('关闭提示')}</button>
          </div>
        )}
        {storageError && <div className="app-storage-error" role="alert"><span>{t(storageError)}</span><div className="app-storage-error-actions">{storageErrorRetryable && <button className="btn btn-primary btn-sm" disabled={storageRetrying} onClick={handleRetrySaveStore}>{t(storageRetrying ? "正在重试..." : "重试保存")}</button>}<button className="btn btn-outline btn-sm" onClick={() => { setStorageError(''); setStorageErrorRetryable(false); }}>{t("关闭提示")}</button></div></div>}
        {visited.map((id) => <main className="main-content" data-page={id} hidden={page !== id} key={id}>{renderPage(id)}</main>)}
        {mobile && <nav className="mobile-navigation" aria-label={t("手机主导航")}>
          {MENU.filter(item => ['browse','download','player','history'].includes(item.id)).map(item => {
            const Icon = item.icon;
            return <button key={item.id} aria-current={page === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}><Icon size={21} /><span>{t(({ browse: '发现', download: '搜索', player: '剧库', history: '记录' })[item.id])}</span></button>;
          })}
          <button aria-expanded={moreOpen} onClick={() => setMoreOpen(value => !value)}><Settings size={21} /><span>{t("更多")}</span></button>
        </nav>}
        {mobile && moreOpen && <div className="mobile-more-mask" onClick={() => setMoreOpen(false)}><section className="mobile-more" role="dialog" aria-modal="true" aria-label={t("更多功能")} onClick={event => event.stopPropagation()}>
          <h2>{t("更多功能")}</h2>
          {MENU.filter(item => !['browse','download','player','history'].includes(item.id) && (item.id === 'settings' || !effectiveHiddenSidebarItems.has(item.id))).map(item => {
            const Icon = item.icon;
            const badgeText = item.id === 'manager' ? downloadBadgeText : '';
            return <button key={item.id} onClick={() => navigate(item.id)}><Icon size={21} /><span>{t(item.label)}</span>{badgeText && <span className="sidebar-badge" aria-hidden="true">{badgeText}</span>}</button>;
          })}
          <button className="btn btn-outline" onClick={() => setMoreOpen(false)}>{t("关闭")}</button>
        </section></div>}
      </div>
    </div>
  );
}
