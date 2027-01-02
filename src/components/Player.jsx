import { t, tc as rawTc, useLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import useFloatingPlayer from './useFloatingPlayer';
import useDialogKeyboard from './useDialogKeyboard';
import PlayerControls from './PlayerControls';
import SoftwareVideo from './SoftwareVideo';
import { bindTouchHoldSpeed } from './touchHoldSpeed.mjs';
import CommentDanmaku, { useCommentDanmaku } from './CommentDanmaku';
import OfficialDanmaku, { useOfficialDanmaku } from './OfficialDanmaku';
import { useDanmakuSource, writeDanmakuSource } from './danmakuSource.mjs';
import { PICTURE_MODES, normalizePictureMode } from '../playerDisplay.mjs';
import { SHORTCUT_ACTIONS, adjustPlaybackRate, adjustVolume, formatShortcut, ignoresPlaybackShortcut, readShortcuts, shortcutKey, subscribeShortcuts } from '../shortcuts';
import CommunityPanel from './CommunityPanel';
import Synopsis from './SynopsisTranslation';
import SequelFinder from './SequelFinder';
import SeasonSwitcher from './SeasonSwitcher';
import NasDownload from './NasDownload';
import CastPanel from './CastPanel';
import VideoEnhancement, { usePlaybackGpuState, useVideoEnhancement } from './VideoEnhancement';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);
const isModuleEnabledSync = id => (typeof moduleCtx?.isModuleEnabledSync === 'function' ? moduleCtx.isModuleEnabledSync(id) : true);
import SeriesPicker from './SeriesPicker';
import PlayerDialogs from './PlayerDialogs';
import './Player.css';
import { ONLINE_QUALITY_OPTIONS, DOWNLOAD_QUALITY_OPTIONS, normalizeOnlineQuality, normalizeSavedDownloadQuality, sourceQuality, onlineQualityLabel, downloadQualityLabel } from './qualityModel.mjs';
import { Play, Pause, Film, Download, Check, RefreshCw, Layers, Trash2, ChevronDown, Zap, X, Folder } from './icons';
import {
  localMediaKey,
  PREFETCH_RETRY_MS,
  PREFETCH_AHEAD,
  AUTO_ONLINE_QUALITIES,
  playbackQualities,
  rejectsPlaybackSource,
  stopsQualityFallback,
  isHevc,
  isH264,
  PLAYBACK_PREFERENCES_KEY,
  readPlaybackPreferences,
  readSeriesSkipSettings,
  normalizeSeriesSkipSettings,
  saveSeriesSkipSettings,
  seriesIntroSeekTime,
  shouldTriggerSeriesOutro,
  activeSoftwareStreamExtension,
  prefetchKey,
  compatPrefetchKey,
  episodeGroups,
  LOCAL_SAVE_INTERVAL_MS,
  SEEK_SAVE_DEBOUNCE_MS,
  shouldPersistPlaybackPosition,
  shouldSyncCloudProgress,
} from './playerHelpers.mjs';

// Other providers must revalidate access online. Only reuse a receipt for the
// requested Hongguo episode and quality, never a downloaded file's conversion.
function probeCompatCache(state, mobile, seriesId, episode, quality) {
  if (mobile || !state.bgCompatTranscode || state.softwareDecode || !seriesId
    || episode.locked || !episode.vid || String(seriesId).includes(':') || String(episode.vid).includes(':')
    || !window.electronAPI.checkCompatCache) return null;
  return window.electronAPI.checkCompatCache({
    seriesId: String(seriesId), vidIndex: episode.vid_index, vid: episode.vid, quality,
  }).then(hit => hit?.success && hit.ready && hit.url
    ? { success: true, cached: true, diskCompat: true, codec: 'h264', url: hit.url }
    : null).catch(() => null);
}

function requestMediaSync(media) {
  if (!isModuleEnabledSync('hongguo_account')) return Promise.resolve('');
  if (!media?.online || media.syncId || !window.electronAPI?.setProgressSync
      || typeof window.electronAPI.getAccountStatus !== 'function') return Promise.resolve(media?.syncId || '');
  if (!media.syncPromise) {
    media.syncPromise = window.electronAPI.getAccountStatus()
      .then(result => {
        media.syncId = result?.progress?.syncId || '';
        return media.syncId;
      })
      .catch(() => '')
      .finally(() => { media.syncPromise = null; });
  }
  return media.syncPromise;
}

/**
 * Player —— 内置播放器
 *
 * 设计要点：
 *  - 直接播本地 file:// 文件（实测支持 seek），无需流服务器
 *  - 「边下边看」：下一集若还在下载，显示等待态并轮询，下完自动接上
 *  - 断点续播：按 series_id 记住看到第几集、第几秒
 */
function sameMediaUrl(a, b) {
  if (!a || !b) return true;
  if (a === b) return true;
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}

function Player({ target, onNavigate, onSeriesSelected, onFloatingChange, onWindowFillChange, active = true, portrait = false, actionsHidden = false, episodesOpen = false, setEpisodesOpen, lightsOffEnabled: externalLightsEnabled, lightsDimmed: externalLightsDimmed, onToggleLightsOff: externalToggleLightsOff, immersive = false, reserveVerticalNavigation = false, onPlaybackStateChange, onPlaybackPausedChange, onPlaybackTransitionChange, onHoldSpeedChange, episodeNavigatorRef, seriesLocked = false, onToggleSeriesLock, onImmersiveEpisodeEnded, onSelectSeason: externalSelectSeason, switchingSeasonId: externalSwitchingSeasonId = '' }) {
  useLanguage();
  const danmakuCommunityEnabled = useModuleEnabled('danmaku_community');
  const playbackEnhanceEnabled = useModuleEnabled('playback_enhance');
  const dlnaCastEnabled = useModuleEnabled('dlna_cast');
  const stealthDeskEnabled = useModuleEnabled('stealth_desk');
  const downloadSuiteEnabled = useModuleEnabled('download_suite');
  const accountEnabled = useModuleEnabled('hongguo_account');
  const discoverEnabled = useModuleEnabled('discover_browse');
  const searchResolveEnabled = useModuleEnabled('search_resolve');
  const mobile = window.electronAPI.platform === 'android';
  const playbackGpu = usePlaybackGpuState();
  const playbackGpuRef = useRef(playbackGpu);
  playbackGpuRef.current = playbackGpu;
  const enhancement = useVideoEnhancement(playbackGpu);
  const [shortcuts, setShortcuts] = useState(readShortcuts);
  const [showDanmakuControls, setShowDanmakuControls] = useState(false);
  const [pureWatchMode, setPureWatchMode] = useState(false);
  useEffect(() => subscribeShortcuts(setShortcuts), []);
  const [playbackSettingSaving, setPlaybackSettingSaving] = useState(false);
  const playbackSettingPending = useRef(false);
  const playbackSettingRevision = useRef(0);
  const [windowFill, setWindowFill] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [localLightsEnabled, setLocalLightsEnabled] = useState(false);
  const [localLightsDimmed, setLocalLightsDimmed] = useState(false);
  const lightsOffEnabled = externalLightsEnabled !== undefined ? externalLightsEnabled : localLightsEnabled;
  const lightsDimmed = externalLightsDimmed !== undefined ? externalLightsDimmed : localLightsDimmed;
  const [bgCompatTranscode, setBgCompatTranscode] = useState(false);
  const [bgCompatReady, setBgCompatReady] = useState({});
  const [autoNextSeason, setAutoNextSeason] = useState(true);
  const [nextSeasonPrompt, setNextSeasonPrompt] = useState(null); // { series_id, series_title }
  const [windowOpacity, setWindowOpacity] = useState(1);
  const [mousePassthrough, setMousePassthrough] = useState(false);
  const [mousePassthroughKey, setMousePassthroughKey] = useState('CommandOrControl+Shift+T');
  const [portraitFitted, setPortraitFitted] = useState(false);
  const [lastScreenshotPath, setLastScreenshotPath] = useState('');
  const [controlsHidden, setControlsHidden] = useState(false);
  useEffect(() => {
    const layout = document.querySelector('.app-layout');
    layout?.classList.toggle('player-controls-hidden', !!controlsHidden);
    return () => layout?.classList.remove('player-controls-hidden');
  }, [controlsHidden]);
  useEffect(() => { setWindowFill(false); }, [portrait, active]);
  const [seriesList, setSeriesList] = useState([]);
  const [activeSeriesId, setActiveSeriesId] = useState('');
  const [seriesSkipSettings, setSeriesSkipSettings] = useState({ intro: 0, outro: 0 });
  const seriesSkipSettingsRef = useRef({ seriesId: '', value: { intro: 0, outro: 0 } });
  useEffect(() => {
    const next = readSeriesSkipSettings(activeSeriesId);
    seriesSkipSettingsRef.current = { seriesId: String(activeSeriesId), value: next };
    setSeriesSkipSettings(next);
  }, [activeSeriesId]);
  const [pictureChoice, setPictureChoice] = useState(null);
  const ambientCanvasRef = useRef(null);
  const savedPictureMode = useMemo(() => {
    try { return normalizePictureMode(window.localStorage.getItem(`hongguo:picture-mode:${activeSeriesId}`)); }
    catch { return 'fit'; }
  }, [activeSeriesId]);
  const pictureMode = pictureChoice?.seriesId === activeSeriesId ? pictureChoice.mode : savedPictureMode;
  const changePictureMode = mode => {
    if (!activeSeriesId || !PICTURE_MODES.includes(mode)) return;
    setPictureChoice({ seriesId: activeSeriesId, mode });
    try { window.localStorage.setItem(`hongguo:picture-mode:${activeSeriesId}`, mode); }
    catch { showToast('画面模式已切换，但未能保存；下次打开可能恢复默认'); }
  };
  useEffect(() => {
    if (pictureMode !== 'ambient' || !active) return undefined;
    let rafId = 0;
    let lastDraw = 0;
    let lastPausedKey = '';
    const draw = (ts) => {
      rafId = window.requestAnimationFrame(draw);
      if (ts - lastDraw < 85) return; // ~12fps low-overhead ambient sampling
      const video = videoRef.current;
      const canvas = ambientCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      if (video.paused) {
        const key = `${video.currentSrc || ''}:${video.currentTime.toFixed(2)}`;
        if (key === lastPausedKey) return;
        lastPausedKey = key;
      } else {
        lastPausedKey = '';
      }
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      lastDraw = ts;
      try { ctx.drawImage(video, 0, 0, canvas.width, canvas.height); } catch {}
    };
    rafId = window.requestAnimationFrame(draw);
    return () => { window.cancelAnimationFrame(rafId); };
  }, [pictureMode, active]);
  const [detail, setDetail] = useState(null); // { series_title, episodes: [...], total, completedCount }
  const [detailError, setDetailError] = useState('');
  const moviePool = useRef(new Set());
  const playingMovie = useRef(null);
  const movieNextCheck = useRef(0);
  const [currentIndex, setCurrentIndex] = useState(1);
  const [nativePictureInPicture, setNativePictureInPicture] = useState(false);
  useEffect(() => window.electronAPI.onNativePictureInPicture?.(enabled => {
    setNativePictureInPicture(enabled); onFloatingChange?.(enabled);
  }), [onFloatingChange]);
  const floatingPlayer = useFloatingPlayer(t('{0} · 第 {1} 集', [detail?.series_title ? tc(detail.series_title) : t('红果短剧'), currentIndex]), onFloatingChange, snapshot => {
    pendingSeekRef.current = snapshot.currentTime;
    pendingAutoplayRef.current = !snapshot.paused;
  });
  const playbackActive = active || floatingPlayer.floating || nativePictureInPicture;
  const [autoNext, setAutoNext] = useState(true);
  const [autoAdvancing, setAutoAdvancing] = useState(false);
  const [cacheNext, setCacheNext] = useState(true);
  const [playbackPreferences] = useState(readPlaybackPreferences);
  const [playbackRate, setPlaybackRate] = useState(playbackPreferences.rate);
  const [downloadQuality, setDownloadQuality] = useState('auto');
  const [downloadDanmaku, setDownloadDanmaku] = useState(false);
  const [exportTextPrefs, setExportTextPrefs] = useState({ danmaku: false, comments: false, reviews: false });
  const [danmakuToggleSaving, setDanmakuToggleSaving] = useState(false);
  const [danmakuExporting, setDanmakuExporting] = useState(false);
  const [danmakuProgress, setDanmakuProgress] = useState(null);
  const playerTextExportRef = useRef(null);
  const [followingDownload, setFollowingDownload] = useState(false);
  const followingDownloadRef = useRef(false);
  const isHongguoSeries = /^\d{6,30}$/.test(String(activeSeriesId || ''));
  const [onlineQualityChoice, setOnlineQualityChoice] = useState(() => {
    try { return normalizeOnlineQuality(window.localStorage.getItem('hongguo:online-quality')); }
    catch { return 'auto'; }
  });
  const supportsOnlineQuality = !/^(xifan|hema|reelshort|dramabox|custom):/.test(activeSeriesId);
  const onlineQuality = supportsOnlineQuality ? onlineQualityChoice : 'auto';
  const [qualityLoading, setQualityLoading] = useState(true);
  const [waitingFor, setWaitingFor] = useState(null); // 正在等待下载的集号
  const [cleanupReport, setCleanupReport] = useState(null);
  const [cleanupVisible, setCleanupVisible] = useState(false);
  useEffect(() => {
    if (!cleanupReport) return;
    setCleanupVisible(true);
    const timer = setTimeout(() => setCleanupVisible(false), 6000);
    return () => clearTimeout(timer);
  }, [cleanupReport]);
  const [toast, setToast] = useState(null);
  const [rateNotice, setRateNotice] = useState(null);
  const [volumeNotice, setVolumeNotice] = useState(null);
  const [holdSpeedActive, setHoldSpeedActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [merging, setMerging] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);   // 剧集选择面板
  const [switchingSeasonId, setSwitchingSeasonId] = useState('');
  const [seasonBatchState, setSeasonBatchState] = useState({ running: false, statusText: '' });
  const seasonBatchCancelled = useRef(false);
  const seasonBatchRunId = useRef(0);
  const [pickerQuery, setPickerQuery] = useState('');

  // 在线播放（按需流式或临时准备后缓存）
  const [onlineVid, setOnlineVid] = useState(null);
  const [onlineUrl, setOnlineUrl] = useState('');
  const [softwareStreamExtension, setSoftwareStreamExtension] = useState('');
  const [mediaBuffering, setMediaBuffering] = useState(false);
  const [holdingFrame, setHoldingFrame] = useState(false);
  const [frameWaiting, setFrameWaiting] = useState(false);
  const [onlineProgress, setOnlineProgress] = useState(null); // {percent, phase}
  const [cacheInfo, setCacheInfo] = useState({ count: 0, bytes: 0 });
  const [downloadedRevision, setDownloadedRevision] = useState(0);
  const [downloadedMap, setDownloadedMap] = useState({}); // series_id -> {completed,total}
  const [storageMap, setStorageMap] = useState({});       // series_id -> {files,bytes}
  const [storageTotal, setStorageTotal] = useState({ files: 0, bytes: 0 });
  const [autoDelete, setAutoDelete] = useState(false);    // 看完自动删本地文件
  const [confirmAsk, setConfirmAsk] = useState(null);     // {title, message, danger, onOk}

  // 兼容模式：本机解不了 HEVC 时转码为 H.264
  const [autoCompat, setAutoCompat] = useState(true);
  const [softwareDecode, setSoftwareDecode] = useState(() => {
    try {
      const saved = window.localStorage.getItem('hongguo:software-decode');
      if (saved === 'true') return true;
      if (saved === 'false') return false;
      // Linux AppImage 使用官方 Electron 构建，多数发行版（如 UOS）缺少专有视频硬解/软解，默认启用内置 WASM 软件解码。
      return window.electronAPI?.platform === 'linux';
    } catch { return window.electronAPI?.platform === 'linux'; }
  });
  const [fastConversion, setFastConversion] = useState(false);
  const [compatMap, setCompatMap] = useState({});         // vidIndex -> 转码后 url
  const [compatProgress, setCompatProgress] = useState(null); // {vidIndex, percent}
  const [compatError, setCompatError] = useState('');
  const [decodeFailed, setDecodeFailed] = useState(false);    // 当前集解不出画面
  const [hardwareDecodeFailure, setHardwareDecodeFailure] = useState(null);
  const [playbackError, setPlaybackError] = useState('');
  const [rotatingFingerprint, setRotatingFingerprint] = useState(false);
  const [playbackVersion, setPlaybackVersion] = useState(0);
  const [playbackRequested, setPlaybackRequested] = useState(false);
  const [compatCache, setCompatCache] = useState({ files: 0, bytes: 0 });
  const [mergeAsk, setMergeAsk] = useState(false);            // 合并格式选择
  const [mergeError, setMergeError] = useState('');

  const videoRef = useRef(null);
  const transitionFrameRef = useRef(null);
  const stageRef = useRef(null);
  const downloadToolsRef = useRef(null);
  const fullscreenScrollRef = useRef(null);
  const playbackRateRef = useRef(playbackPreferences.rate);
  const preferredRateRef = useRef(playbackPreferences.rate);
  const volumeRef = useRef(playbackPreferences.volume);
  const mutedRef = useRef(playbackPreferences.muted);
  const videoClickTimer = useRef(null);
  const episodeClickTimer = useRef(null);
  const fastForwardRef = useRef(null);
  const touchHoldActiveRef = useRef(false);
  const holdTransitionRef = useRef(false);
  const keyboardActionsRef = useRef(null);
  const isHoldSpeedEngaged = () => Boolean(fastForwardRef.current?.active || touchHoldActiveRef.current);
  const toastTimer = useRef(null);
  const rateNoticeTimer = useRef(null);
  const volumeNoticeTimer = useRef(null);
  const mergeRequestRef = useRef(false);
  const mergeDialogGenerationRef = useRef(0);
  const pendingSeekRef = useRef(0); // 切集后要跳转的秒数
  const automaticTransitionRef = useRef(false);
  const completionHandledRef = useRef('');
  const pendingAutoplayRef = useRef(false);
  const bossHiddenRef = useRef(false);
  useEffect(() => window.electronAPI.onBossKeyState?.(state => {
    bossHiddenRef.current = state.hidden === true;
    pendingAutoplayRef.current = false;
    const video = videoRef.current;
    video?.pause();
    const owner = video?.ownerDocument || document;
    if (owner.pictureInPictureElement) owner.exitPictureInPicture?.().catch(() => {});
  }), []);
  useEffect(() => {
    onPlaybackTransitionChange?.(autoAdvancing);
  }, [autoAdvancing, onPlaybackTransitionChange]);
  const activeRef = useRef(playbackActive);
  activeRef.current = playbackActive;
  const navigationVersion = useRef(0);
  const storageDirtyRef = useRef(true);
  const lastActiveRef = useRef(active);
  const lastSavedRef = useRef(0);
  const lastSavedAtRef = useRef(0);
  const seekSaveTimerRef = useRef(null);
  const stateRef = useRef({ currentIndex, autoNext, activeSeriesId });
  stateRef.current = { currentIndex, autoNext, activeSeriesId, waitingFor, downloadQuality, onlineQuality, qualityLoading, detail, bgCompatTranscode, softwareDecode, cacheNext, autoNextSeason, immersive, seriesLocked };
  const selectedSeriesRef = useRef('');
  const selectionVersion = useRef(0);
  const onlineRequestRef = useRef(null);
  const onlineQualityRef = useRef(null);
  const prefetchRef = useRef([]);
  const prefetchFailureRef = useRef(new Map());
  const compatPrefetchRef = useRef([]);
  const compatCacheRevision = useRef(0);
  const compatPrefetchFailureRef = useRef(new Map());
  // Keep explicit rejection latched through automatic reconnects; navigation and manual retry may clear it.
  const prefetchRejectedRef = useRef(false);
  const mediaVersion = useRef(0);
  const compatRequestRef = useRef(null);
  const decodeTimer = useRef(null);
  const pendingTargetRef = useRef(null);
  const loadedMediaRef = useRef(null);
  const autoCompatAttemptRef = useRef(null);
  const autoCompatExhaustedRef = useRef(null);
  const autoSoftwareFallbackRef = useRef(null);
  const reconnectAttemptRef = useRef(null);
  const onlineSourceRef = useRef(null);
  const onlineRecoveryPlayedRef = useRef(null);
  const lastVideoSrcRef = useRef('');
  const lastLoadRef = useRef(null);
  const fallbackRef = useRef(null);
  const fallbackAttemptRef = useRef(null);
  const rejectedLocalRef = useRef(null);
  const grantedLocalRef = useRef(null);
  const retryAutoplayRef = useRef(false);
  const onlineQualityVersion = useRef(0);

  const holdVideoFrame = useCallback(() => {
    const media = loadedMediaRef.current;
    const video = videoRef.current;
    const canvas = transitionFrameRef.current;
    if (!media || media.seriesId !== selectedSeriesRef.current || media.version !== mediaVersion.current
      || !canvas || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    try {
      const context = canvas.getContext('2d');
      if (!context) return;
      const bounds = stageRef.current?.getBoundingClientRect?.();
      const pixelRatio = video.ownerDocument?.defaultView?.devicePixelRatio || window.devicePixelRatio || 1;
      const scale = bounds?.width > 0 && bounds?.height > 0
        ? Math.min(1, bounds.width * pixelRatio / video.videoWidth,
          stageRef.current?.dataset?.pictureMode === 'width' ? 1 : bounds.height * pixelRatio / video.videoHeight) : 1;
      canvas.width = Math.max(1, Math.ceil(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.ceil(video.videoHeight * scale));
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      setHoldingFrame(true);
    } catch { setHoldingFrame(false); }
  }, []);

  // 只有收到当前片源的 metadata 后才保存，避免旧元素的 pause 覆盖新集断点。
  const persistPosition = useCallback((force = false, ended = false, options = {}) => {
    const media = loadedMediaRef.current;
    if (!media?.played || media.version !== mediaVersion.current) return;
    // SoftwareVideo destroys the element's currentTime accessor on unmount; a later
    // persist would read the native media-free clock and overwrite the real position.
    if (media.element.__softwareDestroyed) return;
    if (media.clip && !ended && (media.jumping || media.element.seeking ||
        media.element.currentTime < media.clip.start || media.element.currentTime > media.clip.start + media.clip.duration)) return;
    const seconds = media.clip ? Math.min(media.clip.duration, Math.max(0, media.element.currentTime - media.clip.start))
      : media.element.currentTime;
    const now = Date.now();
    if (!shouldPersistPlaybackPosition({
      force,
      fromTimer: options?.fromTimer === true,
      seconds,
      lastSavedSeconds: lastSavedRef.current,
      now,
      lastSavedAt: lastSavedAtRef.current,
    })) return;
    clearTimeout(seekSaveTimerRef.current);
    seekSaveTimerRef.current = null;
    lastSavedRef.current = seconds;
    lastSavedAtRef.current = now;
    const metadata = { duration: media.clip?.duration ?? media.element.duration, ended: ended || media.element.ended === true };
    if (media.syncId && shouldSyncCloudProgress({
      force,
      seconds,
      lastReported: media.lastReported,
      now,
      lastSyncAt: media.lastSyncAt,
    })) {
      metadata.syncId = media.syncId;
      media.lastReported = seconds;
      if (seconds > 0) media.lastSyncAt = now;
    }
    const onlineSync = media.online && window.electronAPI.setProgressSync;
    if (onlineSync && media.syncId) media.pendingSync = null;
    if (onlineSync && !media.syncId) {
      const request = requestMediaSync(media);
      if (force && seconds > 0) {
        const snapshot = { seriesId: media.seriesId, vidIndex: media.vidIndex, seconds, duration: metadata.duration, ended: metadata.ended };
        media.pendingSync = snapshot;
        request.then(syncId => {
          if (!syncId || media.pendingSync !== snapshot) return;
          media.pendingSync = null;
          media.lastReported = snapshot.seconds;
          media.lastSyncAt = Date.now();
          window.electronAPI.savePlaybackPosition(snapshot.seriesId, snapshot.vidIndex, snapshot.seconds, {
            duration: snapshot.duration, ended: snapshot.ended, syncId, syncOnly: true,
          }).catch(() => {});
        }).catch(() => {});
      } else if (!force) {
        request.then(syncId => {
          if (syncId && loadedMediaRef.current === media && media.version === mediaVersion.current) persistPosition(true);
        }).catch(() => {});
      }
    }
    window.electronAPI.savePlaybackPosition(media.seriesId, media.vidIndex, seconds, metadata).catch(() => {});
  }, []);

  const scheduleSeekPersist = useCallback((event) => {
    const v = event?.currentTarget || videoRef.current;
    const media = loadedMediaRef.current;
    if (!v || !media?.played || media.version !== mediaVersion.current || media.element !== v || v.seeking) return;
    if (!Number.isFinite(v.currentTime) || v.currentTime < 0 || Math.abs(v.currentTime - lastSavedRef.current) < 0.5) return;
    clearTimeout(seekSaveTimerRef.current);
    seekSaveTimerRef.current = setTimeout(() => {
      seekSaveTimerRef.current = null;
      persistPosition(true);
    }, SEEK_SAVE_DEBOUNCE_MS);
  }, [persistPosition]);

  useEffect(() => window.electronAPI.onWatchHistoryUpdated?.(payload => {
    const media = loadedMediaRef.current;
    // A retained hidden player must not recreate a record removed on the history page.
    if (media && String(media.seriesId) === payload?.removedSeriesId) media.played = false;
  }), []);

  const currentPosition = useCallback(() => {
    const media = loadedMediaRef.current;
    return media?.version === mediaVersion.current && Number.isFinite(media.element.currentTime)
      ? Math.max(0, media.element.currentTime - (media.clip?.start || 0)) : pendingSeekRef.current;
  }, []);

  const releaseOnline = useCallback(() => {
    const request = onlineRequestRef.current;
    onlineRequestRef.current = null;
    if (request) return window.electronAPI.releaseOnlinePlay({ requestId: request.requestId, streamId: request.streamId }).catch(() => {});
  }, []);

  const releasePrefetchRequest = useCallback((request) => {
    if (request == null) return;
    window.electronAPI.releaseOnlinePlay({ requestId: request.requestId, streamId: request.streamId }).catch(() => {});
  }, []);

  const releasePrefetch = useCallback(() => {
    const requests = prefetchRef.current;
    prefetchRef.current = [];
    prefetchFailureRef.current.clear();
    for (const request of requests) releasePrefetchRequest(request);
  }, [releasePrefetchRequest]);

  const prunePrefetchAfter = useCallback((seriesId, vidIndex, quality, consumed = null) => {
    const kept = [];
    for (const request of prefetchRef.current) {
      if (request === consumed) continue;
      if (request.seriesId !== seriesId || request.quality !== quality
        || Number(request.vidIndex) <= Number(vidIndex)) {
        releasePrefetchRequest(request);
      } else {
        kept.push(request);
      }
    }
    prefetchRef.current = kept;
  }, [releasePrefetchRequest]);

  const releaseCompatPrefetchRequest = useCallback((request) => {
    if (request == null) return;
    if (window.electronAPI.cancelTranscodeForPlayback) {
      window.electronAPI.cancelTranscodeForPlayback({
        requestId: request.requestId,
        seriesId: request.seriesId,
        vidIndex: request.vidIndex,
        vid: request.vid,
        quality: request.quality,
      }).catch(() => {});
    }
  }, []);

  const releaseCompatPrefetch = useCallback(() => {
    const requests = compatPrefetchRef.current;
    compatPrefetchRef.current = [];
    compatPrefetchFailureRef.current.clear();
    setBgCompatReady({});
    for (const request of requests) {
      if (!request.ready) releaseCompatPrefetchRequest(request);
    }
  }, [releaseCompatPrefetchRequest]);

  const pruneCompatPrefetchAfter = useCallback((seriesId, vidIndex, quality, consumed = null) => {
    const kept = [];
    for (const request of compatPrefetchRef.current) {
      if (request === consumed) continue;
      if (request.seriesId !== String(seriesId) || request.quality !== quality
        || Number(request.vidIndex) <= Number(vidIndex)) {
        if (!request.ready) releaseCompatPrefetchRequest(request);
      } else {
        kept.push(request);
      }
    }
    compatPrefetchRef.current = kept;
  }, [releaseCompatPrefetchRequest]);

  const cancelCompat = useCallback(() => {
    const request = compatRequestRef.current;
    compatRequestRef.current = null;
    if (request && window.electronAPI.cancelTranscodeForPlayback) {
      window.electronAPI.cancelTranscodeForPlayback({ ...request }).catch(() => {});
    }
  }, []);

  const resetPlayback = useCallback((autoplay = true, preservePrefetch = false) => {
    pendingGroupSeek.current = null;
    playingMovie.current = null;
    fallbackRef.current = null;
    completionHandledRef.current = '';
    grantedLocalRef.current = null;
    setPlaybackRequested(true);
    pendingAutoplayRef.current = autoplay && activeRef.current && !bossHiddenRef.current;
    setAutoAdvancing(false);
    persistPosition(true);
    holdVideoFrame();
    const previous = loadedMediaRef.current;
    loadedMediaRef.current = null;
    previous?.element.pause();
    mediaVersion.current++;
    setPlaybackVersion(mediaVersion.current);
    autoCompatAttemptRef.current = null;
    clearTimeout(decodeTimer.current);
    cancelCompat();
    releaseOnline();
    onlineQualityRef.current = null;
    if (preservePrefetch === false) releasePrefetch();
    setOnlineVid(null);
    setOnlineUrl('');
    setSoftwareStreamExtension('');
    setOnlineProgress(null);
    setMediaBuffering(false);
    setCompatProgress(null);
    setDecodeFailed(false);
    setHardwareDecodeFailure(null);
    setCompatError('');
    setPlaybackError('');
    clearTimeout(seekSaveTimerRef.current);
    seekSaveTimerRef.current = null;
    lastSavedRef.current = 0;
    lastSavedAtRef.current = 0;
  }, [persistPosition, holdVideoFrame, releaseOnline, cancelCompat, releasePrefetch]);

  const stopPlayback = (message = '播放已停止，可重试本集继续观看') => {
    const seekTo = currentPosition();
    resetPlayback();
    pendingSeekRef.current = seekTo;
    setWaitingFor(null);
    setPlaybackError(message);
  };

  useEffect(() => () => {
    window.electronAPI.setKeepAwake?.(false).catch?.(() => {});
    persistPosition(true);
    selectionVersion.current++;
    mediaVersion.current++;
    selectedSeriesRef.current = '';
    cancelCompat();
    releaseOnline();
    releasePrefetch();
    releaseCompatPrefetch();
    clearTimeout(decodeTimer.current);
    clearTimeout(seekSaveTimerRef.current);
    seekSaveTimerRef.current = null;
    clearTimeout(toastTimer.current);
    clearTimeout(rateNoticeTimer.current);
    clearTimeout(volumeNoticeTimer.current);
  }, [persistPosition, releaseOnline, cancelCompat, releasePrefetch, releaseCompatPrefetch]);

  const showToast = useCallback((text) => {
    setToast(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  const changeSeriesSkipSettings = useCallback((value) => {
    const next = normalizeSeriesSkipSettings(value);
    seriesSkipSettingsRef.current = { seriesId: String(activeSeriesId), value: next };
    setSeriesSkipSettings(next);
    if (loadedMediaRef.current?.seriesId === String(activeSeriesId)) loadedMediaRef.current.skip = next;
    if (!saveSeriesSkipSettings(activeSeriesId, next)) showToast('跳过设置已生效，但未能保存');
  }, [activeSeriesId, showToast]);

  const savePlaybackPreferences = useCallback(() => {
    try { window.localStorage.setItem(PLAYBACK_PREFERENCES_KEY, JSON.stringify({ rate: preferredRateRef.current, volume: volumeRef.current, muted: mutedRef.current })); }
    catch { showToast('播放偏好已生效，但未能保存；下次打开可能恢复默认'); }
  }, [showToast]);

  const changePlaybackRate = useCallback((value, notify = true, persist = true) => {
    const rate = Number(value);
    if (!Number.isFinite(rate)) return;
    const next = Math.max(0.25, Math.min(4, rate));
    playbackRateRef.current = next;
    if (persist) {
      preferredRateRef.current = next;
      if (fastForwardRef.current) fastForwardRef.current.rate = next;
      savePlaybackPreferences();
    }
    setPlaybackRate(next);
    const v = videoRef.current;
    if (v) {
      v.defaultPlaybackRate = next;
      v.playbackRate = next;
    }
    if (notify) {
      setVolumeNotice(null);
      clearTimeout(volumeNoticeTimer.current);
      setRateNotice(next);
      clearTimeout(rateNoticeTimer.current);
      rateNoticeTimer.current = setTimeout(() => setRateNotice(null), 1800);
    }
  }, [savePlaybackPreferences]);

  const changeVolume = useCallback((action) => {
    const video = videoRef.current;
    const baseVolume = video && Number.isFinite(video.volume) ? video.volume : volumeRef.current;
    const baseMuted = video ? Boolean(video.muted) : mutedRef.current;
    const next = adjustVolume(baseVolume, baseMuted, action);
    volumeRef.current = next.volume;
    mutedRef.current = next.muted;
    if (video) {
      video.volume = next.volume;
      video.muted = next.muted;
    }
    savePlaybackPreferences();
    setRateNotice(null);
    clearTimeout(rateNoticeTimer.current);
    setVolumeNotice(next.muted ? 0 : Math.round(next.volume * 100));
    clearTimeout(volumeNoticeTimer.current);
    volumeNoticeTimer.current = setTimeout(() => setVolumeNotice(null), 1800);
  }, [savePlaybackPreferences]);

  // 载入已登记的剧集列表
  const loadSeriesList = useCallback(async () => {
    const list = (await window.electronAPI.getSeriesList()) || [];
    setSeriesList(list);
    return list;
  }, []);

  // 载入某剧的分集状态
  const loadDetail = useCallback(async (seriesId) => {
    if (!seriesId) return null;
    const version = selectionVersion.current;
    const res = await window.electronAPI.getSeriesEpisodes(seriesId)
      .catch(error => ({ success: false, error: error.message }));
    if (version !== selectionVersion.current || String(seriesId) !== selectedSeriesRef.current) return null;
    if (!res?.success) {
      setDetailError(res?.error || '无法获取分集信息，请重试');
      return null;
    }
    setDetailError('');
    setDetail(res.data);
    return res.data;
  }, []);

  const localQualityError = useCallback((ep, seriesId) => {
    const quality = stateRef.current.onlineQuality;
    if (['auto', 'compat'].includes(quality) || /^(xifan|hema|reelshort|dramabox|custom):/.test(seriesId)) return '';
    const actual = Number.parseInt(ep?.actualQuality, 10);
    if (!Number.isFinite(actual)) return `已有本地文件的实际画质尚未确认，无法确认是否满足当前播放画质 ${quality.toUpperCase()}；可切换自动画质后重试`;
    return actual < Number.parseInt(quality, 10) ? `已有本地文件为 ${actual}P，不满足当前播放画质 ${quality.toUpperCase()}；文件已保留` : '';
  }, []);
  const usableLocal = useCallback((ep, seriesId, explicitRetry = false) => {
    if (!ep || ep.locked || ep.status !== 'completed' || !ep.fileUrl) return false;
    const key = localMediaKey(seriesId, ep);
    return (explicitRetry || key !== rejectedLocalRef.current)
      && (!localQualityError(ep, seriesId) || grantedLocalRef.current === key);
  }, [localQualityError]);
  const canChooseLocal = useCallback((ep, seriesId) => ep?.vid && !ep.locked && ep.status === 'completed'
    && /^hongguo-local:\/\/f\/[^/?#]+$/.test(ep.fileUrl) && localMediaKey(seriesId, ep) !== rejectedLocalRef.current
    && !!localQualityError(ep, seriesId), [localQualityError]);
  const localPlaybackError = useCallback(ep => ep.fileUrl
    ? '本地文件本次加载失败，文件已保留；可重试本集、切换解码方式或使用系统播放器'
    : '本地文件不可用，请在下载管理检查文件', []);

  const resumeLocal = useCallback((ep, seekTo, autoplay = true) => {
    onlineRecoveryPlayedRef.current = null;
    const key = localMediaKey(selectedSeriesRef.current, ep), granted = grantedLocalRef.current === key;
    resetPlayback(autoplay);
    if (granted) grantedLocalRef.current = key;
    onlineSourceRef.current = null;
    setCompatMap(prev => { const next = { ...prev }; delete next[ep.vid_index]; return next; });
    pendingSeekRef.current = seekTo;
    setCurrentIndex(ep.vid_index);
    setWaitingFor(null);
  }, [resetPlayback]);

  const isCurrentFallback = useCallback(intent => fallbackRef.current === intent
    && intent.selection === selectionVersion.current && intent.media === mediaVersion.current
    && intent.seriesId === selectedSeriesRef.current && intent.vidIndex === stateRef.current.currentIndex, []);

  const recoverOnlineFailure = useCallback(async (ep, message) => {
    const seekTo = currentPosition();
    const autoplay = loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current;
    resetPlayback(autoplay);
    pendingSeekRef.current = seekTo;
    const intent = { seriesId: selectedSeriesRef.current, vidIndex: ep.vid_index, vid: ep.vid,
      selection: selectionVersion.current, media: mediaVersion.current, seekTo, autoplay, submitting: true };
    fallbackRef.current = intent;
    setPlaybackError(message);
    try {
      const data = await loadDetail(intent.seriesId);
      if (!isCurrentFallback(intent)) return;
      const latest = data?.episodes.find(item => item.vid_index === intent.vidIndex && item.vid === intent.vid);
      if (!latest || latest.locked) throw new Error(latest?.locked ? '该集已锁定，请在来源平台确认' : '无法刷新本集状态，请重试');
      if (usableLocal(latest, intent.seriesId)) { resumeLocal(latest, intent.seekTo, intent.autoplay); return; }
      if (latest.status === 'completed') {
        intent.submitting = false;
        fallbackRef.current = null;
        setWaitingFor(null);
        setPlaybackError(localQualityError(latest, intent.seriesId) || localPlaybackError(latest, intent.seriesId));
        return;
      }
      const key = `${intent.selection}:${intent.seriesId}:${intent.vid}`;
      if (latest.taskId && ['pending', 'downloading'].includes(latest.status)) {
        intent.submitting = false;
        setPlaybackError(''); setWaitingFor(intent.vidIndex);
        return;
      }
      if (fallbackAttemptRef.current === key) throw new Error(latest.taskId
        ? '本集已有下载任务，请在下载管理检查或手动重试下载'
        : '本集未能加入下载，请点击“重试本集”或“下载本集”重新尝试');
      const settings = stateRef.current.qualityLoading ? await window.electronAPI.getSettings() : null;
      if (!isCurrentFallback(intent)) return;
      let quality = stateRef.current.onlineQuality === 'compat' ? 'auto' : stateRef.current.onlineQuality !== 'auto' ? stateRef.current.onlineQuality : stateRef.current.qualityLoading
        ? normalizeSavedDownloadQuality(settings?.download_quality) : stateRef.current.downloadQuality;
      if (quality === 'auto' && stateRef.current.onlineQuality !== 'compat' && !/^(xifan|hema|reelshort|dramabox|custom):/.test(intent.seriesId)) quality = '1080p';
      fallbackAttemptRef.current = key;
      setPlaybackError(''); setWaitingFor(intent.vidIndex);
      // Enqueue validates quality and reuses an existing task; cancelling playback never stops that shared download.
      const result = await window.electronAPI.downloadSingleEpisode(intent.seriesId, intent.vidIndex, quality);
      if (!isCurrentFallback(intent)) return;
      if (!result?.success) throw new Error(result?.error || '下载加入失败');
      intent.submitting = false;
    } catch (error) {
      if (!isCurrentFallback(intent)) return;
      intent.submitting = false;
      fallbackRef.current = null;
      setWaitingFor(null); setPlaybackError(`${message}；${error.message}`);
    }
  }, [currentPosition, resetPlayback, loadDetail, isCurrentFallback, usableLocal, resumeLocal, localPlaybackError]);

  const refreshOnlineCacheInfo = useCallback(async () => {
    try {
      const res = await window.electronAPI.onlineCacheStatus();
      if (res && res.success) setCacheInfo({ count: res.count, bytes: res.bytes });
    } catch (_) {}
  }, []);

  const refreshCacheInfo = useCallback(async () => {
    storageDirtyRef.current = false;
    await refreshOnlineCacheInfo();
    try {
      const st = await window.electronAPI.getStorageUsage();
      if (st && st.success) {
        const map = {};
        for (const s of st.series) map[String(s.series_id)] = { files: s.files, bytes: s.bytes, merged: s.merged };
        setStorageMap(map);
        setStorageTotal({ files: st.totalFiles, bytes: st.totalBytes });
      } else storageDirtyRef.current = true;
    } catch (_) { storageDirtyRef.current = true; }
  }, [refreshOnlineCacheInfo]);

  useEffect(() => {
    const off = ['onDownloadCompleted', 'onDownloadQueueChanged', 'onMergeCompleted']
      .map(name => window.electronAPI[name]?.(() => { storageDirtyRef.current = true; }));
    off.push(window.electronAPI.onWatchHistoryUpdated?.(payload => {
      if (!payload?.playbackUpdated) storageDirtyRef.current = true;
    }));
    return () => off.forEach(unsubscribe => unsubscribe?.());
  }, []);

  useEffect(() => {
    if (!active) { storageDirtyRef.current = true; return; }
    if (pickerOpen && storageDirtyRef.current) refreshCacheInfo();
  }, [active, pickerOpen, refreshCacheInfo]);

  const mountedRef = useRef(true);
  const downloadingMissingRef = useRef(false);
  const reconnectOnceRef = useRef(() => false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const fmtSize = (b) => {
    if (!b || b <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(v >= 100 || i === 0 ? 0 : 1) + ' ' + u[i];
  };

  const deleteDownloadedFiles = async (remove) => {
    try {
      const result = await remove();
      let message;
      if (result?.success) message = `已删除 ${result.count} 个文件，释放 ${fmtSize(result.freed)}`;
      else if (Number.isFinite(result?.count) && Number.isFinite(result?.failed)) {
        message = `已删除 ${result.count} 个文件，${result.failed} 个删除失败${result.error ? `：${result.error}` : ''}`;
      } else message = result?.error || '删除失败';
      showToast(message + (result?.warning ? `；${result.warning}` : ''));
    } catch (error) {
      showToast(error.message || '删除失败，请重试');
    } finally {
      setDownloadedRevision(revision => revision + 1);
      await Promise.all([loadDetail(activeSeriesId), refreshCacheInfo()]);
    }
  };

  useEffect(() => {
    let cancelled = false;
    refreshCacheInfo();
    if (!active) {
      window.electronAPI.getSettings().then((s) => {
        if (!cancelled && s) {
          setAutoDelete(s.auto_delete_watched === true);
          setCacheNext(s.cache_next_episode !== false);
          setAutoCompat(s.compat_mode !== false); // 默认开启
          setLocalLightsEnabled(!mobile && s.lights_off_mode === true);
          setBgCompatTranscode(!mobile && s.background_compat_transcode === true);
          setAutoNextSeason(s.auto_next_season !== false);
          if (typeof s.mouse_passthrough_key === 'string') setMousePassthroughKey(s.mouse_passthrough_key);
        }
      }).catch(() => {});
    }
    if (!mobile) {
      window.electronAPI.getWindowOpacity?.().then(res => {
        if (!cancelled && res?.success && Number.isFinite(res.opacity)) setWindowOpacity(res.opacity);
      }).catch(() => {});
      window.electronAPI.getMousePassthrough?.().then(res => {
        if (!cancelled && res?.success) {
          setMousePassthrough(res.enabled === true);
          if (typeof res.key === 'string') setMousePassthroughKey(res.key);
        }
      }).catch(() => {});
      window.electronAPI.getPortraitFit?.().then(res => {
        if (!cancelled && res?.success) setPortraitFitted(res.fitted === true);
      }).catch(() => {});
    }
    window.electronAPI.compatCacheStatus().then((r) => {
      if (!cancelled && r && r.success) setCompatCache({ files: r.files, bytes: r.bytes });
    }).catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshCacheInfo]);

  // Settings page saves in the same renderer process; keep a retained player (floating/PiP)
  // in sync so auto-delete and other playback options never use a stale switch.
  useEffect(() => {
    const sync = (event) => {
      const s = event?.detail;
      if (!s || typeof s !== 'object') return;
      if (Object.hasOwn(s, 'auto_delete_watched')) setAutoDelete(s.auto_delete_watched === true);
      if (Object.hasOwn(s, 'cache_next_episode')) setCacheNext(s.cache_next_episode !== false);
      if (Object.hasOwn(s, 'compat_mode')) setAutoCompat(s.compat_mode !== false);
      if (Object.hasOwn(s, 'lights_off_mode')) setLocalLightsEnabled(!mobile && s.lights_off_mode === true);
      if (Object.hasOwn(s, 'background_compat_transcode')) setBgCompatTranscode(!mobile && s.background_compat_transcode === true);
      if (Object.hasOwn(s, 'show_danmaku_controls')) setShowDanmakuControls(s.show_danmaku_controls !== false);
      if (Object.hasOwn(s, 'pure_watch_mode')) setPureWatchMode(s.pure_watch_mode === true);
      if (Object.hasOwn(s, 'auto_next_season')) setAutoNextSeason(s.auto_next_season !== false);
      if (Object.hasOwn(s, 'fast_conversion')) setFastConversion(!mobile && s.fast_conversion === true);
      if (Object.hasOwn(s, 'export_text') && s.export_text && typeof s.export_text === 'object') {
        const nextPrefs = {
          danmaku: s.export_text.danmaku === true,
          comments: s.export_text.comments === true,
          reviews: s.export_text.reviews === true,
        };
        setExportTextPrefs(nextPrefs);
        setDownloadDanmaku(nextPrefs.danmaku);
      }
      if (Object.hasOwn(s, 'mouse_passthrough_key') && typeof s.mouse_passthrough_key === 'string') {
        setMousePassthroughKey(s.mouse_passthrough_key);
      }
    };
    window.addEventListener('hongguo-playback-settings', sync);
    const offOpacity = window.electronAPI.onWindowOpacityChanged?.(payload => {
      if (Number.isFinite(payload?.opacity)) setWindowOpacity(payload.opacity);
    });
    const offPassthrough = window.electronAPI.onMousePassthroughState?.(payload => {
      setMousePassthrough(payload?.enabled === true);
      if (typeof payload?.key === 'string') setMousePassthroughKey(payload.key);
    });
    const offPortraitFit = window.electronAPI.onPortraitFitState?.(payload => {
      setPortraitFitted(payload?.fitted === true);
    });
    return () => {
      window.removeEventListener('hongguo-playback-settings', sync);
      offOpacity?.();
      offPassthrough?.();
      offPortraitFit?.();
    };
  }, [mobile]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const decoderRevision = playbackSettingPending.current ? null : playbackSettingRevision.current;
    setQualityLoading(true);
    window.electronAPI.getSettings().then((settings) => {
      if (!cancelled) {
        setDownloadQuality(normalizeSavedDownloadQuality(settings?.download_quality));
        const et = settings?.export_text && typeof settings.export_text === 'object' ? settings.export_text : {};
        const nextPrefs = { danmaku: et.danmaku === true, comments: et.comments === true, reviews: et.reviews === true };
        setExportTextPrefs(nextPrefs);
        setDownloadDanmaku(nextPrefs.danmaku);
        setShowDanmakuControls(settings?.show_danmaku_controls !== false);
        setPureWatchMode(settings?.pure_watch_mode === true);
        setAutoDelete(settings?.auto_delete_watched === true);
        setCacheNext(settings?.cache_next_episode !== false);
        setAutoCompat(settings?.compat_mode !== false);
        setLocalLightsEnabled(!mobile && settings?.lights_off_mode === true);
        setBgCompatTranscode(!mobile && settings?.background_compat_transcode === true);
        setAutoNextSeason(settings?.auto_next_season !== false);
        if (typeof settings?.mouse_passthrough_key === 'string') setMousePassthroughKey(settings.mouse_passthrough_key);
        if (decoderRevision === playbackSettingRevision.current) {
          const fast = !mobile && settings?.fast_conversion === true;
          setFastConversion(fast);
          if (fast) changeSoftwareDecode(false);
        }
      }
    }).catch(() => {
      if (!cancelled) showToast('默认下载清晰度读取失败，请确认清晰度后再下载');
    }).finally(() => { if (!cancelled) setQualityLoading(false); });
    return () => { cancelled = true; };
  }, [active]);

  useEffect(() => {
    if (!cacheNext) releasePrefetch();
  }, [cacheNext, releasePrefetch]);

  useEffect(() => {
    if (!bgCompatTranscode || !cacheNext || softwareDecode || mobile) releaseCompatPrefetch();
  }, [bgCompatTranscode, cacheNext, softwareDecode, mobile, releaseCompatPrefetch]);

  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(stageRef.current && document.fullscreenElement === stageRef.current));
    document.addEventListener('fullscreenchange', sync);
    sync();
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  const toggleLightsOff = useCallback((nextValue) => {
    if (externalToggleLightsOff) externalToggleLightsOff(nextValue);
    else setLocalLightsDimmed(prev => (typeof nextValue === 'boolean' ? nextValue : !prev));
  }, [externalToggleLightsOff]);

  useEffect(() => {
    if (!lightsOffEnabled || !active) {
      if (externalToggleLightsOff) externalToggleLightsOff(false);
      else setLocalLightsDimmed(false);
    }
  }, [lightsOffEnabled, active, externalToggleLightsOff]);

  const lightsOffActive = !mobile && active && lightsOffEnabled && lightsDimmed && !floatingPlayer.floating && !nativePictureInPicture && !windowFill && !isFullscreen;
  useEffect(() => {
    const layout = document.querySelector('.app-layout');
    layout?.classList.toggle('player-lights-off', lightsOffActive);
    return () => layout?.classList.remove('player-lights-off');
  }, [lightsOffActive]);

  useEffect(() => {
    if (!window.electronAPI.onTranscodeProgress) return undefined;
    return window.electronAPI.onTranscodeProgress((d) => {
      const request = compatRequestRef.current;
      if (!request || d.requestId !== request.requestId || request.version !== mediaVersion.current || String(d.seriesId) !== request.seriesId || d.vidIndex !== request.vidIndex) return;
      if (typeof d.notice === 'string' && d.notice && d.notice !== request.lastNotice) {
        request.lastNotice = d.notice;
        showToast(d.notice);
      }
      if (d.done) return;
      setCompatProgress({ vidIndex: d.vidIndex, percent: d.percent || 0 });
    });
  }, []);

  const savePlaybackSetting = async (key, value, setValue) => {
    if (playbackSettingPending.current) return;
    playbackSettingPending.current = true;
    playbackSettingRevision.current++;
    setPlaybackSettingSaving(true);
    try {
      const result = await window.electronAPI.saveSettings({ [key]: value });
      if (!result?.success) throw new Error(result?.error || '设置保存失败');
      setValue(value);
    } catch (error) {
      showToast(`设置未更改：${error.message}`);
    } finally {
      playbackSettingPending.current = false;
      setPlaybackSettingSaving(false);
    }
  };

  const changeSoftwareDecode = next => {
    if (next === softwareDecode) return;
    if (videoRef.current) {
      volumeRef.current = videoRef.current.volume; mutedRef.current = videoRef.current.muted;
      savePlaybackPreferences();
    }
    pendingSeekRef.current = currentPosition();
    if (loadedMediaRef.current) pendingAutoplayRef.current = !loadedMediaRef.current.element.paused;
    persistPosition(true); holdVideoFrame(); videoRef.current?.pause(); loadedMediaRef.current = null;
    setSoftwareDecode(next);
    if (next) {
      setDecodeFailed(false);
      setCompatError('');
    }
    if (current?.status === 'completed' && (playbackError || decodeFailed || !usableLocal(current, String(activeSeriesId)))) {
      void retryPlayback(pendingAutoplayRef.current);
    }
  };

  const changeDecoder = mode => {
    if (qualityLoading || playbackSettingPending.current || !['auto', 'software', 'hardware'].includes(mode) || mobile && mode === 'hardware') return;
    const software = mode === 'software', fast = mode === 'hardware';
    if (software === softwareDecode && fast === fastConversion) return;
    const apply = saved => {
      changeSoftwareDecode(software);
      setFastConversion(saved);
      try { window.localStorage.setItem('hongguo:software-decode', String(software)); }
      catch { showToast('解码方式已切换，但未能保存'); }
    };
    if (mobile) return apply(false);
    return savePlaybackSetting('fast_conversion', fast, apply);
  };

  // 只读轻量缓存；当前面板内的剧逐部异步补齐，不阻塞主进程。
  useEffect(() => {
    if (!pickerOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await window.electronAPI.getSeriesProgress();
        if (!res?.success || cancelled) return;
        const map = { ...(res.progress || {}) };
        setDownloadedMap(map);
        for (const seriesId of res.pending || []) {
          if (!seriesList.some(series => String(series.series_id) === String(seriesId))) continue;
          const warmed = await window.electronAPI.warmSeriesProgress(seriesId);
          if (cancelled) return;
          if (warmed?.success) {
            map[String(seriesId)] = warmed.progress;
            setDownloadedMap({ ...map });
          }
        }
      } catch (_) {
        if (cancelled) return;
      }
    })();
    return () => { cancelled = true; };
  }, [pickerOpen, seriesList, downloadedRevision]);

  useEffect(() => {
    if (!window.electronAPI.onOnlinePlayProgress) return undefined;
    return window.electronAPI.onOnlinePlayProgress((d) => {
      const request = onlineRequestRef.current;
      if (!request || d.requestId !== request.requestId) return;
      if (typeof d.notice === 'string' && d.notice && d.notice !== request.lastNotice) {
        request.lastNotice = d.notice;
        showToast(d.notice);
      }
      if (d.code === 'MEDIA_TOO_LARGE') { showToast(d.error); return; }
      if (request.prepared) return;
      setOnlineProgress({
        vid: d.vid,
        percent: d.percent || 0,
        phase: d.phase || 'downloading',
        received: d.received,
        total: d.total,
        bytesPerSecond: d.bytesPerSecond,
      });
    });
  }, []);

  // 事件合并后才核对文件；等待下载本身不触发磁盘扫描。
  useEffect(() => {
    if (!activeSeriesId || !playbackActive) return;
    let busy = false, dirty = true;
    let progressPatches = new Map(), progressTimer = null;
    const flushProgress = () => {
      progressTimer = null;
      if (!progressPatches.size) return;
      const updates = progressPatches;
      progressPatches = new Map();
      setDetail(previous => {
        if (!previous?.episodes.some(ep => updates.has(ep.taskId))) return previous;
        return {
          ...previous,
          episodes: previous.episodes.map(ep => updates.has(ep.taskId)
            ? { ...ep, status: 'downloading', progress: updates.get(ep.taskId), retryAt: null } : ep),
        };
      });
    };
    const unsubscribe = ['onDownloadTaskAdded', 'onDownloadCompleted', 'onDownloadFailed', 'onDownloadStopped', 'onDownloadQueueChanged']
      .map(name => window.electronAPI[name]?.(() => { dirty = true; }));
    unsubscribe.push(window.electronAPI.onWatchHistoryUpdated?.(payload => {
      if (!payload?.playbackUpdated) dirty = true;
    }));
    unsubscribe.push(window.electronAPI.onDownloadProgress?.(data => {
      if (!data?.id) return;
      progressPatches.set(data.id, data.progress);
      if (!progressTimer) progressTimer = setTimeout(flushProgress, 200);
    }));
    const timer = setInterval(async () => {
      if (busy || !dirty) return;
      dirty = false;
      busy = true;
      const version = mediaVersion.current;
      const submitting = fallbackRef.current?.submitting;
      let d;
      try { d = await loadDetail(activeSeriesId); } catch (_) {} finally { busy = false; }
      if (!d) dirty = true;
      if (!d || !activeRef.current || version !== mediaVersion.current) return;
      const intent = fallbackRef.current;
      const recovery = intent && isCurrentFallback(intent) ? intent : null;
      const wf = stateRef.current.waitingFor ?? recovery?.vidIndex;
      if (wf != null) {
        const ep = d.episodes.find((e) => e.vid_index === wf);
        if (usableLocal(ep, String(activeSeriesId)) && (!recovery || ep.vid === recovery.vid)) {
          // 等待中的下一集下好了 -> 自动切过去
          setWaitingFor(null);
          const sameEpisode = wf === stateRef.current.currentIndex;
          const seekTo = recovery ? recovery.seekTo : sameEpisode ? currentPosition() : 0;
          resumeLocal(ep, seekTo, recovery ? recovery.autoplay : !sameEpisode || !loadedMediaRef.current?.element.paused);
        } else if (stateRef.current.waitingFor != null && !submitting && !recovery?.submitting
          && (!ep || ep.locked || (ep.status === 'failed' && !ep.retryAt) || ['stopped', 'cancelled', 'missing', 'completed'].includes(ep.status))) {
          setWaitingFor(null);
          fallbackRef.current = null;
          setPlaybackError(ep?.status === 'completed' ? localQualityError(ep, String(activeSeriesId)) || localPlaybackError(ep, String(activeSeriesId))
            : ep?.error || (ep?.status === 'stopped' || ep?.status === 'cancelled' ? '本集下载已停止，可在下载管理重试'
              : '本集下载失败或任务已移除，请在下载管理检查后重试'));
        }
      }
    }, 2000);
    return () => { clearInterval(timer); clearTimeout(progressTimer); unsubscribe.forEach(off => off?.()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackActive, activeSeriesId, waitingFor, loadDetail, currentPosition, isCurrentFallback, usableLocal, resumeLocal, localPlaybackError]);

  const episodes = detail ? detail.episodes : [];
  const groupKey = 'hongguo:episode-group:' + activeSeriesId;
  const [groupRevision, setGroupRevision] = useState(0);
  const [groupProgress, setGroupProgress] = useState('');
  const [groupEdit, setGroupEdit] = useState(null);
  const pendingGroupSeek = useRef(null);
  const watchedInGroup = useRef(new Map());
  const groupSize = useMemo(() => {
    if (immersive || mobile || !activeSeriesId) return 0;
    try {
      const n = Number(window.localStorage.getItem(groupKey));
      return Number.isSafeInteger(n) && n >= 2 ? n : 0;
    } catch { return 0; }
  }, [groupKey, groupRevision, immersive, mobile, activeSeriesId]);
  const draftSize = groupEdit?.key === groupKey ? groupEdit.value : String(groupSize || 10);
  const validSize = /^\d+$/.test(draftSize) && Number.isSafeInteger(Number(draftSize)) && Number(draftSize) >= 2;
  const grouping = useMemo(() => episodeGroups(episodes, groupSize, currentIndex), [episodes, groupSize, currentIndex]);
  const group = grouping?.active;
  const groupIdentity = JSON.stringify([activeSeriesId, groupSize, group?.number]);
  useEffect(() => {
    watchedInGroup.current.clear();
  }, [activeSeriesId, groupSize, autoDelete]);
  useEffect(() => { setGroupProgress(''); }, [activeSeriesId, groupSize, currentIndex, cacheNext, onlineQuality]);
  const changeGrouping = size => {
    try { window.localStorage.setItem(groupKey, String(size)); }
    catch { showToast('分组设置保存失败'); return; }
    clearTimeout(episodeClickTimer.current);
    releasePrefetch();
    releaseCompatPrefetch();
    setGroupEdit(null);
    setGroupRevision(v => v + 1);
  };
  const cacheWindow = grouping?.window || episodes;
  const prefetchCount = grouping ? cacheWindow.length : PREFETCH_AHEAD;
  const current = useMemo(
    () => episodes.find((e) => e.vid_index === currentIndex) || null,
    [episodes, currentIndex]
  );
  // The source sends the synopsis as the title of every episode.
  const titleIsSynopsis = !immersive && episodes.every(ep => ep.title === current?.title);

  useEffect(() => {
    onPlaybackStateChange?.({
      seriesId: activeSeriesId,
      seriesTitle: detail?.series_title || '',
      cover: detail?.cover || '',
      currentIndex,
      total: episodes.length,
      episodeId: current?.vid || '',
    });
  }, [activeSeriesId, current?.vid, currentIndex, detail?.cover, detail?.series_title, episodes.length, onPlaybackStateChange]);

  const movieScope = JSON.stringify([activeSeriesId, groupSize, onlineQuality, softwareDecode, bgCompatTranscode,
    seriesSkipSettings.intro, seriesSkipSettings.outro]);
  const allowMovie = !!(group && !softwareDecode && !seriesSkipSettings.intro && !seriesSkipSettings.outro
    && /^\d+$/.test(activeSeriesId) && window.electronAPI.prepareGroupMovie);
  const movie = playingMovie.current;
  const movieClip = movie?.clips.find(clip => clip.index === currentIndex);
  const [movieNotice, setMovieNotice] = useState('');
  const disposeMovie = useCallback(job => {
    if (!job || !moviePool.current.delete(job)) return;
    return window.electronAPI.releaseGroupMovie(job.id).catch(() => null);
  }, []);
  useEffect(() => () => {
    for (const job of moviePool.current) disposeMovie(job);
    movieNextCheck.current = 0;
  }, [movieScope, disposeMovie]);

  // Keep one active and one upcoming movie. Entries refer only to original
  // ids, current grants and the prefetch queue. The renderer sends no paths.
  const movieMatches = (job, target) => job.scope === movieScope && job.group === target?.number &&
    job.parts.every(part => target.playable.some(ep => ep.vid_index === part.index && String(ep.vid) === part.vid));
  const prepareMovie = (target, first, initial = false) => {
    if (!allowMovie || !target || !cacheNext || !first) return null;
    const start = target.playable.findIndex(ep => ep.vid_index === first);
    if (start < 0) return null;
    const members = target.playable.slice(start, start + 24);
    if (members.length < 2 || members.some(ep => !/^\d+$/.test(ep.vid))) return null;
    for (const job of moviePool.current) {
      if (movieMatches(job, target) && job.parts.some(p => p.index === first)) return job.promise;
      if (!job.clips) return null;
    }
    if (moviePool.current.size >= 2) return null;
    const parts = [];
    for (const ep of members) {
      const local = usableLocal(ep, String(activeSeriesId));
      const match = item => item.vidIndex === ep.vid_index && String(item.vid) === String(ep.vid);
      const pending = prefetchRef.current.find(match);
      const convert = compatPrefetchRef.current.find(match);
      if (!initial && (!local && !pending?.ready && !convert?.ready || convert && !convert.ready)) return null;
      parts.push({ index: ep.vid_index, vid: String(ep.vid), localUrl: local ? ep.fileUrl : undefined,
        quality: convert?.quality || pending?.playbackQuality || (local ? sourceQuality(onlineQuality) : playbackQualities(onlineQuality, activeSeriesId)[0]),
        compat: bgCompatTranscode, onlineId: pending?.requestId });
    }
    const job = { id: crypto.randomUUID(), group: target.number, scope: movieScope, parts };
    moviePool.current.add(job);
    setMovieNotice('正在拼接音画');
    job.promise = window.electronAPI.prepareGroupMovie({ seriesId: String(activeSeriesId), requestId: job.id, parts })
      .catch(() => null).then(result => {
        if (!moviePool.current.has(job)) return null;
        if (!result?.success || !result.url || result.clips?.length !== parts.length) {
          disposeMovie(job);
          movieNextCheck.current = Date.now() + (result?.waiting ? 1500 : 15000);
          setMovieNotice(result?.waiting ? '' : '已回退到分集播放');
          return null;
        }
        job.url = result.url;
        job.clips = result.clips.map((timing, i) => ({ ...timing, ...parts[i] }));
        setMovieNotice('连续音画已就绪');
        return job;
      });
    return job.promise;
  };

  const warmMovies = () => {
    if (!allowMovie || !cacheNext || Date.now() < movieNextCheck.current) return;
    movieNextCheck.current = Date.now() + 900;
    const after = grouping.groups.find(item => item.number > group.number && item.playable.length);
    for (const job of moviePool.current) {
      if (job === playingMovie.current) continue;
      if (!movieMatches(job, after) && (!movieMatches(job, group) || job.parts.at(-1).index <= currentIndex)) disposeMovie(job);
    }
    const end = movie?.clips.at(-1).index || currentIndex;
    const first = group.playable.find(ep => ep.vid_index > end);
    if (first && group.playable.at(-1) !== first) {
      prepareMovie(group, first.vid_index);
    } else if (after) prepareMovie(after, after.playable[0].vid_index);
  };

  const compatUrl = movieClip ? movie.url : current ? compatMap[current.vid_index] : null;
  const activeStreamExtension = activeSoftwareStreamExtension(softwareStreamExtension, compatUrl);
  const softwareStream = softwareDecode || !!activeStreamExtension;
  const VideoElement = softwareStream ? SoftwareVideo : 'video';
  const isOnlinePlaying = onlineVid && current && current.vid === onlineVid && onlineUrl;
  const needsCompat = !softwareDecode && autoCompat && onlineQuality === 'compat' && isOnlinePlaying && !compatUrl
    && isHevc(onlineRequestRef.current?.codec);
  const localFileUrl = mobile && !isOnlinePlaying && !compatUrl && usableLocal(current, String(activeSeriesId)) ? current.fileUrl : '';
  const [localPlayback, setLocalPlayback] = useState(null);
  useEffect(() => {
    if (!localFileUrl || !playbackRequested || !playbackActive) { setLocalPlayback(null); return; }
    let cancelled = false, playbackUrl;
    setLocalPlayback(null);
    window.electronAPI.openLocalPlayback(localFileUrl).then(result => {
      if (cancelled) { if (result?.url) window.electronAPI.releaseLocalPlayback(result.url); return; }
      if (!result?.success) { setPlaybackError(result?.error || '本机视频读取失败'); return; }
      playbackUrl = result.url;
      setLocalPlayback({ fileUrl: localFileUrl, url: playbackUrl });
    }).catch(() => { if (!cancelled) setPlaybackError('本机视频读取失败，请重试'); });
    return () => { cancelled = true; if (playbackUrl) window.electronAPI.releaseLocalPlayback(playbackUrl); };
  }, [localFileUrl, playbackRequested, playbackActive, playbackVersion]);
  const localUrl = mobile ? localPlayback?.fileUrl === localFileUrl ? localPlayback.url : '' : current?.fileUrl;
  const canPlay = !!(playbackRequested && !playbackError && !onlineProgress && !needsCompat && current && !current.locked && (compatUrl || usableLocal(current, String(activeSeriesId)) && localUrl || isOnlinePlaying));
  const playableSource = compatUrl || (isOnlinePlaying ? onlineUrl : localUrl) || '';
  // 原生全屏依附于 video 节点。准备下一集时保留结束帧，换源不换节点。
  if (canPlay) {
    const media = loadedMediaRef.current;
    if (lastVideoSrcRef.current !== playableSource && media?.version === mediaVersion.current
      && media.seriesId === activeSeriesId && media.vidIndex === currentIndex) {
      pendingSeekRef.current = currentPosition();
      pendingAutoplayRef.current = !media.element.paused;
      loadedMediaRef.current = null;
    }
    lastVideoSrcRef.current = playableSource;
  }
  const videoSrc = !playbackRequested || compatProgress ? '' : lastVideoSrcRef.current;

  const mediaSource = `${videoSrc}|${softwareStream ? `software:${activeStreamExtension || 'mp4'}` : 'native'}`;
  holdTransitionRef.current = automaticTransitionRef.current || holdingFrame || autoAdvancing;
  const holdSpeedVisible = holdSpeedActive && (canPlay || holdingFrame);
  useEffect(() => {
    if (!playbackRequested && !canPlay && !holdingFrame) setHoldSpeedActive(false);
  }, [playbackRequested, canPlay, holdingFrame]);
  useEffect(() => {
    onHoldSpeedChange?.(holdSpeedVisible);
  }, [holdSpeedVisible, onHoldSpeedChange]);
  useEffect(() => () => { onHoldSpeedChange?.(false); }, [onHoldSpeedChange]);
  useEffect(() => {
    if (!mobile || !playbackActive || !videoRef.current) return;
    return bindTouchHoldSpeed(videoRef.current, changePlaybackRate, () => preferredRateRef.current, isActive => {
      touchHoldActiveRef.current = isActive;
      setHoldSpeedActive(isActive || Boolean(fastForwardRef.current?.active));
      if (isActive) {
        setRateNotice(null);
        clearTimeout(rateNoticeTimer.current);
      }
    }, () => holdTransitionRef.current);
  }, [mobile, playbackActive, softwareStream, changePlaybackRate]);
  const danmakuSource = useDanmakuSource();
  const visualActive = canPlay && (active || floatingPlayer.floating);
  const danmakuActive = visualActive && showDanmakuControls && !(typeof danmakuCommunityEnabled === 'boolean' && !danmakuCommunityEnabled) && !(typeof pureWatchMode === 'boolean' && pureWatchMode);
  const commentDanmaku = useCommentDanmaku({ seriesId: activeSeriesId, episodeId: current?.vid, active: danmakuActive && danmakuSource === 'comments' });
  const officialDanmaku = useOfficialDanmaku({ seriesId: activeSeriesId, vid: current?.vid, active: danmakuActive && danmakuSource === 'official', preferences: commentDanmaku });
  const danmaku = { ...(danmakuSource === 'official' ? officialDanmaku : commentDanmaku), sourceKind: danmakuSource, setSource: writeDanmakuSource };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = volumeRef.current;
    v.muted = mutedRef.current;
    if (loading || !canPlay) return;
    const previous = lastLoadRef.current;
    lastLoadRef.current = { source: videoSrc, version: playbackVersion };
    const targetRate = isHoldSpeedEngaged() ? 2 : playbackRateRef.current;
    v.defaultPlaybackRate = targetRate;
    // 相同地址的显式重试不会触发 src 变更，用原生 load 重置媒体即可。
    if (previous?.source === videoSrc && previous.version !== playbackVersion) { v.src = videoSrc; v.load(); }
    v.playbackRate = targetRate;
  }, [loading, canPlay, videoSrc, playbackVersion, softwareStream]);

  useEffect(() => {
    const video = videoRef.current;
    setFrameWaiting(false);
    if (!holdingFrame || !video || loading || !canPlay) return;
    const version = playbackVersion;
    let cancelled = false, frame, paint;
    const reveal = () => {
      if (cancelled || version !== mediaVersion.current || loadedMediaRef.current?.version !== version
        || video.currentSrc !== videoSrc || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
      setHoldingFrame(false);
      return true;
    };
    // A paused frame may already have been submitted before the one-shot callback was registered.
    const decoded = () => {
      if (!video.requestVideoFrameCallback) { reveal(); return; }
      cancelAnimationFrame(paint);
      paint = requestAnimationFrame(() => { paint = requestAnimationFrame(reveal); });
    };
    if (video.requestVideoFrameCallback) {
      const onFrame = () => {
        if (cancelled || version !== mediaVersion.current) return;
        if (!reveal()) frame = video.requestVideoFrameCallback(onFrame);
      };
      frame = video.requestVideoFrameCallback(onFrame);
    } else reveal();
    video.addEventListener('loadeddata', decoded);
    video.addEventListener('seeked', decoded);
    decoded();
    const wait = setTimeout(() => { if (!cancelled) setFrameWaiting(true); }, 3000);
    return () => {
      cancelled = true;
      clearTimeout(wait);
      cancelAnimationFrame(paint);
      if (frame != null) video.cancelVideoFrameCallback?.(frame);
      video.removeEventListener('loadeddata', decoded);
      video.removeEventListener('seeked', decoded);
    };
  }, [holdingFrame, loading, canPlay, videoSrc, playbackVersion, softwareStream]);

  const playableCount = episodes.filter((e) => e.status === 'completed').length;

  const fallbackToSoftwareDecode = useCallback((vidIndex, reason) => {
    if (mobile || stateRef.current.softwareDecode) return false;
    const episodeKey = `${activeSeriesId}:${vidIndex}`;
    if (autoSoftwareFallbackRef.current === episodeKey) return false;
    autoSoftwareFallbackRef.current = episodeKey;
    pendingSeekRef.current = currentPosition();
    if (loadedMediaRef.current) pendingAutoplayRef.current = !loadedMediaRef.current.element.paused;
    else pendingAutoplayRef.current = true;
    persistPosition(true);
    holdVideoFrame();
    videoRef.current?.pause();
    loadedMediaRef.current = null;
    setCompatProgress(null);
    setDecodeFailed(false);
    setCompatError('');
    setPlaybackError('');
    setSoftwareDecode(true);
    showToast(reason || '当前环境无法正常渲染视频画面，已自动切换为软件解码播放');
    return true;
  }, [activeSeriesId, currentPosition, holdVideoFrame, mobile, persistPosition, showToast]);

  /** 转码当前集为 H.264 后播放（解决本机无法解码 HEVC 的黑屏问题） */
  const startCompatPlay = useCallback(
    async (vidIndex, force = false, manual = false) => {
      const ep = episodes.find((e) => e.vid_index === vidIndex);
      if (!ep || ep.locked) return;
      if (manual) autoCompatExhaustedRef.current = null;
      const request = { requestId: crypto.randomUUID(), seriesId: String(activeSeriesId), vidIndex,
        quality: onlineQualityRef.current?.playbackQuality || sourceQuality(onlineQuality), version: mediaVersion.current };
      if (compatRequestRef.current?.version === request.version && compatRequestRef.current?.vidIndex === vidIndex) return;
      const prefetchedCompat = !force
        ? compatPrefetchRef.current.find(item => item.seriesId === request.seriesId && Number(item.vidIndex) === Number(vidIndex)
          && item.quality === request.quality && (!ep.vid || item.vid === ep.vid)) || null
        : null;
      if (prefetchedCompat) {
        compatPrefetchRef.current = compatPrefetchRef.current.filter(item => item !== prefetchedCompat);
        request.requestId = prefetchedCompat.requestId;
      }
      autoCompatAttemptRef.current = { version: request.version, force };
      pendingSeekRef.current = currentPosition();
      if (loadedMediaRef.current) pendingAutoplayRef.current = !loadedMediaRef.current.element.paused;
      fallbackRef.current = null;
      setWaitingFor(null);
      setPlaybackError('');
      persistPosition(true);
      holdVideoFrame();
      videoRef.current?.pause();
      loadedMediaRef.current = null;
      // Windows must release the failed cache before FFmpeg replaces it. Keep the fullscreen node.
      videoRef.current?.removeAttribute('src');
      videoRef.current?.load();
      compatRequestRef.current = request;
      setCompatError('');
      const prefetchedReady = prefetchedCompat?.ready === true && !!prefetchedCompat.url;
      if (prefetchedCompat && !prefetchedReady) {
        window.electronAPI.promoteTranscodeForPlayback?.({ requestId: request.requestId }).catch(() => {});
      }
      setCompatProgress(prefetchedReady ? null : { vidIndex, percent: 0 });
      try {
        const res = prefetchedCompat
          ? await prefetchedCompat.promise
          : await window.electronAPI.transcodeForPlayback({
              requestId: request.requestId,
              seriesId: activeSeriesId,
              vidIndex,
              vid: ep.vid,
              contentType: ep.content_type || '',
              quality: request.quality,
              filePath: onlineSourceRef.current === `${activeSeriesId}:${vidIndex}` ? null : ep.savePath || null,
              force,
            });
        if (compatRequestRef.current !== request || request.version !== mediaVersion.current) return;
        compatRequestRef.current = null;
        if (res && res.success) {
          loadedMediaRef.current = null;
          // A fast same-URL result can be batched with the loading state; restore the DOM source explicitly.
          if (videoRef.current) { videoRef.current.src = res.url; videoRef.current.load(); }
          setCompatMap((prev) => ({ ...prev, [vidIndex]: res.url }));
          setDecodeFailed(false);
          setCompatProgress(null);
          showToast(res.cached ? '已切换为兼容格式播放' : `已转码为兼容格式（用时 ${res.elapsed}s），开始播放`);
          window.electronAPI.compatCacheStatus().then((r) => {
            if (r && r.success) setCompatCache({ files: r.files, bytes: r.bytes });
          });
        } else {
          setCompatProgress(null);
          if (res?.code === 'MEDIA_TOO_LARGE') showToast(res.error);
          if (!res?.cancelled && (res?.code === 'LOCAL_MEDIA_TOOL_ERROR'
            || /未找到 ffmpeg|ffmpeg 退出码|无法启动|软件转码失败|转码产物校验未通过/i.test(String(res?.error || '')))
            && fallbackToSoftwareDecode(vidIndex, '转码工具在当前环境不可用，已自动切换为软件解码播放')) {
            return;
          }
          if (autoCompat && !res?.cancelled && reconnectOnce()) return;
          const message = (res && res.error) || '转码失败';
          if (!res?.cancelled && onlineSourceRef.current === `${activeSeriesId}:${vidIndex}`) {
            await recoverOnlineFailure(ep, message);
            return;
          }
          setDecodeFailed(true);
          setCompatError(message);
          showToast(message);
        }
      } catch (e) {
        if (compatRequestRef.current !== request || request.version !== mediaVersion.current) return;
        compatRequestRef.current = null;
        setCompatProgress(null);
        if (autoCompat && reconnectOnceRef.current()) return;
        if (onlineSourceRef.current === `${activeSeriesId}:${vidIndex}`) {
          await recoverOnlineFailure(ep, '转码异常: ' + e.message);
          return;
        }
        setDecodeFailed(true);
        setCompatError('转码异常: ' + e.message);
        showToast('转码异常: ' + e.message);
      }
    },
    [episodes, activeSeriesId, onlineQuality, autoCompat, showToast, currentPosition, persistPosition, holdVideoFrame, recoverOnlineFailure, fallbackToSoftwareDecode]
  );

  const tryAutoCompat = useCallback((vidIndex, { blackScreen = false } = {}) => {
    if (!autoCompat) return;
    const episodeKey = `${activeSeriesId}:${vidIndex}`;
    const allowAutoSoftwareFallback = blackScreen || window.electronAPI?.platform === 'linux';
    if (autoCompatExhaustedRef.current === episodeKey) {
      if (allowAutoSoftwareFallback && fallbackToSoftwareDecode(vidIndex)) return;
      setDecodeFailed(true);
      setCompatError('兼容转码后仍无法播放，建议开启“软件解码”或手动切换画质');
      return;
    }
    const force = !!compatMap[vidIndex];
    const attempt = autoCompatAttemptRef.current;
    if (attempt?.version === mediaVersion.current && (!force || attempt.force)) {
      if (stateRef.current.onlineQuality === 'auto' && reconnectOnceRef.current()) return;
      if (attempt.force) {
        autoCompatExhaustedRef.current = episodeKey;
        if (allowAutoSoftwareFallback && fallbackToSoftwareDecode(vidIndex)) return;
        setDecodeFailed(true);
        setCompatError('兼容转码后仍无法播放，建议开启“软件解码”或手动切换画质');
      }
      return;
    }
    startCompatPlay(vidIndex, force);
  }, [activeSeriesId, autoCompat, compatMap, startCompatPlay, fallbackToSoftwareDecode]);

  useEffect(() => {
    if (needsCompat && playbackRequested && !playbackError && !onlineProgress) tryAutoCompat(currentIndex);
  }, [needsCompat, playbackRequested, playbackError, onlineProgress, currentIndex, tryAutoCompat]);

  const clearCompatCache = async () => {
    compatCacheRevision.current++;
    releaseCompatPrefetch();
    const affected = !!compatMap[currentIndex] || !!compatRequestRef.current;
    if (affected) stopPlayback('兼容播放已停止，可重试本集继续观看');
    try {
      const r = await window.electronAPI.clearCompatCache();
      if (!r?.success) { showToast(r?.error || '清理转码缓存失败'); return; }
      setCompatMap({});
      setCompatCache({ files: 0, bytes: 0 });
      showToast(r.count > 0 ? `已清理转码缓存，释放 ${fmtSize(r.freed)}` : '转码缓存已是空的');
    } catch (e) { showToast('清理转码缓存失败: ' + e.message); }
  };

  const reportHardwareDecodeFailure = useCallback(() => {
    if (softwareDecode || compatUrl || !isOnlinePlaying || !isHevc(onlineRequestRef.current?.codec)
      || playbackGpuRef.current?.videoDecode !== 'unavailable') return false;
    setHardwareDecodeFailure({ version: playbackVersion, source: videoSrc });
    return true;
  }, [softwareDecode, compatUrl, isOnlinePlaying, playbackVersion, videoSrc]);

  const showHardwareDecodeFailure = hardwareDecodeFailure?.version === playbackVersion
    && hardwareDecodeFailure.source === videoSrc;

  // 播放中若始终解不出画面（videoWidth 一直为 0），判定为解码不兼容。
  // 必须定义在早返回之前 —— hooks 不能出现在条件分支之后。
  const handlePlaying = useCallback((event) => {
    automaticTransitionRef.current = false;
    const media = loadedMediaRef.current;
    const element = event.currentTarget;
    if (!activeRef.current || element.paused || media?.version !== mediaVersion.current || media.element !== element) return;
    if (isHoldSpeedEngaged() && (element.playbackRate !== 2 || element.defaultPlaybackRate !== 2)) {
      element.defaultPlaybackRate = 2;
      element.playbackRate = 2;
    }
    // 先记录“这一集真的播起来了”，不要因为 canPlay/playbackVersion 的 React 状态晚一拍
    // 就永久跳过预取和断点保存；下面的解码判定仍要求状态已经对齐。
    if (media.online) requestMediaSync(media);
    if (!media.played) {
      media.played = true;
      persistPosition(true);
    }
    if (playbackVersion !== mediaVersion.current || !canPlay) return;
    if (element.currentSrc && videoSrc && element.currentSrc !== videoSrc) return;
    setAutoAdvancing(false);
    setDecodeFailed(false);
    setHardwareDecodeFailure(null);
    setMediaBuffering(false);
    const idx = currentIndex;
    const version = mediaVersion.current;
    clearTimeout(decodeTimer.current);
    decodeTimer.current = setTimeout(() => {
      if (version !== mediaVersion.current) return;
      const v = videoRef.current;
      if (!v || v.paused) return;
      const noDimensions = v.videoWidth === 0 && v.currentTime > 0.3;
      const noRenderedFrames = !stateRef.current.softwareDecode && !softwareStream
        && v.readyState >= 2 && v.currentTime > 1.5
        && typeof v.getVideoPlaybackQuality === 'function'
        && Number(v.getVideoPlaybackQuality()?.totalVideoFrames) === 0;
      if (noDimensions || noRenderedFrames) {
        setDecodeFailed(true);
        if (!reportHardwareDecodeFailure()) tryAutoCompat(idx, { blackScreen: true });
      }
    }, 2600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, tryAutoCompat, playbackVersion, canPlay, videoSrc, isOnlinePlaying, persistPosition, reportHardwareDecodeFailure]);

  /**
   * 在线播放：明文片源按需加载，加密片源准备后返回播放地址。
   * 不占用下载目录；加密片源的准备文件会自动清理。
   */
  const startOnlinePlay = useCallback(
    async (vidIndex, resumeAt, force = false, autoplay = true, qualityIndex = 0) => {
      const ep = episodes.find((e) => e.vid_index === vidIndex);
      if (ep?.locked) { showToast('这一集需在来源平台解锁'); return; }
      if (!ep || !ep.vid) {
        showToast('这一集暂时无法播放，请重新获取剧集后重试');
        return;
      }
      const quality = stateRef.current.onlineQuality;
      const qualities = playbackQualities(quality, activeSeriesId);
      onlineSourceRef.current = `${activeSeriesId}:${vidIndex}`;
      const seekTo = resumeAt ?? (vidIndex === stateRef.current.currentIndex ? currentPosition() : 0);
      const prefetched = force === false
        ? prefetchRef.current.find(item => item.vid === ep.vid && item.seriesId === activeSeriesId && item.quality === quality) || null
        : null;
      if (prefetched) prefetchFailureRef.current.delete(prefetchKey(activeSeriesId, prefetched.vid, prefetched.quality));
      if (force) {
        releasePrefetch();
        releaseCompatPrefetch();
      } else {
        // 跳到更远的集数时，目标集之前或不同清晰度的旧预取立即释放；
        // 目标集之后且同剧同清晰度的预取继续保留，切过去后可直接复用。
        prunePrefetchAfter(activeSeriesId, vidIndex, quality, prefetched);
      }
      const compatQuality = prefetched?.playbackQuality || (quality === 'compat' ? sourceQuality(quality) : qualities[qualityIndex] || 'auto');
      const readyCompat = !force && !mobile && stateRef.current.bgCompatTranscode && !stateRef.current.softwareDecode
        ? compatPrefetchRef.current.find(item => item.seriesId === String(activeSeriesId) && Number(item.vidIndex) === Number(vidIndex)
          && item.quality === compatQuality && item.ready && item.url && (!ep.vid || item.vid === ep.vid)) || null
        : null;
      if (!force) pruneCompatPrefetchAfter(activeSeriesId, vidIndex, compatQuality, readyCompat);
      if (readyCompat) {
        if (prefetched) releasePrefetchRequest(prefetched);
        resetPlayback(autoplay, true);
        pendingSeekRef.current = seekTo;
        setCurrentIndex(vidIndex);
        setWaitingFor(null);
        setCompatMap(prev => ({ ...prev, [vidIndex]: readyCompat.url }));
        onlineRecoveryPlayedRef.current = `${activeSeriesId}:${vidIndex}`;
        showToast('已使用后台预转码格式秒播');
        return;
      }
      resetPlayback(autoplay, force === false);
      setCompatMap(prev => { const next = { ...prev }; delete next[vidIndex]; return next; });
      const request = prefetched || { requestId: crypto.randomUUID(), vid: ep.vid,
        contentType: ep.content_type || '', qualityIndex, playbackQuality: qualities[qualityIndex] };
      onlineRequestRef.current = request;
      pendingSeekRef.current = seekTo;
      setCurrentIndex(vidIndex);
      setWaitingFor(null);
      const prefetchedReady = prefetched?.ready === true;
      if (prefetched && !prefetchedReady) window.electronAPI.promoteOnlinePlay({ requestId: request.requestId }).catch(() => {});
      let usedPrefetch = !!prefetched;
      setOnlineProgress(prefetchedReady ? null : { vid: ep.vid, percent: 0, phase: 'preparing' });
      setOnlineVid(ep.vid);
      setOnlineUrl('');
      try {
        const revision = prefetched ? request.cacheRevision : compatCacheRevision.current;
        const lookup = !force && !prefetched && probeCompatCache(stateRef.current, mobile, activeSeriesId, ep, compatQuality);
        let res = prefetched ? await prefetched.promise : lookup ? await lookup : null;
        if (onlineRequestRef.current !== request) return;
        if (res?.diskCompat) {
          if (revision === compatCacheRevision.current && (!prefetched || request.vidIndex === vidIndex)
            && stateRef.current.bgCompatTranscode && !stateRef.current.softwareDecode) {
            if (!prefetched && !force && allowMovie && cacheNext && group?.playable.some(part => part.vid_index === vidIndex)) {
              const ready = await prepareMovie(group, vidIndex, true);
              if (onlineRequestRef.current !== request) return;
              if (ready && moviePool.current.has(ready)) playingMovie.current = ready;
            }
            request.diskCompat = true;
            onlineQualityRef.current = request;
            onlineRecoveryPlayedRef.current = `${activeSeriesId}:${vidIndex}`;
            setOnlineProgress(null);
            setOnlineVid(null);
            setCompatMap(prev => ({ ...prev, [vidIndex]: res.url }));
            showToast('已使用本地转码缓存');
            return;
          }
          res = null;
          usedPrefetch = false;
        }
        const firstQuality = usedPrefetch && qualities.length > 1 ? request.qualityIndex + 1 : qualityIndex;
        for (let index = firstQuality; !res?.success && !stopsQualityFallback(res) && index < qualities.length; index++) {
          usedPrefetch = false;
          request.qualityIndex = index;
          request.playbackQuality = qualities[index];
          setOnlineProgress({ vid: ep.vid, percent: 0, phase: 'preparing' });
          try {
            res = await window.electronAPI.prepareOnlinePlay({
              requestId: request.requestId, vid: ep.vid, seriesId: activeSeriesId, vidIndex,
              contentType: request.contentType || ep.content_type || '',
              quality: qualities[index], allowLowerQuality: stateRef.current.onlineQuality === 'auto',
              preferH264: stateRef.current.onlineQuality === 'compat', force,
            });
          } catch (error) { res = { success: false, error: error?.message || String(error), code: error?.code }; }
          if (onlineRequestRef.current !== request) break;
          if (!res?.success && !stopsQualityFallback(res) && index + 1 < qualities.length) {
            showToast(`${qualities[index].toUpperCase()} 暂不可用，正在尝试${qualities[index + 1] === 'auto' ? '兼容片源' : qualities[index + 1].toUpperCase()}`);
          }
        }
        if (onlineRequestRef.current !== request) {
          window.electronAPI.releaseOnlinePlay({ requestId: request.requestId, streamId: res?.streamId }).catch(() => {});
          return;
        }
        if (!res || !res.success) {
          if (res?.code === 'MEDIA_TOO_LARGE') showToast(res.error);
          await recoverOnlineFailure(ep, (res && res.error) || '在线播放准备失败');
          return;
        }
        request.streamId = res.streamId;
        request.codec = res.codec;
        request.prepared = true;
        request.extension = res.stream ? res.extension || 'mp4' : '';
        // Compatibility playback releases the stream, but still owns its quality recovery step.
        onlineQualityRef.current = request;
        if (!usedPrefetch && !res.cached && !res.stream) setMediaBuffering(true);
        if (res.playSource === 'web') showToast('App 片源暂时异常，已临时回退到官网 360P 兜底片源（可稍后重试恢复高清）');
        setOnlineUrl(res.url);
        setSoftwareStreamExtension(request.extension);
        onlineRecoveryPlayedRef.current = `${activeSeriesId}:${vidIndex}`;
        setOnlineProgress(null);
        // Playback cache changes do not need a synchronous scan of all download directories.
        refreshOnlineCacheInfo();
      } catch (e) {
        if (onlineRequestRef.current !== request) return;
        await recoverOnlineFailure(ep, '在线播放失败: ' + e.message);
      }
    },
    [episodes, activeSeriesId, showToast, refreshOnlineCacheInfo, resetPlayback, releaseOnline, currentPosition, recoverOnlineFailure, prunePrefetchAfter, releasePrefetchRequest, releaseCompatPrefetch, pruneCompatPrefetchAfter, mobile, immersive, movieScope, group, cacheNext]
  );

  function reconnectOnce() {
    const key = `${activeSeriesId}:${currentIndex}`;
    if (stateRef.current.onlineQuality === 'auto' && !/^(xifan|hema|reelshort|dramabox|custom):/.test(activeSeriesId)
      && onlineSourceRef.current === key) {
      const next = (onlineQualityRef.current?.qualityIndex ?? 0) + 1;
      if (!current?.vid || current.locked || next >= AUTO_ONLINE_QUALITIES.length) return false;
      showToast(`正在自动切换到${AUTO_ONLINE_QUALITIES[next] === 'auto' ? '兼容片源' : AUTO_ONLINE_QUALITIES[next].toUpperCase()}…`);
      startOnlinePlay(currentIndex, currentPosition(), true,
        loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current, next);
      return true;
    }
    if (!current?.vid || current.locked || reconnectAttemptRef.current === key) return false;
    reconnectAttemptRef.current = key;
    if (onlineSourceRef.current !== key && current.status === 'completed') rejectedLocalRef.current = localMediaKey(String(activeSeriesId), current);
    showToast('正在重新获取本集片源…');
    startOnlinePlay(currentIndex, currentPosition(), true, loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current);
    return true;
  }
  reconnectOnceRef.current = reconnectOnce;

  // 切集
  const goToEpisode = useCallback(
    (vidIndex, resumeAt, autoplay = true, automatic = false) => {
      const ep = episodes.find((e) => e.vid_index === vidIndex);
      if (!ep || ep.locked) return;
      setNextSeasonPrompt(null);
      automaticTransitionRef.current = automatic;
      completionHandledRef.current = '';
      grantedLocalRef.current = null;
      prefetchRejectedRef.current = false;
      fallbackAttemptRef.current = null;
      reconnectAttemptRef.current = null;
      autoCompatExhaustedRef.current = null;
      const targetGroup = grouping?.groups.find(item => item.playable.includes(ep));
      const ready = allowMovie && [...moviePool.current].find(job => job.clips && movieMatches(job, targetGroup)
        && job.clips.some(clip => clip.index === vidIndex));
      if (ready) {
        const clip = ready.clips.find(part => part.index === vidIndex);
        const seek = Math.min(clip.duration - .01, Math.max(0, resumeAt || 0));
        if (ready === playingMovie.current && videoRef.current?.readyState && !videoRef.current.ended) {
          if (loadedMediaRef.current) loadedMediaRef.current.jumping = true;
          videoRef.current.currentTime = clip.start + seek;
          if (autoplay) videoRef.current.play().catch(() => {});
          setAutoAdvancing(false);
          return;
        }
        resetPlayback(autoplay, true);
        playingMovie.current = ready;
        prunePrefetchAfter(activeSeriesId, vidIndex, onlineQuality);
        pruneCompatPrefetchAfter(activeSeriesId, vidIndex, clip.quality);
        pendingSeekRef.current = seek;
        setCurrentIndex(vidIndex);
        setWaitingFor(null);
        return;
      }
      if (!usableLocal(ep, String(activeSeriesId))) {
        startOnlinePlay(vidIndex, resumeAt, false, autoplay);
        return;
      }
      onlineSourceRef.current = null;
      const seekTo = resumeAt ?? (vidIndex === stateRef.current.currentIndex ? currentPosition() : 0);
      const localCompatQuality = sourceQuality(onlineQuality);
      const readyLocalCompat = !mobile && stateRef.current.bgCompatTranscode && !stateRef.current.softwareDecode
        ? compatPrefetchRef.current.find(item => item.seriesId === String(activeSeriesId) && Number(item.vidIndex) === Number(vidIndex)
          && item.quality === localCompatQuality && (!ep.vid || String(item.vid || '') === String(ep.vid))
          && item.ready && item.url) || null
        : null;
      resetPlayback(autoplay, true);
      prunePrefetchAfter(activeSeriesId, vidIndex, onlineQuality);
      pruneCompatPrefetchAfter(activeSeriesId, vidIndex, localCompatQuality, readyLocalCompat);
      setCurrentIndex(vidIndex);
      setWaitingFor(null);
      pendingSeekRef.current = seekTo;
      if (readyLocalCompat) {
        setCompatMap(prev => ({ ...prev, [vidIndex]: readyLocalCompat.url }));
      }
    },
    [episodes, activeSeriesId, resetPlayback, startOnlinePlay, currentPosition, usableLocal, prunePrefetchAfter, pruneCompatPrefetchAfter, onlineQuality, mobile, grouping, movieScope]
  );

  useEffect(() => {
    if (movie && (!allowMovie || !movieMatches(movie, group))) {
      const at = currentPosition();
      const playing = !videoRef.current?.paused;
      playingMovie.current = null;
      disposeMovie(movie);
      goToEpisode(currentIndex, at, playing);
    }
    for (const job of moviePool.current) {
      if (job !== playingMovie.current && (!cacheNext || !playbackRequested || job.clips && job.parts.at(-1).index < currentIndex)) disposeMovie(job);
    }
  }, [movie, movieScope, group, currentIndex, cacheNext, playbackRequested, goToEpisode, disposeMovie, currentPosition]);

  const retryPlayback = async (autoplay = loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current) => {
    const version = mediaVersion.current, selection = selectionVersion.current, navigation = navigationVersion.current;
    const seekTo = currentPosition();
    let data;
    try { data = await loadDetail(activeSeriesId); } catch (_) {}
    if (!activeRef.current || navigation !== navigationVersion.current || version !== mediaVersion.current || selection !== selectionVersion.current) return;
    prefetchRejectedRef.current = false;
    const latest = data?.episodes.find(ep => ep.vid_index === currentIndex && ep.vid === current?.vid);
    const onlineRecovery = onlineSourceRef.current === `${activeSeriesId}:${currentIndex}`;
    const keepPlayedOnline = onlineRecoveryPlayedRef.current === `${activeSeriesId}:${currentIndex}`;
    if (!keepPlayedOnline && usableLocal(latest, String(activeSeriesId), true)) {
      rejectedLocalRef.current = null;
      fallbackAttemptRef.current = null;
      reconnectAttemptRef.current = null;
      autoCompatExhaustedRef.current = null;
      resumeLocal(latest, seekTo, autoplay);
      return;
    }
    if (!keepPlayedOnline && latest?.status === 'completed' && !latest.locked) {
      setPlaybackError(localQualityError(latest, String(activeSeriesId)) || localPlaybackError(latest, String(activeSeriesId)));
      return;
    }
    setCompatMap(prev => { const next = { ...prev }; delete next[currentIndex]; return next; });
    if (onlineRecovery || keepPlayedOnline || current?.status !== 'completed') {
      fallbackAttemptRef.current = null;
      reconnectAttemptRef.current = null;
      autoCompatExhaustedRef.current = null;
      startOnlinePlay(currentIndex, currentPosition(), true, autoplay);
    } else goToEpisode(currentIndex, currentPosition(), autoplay);
  };
  const retryUserPlayback = () => retryPlayback(retryAutoplayRef.current);

  const changeOnlineQuality = (quality) => {
    if (!ONLINE_QUALITY_OPTIONS.includes(quality) || !supportsOnlineQuality) return;
    onlineQualityVersion.current++;
    grantedLocalRef.current = null;
    prefetchRejectedRef.current = false;
    const seekTo = currentPosition();
    const autoplay = loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current;
    setOnlineQualityChoice(quality);
    stateRef.current.onlineQuality = quality;
    try { window.localStorage.setItem('hongguo:online-quality', quality); } catch { showToast('本次清晰度已切换，但未能保存'); }
    fallbackAttemptRef.current = null;
    reconnectAttemptRef.current = null;
    autoCompatExhaustedRef.current = null;
    setCompatMap({});
    releaseCompatPrefetch();
    if (playbackRequested && current && !current.locked) startOnlinePlay(currentIndex, seekTo, true, autoplay);
  };

  const chooseLocalPlayback = async () => {
    const seriesId = String(activeSeriesId), key = localMediaKey(seriesId, current);
    if (mobile || !playbackError || seriesId !== selectedSeriesRef.current || currentIndex !== stateRef.current.currentIndex
      || fallbackRef.current?.submitting || !canChooseLocal(current, seriesId)) return;
    const version = mediaVersion.current, selection = selectionVersion.current, navigation = navigationVersion.current;
    const qualityVersion = onlineQualityVersion.current;
    const seekTo = currentPosition();
    const autoplay = loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current;
    const data = await loadDetail(seriesId);
    if (!activeRef.current || navigation !== navigationVersion.current || version !== mediaVersion.current || selection !== selectionVersion.current
      || qualityVersion !== onlineQualityVersion.current) return;
    const latest = data?.episodes.find(ep => ep.vid_index === currentIndex && ep.vid === current?.vid);
    if (String(data?.series_id) !== seriesId || !canChooseLocal(latest, seriesId) || localMediaKey(seriesId, latest) !== key) {
      showToast('本地文件状态已变化，请重新选择');
      return;
    }
    resumeLocal(latest, seekTo, autoplay);
    // 用户只授权当前登记文件，不改变固定画质偏好，也不解除坏文件拒用。
    grantedLocalRef.current = key;
    showToast('已选择播放本集已有本地文件，在线播放清晰度设置不变');
  };

  // 找下一集（按集号顺序）
  const findNext = useCallback(
    (fromIndex) => {
      const idx = episodes.findIndex((e) => Number(e.vid_index) === Number(fromIndex));
      if (idx === -1 || idx + 1 >= episodes.length) return null;
      return episodes.slice(idx + 1).find((ep) => !ep.locked) || null;
    },
    [episodes]
  );
  const findPrev = useCallback(
    (fromIndex) => {
      const idx = episodes.findIndex((e) => Number(e.vid_index) === Number(fromIndex));
      if (idx <= 0) return null;
      return episodes.slice(0, idx).reverse().find((ep) => !ep.locked) || null;
    },
    [episodes]
  );

  const nextSelection = grouping ? () => grouping.next : findNext;
  const prevSelection = grouping ? () => grouping.previous : findPrev;
  const nextForPlayback = useCallback(index => {
    const next = findNext(index);
    return (immersive || autoNext) || group?.playable.includes(next) ? next : null;
  }, [findNext, autoNext, group, immersive]);
  const seekInGroup = (ep, fraction) => {
    if (!group?.playable.includes(ep)) return;
    const video = videoRef.current;
    const part = Math.max(0, Math.min(1, fraction));
    const clip = playingMovie.current?.clips.find(item => item.index === ep.vid_index);
    if (clip && video) {
      if (loadedMediaRef.current) loadedMediaRef.current.jumping = true;
      video.currentTime = clip.start + Math.min(clip.duration - .01, clip.duration * part);
      return;
    }
    if (ep.vid_index === currentIndex) {
      if (Number.isFinite(video?.duration)) video.currentTime = Math.min(video.duration - 0.01, video.duration * part);
      return;
    }
    goToEpisode(ep.vid_index, 0, !video?.paused);
    pendingGroupSeek.current = { version: mediaVersion.current, index: ep.vid_index, part };
  };
  const navigateEpisodeBy = useCallback(delta => {
    const target = Number(delta) < 0 ? prevSelection(currentIndex) : nextSelection(currentIndex);
    if (!target) return false;
    goToEpisode(target.vid_index);
    return true;
  }, [currentIndex, nextSelection, prevSelection, goToEpisode]);

  useEffect(() => {
    if (!episodeNavigatorRef) return undefined;
    episodeNavigatorRef.current = navigateEpisodeBy;
    return () => { episodeNavigatorRef.current = null; };
  }, [episodeNavigatorRef, navigateEpisodeBy]);

  // 分组只改变预取范围，仍按原集号校验、限流与释放。
  const prefetchCandidates = useCallback((fromIndex, count = prefetchCount) => {
    const start = cacheWindow.findIndex((episode) => episode.vid_index === fromIndex);
    if (start === -1) return [];
    const result = [];
    for (let index = start + 1; index < cacheWindow.length && result.length < count; index += 1) {
      const episode = cacheWindow[index];
      if (episode?.locked || String(episode?.vid || '') === '' || usableLocal(episode, String(activeSeriesId))) continue;
      result.push(episode);
    }
    return result;
  }, [cacheWindow, prefetchCount, activeSeriesId, usableLocal]);

  const scheduleCompatPrefetch = useCallback((episode, quality, filePath = null) => {
    if (mobile || !stateRef.current.bgCompatTranscode || stateRef.current.softwareDecode || !stateRef.current.cacheNext) return;
    if (!episode || episode.locked || !activeSeriesId || !window.electronAPI.transcodeForPlayback) return;
    const seriesId = String(activeSeriesId);
    const vidIndex = episode.vid_index;
    const normalizedQuality = sourceQuality(quality);
    if (compatMap[vidIndex]) return;
    const key = compatPrefetchKey(seriesId, episode.vid, vidIndex, normalizedQuality);
    if (compatPrefetchRef.current.some(item => compatPrefetchKey(item.seriesId, item.vid, item.vidIndex, item.quality) === key)) return;
    const failedAt = compatPrefetchFailureRef.current.get(key);
    if (failedAt && Date.now() - failedAt < PREFETCH_RETRY_MS) return;
    const request = {
      requestId: crypto.randomUUID(),
      seriesId,
      vidIndex,
      vid: episode.vid || '',
      quality: normalizedQuality,
      filePath: filePath || null,
      ready: false,
      url: '',
    };
    compatPrefetchRef.current = [...compatPrefetchRef.current, request];
    request.promise = window.electronAPI.transcodeForPlayback({
      requestId: request.requestId,
      seriesId: request.seriesId,
      vidIndex: request.vidIndex,
      vid: request.vid,
      contentType: episode.content_type || '',
      quality: request.quality,
      filePath: request.filePath,
      prefetch: true,
    }).catch(error => ({ success: false, error: error?.message || String(error) })).then(result => {
      if (result?.success && result.url) {
        request.ready = true;
        request.url = result.url;
        compatPrefetchFailureRef.current.delete(key);
        if (mountedRef.current && selectedSeriesRef.current === seriesId && compatPrefetchRef.current.includes(request)) {
          setBgCompatReady(prev => ({ ...prev, [vidIndex]: true }));
          window.electronAPI.compatCacheStatus?.().then(cache => {
            if (mountedRef.current && cache?.success) setCompatCache({ files: cache.files, bytes: cache.bytes });
          }).catch(() => {});
        }
      } else {
        const index = compatPrefetchRef.current.indexOf(request);
        if (index >= 0) compatPrefetchRef.current.splice(index, 1);
        if (!result?.cancelled) compatPrefetchFailureRef.current.set(key, Date.now());
      }
      return result;
    });
  }, [mobile, activeSeriesId, compatMap]);

  // A natural chapter boundary updates history and the picker only. Seeking
  // across chapters never records the skipped chapters as watched.
  const syncMovieChapter = (video, seeking = false) => {
    const job = playingMovie.current;
    const media = loadedMediaRef.current;
    if (!job || !media?.clip || media.element !== video || media.version !== mediaVersion.current
      || video.currentSrc !== job.url || !group) return false;
    const clip = job.clips.findLast(item => item.start <= video.currentTime + 0.00001) || job.clips[0];
    if (clip === media.clip) return false;
    const continuous = !seeking && !video.seeking && !media.jumping && media.played &&
      job.clips.indexOf(clip) === job.clips.indexOf(media.clip) + 1;
    if (continuous) {
      persistPosition(true, true);
      if (autoDelete) {
        const seen = watchedInGroup.current.get(groupIdentity) || new Map();
        const old = group.playable.find(ep => ep.vid_index === media.vidIndex);
        if (old) seen.set(media.vidIndex, old.vid);
        watchedInGroup.current.set(groupIdentity, seen);
      }
    }
    loadedMediaRef.current = { ...media, clip, vidIndex: clip.index, online: !clip.localUrl,
      played: !video.paused, pendingSync: null, lastReported: undefined, lastSyncAt: 0, syncPromise: null };
    lastSavedRef.current = 0;
    setCurrentIndex(clip.index);
    if (!video.paused) persistPosition(true);
    return true;
  };

  const prepareNextEpisode = (event) => {
    const video = event.currentTarget;
    const media = loadedMediaRef.current;
    // 这里只依赖当前元素和版本；media.played 可能因 playing 事件的 React 状态晚一拍而
    // 还没置位，不能让它永久挡住后续分集预取。
    if (canPlay === false || video.paused || media?.version !== mediaVersion.current || media.element !== video) return;
    if (syncMovieChapter(video)) return;
    if (shouldTriggerSeriesOutro(media, video.currentTime, video.duration, completionHandledRef.current)) {
      media.outroTriggered = true;
      video.pause();
      video.currentTime = Math.max(0, video.duration - 0.1);
      handleEnded();
      return;
    }
    // 悬浮窗播放时主窗口定时器可能被 Chromium 后台节流，借由视频自身的 timeupdate 维持本地进度刷新。
    persistPosition(false);
    if (cacheNext === false || prefetchRejectedRef.current) return;
    warmMovies();
    const covered = new Set(movie?.clips.map(clip => clip.index));
    const targets = prefetchCandidates(currentIndex).filter(ep => !covered.has(ep.vid_index));
    const desired = new Set(targets.map(episode => prefetchKey(activeSeriesId, episode.vid, onlineQuality)));
    const kept = [];
    for (const request of prefetchRef.current) {
      if (desired.has(prefetchKey(request.seriesId, request.vid, request.quality))) kept.push(request);
      else releasePrefetchRequest(request);
    }
    prefetchRef.current = kept;
    let slots = 2 - kept.filter(request => !request.ready).length;
    const queuedBytes = kept.reduce((total, item) => total + (item.bytes || 0), 0);
    let ordered = targets;
    if (group) {
      // Interleave local conversions and network requests in playback order.
      ordered = cacheWindow.slice(cacheWindow.findIndex(ep => ep.vid_index === currentIndex) + 1).filter(ep => !ep.locked && !covered.has(ep.vid_index));
      const upcoming = new Map(ordered.map(ep => [ep.vid_index, ep.vid]));
      compatPrefetchRef.current = compatPrefetchRef.current.filter(task => {
        if (upcoming.has(task.vidIndex) && upcoming.get(task.vidIndex) === task.vid) return true;
        if (!task.ready) releaseCompatPrefetchRequest(task);
        return false;
      });
      const converting = compatPrefetchRef.current.filter(task => !task.ready).length;
      slots -= converting;
      const cached = kept.filter(item => item.ready).length;
      const detail = [targets.length ? t('在线预取 {0}/{1} 集', [cached, targets.length]) : '',
        converting ? t('后台转码中 {0} 集', [converting]) : '', queuedBytes >= 2 * 1024 ** 3 ? t('已达预取容量，随播放继续') : ''];
      setGroupProgress(detail.filter(Boolean).join(' · '));
    }
    const existing = new Set(kept.map(request => prefetchKey(request.seriesId, request.vid, request.quality)));
    for (const episode of ordered) {
      if (group && slots <= 0) break;
      if (group && usableLocal(episode, String(activeSeriesId))) {
        if (bgCompatTranscode && !softwareDecode) {
          const before = compatPrefetchRef.current.length;
          scheduleCompatPrefetch(episode, sourceQuality(onlineQuality), episode.savePath || null);
          if (compatPrefetchRef.current.length > before) slots--;
        }
        continue;
      }
      if (group && (!episode.vid || queuedBytes >= 2 * 1024 ** 3)) continue;
      const key = prefetchKey(activeSeriesId, episode.vid, onlineQuality);
      if (existing.has(key)) continue;
      const failedAt = prefetchFailureRef.current.get(key);
      if (failedAt && Date.now() - failedAt < PREFETCH_RETRY_MS) continue;
      slots--;
      existing.add(key);
      const request = { requestId: crypto.randomUUID(), vid: episode.vid, seriesId: activeSeriesId,
        vidIndex: episode.vid_index, contentType: episode.content_type || '', quality: onlineQuality, ready: false };
      prefetchRef.current = [...prefetchRef.current, request];
      request.promise = (async () => {
        const qualities = playbackQualities(onlineQuality, activeSeriesId);
        request.cacheRevision = compatCacheRevision.current;
        const lookup = probeCompatCache(stateRef.current, mobile, activeSeriesId, episode, qualities[0]);
        if (lookup) {
          const hit = await lookup;
          if (hit) {
            request.qualityIndex = 0;
            request.playbackQuality = qualities[0];
            return hit;
          }
        }
        let result;
        for (let index = 0; index < qualities.length; index++) {
          if (prefetchRejectedRef.current || !prefetchRef.current.includes(request) && onlineRequestRef.current !== request) return { success: false, cancelled: true };
          request.qualityIndex = index;
          request.playbackQuality = qualities[index];
          try {
            result = await window.electronAPI.prepareOnlinePlay({
              requestId: request.requestId, vid: request.vid, seriesId: request.seriesId,
              vidIndex: request.vidIndex, contentType: request.contentType || '',
              quality: qualities[index], allowLowerQuality: onlineQuality === 'auto',
              preferH264: onlineQuality === 'compat',
              ...(group ? { groupPrefetch: true } : {}),
              prefetch: onlineRequestRef.current !== request,
            });
          } catch (error) { result = { success: false, error: error?.message || String(error), code: error?.code }; }
          if (rejectsPlaybackSource(result) && (prefetchRef.current.includes(request) || onlineRequestRef.current === request)) {
            prefetchRejectedRef.current = true;
          }
          if (result?.success || stopsQualityFallback(result)) break;
        }
        return result;
      })().then(result => {
          request.ready = result?.success === true;
          request.bytes = Number(result?.size) || 0;
          if (prefetchRef.current.includes(request)) {
            if (result?.success) {
              prefetchFailureRef.current.delete(key);
              if (result.diskCompat) {
                if (request.cacheRevision === compatCacheRevision.current
                  && stateRef.current.bgCompatTranscode && !stateRef.current.softwareDecode) {
                  setBgCompatReady(prev => ({ ...prev, [request.vidIndex]: true }));
                }
                return result;
              }
              refreshOnlineCacheInfo();
              if (!mobile && stateRef.current.bgCompatTranscode && !stateRef.current.softwareDecode && !isH264(result.codec)) {
                scheduleCompatPrefetch(episode, request.playbackQuality || sourceQuality(onlineQuality), null);
              }
            } else {
              const index = prefetchRef.current.indexOf(request);
              if (index >= 0) prefetchRef.current.splice(index, 1);
              if (prefetchRejectedRef.current) prefetchFailureRef.current.delete(key);
              else prefetchFailureRef.current.set(key, Date.now());
              if (result?.streamId) request.streamId = result.streamId;
              releasePrefetchRequest(request);
            }
          } else if (onlineRequestRef.current === request) {
            // 已被切集流程接管，当前播放会话负责后续释放。
          } else {
            if (result?.streamId) request.streamId = result.streamId;
            releasePrefetchRequest(request);
          }
          return result;
        });
    }
    // 开启「缓存时后台预转码」时，若后续 2 集已有本地文件，也提前在后台转为兼容格式。
    if (!group && !mobile && bgCompatTranscode && !softwareDecode) {
      const start = cacheWindow.findIndex(episode => episode.vid_index === currentIndex);
      if (start !== -1) {
        let localScheduled = 0;
        const localQuality = sourceQuality(onlineQuality);
        for (let index = start + 1; index < cacheWindow.length && localScheduled < prefetchCount; index += 1) {
          const ep = cacheWindow[index];
          if (!ep || ep.locked) continue;
          if (usableLocal(ep, String(activeSeriesId))) {
            scheduleCompatPrefetch(ep, localQuality, ep.savePath || null);
            localScheduled += 1;
          }
        }
      }
    }
  };

  // 先交接下一集或释放当前媒体，再清理刚看完的文件和缓存。
  const handleEnded = useCallback(async () => {
    const endedIdentity = `${String(stateRef.current.activeSeriesId)}:${stateRef.current.currentIndex}`;
    if (completionHandledRef.current === endedIdentity) return;
    completionHandledRef.current = endedIdentity;
    const { currentIndex: ci, autoNext: an, activeSeriesId: sid, immersive: isImmersive, seriesLocked: isSeriesLocked } = stateRef.current;
    if (isImmersive && !isSeriesLocked && typeof onImmersiveEpisodeEnded === 'function') {
      automaticTransitionRef.current = true;
      persistPosition(true, true);
      onImmersiveEpisodeEnded();
      return;
    }
    const next = nextForPlayback(ci);
    const groupEnded = !group || !group.playable.includes(next);
    let completed = [ci];
    if (group && autoDelete && sid) {
      const seen = watchedInGroup.current.get(groupIdentity) || new Map();
      const member = group.playable.find(ep => ep.vid_index === ci);
      if (member) seen.set(ci, member.vid);
      watchedInGroup.current.set(groupIdentity, seen);
      if (groupEnded) {
        completed = group.playable.filter(ep => seen.has(ep.vid_index) && seen.get(ep.vid_index) === ep.vid).map(ep => ep.vid_index);
        watchedInGroup.current.delete(groupIdentity);
      }
    }
    const shouldClean = autoDelete && sid && groupEnded;
    if (next) automaticTransitionRef.current = true;
    persistPosition(true, true);
    const finishedMovie = playingMovie.current;
    const released = shouldClean ? releaseOnline() : null;
    if (shouldClean) {
      if (next) holdVideoFrame();
      loadedMediaRef.current = null;
      videoRef.current?.pause();
      videoRef.current?.removeAttribute('src');
      videoRef.current?.load();
      lastVideoSrcRef.current = '';
      setCompatMap(previous => { const result = { ...previous }; for (const index of completed) delete result[index]; return result; });
    }
    if (next) {
      goToEpisode(next.vid_index, 0, true, true);
      setAutoAdvancing(true);
    } else {
      if (shouldClean) {
        resetPlayback(false);
        setPlaybackRequested(false);
        pendingSeekRef.current = 0;
      }
      if (isImmersive && !isSeriesLocked && typeof onImmersiveEpisodeEnded === 'function') {
        onImmersiveEpisodeEnded();
      } else if (an || (isImmersive && isSeriesLocked)) {
        const hasLocked = episodes.some(ep => ep.locked);
        showToast(hasLocked ? '已播完可播放集数，其余集数需在来源平台解锁' : '已经是最后一集');
        if (!immersive && !hasLocked && isModuleEnabledSync('playback_enhance') && stateRef.current.autoNextSeason && sid && window.electronAPI?.findSeriesSequels) {
          window.electronAPI.findSeriesSequels(sid).then(res => {
            if (!mountedRef.current || stateRef.current.activeSeriesId !== sid) return;
            const first = Array.isArray(res?.results) ? res.results[0] : null;
            if (first?.series_id) setNextSeasonPrompt({ series_id: String(first.series_id), series_title: first.series_title || '' });
          }).catch(() => {});
        }
      }
    }
    if (shouldClean) {
      const cleanupVersion = mediaVersion.current;
      const temporary = await disposeMovie(finishedMovie);
      await released;
      let freed = 0, count = 0, skipped = 0, failure = '';
      for (const index of completed) {
        if (group && (!mountedRef.current || stateRef.current.activeSeriesId !== sid ||
          (stateRef.current.currentIndex === index && mediaVersion.current !== cleanupVersion))) break;
        try {
          const result = await window.electronAPI.cleanupWatchedEpisode(sid, index);
          count += result?.count || 0;
          freed += result?.freed || 0;
          if (result?.skipped) skipped++;
          if (!result?.success) throw new Error(result?.error || '清理失败，请在剧库中重试');
        } catch (error) { failure ||= `第 ${index} 集自动清理失败：${error.message}`; }
      }
      if (!mountedRef.current) return;
      if (group) {
        const size = count ? t('已释放 {0}', [fmtSize(freed)]) : t('没有可释放的原集缓存');
        const note = [temporary?.freed ? t('另释放拼接临时文件 {0}', [fmtSize(temporary.freed)]) : '',
          skipped ? t('{0} 集按设置保留', [skipped]) : '', failure && t(failure)].filter(Boolean).join(' · ');
        setCleanupReport({ sid, label: t('第 {0} 大集 · {1}', [group.number, size]), note, failed: !!failure });
      } else if (failure) showToast(failure);
      else if (count) showToast(`第 ${ci} 集已看完，清理文件和缓存（释放 ${fmtSize(freed)}）`);
      refreshCacheInfo();
      if (stateRef.current.activeSeriesId === sid) loadDetail(sid);
      window.electronAPI.compatCacheStatus().then(cache => {
        if (mountedRef.current && cache?.success) setCompatCache({ files: cache.files, bytes: cache.bytes });
      }).catch(() => {});
    }
  }, [nextForPlayback, group, groupIdentity, disposeMovie, goToEpisode, showToast, autoDelete, episodes, refreshCacheInfo, loadDetail, persistPosition, holdVideoFrame, resetPlayback, releaseOnline, onImmersiveEpisodeEnded, immersive]);

  // 离开页面、隐藏窗口、暂停和关闭窗口强制保存最后一秒。
  useEffect(() => {
    const timer = setInterval(() => persistPosition(false, false, { fromTimer: true }), LOCAL_SAVE_INTERVAL_MS);
    const save = () => persistPosition(true);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') persistPosition(true);
    };
    window.addEventListener('beforeunload', save);
    document.addEventListener?.('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(timer);
      clearTimeout(seekSaveTimerRef.current);
      seekSaveTimerRef.current = null;
      window.removeEventListener('beforeunload', save);
      document.removeEventListener?.('visibilitychange', onVisibilityChange);
      save();
    };
  }, [persistPosition]);

  useEffect(() => {
    const video = videoRef.current;
    const sync = () => {
      const native = window.electronAPI.nativePictureInPicture === true || !!video && document.pictureInPictureElement === video;
      setNativePictureInPicture(native);
      onFloatingChange?.(native || floatingPlayer.floating);
    };
    sync();
    if (!video) return;
    video.addEventListener('enterpictureinpicture', sync);
    video.addEventListener('leavepictureinpicture', sync);
    return () => {
      video.removeEventListener('enterpictureinpicture', sync);
      video.removeEventListener('leavepictureinpicture', sync);
    };
  }, [loading, videoSrc, floatingPlayer.floating, onFloatingChange, softwareStream]);

  useEffect(() => {
    if (playbackActive) return;
    window.electronAPI.setKeepAwake?.(false).catch?.(() => {});
    navigationVersion.current++;
    persistPosition(true);
    pendingAutoplayRef.current = false;
    pendingTargetRef.current = null;
    fallbackRef.current = null;
    setWaitingFor(null);
    setAutoAdvancing(false);
    const video = videoRef.current;
    video?.pause();
  }, [playbackActive, persistPosition]);

  const handleMetadata = (event) => {
    const v = event.currentTarget;
    if (!canPlay || playbackVersion !== mediaVersion.current || v !== videoRef.current || !current || current.locked) return;
    if (!sameMediaUrl(v.currentSrc, videoSrc)) return;
    // Software decoding streams emit only loadedmetadata while paused (no MediaStream is attached
    // before play), so onCanPlay never fires and the buffering overlay would block clicks.
    if (softwareStream) setMediaBuffering(false);
    const seriesId = String(activeSeriesId);
    const skip = seriesSkipSettingsRef.current.seriesId === seriesId
      ? seriesSkipSettingsRef.current.value
      : readSeriesSkipSettings(seriesId);
    const previous = loadedMediaRef.current;
    const sameLoadedMedia = Boolean(
      previous
      && previous.element === v
      && String(previous.seriesId) === seriesId
      && previous.vidIndex === currentIndex
      && previous.version === mediaVersion.current
    );
    const media = {
      element: v,
      seriesId: activeSeriesId,
      vidIndex: currentIndex,
      version: mediaVersion.current,
      played: Boolean(sameLoadedMedia && previous.played),
      outroTriggered: Boolean(sameLoadedMedia && previous.outroTriggered),
      skip,
      clip: movieClip,
      online: movieClip ? !movieClip.localUrl : !!isOnlinePlaying || !!onlineQualityRef.current?.diskCompat,
      ...(sameLoadedMedia ? {
        syncId: previous.syncId,
        lastReported: previous.lastReported,
        lastSyncAt: previous.lastSyncAt,
      } : {}),
    };
    loadedMediaRef.current = media;
    if (media.online) requestMediaSync(media);
    const targetRate = isHoldSpeedEngaged() ? 2 : playbackRateRef.current;
    v.defaultPlaybackRate = targetRate;
    v.playbackRate = targetRate;
    const jump = pendingGroupSeek.current;
    const groupedJump = jump?.version === playbackVersion && jump.index === currentIndex && Number.isFinite(v.duration) && v.duration > 0;
    if (groupedJump) pendingGroupSeek.current = null;
    const requestedSeek = groupedJump ? Math.max(0, Math.min(v.duration - 0.1, jump.part * v.duration))
      : Math.max(0, Number(pendingSeekRef.current) || 0);
    const seekTo = groupedJump && requestedSeek ? requestedSeek : seriesIntroSeekTime(requestedSeek, v.duration, skip.intro);
    if (movieClip) {
      v.currentTime = movieClip.start + Math.max(0, Math.min(movieClip.duration - .01, groupedJump ? jump.part * movieClip.duration : requestedSeek));
    } else if (seekTo > 0 && (groupedJump || !Number.isFinite(v.duration) || seekTo < v.duration - 3)) {
      v.currentTime = seekTo;
      if (seekTo > requestedSeek) showToast(t('已跳过片头 {0} 秒', [Math.round(seekTo)]));
      else if (!groupedJump) showToast(`从 ${Math.floor(seekTo / 60)}:${String(Math.floor(seekTo % 60)).padStart(2, '0')} 继续播放`);
    }
    pendingSeekRef.current = 0;
    if (compatMap[currentIndex]) releaseOnline();
    if (activeRef.current && pendingAutoplayRef.current) v.play().catch(() => { if (playbackVersion === mediaVersion.current) setAutoAdvancing(false); });
  };

  const restoreFullscreenScroll = useCallback(() => {
    const saved = fullscreenScrollRef.current;
    if (!saved || document.fullscreenElement) return;
    saved.element.scrollTop = saved.top;
    fullscreenScrollRef.current = null;
  }, []);

  const changeWindowFill = useCallback(fill => {
    const element = stageRef.current?.closest('.main-content');
    if (fill && element && !fullscreenScrollRef.current) fullscreenScrollRef.current = { element, top: element.scrollTop };
    setWindowFill(fill);
  }, []);

  useEffect(() => { onWindowFillChange?.(windowFill); }, [onWindowFillChange, windowFill]);
  useEffect(() => () => onWindowFillChange?.(false), [onWindowFillChange]);

  useEffect(() => {
    if (windowFill) return;
    const frame = requestAnimationFrame(restoreFullscreenScroll);
    return () => cancelAnimationFrame(frame);
  }, [windowFill, restoreFullscreenScroll]);

  useEffect(() => {
    let frame = 0;
    const restore = () => {
      if (!document.fullscreenElement) frame = requestAnimationFrame(restoreFullscreenScroll);
    };
    document.addEventListener('fullscreenchange', restore);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('fullscreenchange', restore); };
  }, [restoreFullscreenScroll]);

  const toggleFullscreen = useCallback(async () => {
    if (document.querySelector('.stealth-mode')) { showToast('请先退出小窗模式'); return; }
    try {
      const stageDocument = stageRef.current?.ownerDocument || document;
      if (windowFill || portrait && !floatingPlayer.floating && window.electronAPI.platform !== 'android') { changeWindowFill(!windowFill); return; }
      if (stageDocument.fullscreenElement === stageRef.current) await stageDocument.exitFullscreen();
      else {
        const element = stageRef.current?.closest('.main-content');
        // Fullscreen takes the player out of flow and can clamp the page's scrollTop to zero.
        if (element && !fullscreenScrollRef.current) fullscreenScrollRef.current = { element, top: element.scrollTop };
        await stageRef.current?.requestFullscreen();
      }
    } catch { restoreFullscreenScroll(); showToast('无法进入或退出全屏，请重试'); }
  }, [portrait, windowFill, floatingPlayer.floating, showToast, restoreFullscreenScroll, changeWindowFill]);

  useEffect(() => () => {
    clearTimeout(videoClickTimer.current);
    clearTimeout(episodeClickTimer.current);
  }, [videoSrc, activeSeriesId]);

  keyboardActionsRef.current = {
    findNext: nextSelection,
    findPrev: prevSelection,
    goToEpisode,
    changePlaybackRate,
    changeVolume,
    showToast,
    shortcuts,
    toggleFullscreen,
    reserveVerticalNavigation,
  };

  // Capture handled keys before media controls; cancel keyup too so focused buttons cannot toggle twice.
  // Keep action callbacks in a ref so episode switches never tear down an active hold-to-2x key press.
  useEffect(() => {
    if ((!active && !floatingPlayer.floating) || confirmAsk || mergeAsk || pickerOpen) return;
    const keyboardWindow = stageRef.current?.ownerDocument?.defaultView || window;
    const held = new Set();
    const togglePlay = () => {
      const video = videoRef.current;
      if (!video) return;
      if (video.paused) video.play().catch(() => keyboardActionsRef.current.showToast('暂时无法播放，请重试本集'));
      else video.pause();
    };
    const finishForward = (activate = false) => {
      const press = fastForwardRef.current;
      if (!press) return;
      fastForwardRef.current = null;
      clearTimeout(press.timer);
      if (press.active) {
        setHoldSpeedActive(touchHoldActiveRef.current);
        if (!touchHoldActiveRef.current) keyboardActionsRef.current.changePlaybackRate(press.rate, false, false);
      }
      else if (activate && press.action === 'play') togglePlay();
      else if (activate && press.action === 'forward' && videoRef.current) {
        const video = videoRef.current;
        const limit = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
        try { video.currentTime = Math.min(limit, video.currentTime + 5); }
        catch { keyboardActionsRef.current.showToast('暂时无法跳转，请稍后重试'); }
      }
    };
    const onKey = (event) => {
      const video = videoRef.current;
      if (!video || event.defaultPrevented || ignoresPlaybackShortcut(event.target, event.key)) return;
      const {
        findNext: nextFinder,
        findPrev: prevFinder,
        goToEpisode: switchEpisode,
        changePlaybackRate: applyRate,
        changeVolume: applyVolume,
        showToast: notifyToast,
        shortcuts: activeShortcuts,
        toggleFullscreen: toggleStageFullscreen,
        reserveVerticalNavigation: reserveVertical,
      } = keyboardActionsRef.current;
      const key = shortcutKey(event);
      const action = SHORTCUT_ACTIONS.find(item => activeShortcuts[item.id] === key);
      if (!action) return;
      if (reserveVertical && (action.id === 'previous' || action.id === 'next')) return;
      event.preventDefault(); event.stopPropagation?.();
      held.add(event.code || event.key);
      if (action.id === 'forward' || action.id === 'holdSpeed' || (action.id === 'play' && activeShortcuts.holdSpeed === key)) {
        if (!fastForwardRef.current && !event.repeat) {
          const press = { key: event.code || event.key, action: action.id, rate: playbackRateRef.current, active: false };
          fastForwardRef.current = press;
          press.timer = setTimeout(() => {
            press.active = true;
            setHoldSpeedActive(true);
            setRateNotice(null);
            clearTimeout(rateNoticeTimer.current);
            keyboardActionsRef.current.changePlaybackRate(2, false, false);
            if (press.action !== 'forward' && videoRef.current?.paused) togglePlay();
          }, 300);
        }
        return;
      }
      if (event.repeat && !action.repeat) return;
      const { currentIndex: index, autoNext: nextEnabled } = stateRef.current;
      if (action.id === 'play') {
        togglePlay();
      } else if (action.id === 'forward' || action.id === 'backward') {
        const limit = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
        try { video.currentTime = Math.max(0, Math.min(limit, video.currentTime + (action.id === 'forward' ? 5 : -5))); }
        catch { notifyToast('暂时无法跳转，请稍后重试'); }
      } else if (action.id === 'previous' || action.id === 'next') {
        const episode = action.id === 'previous' ? prevFinder(index) : nextFinder(index);
        if (episode) { switchEpisode(episode.vid_index); setAutoAdvancing(true); }
        else notifyToast(action.id === 'previous' ? '已经是第一集' : '已经是最后一集');
      } else if (action.id === 'autoNext') {
        if (stateRef.current.immersive) return;
        const next = !nextEnabled;
        setAutoNext(next);
        notifyToast(next ? '已开启自动连播' : '已关闭自动连播');
      }
      else if (action.id === 'fullscreen') toggleStageFullscreen();
      else if (action.id === 'volumeUp' || action.id === 'volumeDown') applyVolume(action.id);
      else applyRate(adjustPlaybackRate(playbackRateRef.current, action.id, activeShortcuts.speedStep));
    };
    const onKeyUp = event => {
      if (!held.delete(event.code || event.key)) return;
      event.preventDefault(); event.stopPropagation?.();
      if (fastForwardRef.current?.key === (event.code || event.key)) finishForward(true);
    };
    const onBlur = () => { held.clear(); finishForward(); };
    keyboardWindow.addEventListener('keydown', onKey, true);
    keyboardWindow.addEventListener('keyup', onKeyUp, true);
    keyboardWindow.addEventListener('blur', onBlur);
    return () => {
      keyboardWindow.removeEventListener('keydown', onKey, true);
      keyboardWindow.removeEventListener('keyup', onKeyUp, true);
      keyboardWindow.removeEventListener('blur', onBlur);
      finishForward();
    };
  }, [active, floatingPlayer.floating, confirmAsk, mergeAsk, pickerOpen]);

  const switchSeries = useCallback(async (sid, requestedIndex = 0, resume = false, autoplay = true) => {
    automaticTransitionRef.current = false;
    completionHandledRef.current = '';
    persistPosition(true);
    const version = ++selectionVersion.current;
    selectedSeriesRef.current = String(sid);
    prefetchRejectedRef.current = false;
    fallbackAttemptRef.current = null;
    rejectedLocalRef.current = null;
    onSeriesSelected?.(String(sid));
    pendingTargetRef.current = null;
    reconnectAttemptRef.current = null;
    onlineSourceRef.current = null;
    resetPlayback(autoplay);
    setHoldingFrame(false);
    setPlaybackRequested(autoplay);
    setCompatMap({});
    releaseCompatPrefetch();
    mergeDialogGenerationRef.current += 1;
    setMergeAsk(false);
    setMergeError('');
    setActiveSeriesId(String(sid));
    setNextSeasonPrompt(null);
    setDetail(null);
    setDetailError('');
    setWaitingFor(null);
    setLoading(true);
    try {
      const d = await loadDetail(sid);
      if (!d || version !== selectionVersion.current) return;
      const saved = requestedIndex && !resume ? null : await window.electronAPI.getPlaybackPosition(sid);
      if (version !== selectionVersion.current) return;
      const wantedIndex = resume && saved?.vid_index ? saved.vid_index : (requestedIndex || saved?.vid_index);
      const selected = d.episodes.find(e => e.vid_index === wantedIndex && !e.locked)
        || (requestedIndex && requestedIndex !== wantedIndex ? d.episodes.find(e => e.vid_index === requestedIndex && !e.locked) : null)
        || d.episodes.find(e => !e.locked);
      setCurrentIndex(selected?.vid_index || 1);
      pendingSeekRef.current = selected?.vid_index === saved?.vid_index ? saved.currentTime || 0 : 0;
      if (autoplay && selected && !usableLocal(selected, String(sid))) {
        pendingTargetRef.current = { seriesId: String(sid), vidIndex: selected.vid_index, seekTo: pendingSeekRef.current, autoplay: pendingAutoplayRef.current };
      }
    } catch (e) {
      if (version === selectionVersion.current) showToast('加载剧集失败: ' + e.message);
    } finally {
      if (version === selectionVersion.current) setLoading(false);
    }
  }, [persistPosition, resetPlayback, releaseCompatPrefetch, loadDetail, showToast, onSeriesSelected, usableLocal]);

  // 初次进入与浏览点播共用一次载入，避免两个初始化请求互相覆盖。
  useEffect(() => {
    let cancelled = false;
    const navigation = navigationVersion.current;
    setLoading(true);
    (async () => {
      try {
        const list = await loadSeriesList();
        if (cancelled) return;
        const wanted = target?.seriesId && list.find(s => String(s.series_id) === String(target.seriesId));
        const selected = wanted || [...list].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
        if (selected) await switchSeries(selected.series_id, wanted ? target.vidIndex : 0, !!(wanted && target.resume), !!wanted && target.autoplay !== false && navigation === navigationVersion.current);
        else setLoading(false);
      } catch (e) {
        if (!cancelled) { setLoading(false); showToast('加载剧库失败: ' + e.message); }
      }
    })();
    return () => { cancelled = true; };
  }, [target?.ts, loadSeriesList, switchSeries, showToast]);

  useEffect(() => {
    const returned = active && !lastActiveRef.current;
    lastActiveRef.current = active;
    if (!active || (!returned && !pickerOpen)) return;
    let cancelled = false;
    loadSeriesList().then(list => {
      if (!cancelled && !selectedSeriesRef.current && list[0]) switchSeries(list[0].series_id, 0, true, false);
    }).catch(() => { if (!cancelled) showToast('刷新剧库失败，请重新打开剧集面板'); });
    return () => { cancelled = true; };
  }, [active, pickerOpen, loadSeriesList, switchSeries, showToast]);

  useEffect(() => {
    const pending = pendingTargetRef.current;
    if (loading || !pending || pending.seriesId !== String(activeSeriesId) || String(detail?.series_id) !== pending.seriesId) return;
    pendingTargetRef.current = null;
    startOnlinePlay(pending.vidIndex, pending.seekTo, false, pending.autoplay);
  }, [loading, detail, activeSeriesId, startOnlinePlay]);

  // 从列表移除一部短剧（只取消登记，不删本地文件）
  const removeSeries = async (sid, title) => {
    const res = await window.electronAPI.forgetSeries(sid, { clearCache: true }).catch(error => ({ success: false, error: error.message }));
    if (!res || !res.success) {
      showToast((res && res.error) || '移除失败');
      return;
    }
    showToast(`已永久移除《${title}》的剧库记录（本地文件保留）`);
    const list = await loadSeriesList();
    refreshCacheInfo();
    if (String(sid) === String(activeSeriesId)) {
      const next = list[0];
      if (next) await switchSeries(next.series_id, 0, true, false);
      else {
        selectionVersion.current++;
        selectedSeriesRef.current = '';
        resetPlayback();
        setActiveSeriesId('');
        setDetail(null);
      }
    }
  };

  // 一键永久移除全部剧库记录（只取消登记并清理播放缓存，不删本地已下载文件）
  const removeAllSeries = async () => {
    const res = await window.electronAPI.forgetAllSeries?.({ clearCache: true }).catch(error => ({ success: false, error: error.message }));
    if (!res || !res.success) {
      showToast((res && res.error) || '清空剧库失败');
      return;
    }
    showToast(res.count > 0 ? `已永久移除全部 ${res.count} 部剧库记录（本地文件保留）` : '当前剧库已为空');
    await loadSeriesList();
    refreshCacheInfo();
    selectionVersion.current++;
    selectedSeriesRef.current = '';
    resetPlayback();
    setActiveSeriesId('');
    setDetail(null);
    setPickerOpen(false);
  };

  // 在「我的剧库」内直接切换同系列的其他季
  const switchToSeason = async (target) => {
    const targetId = String(target?.series_id || '');
    if (!targetId || targetId === String(activeSeriesId || '') || switchingSeasonId) return;
    if (target?.upcoming) {
      showToast('该季尚未上线，暂不可播放');
      return;
    }
    setSwitchingSeasonId(targetId);
    try {
      let result = await window.electronAPI.playSeries({ seriesId: targetId, vidIndex: 1 });
      if (!result?.success && result?.code === 'SERIES_NOT_FOUND') {
        const resolved = await window.electronAPI.searchResolve(targetId);
        if (!resolved?.success) throw new Error(resolved?.error || '该季详情暂不可用');
        const episode = resolved.data?.episodes?.find(item => !item.locked);
        if (!episode) throw new Error('该季暂时没有可播放的分集');
        result = await window.electronAPI.playSeries({ seriesId: targetId, vidIndex: episode.vid_index });
      }
      if (!result?.success) throw new Error(result?.error || '切换季数失败，请重试');
      await loadSeriesList();
    } catch (error) {
      showToast(error.message || '切换季数失败，请重试');
    } finally {
      setSwitchingSeasonId('');
    }
  };

  const clearCache = async () => {
    releasePrefetch();
    if (onlineRequestRef.current && !compatMap[currentIndex]) {
      stopPlayback('在线播放已停止，可重试本集继续观看');
    }
    try {
      const r = await window.electronAPI.clearOnlineCache();
      if (!r?.success) { showToast(r?.error || '清理播放缓存失败'); return; }
      refreshCacheInfo();
      showToast('已清空在线播放缓存');
    } catch (e) { showToast('清理播放缓存失败: ' + e.message); }
  };

  const handleCancelBatchDownloadSeasons = () => {
    seasonBatchCancelled.current = true;
    setSeasonBatchState(prev => (prev.running ? { ...prev, statusText: t('正在停止加入后续季…') } : prev));
  };

  const handleBatchDownloadSeasons = async (seasons) => {
    const list = Array.isArray(seasons) ? seasons.filter(item => item?.series_id && item.upcoming !== true) : [];
    if (!list.length || seasonBatchState.running || qualityLoading) return;
    if (typeof window.electronAPI?.hongguoDownloadBatch !== 'function' || typeof window.electronAPI?.searchResolve !== 'function') return;
    const runId = ++seasonBatchRunId.current;
    seasonBatchCancelled.current = false;
    let queuedSeasons = 0;
    let queuedEpisodes = 0;
    let alreadyReadySeasons = 0;
    let skippedUpcoming = 0;
    const failedTitles = [];
    const currentSid = String(activeSeriesId || '');
    const currentDetail = detail;
    const kinds = { ...exportTextPrefs, danmaku: downloadDanmaku };
    try {
      for (let i = 0; i < list.length; i += 1) {
        if (seasonBatchCancelled.current || runId !== seasonBatchRunId.current || !mountedRef.current) break;
        const item = list[i];
        const sid = String(item.series_id);
        const title = String(item.series_title || '').trim() || t('第 {0} 季', [item.season || i + 1]);
        setSeasonBatchState({
          running: true,
          statusText: t('正在加入第 {0} / {1} 季：《{2}》…', [i + 1, list.length, title]),
        });
        try {
          let resolved = (
            sid === currentSid
            && currentDetail
            && Array.isArray(currentDetail.episodes)
            && currentDetail.episodes.length > 0
            && currentDetail.episodes.every(ep => ep?.vid)
          ) ? currentDetail : null;
          if (!resolved) {
            const res = await window.electronAPI.searchResolve(sid);
            if (!res?.success || !res.data) throw new Error(res?.error || '读取剧集分集失败');
            resolved = res.data;
          }
          if (seasonBatchCancelled.current || runId !== seasonBatchRunId.current || !mountedRef.current) break;
          const playableEpisodes = Array.isArray(resolved.episodes) ? resolved.episodes.filter(ep => !ep.locked && !ep.account_locked) : [];
          if (!playableEpisodes.length) {
            skippedUpcoming += 1;
            continue;
          }
          const isNumericSeason = /^\d{6,30}$/.test(sid);
          const batchRes = await window.electronAPI.hongguoDownloadBatch({
            seriesId: resolved.series_id,
            seriesTitle: resolved.series_title,
            episodes: playableEpisodes,
            quality: downloadQuality,
            export: isNumericSeason ? kinds : { danmaku: false, comments: false, reviews: false },
          });
          if (!batchRes?.success) throw new Error(batchRes?.error || '提交下载失败');
          const addedCount = Number(batchRes.count ?? 0) || 0;
          if (addedCount > 0) {
            queuedSeasons += 1;
            queuedEpisodes += addedCount;
          } else {
            alreadyReadySeasons += 1;
          }
        } catch (err) {
          failedTitles.push(`${title}（${t(err?.message || '失败')}）`);
        }
      }
      if (runId !== seasonBatchRunId.current || !mountedRef.current) return;
      if (queuedSeasons > 0) {
        await loadSeriesList().catch(() => {});
      }
      const notes = [];
      if (skippedUpcoming > 0) notes.push(t('已跳过 {0} 季无可用分集', [skippedUpcoming]));
      if (failedTitles.length > 0) notes.push(t('{0} 季失败：{1}', [failedTitles.length, failedTitles.slice(0, 3).join('、')]));
      const suffix = notes.length ? `（${notes.join('；')}）` : '';
      if (seasonBatchCancelled.current) {
        showToast(queuedSeasons > 0
          ? `${t('已停止继续加入；此前已将 {0} 季共 {1} 集提交至下载队列。', [queuedSeasons, queuedEpisodes])}${suffix}`
          : t('已取消按季批量下载'));
      } else if (queuedSeasons > 0) {
        showToast(`${t('已将 {0} 季共 {1} 集加入下载队列，可在“下载管理”查看进度', [queuedSeasons, queuedEpisodes])}${suffix}`);
      } else if (alreadyReadySeasons > 0) {
        showToast(`${t('所选季的可下载集数均已完成或已在下载队列中')}${suffix}`);
      } else {
        showToast(failedTitles.length > 0
          ? t('按季批量下载失败：{0}', [failedTitles.slice(0, 3).join('、')])
          : t('所选季均暂无可下载分集'));
      }
    } finally {
      if (runId === seasonBatchRunId.current && mountedRef.current) {
        setSeasonBatchState({ running: false, statusText: '' });
      }
    }
  };

  useEffect(() => () => {
    seasonBatchCancelled.current = true;
    seasonBatchRunId.current += 1;
  }, []);

  useEffect(() => {
    playerTextExportRef.current = null;
    setDanmakuExporting(false);
    setDanmakuProgress(null);
    seasonBatchCancelled.current = true;
    seasonBatchRunId.current += 1;
    setSeasonBatchState({ running: false, statusText: '' });
  }, [activeSeriesId]);

  useEffect(() => {
    const offProgress = window.electronAPI?.onTextExportProgress?.((data) => {
      const request = playerTextExportRef.current;
      if (!data || !request || request.done || data.requestId !== request.requestId) return;
      const done = Number(data.done) || 0;
      const total = Number(data.total) || request.total || 0;
      const percent = Number.isFinite(data.percent) ? Math.max(0, Math.min(100, Math.round(data.percent))) : (total > 0 ? Math.round((done / total) * 100) : 0);
      if (data.directory) request.directory = data.directory;
      setDanmakuProgress({
        requestId: request.requestId,
        status: data.paused ? 'paused' : 'running',
        label: request.label || '弹幕',
        done,
        total,
        percent,
        vidIndex: data.vidIndex || null,
        items: Number(data.items) || 0,
        directory: data.directory || request.directory || '',
      });
    });
    const offDone = window.electronAPI?.onTextExportDone?.((data) => {
      const request = playerTextExportRef.current;
      if (!data || !request || request.done || data.requestId !== request.requestId) return;
      request.done = true;
      setDanmakuExporting(false);
      const directory = data.directory || request.directory || '';
      if (data.failed) {
        const msg = `弹幕下载失败：${data.error || '未知错误'}`;
        setDanmakuProgress({
          requestId: request.requestId,
          status: 'error',
          label: request.label || '弹幕',
          done: 0,
          total: request.total || 0,
          percent: 0,
          directory,
          message: msg,
        });
        showToast(msg);
        return;
      }
      const dm = data.danmaku;
      if (data.cancelled) {
        const savedCount = (dm?.ok || 0) + (dm?.skipped || 0);
        const msg = savedCount > 0 ? `已取消弹幕下载（已保留 ${savedCount} 份）` : '已取消弹幕下载';
        setDanmakuProgress({
          requestId: request.requestId,
          status: 'cancelled',
          label: request.label || '弹幕',
          done: savedCount,
          total: request.total || savedCount,
          percent: request.total > 0 ? Math.min(100, Math.round((savedCount / request.total) * 100)) : 0,
          items: Number(dm?.items) || 0,
          directory,
          message: msg,
        });
        showToast(msg);
        return;
      }
      if (!dm) {
        setDanmakuProgress({ requestId: request.requestId, status: 'done', label: request.label || '弹幕', done: request.total || 1, total: request.total || 1, percent: 100, directory, message: '弹幕导出完成' });
        showToast('弹幕导出完成');
        return;
      }
      const parts = [];
      if (dm.ok) parts.push(t('成功 {0} 份', [dm.ok]));
      if (dm.skipped) parts.push(t('已跳过 {0} 份', [dm.skipped]));
      if (dm.fail) parts.push(t('失败 {0} 份', [dm.fail]));
      const countText = Number.isFinite(dm.items) ? t('，共 {0} 条', [dm.items]) : '';
      const msg = `弹幕导出完成：${parts.join('、') || t('无新增')}${countText}`;
      setDanmakuProgress({
        requestId: request.requestId,
        status: dm.fail && !dm.ok && !dm.skipped ? 'error' : 'done',
        label: request.label || '弹幕',
        done: request.total || (dm.ok + dm.skipped + dm.fail),
        total: request.total || (dm.ok + dm.skipped + dm.fail),
        percent: 100,
        items: Number(dm.items) || 0,
        directory,
        message: msg,
      });
      showToast(msg);
    });
    return () => {
      if (typeof offProgress === 'function') offProgress();
      if (typeof offDone === 'function') offDone();
    };
  }, []);

  const togglePauseDanmakuExport = async () => {
    const req = playerTextExportRef.current;
    if (!req || req.done) return;
    const isPaused = danmakuProgress?.status === 'paused';
    const fn = isPaused ? window.electronAPI?.resumeTextExport : window.electronAPI?.pauseTextExport;
    if (typeof fn !== 'function') return;
    try {
      const res = await fn(req.requestId);
      if (res?.success) {
        setDanmakuProgress(prev => (prev ? { ...prev, status: isPaused ? 'running' : 'paused' } : prev));
      } else if (res?.error) {
        showToast(res.error);
      }
    } catch (error) {
      showToast(error?.message || '操作失败');
    }
  };

  const cancelDanmakuExport = async () => {
    const req = playerTextExportRef.current;
    if (!req || req.done || typeof window.electronAPI?.cancelTextExport !== 'function') return;
    try {
      await window.electronAPI.cancelTextExport(req.requestId);
    } catch (error) {
      showToast(error?.message || '取消失败');
    }
  };

  const openDanmakuExportFolder = async (dirPath) => {
    if (!dirPath) return;
    try {
      const opener = window.electronAPI?.openExportFolder || window.electronAPI?.showInFolder;
      if (typeof opener !== 'function') return;
      const res = await opener(dirPath);
      if (res && res.success === false) showToast(res.error || '无法打开文件夹');
    } catch (error) {
      showToast(error?.message || '无法打开文件夹');
    }
  };

  const createExportRequestId = () => (
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `dm-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );

  const toggleDownloadDanmaku = async (checked) => {
    if (danmakuToggleSaving || !window.electronAPI?.saveSettings) return;
    const previous = downloadDanmaku;
    const nextPrefs = { ...exportTextPrefs, danmaku: checked };
    setDownloadDanmaku(checked);
    setExportTextPrefs(nextPrefs);
    setDanmakuToggleSaving(true);
    try {
      const res = await window.electronAPI.saveSettings({ export_text: nextPrefs });
      if (!res?.success) throw new Error(res?.error || '弹幕下载设置保存失败');
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { export_text: nextPrefs } }));
      showToast(checked ? '已开启：播放页下载视频时同步下载弹幕' : '已关闭：播放页仅下载视频');
    } catch (error) {
      setDownloadDanmaku(previous);
      setExportTextPrefs(prev => ({ ...prev, danmaku: previous }));
      showToast(error?.message || '弹幕下载设置保存失败');
    } finally {
      setDanmakuToggleSaving(false);
    }
  };

  const downloadDanmakuOnly = async (vidIndexes, label) => {
    if (!isHongguoSeries || danmakuExporting || typeof window.electronAPI?.exportDanmakuOnly !== 'function') return;
    const targets = Array.isArray(vidIndexes) && vidIndexes.length > 0
      ? vidIndexes
      : episodes.filter(ep => !ep.locked).map(ep => ep.vid_index);
    if (!targets.length) {
      showToast('没有可下载弹幕的分集');
      return;
    }
    const requestId = createExportRequestId();
    const displayLabel = label || `${targets.length} 集`;
    playerTextExportRef.current = { requestId, done: false, label: displayLabel, total: targets.length };
    setDanmakuExporting(true);
    setDanmakuProgress({ requestId, status: 'running', label: displayLabel, done: 0, total: targets.length, percent: 0, vidIndex: null, items: 0, directory: '' });
    try {
      const res = await window.electronAPI.exportDanmakuOnly({
        seriesId: activeSeriesId,
        seriesTitle: detail?.series_title || '',
        vidIndexes: targets,
        requestId,
      });
      if (res?.success) {
        showToast(`正在后台下载${displayLabel}弹幕…`);
      } else {
        if (playerTextExportRef.current?.requestId === requestId) {
          playerTextExportRef.current = null;
          setDanmakuProgress(null);
        }
        setDanmakuExporting(false);
        showToast(res?.error || '弹幕下载提交失败');
      }
    } catch (error) {
      if (playerTextExportRef.current?.requestId === requestId) {
        playerTextExportRef.current = null;
        setDanmakuProgress(null);
      }
      setDanmakuExporting(false);
      showToast(error?.message || '弹幕下载提交失败');
    }
  };

  const downloadEpisode = async (vidIndex) => {
    if (qualityLoading || !episodes.some((ep) => ep.vid_index === vidIndex && !ep.locked)) return;
    const selection = selectionVersion.current;
    const media = mediaVersion.current;
    const navigation = navigationVersion.current;
    const wantDanmaku = isHongguoSeries && downloadDanmaku;
    const requestId = wantDanmaku ? createExportRequestId() : undefined;
    try {
      if (wantDanmaku) {
        const displayLabel = `第 ${vidIndex} 集`;
        playerTextExportRef.current = { requestId, done: false, label: displayLabel, total: 1 };
        setDanmakuExporting(false);
        setDanmakuProgress({ requestId, status: 'running', label: displayLabel, done: 0, total: 1, percent: 0, vidIndex, items: 0 });
      }
      const res = wantDanmaku
        ? await window.electronAPI.downloadSingleEpisode(activeSeriesId, vidIndex, downloadQuality, { export: { danmaku: true }, requestId })
        : await window.electronAPI.downloadSingleEpisode(activeSeriesId, vidIndex, downloadQuality);
      if (res && res.success) {
        const suffix = res.exportRequested ? '（同步下载弹幕）' : '';
        if (wantDanmaku && !res.exportRequested && playerTextExportRef.current?.requestId === requestId) {
          playerTextExportRef.current = null;
          setDanmakuProgress(null);
        }
        showToast(res.count > 0 ? `第 ${vidIndex} 集已加入下载队列${suffix}` : `第 ${vidIndex} 集已在队列中${suffix}`);
        if (activeRef.current && navigation === navigationVersion.current && selection === selectionVersion.current && media === mediaVersion.current
          && String(activeSeriesId) === selectedSeriesRef.current && stateRef.current.currentIndex === vidIndex) setWaitingFor(vidIndex);
      } else {
        if (wantDanmaku && playerTextExportRef.current?.requestId === requestId) {
          playerTextExportRef.current = null;
          setDanmakuProgress(null);
        }
        showToast((res && res.error) || '加入下载失败');
      }
    } catch (error) {
      if (wantDanmaku && playerTextExportRef.current?.requestId === requestId) {
        playerTextExportRef.current = null;
        setDanmakuProgress(null);
      }
      showToast(error.message || '加入下载失败，请重试');
    }
  };

  const downloadFollowing = async () => {
    if (qualityLoading || !current || followingDownloadRef.current) return;
    followingDownloadRef.current = true;
    setFollowingDownload(true);
    const wantDanmaku = isHongguoSeries && downloadDanmaku;
    const requestId = wantDanmaku ? createExportRequestId() : undefined;
    try {
      if (wantDanmaku) {
        const totalFollowing = episodes.filter(ep => ep.vid_index >= current.vid_index && !ep.locked).length;
        const displayLabel = `第 ${current.vid_index} 集起`;
        playerTextExportRef.current = { requestId, done: false, label: displayLabel, total: totalFollowing };
        setDanmakuExporting(false);
        setDanmakuProgress({ requestId, status: 'running', label: displayLabel, done: 0, total: totalFollowing, percent: 0, vidIndex: null, items: 0 });
      }
      const result = wantDanmaku
        ? await window.electronAPI.downloadFollowingEpisodes(activeSeriesId, current.vid_index, downloadQuality, { export: { danmaku: true }, requestId })
        : await window.electronAPI.downloadFollowingEpisodes(activeSeriesId, current.vid_index, downloadQuality);
      const suffix = result?.exportRequested ? '（同步下载弹幕）' : '';
      showToast(result?.success ? result.count > 0 ? `已将 ${result.count} 集加入下载队列${suffix}` : (result.exportRequested ? '视频已齐备，正在后台补齐弹幕…' : '本集及后续可下载集数已完成或已在队列中')
        : result?.error || '提交后续剧集失败');
      if ((!result?.success || !result?.exportRequested) && wantDanmaku && playerTextExportRef.current?.requestId === requestId) {
        playerTextExportRef.current = null;
        setDanmakuProgress(null);
      }
    } catch (error) {
      if (wantDanmaku && playerTextExportRef.current?.requestId === requestId) {
        playerTextExportRef.current = null;
        setDanmakuProgress(null);
      }
      showToast(error.message || '提交后续剧集失败');
    }
    finally { followingDownloadRef.current = false; setFollowingDownload(false); }
  };

  const downloadMissing = async (nextCount = null) => {
    if (qualityLoading || downloadingMissingRef.current || (nextCount !== null && !current)) return;
    const targetSeriesId = activeSeriesId;
    const missing = episodes.filter((e) => !e.locked && e.status !== 'completed'
      && (nextCount === null || (e.vid_index > current.vid_index && e.vid_index <= current.vid_index + nextCount)));
    if (!missing.length) {
      showToast(nextCount === null ? '可下载的集数已全部下载' : '所选范围内没有需要下载的集数');
      return;
    }
    downloadingMissingRef.current = true;
    try {
      let ok = 0;
      let firstError = '';
      const submittedIndexes = [];
      for (const ep of missing) {
        if (!mountedRef.current || stateRef.current.activeSeriesId !== targetSeriesId) break;
        try {
          const r = await window.electronAPI.downloadSingleEpisode(targetSeriesId, ep.vid_index, downloadQuality);
          if (r?.success) { ok++; submittedIndexes.push(ep.vid_index); }
          else if (!firstError) firstError = r?.error || '加入下载失败';
        } catch (error) { if (!firstError) firstError = error.message || '加入下载失败'; }
      }
      let danmakuSubmitted = false;
      if (mountedRef.current && isHongguoSeries && downloadDanmaku && submittedIndexes.length > 0 && typeof window.electronAPI?.exportDanmakuOnly === 'function') {
        const requestId = createExportRequestId();
        const displayLabel = `${submittedIndexes.length} 集`;
        playerTextExportRef.current = { requestId, done: false, label: displayLabel, total: submittedIndexes.length };
        setDanmakuExporting(false);
        setDanmakuProgress({ requestId, status: 'running', label: displayLabel, done: 0, total: submittedIndexes.length, percent: 0, vidIndex: null, items: 0 });
        try {
          const dmRes = await window.electronAPI.exportDanmakuOnly({
            seriesId: targetSeriesId,
            seriesTitle: detail?.series_title || '',
            vidIndexes: submittedIndexes,
            requestId,
          });
          danmakuSubmitted = Boolean(dmRes?.success);
          if (!danmakuSubmitted && playerTextExportRef.current?.requestId === requestId) {
            playerTextExportRef.current = null;
            setDanmakuProgress(null);
          }
        } catch (_) {
          if (playerTextExportRef.current?.requestId === requestId) {
            playerTextExportRef.current = null;
            setDanmakuProgress(null);
          }
        }
      }
      if (mountedRef.current) {
        const suffix = danmakuSubmitted ? '（同步下载弹幕）' : '';
        showToast(firstError ? `${ok} 集提交成功，${missing.length - ok} 集失败：${firstError}` : `已把 ${ok} 集加入下载队列${suffix}`);
      }
    } finally {
      downloadingMissingRef.current = false;
    }
  };

  // 一键合并当前这部剧（弹出格式选择）
  const openMergeDialog = () => {
    mergeDialogGenerationRef.current += 1;
    setMergeError('');
    setMergeAsk(true);
  };

  const closeMergeDialog = (force = false) => {
    if (merging && !force) return;
    mergeDialogGenerationRef.current += 1;
    setMergeError('');
    setMergeAsk(false);
  };

  const mergeThisSeries = async (compatible, require1080 = false) => {
    if (mergeRequestRef.current) return;
    mergeRequestRef.current = true;
    const dialogGeneration = mergeDialogGenerationRef.current;
    setMerging(true);
    setMergeError('');
    try {
      const options = require1080 ? { compatible: false, require1080: true } : { compatible };
      const res = await window.electronAPI.mergeSeries(activeSeriesId, '', options);
      if (dialogGeneration !== mergeDialogGenerationRef.current) return;
      if (!res || !res.success) {
        setMergeError((res && res.error) || '合并失败');
        return;
      }
      closeMergeDialog(true);
      const tip = compatible
        ? `开始兼容格式合并 ${res.count} 集（H.264，耗时较长）`
        : require1080
        ? `开始高质量分辨率合并 ${res.count} 集`
        : `开始合并 ${res.count} 集，约 ${(res.totalBytes / 1073741824).toFixed(2)} GB`;
      showToast(`${tip}，可在「下载管理」查看进度`);
      if (res.codecWarning) showToast(res.codecWarning);
    } catch (e) {
      if (dialogGeneration === mergeDialogGenerationRef.current) setMergeError('合并异常: ' + e.message);
    } finally {
      mergeRequestRef.current = false;
      setMerging(false);
    }
  };

  useEffect(() => {
    if (!lightsOffActive) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (confirmAsk || mergeAsk || event.target?.closest?.('[role="dialog"], .danmaku-settings, .player-controls-menu, .player-controls-popover')) return;
      event.preventDefault();
      toggleLightsOff(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightsOffActive, confirmAsk, mergeAsk, toggleLightsOff]);

  useDialogKeyboard(active && !!(confirmAsk || mergeAsk), () => { setConfirmAsk(null); closeMergeDialog(); }, '.player-confirm');

  useEffect(() => {
    if (actionsHidden || !active || !portrait) {
      setEpisodesOpen(false);
    }
    if (actionsHidden || !active) setPickerOpen(false);
  }, [actionsHidden, active, portrait]);

  useEffect(() => {
    window.electronAPI.setEpisodePanelOpen?.(active && portrait && episodesOpen && !loading).catch(() => {
      setEpisodesOpen(false);
      showToast('选集无法展开，请重试');
    });
  }, [active, portrait, episodesOpen, loading, showToast]);
  useEffect(() => () => { window.electronAPI.setEpisodePanelOpen?.(false).catch(() => {}); }, []);

  const changeWindowOpacity = useCallback(async (nextValue) => {
    setWindowOpacity(nextValue);
    try {
      const res = await window.electronAPI.setWindowOpacity?.(nextValue);
      if (res?.success && Number.isFinite(res.opacity)) setWindowOpacity(res.opacity);
    } catch {}
  }, []);

  const toggleMousePassthrough = useCallback(async () => {
    try {
      const res = await window.electronAPI.toggleMousePassthrough?.();
      if (!res?.success) { showToast(res?.error || '鼠标穿透切换失败'); return; }
      setMousePassthrough(res.enabled === true);
      if (res.key) setMousePassthroughKey(res.key);
      const activeKey = typeof res.key === 'string' ? res.key : mousePassthroughKey;
      showToast(res.enabled
        ? (activeKey ? `已开启鼠标穿透，按 ${activeKey} 或托盘菜单恢复` : '已开启鼠标穿透，可通过系统托盘菜单恢复')
        : '已关闭鼠标穿透');
    } catch (error) {
      showToast(error.message || '鼠标穿透切换失败');
    }
  }, [mousePassthroughKey, showToast]);

  const fitPortraitWindow = useCallback(async () => {
    const video = videoRef.current;
    try {
      const res = await window.electronAPI.fitPortraitWindow?.(portraitFitted
        ? { restore: true }
        : { videoWidth: video?.videoWidth || 9, videoHeight: video?.videoHeight || 16 });
      if (!res?.success) {
        showToast(res?.error || '调整窗口比例失败');
      } else {
        const fitted = res.fitted === true;
        setPortraitFitted(fitted);
        showToast(fitted ? '已贴合竖屏比例，可随时点「恢复原窗口」或顶栏「横屏」还原' : '已恢复原窗口大小');
      }
    } catch (error) {
      showToast(error.message || '调整窗口比例失败');
    }
  }, [portraitFitted, showToast]);

  const saveVideoScreenshot = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      showToast('当前没有可截取的视频画面');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建截图画布');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/png');
      const res = await window.electronAPI.saveVideoScreenshot?.({
        dataUrl,
        seriesTitle: detail?.series_title || '',
        vidIndex: currentIndex,
      });
      if (!res?.success) throw new Error(res?.error || '截图保存失败');
      setLastScreenshotPath(res.filePath || '');
      showToast(`高清截图已保存：${res.fileName || ''}`);
    } catch (error) {
      showToast(error.message || '截图保存失败');
    }
  }, [currentIndex, detail?.series_title, showToast]);

  const sendLiveDanmaku = useCallback(async (text, offsetMs, durationMs) => {
    if (!window.electronAPI?.publishAccountInteraction) return false;
    if (!/^[0-9]{6,30}$/.test(String(activeSeriesId)) || !current?.vid) {
      showToast('仅红果官方剧集支持发送时间轴弹幕');
      return false;
    }
    try {
      const res = await window.electronAPI.publishAccountInteraction({
        kind: 'danmaku',
        seriesId: activeSeriesId,
        videoId: current.vid,
        text,
        offsetMs,
        durationMs,
      });
      if (!res?.success) throw new Error(res?.error || '发送弹幕失败，请先登录红果账号');
      showToast('弹幕已发送');
      return true;
    } catch (error) {
      showToast(error.message || '发送弹幕失败，请先登录红果账号');
      return false;
    }
  }, [activeSeriesId, current?.vid, showToast]);

  const playPromptedNextSeason = useCallback(async () => {
    if (!nextSeasonPrompt?.series_id) return;
    const targetSeason = nextSeasonPrompt;
    setNextSeasonPrompt(null);
    try {
      let res = await window.electronAPI.playSeries?.({ seriesId: targetSeason.series_id, vidIndex: 1 });
      if (!res?.success && res?.code === 'SERIES_NOT_FOUND') {
        const resolved = await window.electronAPI.searchResolve?.(targetSeason.series_id);
        if (resolved?.success) {
          const ep = resolved.data?.episodes?.find(item => !item.locked);
          if (ep) res = await window.electronAPI.playSeries?.({ seriesId: targetSeason.series_id, vidIndex: ep.vid_index });
        }
      }
      if (!res?.success) showToast(res?.error || '打开下一季失败');
    } catch (error) {
      showToast(error.message || '打开下一季失败');
    }
  }, [nextSeasonPrompt, showToast]);

  // ===== 渲染 =====
  const containerClass = `player-container${immersive ? ' player-immersive' : ''}`;
  if (loading) {
    return <div className={containerClass}><div className="player-empty">{t("加载中…")}</div></div>;
  }

  if (!detail && detailError) {
    return (
      <div className={containerClass}>
        <div className="player-empty" role="alert">
          <p>{t("加载剧集失败：")}{t(detailError)}</p>
          <button className="btn btn-primary" onClick={() => switchSeries(activeSeriesId,
            String(target?.seriesId) === activeSeriesId ? target.vidIndex : 0,
            String(target?.seriesId) === activeSeriesId && !!target.resume)}>
            <RefreshCw size={16} />{t(" 重试加载")}</button>
        </div>
      </div>
    );
  }

  if (!seriesList.length) {
    return (
      <div className={containerClass}>
        <div className="player-header">
          <div className="player-title"><Play size={22} /><h2>{t("我的剧库")}</h2></div>
        </div>
        <div className="player-empty">
          <Film size={40} />
          <p>{t("还没有可播放的短剧")}</p>
          <p className="player-empty-sub">{t("先发现或搜索一部短剧，在这里选择集数、观看和管理。")}</p>
          <div className="player-empty-actions">
            {onNavigate && discoverEnabled && (
              <button className="btn btn-primary" onClick={() => onNavigate('browse')}>{t("发现短剧")}</button>
            )}
            {onNavigate && searchResolveEnabled && (
              <button className="btn btn-outline" onClick={() => onNavigate('download')}>{t("搜索剧集")}</button>
            )}
          </div>

        </div>
      </div>
    );
  }

  return (
    <div className={`${containerClass} ${episodesOpen ? '' : 'episodes-collapsed'}`}>
      {/* 剧集选择：当前剧 + 下拉管理面板（替代原来会越堆越长的横条） */}
      <div className="player-series-row" hidden={actionsHidden || (mobile && controlsHidden)}>
        <div className="player-series-current">
          <span className="player-series-name" title={detail ? tc(detail.series_title) : ''}>
            {detail ? tc(detail.series_title) : '—'}
          </span>
          <span className="player-stat">{t(mobile ? `第 ${currentIndex} 集 · 共 ${episodes.length || 0} 集` : `已下载 ${playableCount} / ${episodes.length || 0} 集`)}</span>
        </div>
      </div>
      {detail && detailError && (
        <div className="alert alert-error player-detail-error" role="alert">
          <span>{t("更新分集状态失败，当前显示上次结果：")}{t(detailError)}</span>
          <button className="btn btn-outline btn-sm" onClick={() => loadDetail(activeSeriesId)}>{t("重试")}</button>
        </div>
      )}
      {!mobile && <div className="player-online-quality-row" hidden={actionsHidden}>
          {!immersive && playbackEnhanceEnabled && <div className="episode-group-tools">
            <button className={`btn btn-outline ${groupSize ? 'btn-autonext-on' : ''}`} aria-pressed={!!groupSize}
              disabled={!groupSize && !validSize} title={t("每部剧单独设置。组内连续播放，进度条按可播放的原集等分")}
              onClick={() => changeGrouping(groupSize ? 0 : Number(draftSize))}>{t("多集合一 ")}{t(groupSize ? '开' : '关')}</button>
            <label>{t("每 ")}<input className="input-field" type="number" min="2" step="1" aria-label={t("每个大集的原集数")}
              aria-invalid={!validSize} value={draftSize} onChange={event => setGroupEdit({ key: groupKey, value: event.target.value })}
              onKeyDown={event => { if (event.key === 'Enter' && validSize) changeGrouping(Number(draftSize)); }} />{t(" 集")}</label>
            {!validSize ? <span role="alert">{t("请填 2 以上的整数")}</span> : !!groupSize && Number(draftSize) !== groupSize &&
              <button className="btn btn-outline" onClick={() => changeGrouping(Number(draftSize))}>{t("应用")}</button>}
            {group && <select className="input-field" aria-label={t("切换大集")} value={group.number}
              onChange={event => goToEpisode(grouping.groups[Number(event.target.value) - 1].playable[0].vid_index, 0)}>
              {grouping.groups.map(item => <option key={item.number} value={item.number} disabled={!item.playable.length}>
                {t('第 {0} 大集 · {1} 集', [item.number, item.range])}
              </option>)}
            </select>}
          </div>}
          <label className="player-download-quality">
            <span>{t("在线播放清晰度")}</span>
            <select className="input-field" aria-label={t("在线播放清晰度")} value={onlineQuality}
              disabled={!supportsOnlineQuality} title={t("自动优先1080P；老电脑优先H.264片源，必要时提前转码；手动指定画质保持固定。")}
              onChange={event => changeOnlineQuality(event.target.value)}>
              {ONLINE_QUALITY_OPTIONS.map(quality => <option key={quality} value={quality}>{t(onlineQualityLabel(quality, { mobile, supported: supportsOnlineQuality }))}</option>)}
            </select>
          </label>
          <label className="player-download-quality player-decoder-control">
            <span>{t("解码方式")}</span>
            <select className="input-field" aria-label={t("解码方式")} value={fastConversion ? 'hardware' : softwareDecode ? 'software' : 'auto'}
              aria-describedby={!mobile ? 'player-decoder-help' : undefined} disabled={qualityLoading || playbackSettingSaving}
              title={t("软件解码使用CPU直接播放H.264/H.265，无需等待整集转码；流畅度取决于CPU性能。")}
              onChange={event => changeDecoder(event.target.value)}>
              <option value="auto">{t("自动（系统解码）")}</option>
              <option value="software">{t("软件解码（CPU）")}</option>
              {!mobile && <option value="hardware">{t("高性能显卡快速解码（老电脑请勿使用）")}</option>}
            </select>
          </label>
          {!mobile && <p id="player-decoder-help" className="player-download-quality-hint">{group && (movieClip || cacheNext) && <strong>{movieClip ? t('连续音画 · {0}–{1} 集', [movie.parts[0].index, movie.parts.at(-1).index]) + '　' : movieNotice ? t(movieNotice) + '　' : ''}</strong>}{group && cacheNext && groupProgress && <strong>{groupProgress}　</strong>}{t("优先使用显卡加速格式转换，ByteVC2仍由CPU解码；不支持时提示并回退。")}</p>}
      </div>}

      <div className="player-header" hidden={actionsHidden}>
        <div className="player-header-right">
          {!mobile && playbackEnhanceEnabled && <button className="btn btn-outline" disabled={current?.status !== 'completed'}
            title={t("用系统为 MP4 设置的默认播放器打开已下载本集；可在系统中设为 VLC、IINA 等播放器")}
            onClick={async () => {
              videoRef.current?.pause();
              try {
                const result = await window.electronAPI.openEpisodeExternal(activeSeriesId, currentIndex);
                if (!result?.success) showToast(result?.error || '无法打开系统播放器');
              } catch { showToast('无法打开系统播放器，请稍后重试'); }
            }}>{t("系统播放器")}</button>}
          {!mobile && <button aria-pressed={cacheNext} className={`btn btn-outline ${cacheNext ? 'btn-autonext-on' : ''}`}
            disabled={qualityLoading || playbackSettingSaving}
            onClick={() => savePlaybackSetting('cache_next_episode', !cacheNext, setCacheNext)}
            title={group ? t("优先预取本组剩余内容，再预取后两个大集。最多同时预取两集，会使用网络和磁盘空间") : t("开始播放后最多预缓存后续两集，减少连续切集等待；会使用网络流量")}>
            <Download size={15} />{group ? t('缓存后续 2 大集 ') : t("缓存后续 2 集 ")}{t(cacheNext ? '开' : '关')}
          </button>}
          {!mobile && <button
            aria-pressed={autoNext}
            className={`btn btn-outline ${autoNext ? 'btn-autonext-on' : ''}`}
            onClick={() => setAutoNext(!autoNext)}
            title={group ? t("组内连续播放，开启后自动进入下一大集") : t(`播完自动播放下一集（${formatShortcut(shortcuts.autoNext, t)}）`)}
          >
            <Layers size={15} />{group ? t('跨组连播 ') : t("连播 ")}{t(autoNext ? '开' : '关')}
          </button>}
          {!mobile && <button aria-pressed={autoCompat} className={`btn btn-outline ${autoCompat ? 'btn-autonext-on' : ''}`}
            disabled={qualityLoading || playbackSettingSaving}
            onClick={() => savePlaybackSetting('compat_mode', !autoCompat, setAutoCompat)}
            title={t("无法解码时自动转码为 H.264 播放")}>
            <Zap size={15} />{t("兼容模式 ")}{t(autoCompat ? '开' : '关')}
          </button>}
          {!mobile && <button aria-pressed={bgCompatTranscode} className={`btn btn-outline ${bgCompatTranscode ? 'btn-autonext-on' : ''}`}
            disabled={qualityLoading || playbackSettingSaving}
            onClick={() => savePlaybackSetting('background_compat_transcode', !bgCompatTranscode, setBgCompatTranscode)}
            title={group ? t("按播放顺序为需要转换的分集预转码") : t("配合“缓存后续 2 集”在后台将后续分集预转为 H.264 兼容格式，切集直接播放；默认关闭")}>
            <Zap size={15} />{t("后台转码 ")}{t(bgCompatTranscode ? '开' : '关')}
          </button>}
          {!mobile && downloadSuiteEnabled && <button aria-pressed={autoDelete} className={`btn btn-outline ${autoDelete ? 'btn-autonext-on' : ''}`}
            disabled={qualityLoading || playbackSettingSaving}
            title={group ? t("大集结束时删除本组已播完的原集文件和缓存，跳过的原集保留") : t("看完一集后删除该集的下载文件与播放缓存；开启前需确认")}
            onClick={() => autoDelete ? savePlaybackSetting('auto_delete_watched', false, setAutoDelete) : setConfirmAsk({
              title: '开启看完自动删除',
              message: group ? '大集结束后，将永久删除本组已播完的原集下载文件、在线播放缓存和转码缓存。跳过的原集保留。' : '看完一集后，将永久删除该集已下载的视频、在线播放缓存和转码缓存。需要时可重新下载。',
              okText: '开启自动删除', danger: true,
              onOk: () => savePlaybackSetting('auto_delete_watched', true, setAutoDelete),
            })}>
            <Trash2 size={15} />{group ? t('组末清已看 ') : t("看完自动删 ")}{t(autoDelete ? '开' : '关')}
          </button>}
        <div className="player-series-actions">
        {!mobile && <button
          aria-expanded={pickerOpen}
          className={`btn btn-outline series-picker-btn ${pickerOpen ? 'open' : ''}`}
          onClick={() => setPickerOpen((v) => !v)}
        >{t("切换剧集")}<span className="series-count">{t(seriesList.length)}</span>
          <ChevronDown size={15} />
        </button>}
          {!mobile && <button className="btn btn-outline player-download-jump" aria-controls="player-management"
            onClick={() => {
              if (portrait) setEpisodesOpen(true);
              requestAnimationFrame(() => downloadToolsRef.current?.scrollIntoView({
                behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'instant' : 'smooth', block: 'center',
              }));
            }}><Download size={15} />{t("下载管理")}</button>}
        </div>
        </div>
      </div>

      {pickerOpen && !actionsHidden && (
        <SeriesPicker
          seriesList={seriesList}
          activeSeriesId={activeSeriesId}
          pickerQuery={pickerQuery}
          setPickerQuery={setPickerQuery}
          downloadedMap={downloadedMap}
          storageMap={storageMap}
          storageTotal={storageTotal}
          cacheInfo={cacheInfo}
          compatCache={compatCache}
          current={current}
          onlineUrl={onlineUrl}
          compatMap={compatMap}
          currentIndex={currentIndex}
          selectedSeriesRef={selectedSeriesRef}
          fmtSize={fmtSize}
          onClose={() => setPickerOpen(false)}
          onSwitchSeries={switchSeries}
          onConfirmAsk={setConfirmAsk}
          onStopPlayback={stopPlayback}
          onDeleteDownloadedFiles={deleteDownloadedFiles}
          onRemoveSeries={removeSeries}
          onRemoveAllSeries={removeAllSeries}
          onClearCache={clearCache}
          onClearCompatCache={clearCompatCache}
        />
      )}

      <div className="player-viewing-layout">
      {/* 播放区 */}
      <div className="player-floating-slot" ref={floatingPlayer.attachSlot}>
        {floatingPlayer.floating && <div className="player-floating-placeholder" role="status">
          <p>{t("正在悬浮窗播放《")}{tc(detail?.series_title)}》</p>
          <button className="btn btn-outline" onClick={floatingPlayer.toggle}>{t("返回主窗口")}</button>
        </div>}
      </div>
      {lightsOffActive && createPortal(
        <div className="player-lights-layer" aria-hidden="true">
          <div className="player-lights-scrim" />
        </div>,
        document.body
      )}
      {createPortal(
      <div className={`player-stage ${immersive ? 'player-immersive-stage' : ''} ${windowFill ? 'player-window-fill' : ''} ${lightsOffActive ? 'player-lights-stage' : ''}`} data-picture-mode={pictureMode} ref={stageRef}
        onDoubleClick={(event) => {
          if (event.target.closest('.player-controls, button, input, select, textarea, a, [role="dialog"]')) return;
          clearTimeout(videoClickTimer.current);
          if (canPlay) return toggleFullscreen();
        }}>
          {pictureMode === 'ambient' && (
            <canvas ref={ambientCanvasRef} width={160} height={90} className="player-ambient-canvas" aria-hidden="true" />
          )}
          {holdSpeedVisible && (
            <div className="player-hold-speed-badge" role="status" aria-live="polite" aria-label={t('2 倍速播放中')}>
              <span className="player-hold-speed-chevrons" aria-hidden="true">
                <svg viewBox="0 0 16 12" width="12" height="9" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round">
                  <polygon className="player-hold-speed-chevron player-hold-speed-chevron-1" points="2.2,2.4 7.4,6 2.2,9.6" />
                  <polygon className="player-hold-speed-chevron player-hold-speed-chevron-2" points="8.4,2.4 13.6,6 8.4,9.6" />
                </svg>
              </span>
              <span className="player-hold-speed-value">2×</span>
            </div>
          )}
          {rateNotice !== null && !holdSpeedVisible && <div className="player-rate-notice" role="status" aria-live="polite">{t(rateNotice)}×</div>}
          {volumeNotice !== null && <div className="player-rate-notice" role="status" aria-live="polite">{t('音量 {0}%', [volumeNotice])}</div>}
          <VideoElement
            {...(softwareStream ? { videoRef, onBeforeDestroy: () => persistPosition(true), extension: activeStreamExtension || 'mp4' } : { ref: videoRef })}
            crossOrigin="anonymous"
            src={videoSrc || undefined}
            className="player-video"
            aria-busy={!canPlay || mediaBuffering}
            tabIndex={0}
            aria-label={t(mobile ? '视频画面，轻触显示控件，长按临时2倍速，双击全屏' : `视频画面，${formatShortcut(shortcuts.play, t)}播放或暂停`)}
            onClick={(event) => {
              if (mobile) return;
              const video = videoRef.current;
              if (!canPlay || !video || event.detail > 1) return;
              video.focus({ preventScroll: true });
              clearTimeout(videoClickTimer.current);
              videoClickTimer.current = setTimeout(() => {
                if (video.paused) video.play().catch(() => showToast('暂时无法播放，请重试本集'));
                else video.pause();
              }, 300);
            }}
            onLoadedMetadata={handleMetadata}
            onTimeUpdate={prepareNextEpisode}
            onSeeking={() => { if (loadedMediaRef.current?.clip) loadedMediaRef.current.jumping = true; }}
            onSeeked={event => {
              if (!event.currentTarget?.ended) completionHandledRef.current = '';
              syncMovieChapter(event.currentTarget, true);
              if (loadedMediaRef.current) loadedMediaRef.current.jumping = false;
              scheduleSeekPersist(event);
            }}
            onPlay={(event) => {
              if (!event.currentTarget?.ended) completionHandledRef.current = '';
              onPlaybackPausedChange?.(false);
              const media = loadedMediaRef.current;
              if (bossHiddenRef.current || !activeRef.current || !canPlay || playbackVersion !== mediaVersion.current || !media || media.version !== mediaVersion.current || media.element !== event.currentTarget) {
                event.currentTarget.pause();
                return;
              }
              window.electronAPI.setKeepAwake?.(true).catch?.(() => {});
            }}
            onRateChange={(event) => {
              const v = event.currentTarget;
              if (!canPlay || v !== videoRef.current || v.readyState === 0 || loadedMediaRef.current?.version !== mediaVersion.current) return;
              if (v.currentSrc && v.currentSrc !== videoSrc) return;
              if (isHoldSpeedEngaged()) {
                if (v.playbackRate !== 2 || v.defaultPlaybackRate !== 2) {
                  v.defaultPlaybackRate = 2;
                  v.playbackRate = 2;
                }
                return;
              }
              if (v.playbackRate !== playbackRateRef.current) changePlaybackRate(v.playbackRate);
            }}
            onVolumeChange={(event) => {
              const v = event.currentTarget;
              if (v !== videoRef.current || !Number.isFinite(v.volume) || v.volume < 0 || v.volume > 1) return;
              if (v.volume === volumeRef.current && v.muted === mutedRef.current) return;
              volumeRef.current = v.volume;
              mutedRef.current = v.muted;
              savePlaybackPreferences();
            }}
            onEnded={(event) => {
              const video = event?.currentTarget || videoRef.current;
              const loaded = loadedMediaRef.current;
              if (!activeRef.current || !canPlay || playbackVersion !== mediaVersion.current) return;
              if (video && videoRef.current && video !== videoRef.current) return;
              if (loaded && video && loaded.element !== video) return;
              if (loaded && loaded.version !== mediaVersion.current) return;
              if (video && !sameMediaUrl(video.currentSrc, videoSrc)) return;
              handleEnded();
            }}
            onPause={(event) => {
              window.electronAPI.setKeepAwake?.(false).catch?.(() => {});
              persistPosition(true);
              const video = event?.currentTarget || videoRef.current;
              if (video?.ended && activeRef.current && canPlay && playbackVersion === mediaVersion.current
                && (!videoRef.current || video === videoRef.current)
                && sameMediaUrl(video.currentSrc, videoSrc)) handleEnded();
              onPlaybackPausedChange?.(true, { automatic: automaticTransitionRef.current });
            }}
            onPlaying={(event) => { window.electronAPI.setKeepAwake?.(true).catch?.(() => {}); onPlaybackPausedChange?.(false); handlePlaying(event); prepareNextEpisode(event); }}
            onWaiting={() => { if (canPlay && playbackVersion === mediaVersion.current) setMediaBuffering(true); }}
            onCanPlay={() => { if (canPlay && playbackVersion === mediaVersion.current) setMediaBuffering(false); }}
            onError={(event) => {
              if (!canPlay || compatRequestRef.current || playbackVersion !== mediaVersion.current) return;
              if (videoRef.current && event.currentTarget !== videoRef.current) return;
              if (event.currentTarget.currentSrc && event.currentTarget.currentSrc !== videoSrc) return;
              if (movie && playingMovie.current === movie) {
                const at = currentPosition();
                playingMovie.current = null;
                disposeMovie(movie);
                movieNextCheck.current = Date.now() + 15000;
                showToast('连续音画读取失败，已切回原集');
                goToEpisode(currentIndex, at, true);
                return;
              }
              retryAutoplayRef.current = !event.currentTarget.paused;
              const errorCode = event.currentTarget.error?.code;
              // A file can be evicted between the prefetch and the first media read.
              if (onlineQualityRef.current?.diskCompat && compatUrl && [2, 3, 4].includes(errorCode)) {
                startOnlinePlay(currentIndex, currentPosition(), true,
                  loadedMediaRef.current ? !loadedMediaRef.current.element.paused : pendingAutoplayRef.current);
                return;
              }
              // Chromium also reports an unavailable HTTP stream as unsupported source (4).
              const unavailableOnline = errorCode === 4 && videoSrc === onlineUrl;
              if (unavailableOnline && reconnectOnce()) return;
              const failedDecode = [3, 4].includes(errorCode);
              if (isOnlinePlaying && failedDecode && onlineQuality === 'auto' && !autoCompat && reconnectOnce()) return;
              if (!failedDecode && errorCode === 2 && reconnectOnce()) return;
              if (isOnlinePlaying && (errorCode === 2 || unavailableOnline)) {
                recoverOnlineFailure(current, '在线播放失败，正在尝试本地文件或下载');
                return;
              }
              if (!failedDecode) {
                const seekTo = currentPosition(); resetPlayback(); pendingSeekRef.current = seekTo;
                setPlaybackError('视频加载失败，请重试本集或检查网络');
              }
              setMediaBuffering(false);
              setDecodeFailed(failedDecode);
              if (failedDecode && !unavailableOnline && reportHardwareDecodeFailure()) return;
              showToast(failedDecode ? '片源暂时无法播放，请先重新连接片源' : '视频加载失败，请重试本集或检查网络');
              if (failedDecode && !unavailableOnline) tryAutoCompat(currentIndex);
            }}
          />
        {cleanupVisible && cleanupReport?.sid === activeSeriesId &&
          <div className="group-cleanup-notice" role="status" data-failed={cleanupReport.failed}>
            <strong>{cleanupReport.label}</strong>
            {cleanupReport.note && <small>{cleanupReport.note}</small>}
          </div>}
        <canvas ref={transitionFrameRef} className="player-transition-frame" aria-hidden="true"
          style={{ visibility: holdingFrame ? 'visible' : 'hidden' }} />
        {playbackEnhanceEnabled && <VideoEnhancement videoRef={videoRef} source={mediaSource} available={visualActive} enhancement={enhancement} />}
        {danmakuCommunityEnabled && (danmakuSource === 'official'
          ? <OfficialDanmaku clipOffset={movieClip?.start || 0} videoRef={videoRef} source={mediaSource} available={visualActive} danmaku={danmaku} />
          : <CommentDanmaku videoRef={videoRef} source={mediaSource} available={visualActive} danmaku={danmaku} />)}
      <PlayerControls floating={floatingPlayer.floating || nativePictureInPicture} onToggleFloating={stealthDeskEnabled ? async () => {
          if (document.querySelector('.stealth-mode')) throw new Error('请先退出小窗模式');
          changeWindowFill(false);
          const video = videoRef.current;
          if (window.electronAPI.enterNativePictureInPicture) {
            const result = await window.electronAPI.enterNativePictureInPicture(video?.videoWidth,video?.videoHeight);
            if (!result?.success) throw new Error(result?.error || '画中画开启失败');
            return;
          }
          if (floatingPlayer.floating) { floatingPlayer.toggle(); return; }
          if (document.pictureInPictureElement === video) { await document.exitPictureInPicture(); return; }
          const settings = await window.electronAPI.getSettings();
          if (settings?.picture_in_picture_mode === 'native') {
            if (!document.pictureInPictureEnabled || !video?.requestPictureInPicture) throw new Error('当前系统不支持原生画中画');
            await video.requestPictureInPicture();
            return;
          }
          const owner = stageRef.current?.ownerDocument || document;
          if (owner.fullscreenElement) await owner.exitFullscreen();
          floatingPlayer.toggle();
        } : undefined} onOpenSettings={onNavigate ? () => onNavigate('settings') : undefined} danmaku={danmakuCommunityEnabled && showDanmakuControls && !pureWatchMode ? danmaku : null} enhancement={playbackEnhanceEnabled ? enhancement : null} continuing={autoAdvancing && !playbackError && !decodeFailed} autoContinue={!!nextForPlayback(currentIndex)} holdSpeedActive={holdSpeedVisible} shortcuts={shortcuts} onToggleFullscreen={toggleFullscreen} portrait={portrait} windowFill={windowFill} onWindowFill={changeWindowFill} lightsOff={lightsDimmed} onToggleLightsOff={playbackEnhanceEnabled && lightsOffEnabled ? toggleLightsOff : undefined} videoRef={videoRef} stageRef={stageRef} source={mediaSource} available={canPlay} immersive={immersive}
          seriesSkip={seriesSkipSettings} onSeriesSkipChange={changeSeriesSkipSettings}
          seriesId={activeSeriesId}
          seriesTitle={detail?.series_title} episodes={episodes} currentIndex={currentIndex} onEpisodeChange={goToEpisode}
          onSelectSeason={playbackEnhanceEnabled ? (externalSelectSeason || (!mobile ? switchToSeason : undefined)) : undefined}
          switchingSeasonId={externalSelectSeason ? externalSwitchingSeasonId : switchingSeasonId}
          grouping={playbackEnhanceEnabled ? grouping : null} onGroupSeek={seekInGroup} movieClip={movieClip}
          episodesOpen={episodesOpen} onOpenEpisodes={mobile ? () => setEpisodesOpen(true) : undefined}
          onOpenDownloads={mobile && downloadSuiteEnabled ? () => onNavigate?.('manager') : undefined}
          cacheNext={cacheNext} autoNext={autoNext} autoDelete={autoDelete} playbackSettingsBusy={qualityLoading || playbackSettingSaving}
          onToggleCacheNext={mobile ? () => savePlaybackSetting('cache_next_episode', !cacheNext, setCacheNext) : undefined}
          onToggleAutoNext={mobile ? () => setAutoNext(value => !value) : undefined}
          onToggleAutoDelete={mobile && downloadSuiteEnabled ? () => autoDelete
            ? savePlaybackSetting('auto_delete_watched', false, setAutoDelete)
            : setConfirmAsk({
              title: '开启看完自动删除',
              message: group ? '大集结束后，将永久删除本组已播完的原集下载文件、在线播放缓存和转码缓存。跳过的原集保留。' : '看完一集后，将永久删除该集已下载的视频、在线播放缓存和转码缓存。需要时可重新下载。',
              okText: '开启自动删除', danger: true,
              onOk: () => savePlaybackSetting('auto_delete_watched', true, setAutoDelete),
            }) : undefined}
          onControlsHiddenChange={setControlsHidden}
          seriesLocked={seriesLocked} onToggleSeriesLock={onToggleSeriesLock}
          decoderMode={fastConversion ? 'hardware' : softwareDecode ? 'software' : 'auto'} onDecoderChange={changeDecoder} decoderBusy={qualityLoading || playbackSettingSaving}
          onlineQuality={onlineQuality} supportsOnlineQuality={supportsOnlineQuality} onQualityChange={changeOnlineQuality}
          pictureMode={pictureMode} onPictureModeChange={changePictureMode} rate={playbackRate} onRateChange={changePlaybackRate} onError={showToast}
          windowOpacity={windowOpacity} onWindowOpacityChange={!mobile && stealthDeskEnabled && window.electronAPI?.setWindowOpacity ? changeWindowOpacity : undefined}
          mousePassthrough={mousePassthrough} mousePassthroughKey={mousePassthroughKey}
          onToggleMousePassthrough={!mobile && stealthDeskEnabled && window.electronAPI?.toggleMousePassthrough ? toggleMousePassthrough : undefined}
          portraitFitted={portraitFitted}
          onFitPortraitWindow={!mobile && stealthDeskEnabled && window.electronAPI?.fitPortraitWindow ? fitPortraitWindow : undefined}
          onSaveScreenshot={!mobile && playbackEnhanceEnabled && window.electronAPI?.saveVideoScreenshot ? saveVideoScreenshot : undefined}
          onSendDanmaku={danmakuCommunityEnabled && accountEnabled && !pureWatchMode && /^[0-9]{6,30}$/.test(String(activeSeriesId)) && current?.vid && window.electronAPI?.publishAccountInteraction ? sendLiveDanmaku : undefined} />
        {nextSeasonPrompt && <div className="player-next-season-banner" role="status">
          <span>{t('本季已播完 · 发现下一季《{0}》', [tc(nextSeasonPrompt.series_title)])}</span>
          <div className="player-next-season-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={playPromptedNextSeason}>{t('立即播放下一季')}</button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setNextSeasonPrompt(null)}>{t('暂不播放')}</button>
          </div>
        </div>}
        {!canPlay && (() => {
          const activeOnlineLoading = !playbackError && onlineProgress && onlineProgress.vid && (!current || current.vid === onlineProgress.vid);
          const compactLoading = activeOnlineLoading || (!playbackError && mobile && localFileUrl && !localUrl);
          return (
          <div className={`player-placeholder${holdingFrame && !playbackError ? ' player-placeholder-over-frame' : ''}${compactLoading ? ' player-placeholder-loading' : ''}`} style={{ position: 'absolute', inset: 0, zIndex: 3 }}>
            {t(playbackError ? (
              <><Film size={34} /><p role="alert">{t(playbackError)}</p><div className="player-placeholder-actions">
                <button className="btn btn-primary" onClick={retryUserPlayback}>{t(current?.status === 'completed' ? '重试本集' : '重试本集（在线播放）')}</button>
                {!mobile && String(detail?.series_id) === String(activeSeriesId) && !fallbackRef.current?.submitting && canChooseLocal(current, String(activeSeriesId)) && <button className="btn btn-outline" onClick={chooseLocalPlayback}>{t("播放已有本地文件")}</button>}
                {current?.vid && <button className="btn btn-outline" onClick={() => startOnlinePlay(currentIndex, undefined, true)}>{t("重新连接片源")}</button>}
                {current?.vid && window.electronAPI?.rotateDeviceFingerprint && <button className="btn btn-outline" disabled={rotatingFingerprint} onClick={async () => {
                  if (rotatingFingerprint) return;
                  setRotatingFingerprint(true);
                  try {
                    const res = await window.electronAPI.rotateDeviceFingerprint().catch(() => null);
                    if (res?.success) showToast(t('已切换设备指纹为 {0}，正在重试', [res.profile?.label || '新设备']));
                    startOnlinePlay(currentIndex, undefined, true);
                  } finally {
                    setRotatingFingerprint(false);
                  }
                }}>{t("切换设备指纹重试")}</button>}
                {!mobile && current?.vid && !current.locked && (decodeFailed || current?.status === 'completed') && !fallbackRef.current?.submitting && <button className="btn btn-outline" onClick={() => startCompatPlay(currentIndex, true, true)}>{t("转码后播放")}</button>}
              </div></>
            ) : immersive && activeOnlineLoading ? null
            : activeOnlineLoading ? (
              <div className="player-loading-indicator player-loading-card" role="status">
                <div className="player-loading-head">
                  <RefreshCw size={15} className="spin" />
                  <p>{t(onlineProgress.phase === 'preparing' ? '正在连接片源…' : onlineProgress.phase === 'queued' ? '等待其他视频转换完成…' : onlineProgress.phase === 'transcoding' ? '正在转换为可播放格式…' : onlineProgress.phase === 'decrypting' ? '正在准备播放…' : '正在缓冲在线播放…')}</p>
                  <button type="button" className="player-loading-cancel" onClick={() => stopPlayback()}>{t("取消播放")}</button>
                </div>
                {!['preparing', 'queued'].includes(onlineProgress.phase) && <div className="player-wait-bar">
                  <div className="player-wait-fill" style={{ width: `${onlineProgress.percent || 0}%` }} />
                </div>}
                <span className="player-placeholder-sub">
                  {t(onlineProgress.phase === 'preparing' ? '获取可播放地址' : onlineProgress.phase === 'queued' ? '已排队，轮到本集后开始转换' : `${onlineProgress.percent || 0}%`)}
                  {onlineProgress.total && !['transcoding', 'queued'].includes(onlineProgress.phase) ? ` · ${(onlineProgress.received / 1048576).toFixed(1)} / ${(onlineProgress.total / 1048576).toFixed(1)} MB` : ''}
                  {onlineProgress.bytesPerSecond > 0 && onlineProgress.phase === 'downloading' ? ` · ${(onlineProgress.bytesPerSecond / 1048576).toFixed(1)} MB/s` : ''}
                  {t(' · 不写入下载目录')}
                </span>
              </div>
            ) : mobile && localFileUrl && !localUrl ? (
              <div className="player-loading-indicator" role="status"><RefreshCw size={15} className="spin" /><p>{t("正在读取本机视频…")}</p></div>
            ) : waitingFor != null ? (
              <>
                <RefreshCw size={30} className="spin" />
                <p>{t("第 {0} 集正在下载，完成后自动播放…", [waitingFor])}</p>
                {t((() => {
                  const ep = episodes.find((e) => e.vid_index === waitingFor);
                  return ep && ep.status === 'downloading' ? (
                    <div className="player-wait-bar">
                      <div className="player-wait-fill" style={{ width: `${ep.progress || 0}%` }} />
                    </div>
                  ) : null;
                })())}
                <span className="player-placeholder-sub">{t("下载完成后继续本集；取消等待不会停止下载")}</span>
                <button className="btn btn-outline" onClick={() => stopPlayback('已取消等待，下载会继续；可在下载管理查看')}>{t("取消等待")}</button>
              </>
            ) : current?.locked || (episodes.length > 0 && episodes.every((ep) => ep.locked)) ? (
              <><Film size={34} /><p>{t("需在来源平台解锁后观看")}</p><span className="player-placeholder-sub">{t("本应用不提供解锁")}</span></>
            ) : !playbackRequested && current ? (
              <><Film size={34} /><p>{t("第 {0} 集 · 等待播放", [current.vid_index])}</p>
                <button className="btn btn-primary" onClick={() => goToEpisode(current.vid_index, pendingSeekRef.current)}>
                  <Play size={15} />{t("播放本集")}</button>
                <span className="player-placeholder-sub">{t("点击后继续观看，也可选择其他集数")}</span>
              </>
            ) : current ? (
              <>
                <Film size={34} />
                <p>{t("第 {0} 集 · {1}", [current.vid_index, t(current.status === 'downloading' ? '正在下载' : current.status === 'pending' ? '排队中' : '尚未下载')])}
                </p>
                {current.status === 'downloading' && (
                  <div className="player-wait-bar">
                    <div className="player-wait-fill" style={{ width: `${current.progress || 0}%` }} />
                  </div>
                )}
                <div className="player-placeholder-actions">
                  <button className="btn btn-primary" onClick={() => startOnlinePlay(current.vid_index)}>
                    <Play size={15} />{t("在线播放（不下载）")}</button>
                  <button className="btn btn-outline" disabled={qualityLoading} onClick={() => downloadEpisode(current.vid_index)}>
                    <Download size={15} />{t("下载本集")}</button>
                </div>
                <span className="player-placeholder-sub">{t("在线播放不保存到下载目录，准备产生的临时文件会自动清理")}</span>
              </>
            ) : (
              <>
                <Film size={34} />
                <p>{t("请选择一集开始播放")}</p>
              </>
            ))}
          </div>
          );
        })()}

        {!immersive && canPlay && holdingFrame && frameWaiting && !mediaBuffering && !compatProgress && !decodeFailed && (
          <div className="player-loading-indicator player-loading-floating player-loading-card" role="status">
            <div className="player-loading-head">
              <Film size={16} />
              <p>{t(softwareStream && videoRef.current?.paused ? '已暂停，继续播放后显示新画面' : '正在等待新画面…')}</p>
            </div>
            <div className="player-placeholder-actions">
              {softwareStream && videoRef.current?.paused && <button className="btn btn-primary"
                onClick={() => videoRef.current?.play().catch(() => showToast('暂时无法播放，请重试本集'))}>{t("继续播放")}</button>}
              <button className="btn btn-outline" onClick={() => retryPlayback(!videoRef.current?.paused)}>{t("重新加载本集")}</button>
              <button className="btn btn-outline" onClick={() => stopPlayback()}>{t("取消播放")}</button>
            </div>
          </div>
        )}

        {!immersive && canPlay && mediaBuffering && !compatProgress && (
          <div className="player-loading-indicator player-loading-floating" role="status">
            <RefreshCw size={15} className="spin" />
            <p>{t("正在加载视频…")}</p>
            <button type="button" className="player-loading-cancel" onClick={() => stopPlayback()}>{t("取消播放")}</button>
          </div>
        )}

        {/* 兼容模式浮层：解码失败提示 / 转码进度 */}
        {compatProgress && compatProgress.vidIndex === currentIndex && (
          <div className="compat-overlay">
            <RefreshCw size={26} className="spin" />
            <p>{t("正在转码为兼容格式（H.264）…")}</p>
            <div className="player-wait-bar">
              <div className="player-wait-fill" style={{ width: `${compatProgress.percent || 0}%` }} />
            </div>
            <span className="compat-overlay-sub">
              {compatProgress.percent || 0}{t("% · 正在处理当前视频，完成后切换到兼容片源")}</span>
            <button className="btn btn-outline" onClick={() => stopPlayback('转码已取消，可重试本集继续观看')}>{t("取消转码")}</button>
          </div>
        )}

        {!compatProgress && decodeFailed && canPlay && (
          <div className="compat-overlay">
            <Film size={30} />
            <p>{t(showHardwareDecodeFailure ? "硬件视频解码暂不可用" : "当前片源暂时无法播放")}</p>
            <span className="compat-overlay-sub" role={showHardwareDecodeFailure || compatError ? 'alert' : undefined}>
              {showHardwareDecodeFailure
                ? t("请重试本集；若仍无画面，可完全退出后重新打开应用，或选择转码后播放。")
                : t(compatError || (mobile ? '请重新连接片源，或在播放设置中更换画质。安卓兼容转码尚未接入。' : '请先重新连接片源；若仍有画面或格式问题，可尝试转码为 H.264 兼容格式。'))}
            </span>
            <div className="player-placeholder-actions">
              <button className="btn btn-primary" onClick={retryUserPlayback}>{t("重试本集")}</button>
              <button className="btn btn-outline" onClick={() => startOnlinePlay(currentIndex, undefined, true)}>{t("重新连接片源")}</button>
              {!mobile && !softwareDecode && <button className="btn btn-outline" onClick={() => changeDecoder('software')}>
                {t("开启软件解码")}</button>}
              {!mobile && <button className="btn btn-outline" onClick={() => startCompatPlay(currentIndex, true, true)}>
                <Zap size={15} />{t("重新转码后播放")}</button>}
              <button className="btn btn-outline" onClick={() => onNavigate?.('settings')}>{t("播放设置")}</button>
            </div>
          </div>
        )}
      </div>, floatingPlayer.host)}

      {mobile && episodesOpen && <button className="mobile-episode-scrim" aria-label={t("关闭选集")} onClick={() => setEpisodesOpen(false)} />}
      <section className="player-episode-panel" id="player-episode-panel" aria-label={t("选集")} role={mobile && episodesOpen ? 'dialog' : undefined} aria-modal={mobile && episodesOpen ? true : undefined}>
      {mobile ? <div className="mobile-episode-head"><h3>{t("选集")}</h3><button className="btn btn-outline btn-sm" onClick={() => setEpisodesOpen(false)}>{t("关闭")}</button></div> : <h3 className="portrait-episode-heading">{t("选集")}</h3>}
      {/* 播放中的集信息 */}
      {current && (
        <div className="player-now">
          <span className="player-now-title">
            {t("《{0}》第 {1} 集", [tc(detail?.series_title || ''), current.vid_index])}</span>
          {current.title && (titleIsSynopsis
            ? <Synopsis as="span" className="player-now-sub" text={current.title} auto={active} />
            : <span className="player-now-sub">{tc(current.title)}</span>)}
          <span className={`player-now-status status-${current.status}`}>
            {t(current.locked ? '锁定' : current.status === 'completed' ? '可播放' : current.status === 'downloading' ? `下载中 ${current.progress || 0}%` : current.status === 'pending' ? '排队中' : '未下载')}
          </span>
        </div>
      )}

      {detail?.web_accessible_episodes != null && detail.web_accessible_episodes < detail.total && (
        <p className="player-tips">{t("网页标记前 {0} 集可访问；仅有预览或无完整片源时，自动尝试 App 片源。", [detail.web_accessible_episodes])}</p>
      )}

      {episodes.some((ep) => ep.locked) && <p className="player-tips">{t("锁定集需在来源平台解锁，本应用不提供解锁；连播会跳过锁定集。")}</p>}

      {cleanupReport?.sid === activeSeriesId && <p className="player-tips">
        {t('上次清理 · {0}', [cleanupReport.label])}{cleanupReport.note && ' · ' + cleanupReport.note}
      </p>}
      {/* 分集列表 */}
      {group && <p className="player-tips">{t('第 {0} / {1} 大集 · 原第 {2} 集 · 组内连续播放，进度条按可播放原集等分', [group.number, grouping.groups.length, group.range])}</p>}
      <div className="player-episodes">
        {(group?.members || episodes).map((ep) => {
          const isCurrent = ep.vid_index === currentIndex;
          return (
            <button
              key={ep.vid_index}
              disabled={ep.locked === true}
              aria-label={t(`第 ${ep.vid_index} 集`)}
              aria-pressed={isCurrent}
              className={`ep-chip ep-${ep.status} ${isCurrent ? 'ep-current' : ''}`}
              onClick={() => {
                if (mobile) { goToEpisode(ep.vid_index); setEpisodesOpen(false); return; }
                clearTimeout(episodeClickTimer.current);
                episodeClickTimer.current = setTimeout(() => goToEpisode(ep.vid_index), 250);
              }}
              title={
                t(ep.locked ? '需在来源平台解锁' : bgCompatReady[ep.vid_index]
                  ? '已后台预转兼容格式 · 点击秒播'
                  : ep.status === 'completed'
                  ? '点击播放（本地）'
                  : ep.status === 'downloading' || ep.status === 'pending'
                  ? '下载继续，点击在线播放'
                  : '点击在线播放（不下载）· 双击加入下载')
              }
              onDoubleClick={() => {
                if (mobile || ep.status === 'completed') return;
                clearTimeout(episodeClickTimer.current);
                downloadEpisode(ep.vid_index);
              }}
            >
              <span className="ep-num">{t(ep.vid_index)}</span>{ep.locked && <span className="ep-lock-label">{t("锁定")}</span>}
              {ep.status === 'completed' && <Check size={11} className="ep-badge" />}
              {ep.status === 'downloading' && (
                <span className="ep-progress" style={{ width: `${ep.progress || 0}%` }} />
              )}
              {onlineVid === ep.vid && <span className="ep-online-dot" />}
            </button>
          );
        })}
      </div>

      <div className="player-tips">{t("快捷键：")}{SHORTCUT_ACTIONS.map(action => `${formatShortcut(shortcuts[action.id], t)} ${t(action.label)}`).join(' · ')}{t("。可在设置中更改。")}<br />
        <b>{t("未锁定的灰色分集点一下即可在线播放")}</b>{t("（不保存到下载目录）；双击才加入下载队列。 连播时遇到未下载的集会自动转在线播放。")}</div>

      {!actionsHidden && playbackEnhanceEnabled && (
        <SeasonSwitcher
          seriesId={activeSeriesId}
          active={active && !actionsHidden}
          switchingId={switchingSeasonId}
          hintText="共 {0} 季，点击直接切换播放"
          variant="section"
          disableUpcoming
          onSelectSeason={switchToSeason}
          onBatchDownloadSeasons={!mobile && downloadSuiteEnabled && typeof window.electronAPI?.hongguoDownloadBatch === 'function' ? handleBatchDownloadSeasons : undefined}
          onCancelBatchDownload={handleCancelBatchDownloadSeasons}
          batchDownloading={seasonBatchState.running}
          batchStatusText={seasonBatchState.statusText}
        />
      )}

      {downloadSuiteEnabled && <div className="player-management" id="player-management" ref={downloadToolsRef} hidden={actionsHidden}>
        <h3 id="player-download-heading">{t("下载清晰度")}</h3>
        <div className="player-management-actions">
            <select className="input-field" aria-labelledby="player-download-heading" value={downloadQuality} disabled={qualityLoading}
              title={t("手动下载及自动画质的下载回退使用此项。红果片源所选清晰度不可用或下载失败时，自动尝试更低清晰度，并在下载管理中提示；已有文件保留。")}
              onChange={(event) => setDownloadQuality(event.target.value)}>
              {DOWNLOAD_QUALITY_OPTIONS.map(quality => <option key={quality} value={quality}>{t(downloadQualityLabel(quality))}</option>)}
            </select>
          <button className="btn btn-outline" onClick={() => downloadMissing()} disabled={qualityLoading}>
            <Download size={15} />{t("下载未完成集")}</button>
          <button
            className="btn btn-primary"
            onClick={openMergeDialog}
            disabled={merging || playableCount === 0}
            title={t("把已下载的分集合并成单个 mp4，方便一次性看完")}
          >
            <Layers size={15} />
            {t(merging ? '提交中...' : '合并导出全集')}
          </button>
          <button className="btn btn-outline" onClick={() => downloadEpisode(current.vid_index)}
            disabled={qualityLoading || !current || current.locked || current.status === 'completed'}>
            <Download size={15} />{t("下载本集")}</button>
          {[5, 10].map(count => (
            <button key={count} className="btn btn-outline" onClick={() => downloadMissing(count)}
              disabled={qualityLoading || !current || !episodes.some(ep => ep.vid_index > current.vid_index)}
              title={t(`从当前集的下一集开始，最多下载 ${count} 集；跳过已完成和锁定集数`)}>
              <Download size={15} />{t("下载后")}{t(count)}{t("集")}</button>
          ))}
          <button className="btn btn-outline" onClick={downloadFollowing}
            disabled={qualityLoading || !current || followingDownload}
            title={t("包含当前集，下载至末集；跳过已完成、已排队和锁定集数")}>
            <Download size={15} />{t(followingDownload ? '提交中…' : '从本集下载至末集')}
          </button>
          {isHongguoSeries && (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={downloadDanmaku}
                aria-label={t("下载视频时同步下载弹幕")}
                disabled={qualityLoading || danmakuToggleSaving}
                className={`btn btn-outline player-danmaku-toggle ${downloadDanmaku ? 'is-on' : ''}`}
                onClick={() => toggleDownloadDanmaku(!downloadDanmaku)}
                title={t(downloadDanmaku
                  ? '已开启：在播放页下载本集或批量下载时同步保存 .danmaku.json 弹幕文件'
                  : '已关闭：播放页仅下载视频；点击可开启同步下载弹幕')}
              >
                <span className="player-toggle-dot" aria-hidden="true" />
                <span>{t("同步下弹幕")}</span>
              </button>
              {typeof window.electronAPI?.exportDanmakuOnly === 'function' && (
                <>
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={danmakuExporting || !current || current.locked}
                    onClick={() => downloadDanmakuOnly([current.vid_index], `第 ${current.vid_index} 集`)}
                    title={t("仅下载当前集弹幕文件，不下载视频（若本集已下载视频，会自动匹配存放用于离线播放）")}
                  >
                    <Download size={15} />{t(danmakuExporting ? '导出中…' : '仅下本集弹幕')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={danmakuExporting || !episodes.some(ep => !ep.locked)}
                    onClick={() => downloadDanmakuOnly(null, '全剧')}
                    title={t("仅下载全剧可访问分集的弹幕文件，不下载视频；已有完整弹幕的分集会自动跳过")}
                  >
                    <Download size={15} />{t(danmakuExporting ? '导出中…' : '仅下全剧弹幕')}
                  </button>
                </>
              )}
            </>
          )}
        </div>
        {danmakuProgress && (
          <div className={`player-danmaku-progress is-${danmakuProgress.status}`} role="status" aria-live="polite">
            <div className="player-danmaku-progress-head">
              <div className="player-danmaku-progress-summary">
                <span className={`player-danmaku-status-pill is-${danmakuProgress.status}`}>
                  {danmakuProgress.status === 'running' ? (
                    <><RefreshCw size={11} className="spin" />{t("下载中")}</>
                  ) : danmakuProgress.status === 'paused' ? (
                    <><Pause size={11} />{t("已暂停")}</>
                  ) : danmakuProgress.status === 'done' ? (
                    <><Check size={11} />{t("已完成")}</>
                  ) : danmakuProgress.status === 'cancelled' ? (
                    t("已取消")
                  ) : (
                    t("失败")
                  )}
                </span>
                <span className="player-danmaku-progress-text">
                  {danmakuProgress.status === 'running' || danmakuProgress.status === 'paused'
                    ? (
                      <>
                        {t("弹幕")}（{t(danmakuProgress.label)}）
                        {danmakuProgress.total > 0 ? ` · ${danmakuProgress.done} / ${danmakuProgress.total} ${t("集")}` : ''}
                        {danmakuProgress.vidIndex ? ` · ${t("第 {0} 集", [danmakuProgress.vidIndex])}` : ''}
                        {danmakuProgress.items > 0 ? ` · ${t("已获取")} ${danmakuProgress.items} ${t("条")}` : ''}
                      </>
                    )
                    : t(danmakuProgress.message || '弹幕导出完成')}
                </span>
              </div>
              <div className="player-danmaku-progress-controls">
                {(danmakuProgress.status === 'running' || danmakuProgress.status === 'paused') && (
                  <>
                    <button
                      type="button"
                      className={`btn-chip player-danmaku-ctrl-btn ${danmakuProgress.status === 'paused' ? 'is-resume' : ''}`}
                      onClick={togglePauseDanmakuExport}
                    >
                      {danmakuProgress.status === 'paused'
                        ? <><Play size={11} />{t("继续")}</>
                        : <><Pause size={11} />{t("暂停")}</>}
                    </button>
                    <button
                      type="button"
                      className="btn-chip player-danmaku-ctrl-btn"
                      onClick={cancelDanmakuExport}
                    >
                      {t("取消")}
                    </button>
                  </>
                )}
                {danmakuProgress.status !== 'running' && danmakuProgress.status !== 'paused' && (
                  <button
                    type="button"
                    className="player-danmaku-progress-close"
                    aria-label={t("关闭")}
                    onClick={() => setDanmakuProgress(null)}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
            {danmakuProgress.status !== 'error' && (
              <div className="player-danmaku-bar-row">
                <div className="player-danmaku-progress-track">
                  <div
                    className={`player-danmaku-progress-fill ${danmakuProgress.status === 'running' && danmakuProgress.percent === 0 ? 'is-indeterminate' : ''}`}
                    style={{ width: `${Math.max(danmakuProgress.status === 'running' ? 3 : 0, danmakuProgress.percent)}%` }}
                  />
                </div>
                <span className="player-danmaku-pct">{danmakuProgress.percent}%</span>
              </div>
            )}
            {danmakuProgress.directory && (
              <button
                type="button"
                className="player-danmaku-folder-link"
                title={t("点击打开保存文件夹")}
                onClick={() => openDanmakuExportFolder(danmakuProgress.directory)}
              >
                <Folder size={13} />
                <span className="player-danmaku-folder-path">{t("保存到：")}{danmakuProgress.directory}</span>
                <span className="player-danmaku-folder-open">{t("打开文件夹")}</span>
              </button>
            )}
          </div>
        )}
      </div>}

      </section>
      </div>

      <div className="player-footer" hidden={actionsHidden}>
        {!mobile && dlnaCastEnabled && <CastPanel seriesId={activeSeriesId} episode={current} title={detail?.series_title} videoRef={videoRef} />}
        {danmakuCommunityEnabled && !pureWatchMode && /^[0-9]{6,30}$/.test(String(activeSeriesId)) ? (
          <CommunityPanel seriesId={activeSeriesId} episodeId={current?.vid} title={detail?.series_title || ''} cover={detail?.cover || ''}
            trailingAction={downloadSuiteEnabled ? <NasDownload seriesId={activeSeriesId} quality={downloadQuality} disabled={qualityLoading} /> : null}>
            {playbackEnhanceEnabled && <SequelFinder seriesId={activeSeriesId} active={active && !actionsHidden} />}
          </CommunityPanel>
        ) : (playbackEnhanceEnabled || downloadSuiteEnabled) ? <div className="player-footer-tools">
          {playbackEnhanceEnabled && <SequelFinder seriesId={activeSeriesId} active={active && !actionsHidden} />}
          {downloadSuiteEnabled && <NasDownload seriesId={activeSeriesId} quality={downloadQuality} disabled={qualityLoading} />}
        </div> : null}
      </div>
      {toast && <div className="dm-toast dm-toast-success" onClick={() => setToast(null)}>
        {t(toast)}
        {lastScreenshotPath && toast.includes('高清截图已保存') && window.electronAPI?.showInFolder && (
          <button type="button" className="player-toast-action" onClick={event => {
            event.stopPropagation();
            window.electronAPI.showInFolder(lastScreenshotPath);
          }}>{t('打开所在位置')}</button>
        )}
      </div>}

      <PlayerDialogs
        mergeAsk={mergeAsk}
        detail={detail}
        playableCount={playableCount}
        mergeError={mergeError}
        merging={merging}
        onCloseMerge={closeMergeDialog}
        onMergeSeries={mergeThisSeries}
        confirmAsk={confirmAsk}
        onCloseConfirm={() => setConfirmAsk(null)}
      />
    </div>
  );
}

export default Player;
