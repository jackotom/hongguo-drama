import { t, tc as rawTc, useLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, Settings as SettingsIcon, PictureInPicture, Moon, Sun, Lock, Unlock } from './icons';
import './PlayerControls.css';
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, formatShortcut, ignoresPlaybackShortcut, shortcutKey } from '../shortcuts';
import { VideoEnhancementControls } from './VideoEnhancement';
import { DanmakuSettings } from './CommentDanmaku';
import { formatClock, formatQualityMeta, PICTURE_MODES, PICTURE_MODE_META, normalizePictureMode, nextPictureMode } from '../playerDisplay.mjs';
import { ONLINE_QUALITY_OPTIONS, onlineQualityLabel } from './qualityModel.mjs';
import { normalizeSeriesSkipSettings, SERIES_SKIP_SECONDS_MAX } from './playerHelpers.mjs';
import SeasonSwitcher from './SeasonSwitcher';

const formatTime = seconds => {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};
const Icon = ({ children }) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{t(children)}</svg>;
const RATE_PRESETS = [4, 3, 2, 1.5, 1.25, 1, 0.75, 0.5];

function GroupSeek({ group, currentIndex, media, available, onGroupSeek }) {
  const drag = useRef(null);
  const [preview, setPreview] = useState(null);
  const items = group.playable;
  const position = Math.max(0, items.findIndex(ep => ep.vid_index === currentIndex));
  const value = preview ?? (position + (media.duration ? Math.min(1, media.time / media.duration) : 0));
  const index = Math.min(items.length - 1, Math.floor(value));
  const description = t('第 {0} 大集 · 原第 {1} 集 · {2}%', [group.number, items[index]?.vid_index, Math.round((value - index) * 100)]);
  const commit = raw => {
    const target = Math.min(items.length - 1, Math.floor(raw));
    if (items[target]) onGroupSeek(items[target], raw - target);
  };
  return <div className="player-group-track">
    <input className="player-controls-seek" type="range" aria-label={t("大集播放进度")} aria-valuetext={description}
      title={description} min="0" max={items.length} step="0.001" value={value} disabled={!available || !media.duration || !items.length}
      onPointerDown={event => { drag.current = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId); }}
      onChange={event => {
        const raw = event.currentTarget.valueAsNumber;
        if (drag.current === null) commit(raw);
        else setPreview(raw);
      }}
      onPointerUp={event => {
        if (drag.current !== event.pointerId) return;
        drag.current = null;
        commit(event.currentTarget.valueAsNumber);
        setPreview(null);
      }}
      onLostPointerCapture={() => { drag.current = null; setPreview(null); }} />
    {items.length <= 80 && <div className="player-group-ticks" style={{backgroundSize: (100 / items.length) + '% 100%'}} />}
    {preview !== null && <output>{description}</output>}
  </div>;
}

export default function PlayerControls({ danmaku, enhancement, shortcuts = DEFAULT_SHORTCUTS, onToggleFullscreen, videoRef, stageRef, source, available, floating = false, onToggleFloating, continuing = false, autoContinue = false, holdSpeedActive = false, rate, onRateChange, onSeek, onError, pictureMode = 'fit', onPictureModeChange, portrait = false, windowFill = false, onWindowFill, lightsOff = false, onToggleLightsOff, seriesId = '', seriesTitle = '', episodes = [], currentIndex, onEpisodeChange, onSelectSeason, switchingSeasonId = '', grouping, onGroupSeek, movieClip, onlineQuality = 'auto', supportsOnlineQuality = false, onQualityChange, onOpenSettings, episodesOpen = false, onOpenEpisodes, onOpenDownloads, cacheNext = false, autoNext = false, autoDelete = false, playbackSettingsBusy = false, onToggleCacheNext, onToggleAutoNext, onToggleAutoDelete, onControlsHiddenChange, decoderMode = 'auto', onDecoderChange, decoderBusy = false, immersive = false, seriesLocked = false, onToggleSeriesLock, seriesSkip = { intro: 0, outro: 0 }, onSeriesSkipChange, windowOpacity = 1, onWindowOpacityChange, mousePassthrough = false, mousePassthroughKey = 'CommandOrControl+Shift+T', onToggleMousePassthrough, portraitFitted = false, onFitPortraitWindow, onSaveScreenshot, onSendDanmaku }) {
  useLanguage();
  const mobile = window.electronAPI?.platform === 'android';
  const [danmakuDraft, setDanmakuDraft] = useState('');
  const [danmakuSending, setDanmakuSending] = useState(false);
  const [danmakuFocused, setDanmakuFocused] = useState(false);
  const controlsIdleMs = immersive ? 2500 : 1000;
  const [media, setMedia] = useState({ paused: true, ended: false, time: 0, duration: 0, muted: false, volume: 1 });
  const [fullscreen, setFullscreen] = useState(false);
  const [clock, setClock] = useState(() => formatClock());
  const [menuOpen, setMenuOpen] = useState(false);
  const [danmakuOpen, setDanmakuOpen] = useState(false);
  const [rateMenuOpen, setRateMenuOpen] = useState(false);
  const rateMenuRef = useRef(null);
  const rateButtonRef = useRef(null);
  const [rateMenuHeight, setRateMenuHeight] = useState(320);
  const [skipDraft, setSkipDraft] = useState(() => ({
    intro: String(seriesSkip.intro),
    outro: String(seriesSkip.outro),
  }));
  const skipDraftRef = useRef(skipDraft);
  const [selectionPanel, setSelectionPanel] = useState(null);
  const selectionRef = useRef(null);
  const episodeButtonRef = useRef(null);
  const qualityButtonRef = useRef(null);
  const [selectionHeight, setSelectionHeight] = useState(360);
  const prevSeriesIdRef = useRef(String(seriesId || ''));
  const danmakuPanelRef = useRef(null);
  const danmakuButtonRef = useRef(null);
  const [danmakuHeight, setDanmakuHeight] = useState(300);
  const [menuHeight, setMenuHeight] = useState(240);
  const [controlsHidden, setControlsHidden] = useState(false);
  const effectiveControlsHidden = controlsHidden || holdSpeedActive;
  const controlsHiddenRef = useRef(effectiveControlsHidden);
  controlsHiddenRef.current = effectiveControlsHidden;
  useEffect(() => { onControlsHiddenChange?.(effectiveControlsHidden); }, [effectiveControlsHidden, onControlsHiddenChange]);
  const controlsRef = useRef(null);
  const menuRef = useRef(null);
  const menuButtonRef = useRef(null);
  const speedRef = useRef(null);
  const keyboardOpenRef = useRef(false);
  const navigationKeysRef = useRef(new Set());
  const pointerRef = useRef(null);
  const idleDeadlineRef = useRef(0);
  const explicitPlayKeyAtRef = useRef(-Infinity);
  const expanded = fullscreen || windowFill;
  const nextEpisode = grouping ? grouping.next : episodes.find(episode => episode.vid_index > currentIndex && !episode.locked);

  useEffect(() => {
    const next = { intro: String(seriesSkip.intro), outro: String(seriesSkip.outro) };
    skipDraftRef.current = next;
    setSkipDraft(next);
  }, [seriesSkip.intro, seriesSkip.outro]);

  const changeSkipDraft = (key, value) => setSkipDraft(previous => {
    const next = { ...previous, [key]: value };
    skipDraftRef.current = next;
    return next;
  });

  const commitSkipDraft = key => {
    const value = skipDraftRef.current[key];
    const normalized = normalizeSeriesSkipSettings({ ...skipDraftRef.current, [key]: value })[key];
    const text = String(normalized);
    skipDraftRef.current = { ...skipDraftRef.current, [key]: text };
    setSkipDraft(skipDraftRef.current);
    if (Number(seriesSkip[key]) !== normalized) onSeriesSkipChange?.({ ...seriesSkip, [key]: normalized });
  };

  const skipInputKeyDown = key => event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const value = String(seriesSkip[key]);
      skipDraftRef.current = { ...skipDraftRef.current, [key]: value };
      setSkipDraft(skipDraftRef.current);
      event.currentTarget.blur();
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const stageWindow = stageRef.current?.ownerDocument?.defaultView || window;
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect?.();
      const controls = controlsRef.current?.getBoundingClientRect?.();
      const button = menuButtonRef.current?.getBoundingClientRect?.();
      const viewportH = Number(stageWindow?.innerHeight) || 0;
      const viewportW = Number(stageWindow?.innerWidth) || 0;
      if ((portrait || (viewportW > 0 && viewportW <= 720)) && !fullscreen && viewportH > 0) {
        setMenuHeight(Math.max(160, Math.min(480, viewportH - 96)));
        return;
      }
      const anchorTop = controls?.top ?? button?.top;
      if (stage && Number.isFinite(anchorTop)) {
        setMenuHeight(Math.max(96, Math.min(520, anchorTop - Math.max(8, stage.top) - 16)));
      }
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    stageWindow.addEventListener('resize', measure);
    return () => { observer?.disconnect(); stageWindow.removeEventListener('resize', measure); };
  }, [menuOpen, portrait, fullscreen, windowFill, floating, stageRef]);

  useEffect(() => {
    if (!windowFill) return;
    const stageWindow = stageRef.current?.ownerDocument?.defaultView || window;
    const escape = event => { if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest?.('.danmaku-settings')) onWindowFill(false); };
    stageWindow.addEventListener('keydown', escape);
    return () => stageWindow.removeEventListener('keydown', escape);
  }, [windowFill, onWindowFill, floating, stageRef]);

  useEffect(() => {
    if (!holdSpeedActive) return;
    explicitPlayKeyAtRef.current = -Infinity;
    idleDeadlineRef.current = 0;
    setMenuOpen(false);
    setDanmakuOpen(false);
    setDanmakuFocused(false);
    setSelectionPanel(null);
    setRateMenuOpen(false);
    setControlsHidden(true);
    const stageDocument = stageRef.current?.ownerDocument || document;
    if (controlsRef.current?.contains(stageDocument.activeElement)) stageDocument.activeElement.blur?.();
  }, [holdSpeedActive, stageRef]);

  useEffect(() => {
    const stage = stageRef.current;
    const stageDocument = stage?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    let timer;
    let pauseTimer;
    let dragging = false;
    const hide = () => {
      if (holdSpeedActive || (available && !media.paused && !menuOpen && !danmakuOpen && !danmakuFocused && !selectionPanel && !rateMenuOpen && !episodesOpen && !dragging && !controlsRef.current?.querySelector(':focus-visible'))) {
        // Clear pointer focus so the next playback key cannot highlight a hidden button.
        if (controlsRef.current?.contains(stageDocument.activeElement)) stageDocument.activeElement.blur();
        setControlsHidden(true);
      }
    };
    const scheduleHide = () => {
      clearTimeout(timer);
      if (holdSpeedActive) {
        idleDeadlineRef.current = 0;
        setControlsHidden(true);
        return;
      }
      if (available && !media.paused && !menuOpen && !danmakuOpen && !danmakuFocused && !selectionPanel && !rateMenuOpen && !episodesOpen && !dragging) {
        // Fullscreen and source changes keep the deadline set by actual user activity.
        if (!idleDeadlineRef.current) idleDeadlineRef.current = Date.now() + controlsIdleMs;
        timer = setTimeout(hide, Math.max(0, idleDeadlineRef.current - Date.now()));
      }
    };
    const reveal = () => {
      if (holdSpeedActive) return;
      clearTimeout(pauseTimer);
      idleDeadlineRef.current = Date.now() + controlsIdleMs;
      setControlsHidden(false);
      scheduleHide();
    };
    const onPointerLeave = event => { if (mobile && event?.pointerType === 'touch') return; pointerRef.current = null; clearTimeout(timer); hide(); };
    const onKey = event => {
      const physicalKey = event.code || event.key;
      // Keep the release paired across source/effect changes, even if Shift is released first.
      if (event.type === 'keyup' && navigationKeysRef.current.delete(physicalKey)) return;
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      if (event.key === 'Tab') { reveal(); return; }
      if (menuOpen || danmakuOpen || selectionPanel || rateMenuOpen || ignoresPlaybackShortcut(event.target, event.key)) return;
      const key = shortcutKey(event);
      const action = key && SHORTCUT_ACTIONS.find(item => shortcuts[item.id] === key);
      if (!action) return;
      if (action.id === 'play') {
        if (shortcuts.holdSpeed === key) {
          // Shared Space key separates short tap (play/pause) from long hold (pure 2x):
          // avoid flashing controls on keydown while still revealing immediately when paused.
          if (event.type === 'keydown' && !event.repeat) explicitPlayKeyAtRef.current = Date.now();
          return;
        }
        reveal();
        return;
      }
      if (event.type === 'keydown') {
        navigationKeysRef.current.add(physicalKey);
        // Keyboard-only playback actions must not extend pointer inactivity.
      }
    };
    const onPointerMove = event => {
      const previous = pointerRef.current;
      pointerRef.current = { x: event.screenX, y: event.screenY };
      // Native fullscreen/source changes can dispatch a move without moving the pointer.
      if (previous ? previous.x === event.screenX && previous.y === event.screenY : !event.movementX && !event.movementY) return;
      reveal();
    };
    const startDrag = event => { dragging = !!event.target.closest?.('input[type="range"]'); reveal(); };
    const stopDrag = () => { if (dragging) { dragging = false; reveal(); } };
    const onFocus = event => {
      // Tab and pointerdown reveal immediately; media focus churn is not user activity.
      if (controlsRef.current?.contains(event.target)) reveal();
      else scheduleHide();
    };
    stage?.addEventListener('pointermove', onPointerMove);
    stage?.addEventListener('pointerleave', onPointerLeave);
    stage?.addEventListener('pointerdown', startDrag);
    stage?.addEventListener('focusin', onFocus);
    stage?.addEventListener('focusout', scheduleHide);
    stageWindow.addEventListener('keydown', onKey, true);
    stageWindow.addEventListener('keyup', onKey, true);
    stageWindow.addEventListener('pointerup', stopDrag);
    stageWindow.addEventListener('pointercancel', stopDrag);
    const onBlur = () => { navigationKeysRef.current.clear(); stopDrag(); onPointerLeave(); };
    stageWindow.addEventListener('blur', onBlur);
    // Source changes and automatic handoffs are not user activity.
    if (holdSpeedActive) {
      idleDeadlineRef.current = 0;
      setControlsHidden(true);
    } else if (menuOpen || danmakuOpen || danmakuFocused || selectionPanel || rateMenuOpen || (!continuing && !available)) reveal();
    else if (!continuing && media.paused && !(media.ended && autoContinue)) {
      // A native pause can precede ended; explicit key/click pauses already reveal immediately.
      const explicitPlayKey = Date.now() - explicitPlayKeyAtRef.current <= 1000;
      if (autoContinue && controlsHiddenRef.current && !explicitPlayKey) pauseTimer = setTimeout(() => {
        if (videoRef.current?.paused && !videoRef.current.ended) reveal();
      }, 120);
      else {
        explicitPlayKeyAtRef.current = -Infinity;
        reveal();
      }
    } else {
      explicitPlayKeyAtRef.current = -Infinity;
      scheduleHide();
    }
    return () => {
      clearTimeout(timer);
      clearTimeout(pauseTimer);
      stage?.removeEventListener('pointermove', onPointerMove);
      stage?.removeEventListener('pointerleave', onPointerLeave);
      stage?.removeEventListener('pointerdown', startDrag);
      stage?.removeEventListener('focusin', onFocus);
      stage?.removeEventListener('focusout', scheduleHide);
      stageWindow.removeEventListener('keydown', onKey, true);
      stageWindow.removeEventListener('keyup', onKey, true);
      stageWindow.removeEventListener('pointerup', stopDrag);
      stageWindow.removeEventListener('pointercancel', stopDrag);
      stageWindow.removeEventListener('blur', onBlur);
    };
  }, [portrait, expanded, available, media.paused, media.ended, continuing, autoContinue, holdSpeedActive, menuOpen, danmakuOpen, danmakuFocused, selectionPanel, rateMenuOpen, source, floating, stageRef, shortcuts, controlsIdleMs, episodesOpen]);

  const canSendDanmaku = Boolean(onSendDanmaku && danmaku?.enabled);
  const showBarDanmaku = !mobile && !floating && !portrait && canSendDanmaku;

  useEffect(() => {
    if (!showBarDanmaku) {
      setDanmakuFocused(false);
    }
  }, [showBarDanmaku]);

  useEffect(() => {
    setMenuOpen(false);
    setDanmakuOpen(false);
    setDanmakuFocused(false);
    setSelectionPanel(null);
    setRateMenuOpen(false);
    setRateMenuOpen(false);
    const video = videoRef.current;
    if (!video) return;
    const sync = (event) => {
      const next = {
        paused: video.paused,
        ended: video.ended,
        time: Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime - (movieClip?.start || 0)) : 0,
        duration: movieClip?.duration ?? (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0),
        muted: video.muted,
        volume: video.volume,
        width: available ? video.videoWidth : 0,
        height: available ? video.videoHeight : 0,
      };
      setMedia(prev => {
        if (event?.type === 'timeupdate'
          && prev.paused === next.paused && prev.ended === next.ended
          && prev.duration === next.duration && prev.muted === next.muted
          && prev.volume === next.volume && prev.width === next.width && prev.height === next.height
          && Math.abs(prev.time - next.time) < 0.25) return prev;
        return next;
      });
    };
    const events = ['play', 'pause', 'ended', 'timeupdate', 'loadedmetadata', 'durationchange', 'volumechange', 'emptied', 'resize'];
    events.forEach(name => video.addEventListener(name, sync));
    sync();
    return () => events.forEach(name => video.removeEventListener(name, sync));
  }, [videoRef, source, available, movieClip]);

  useEffect(() => {
    const stageDocument = stageRef.current?.ownerDocument || document;
    const sync = () => setFullscreen(stageDocument.fullscreenElement === stageRef.current);
    stageDocument.addEventListener('fullscreenchange', sync);
    sync();
    return () => stageDocument.removeEventListener('fullscreenchange', sync);
  }, [floating, stageRef]);

  useEffect(() => {
    if (!expanded) return;
    setClock(formatClock());
    // 只到分钟，15 秒刷新一次即可，不随播放进度重渲染。
    const timer = setInterval(() => setClock(formatClock()), 15000);
    return () => clearInterval(timer);
  }, [expanded]);

  useEffect(() => {
    if (!menuOpen) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    if (keyboardOpenRef.current) speedRef.current?.focus();
    const outside = event => { if (!menuRef.current?.contains(event.target)) setMenuOpen(false); };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setMenuOpen(false); menuButtonRef.current?.focus();
    };
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    return () => { stageDocument.removeEventListener('pointerdown', outside); stageDocument.removeEventListener('keydown', escape); };
  }, [menuOpen, floating, stageRef]);

  useEffect(() => {
    if (!danmakuOpen) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect();
      const controls = controlsRef.current?.getBoundingClientRect();
      if (stage && controls) setDanmakuHeight(Math.max(60, Math.min(480, controls.top - Math.max(8, stage.top) - 16)));
    };
    const outside = event => {
      if (!danmakuPanelRef.current?.contains(event.target) && !danmakuButtonRef.current?.contains(event.target)) setDanmakuOpen(false);
    };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setDanmakuOpen(false); (mobile ? menuButtonRef : danmakuButtonRef).current?.focus();
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    return () => { observer?.disconnect(); stageDocument.removeEventListener('pointerdown', outside); stageDocument.removeEventListener('keydown', escape); };
  }, [danmakuOpen, floating, stageRef]);

  useEffect(() => {
    const nextSid = String(seriesId || '');
    const prevSid = prevSeriesIdRef.current;
    if (nextSid) prevSeriesIdRef.current = nextSid;
    if (prevSid && nextSid && prevSid !== nextSid) {
      setSelectionPanel(panel => (panel === 'episodes' ? null : panel));
    }
  }, [seriesId]);

  useEffect(() => {
    if (!selectionPanel) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    const selected = selectionRef.current?.querySelector('.player-episode-grid [aria-current="true"], [aria-current="true"], [aria-pressed="true"]');
    if (keyboardOpenRef.current) selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect?.();
      const controls = controlsRef.current?.getBoundingClientRect?.();
      if (stage && controls) setSelectionHeight(Math.max(60, Math.min(440, controls.top - stage.top - 16)));
    };
    const outside = event => { if (!selectionRef.current?.contains(event.target)) setSelectionPanel(null); };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setSelectionPanel(null);
      (selectionPanel === 'episodes' ? episodeButtonRef : qualityButtonRef).current?.focus();
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    stageWindow.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      stageDocument.removeEventListener('pointerdown', outside);
      stageDocument.removeEventListener('keydown', escape);
      stageWindow.removeEventListener('resize', measure);
    };
  }, [selectionPanel, expanded, floating, stageRef]);

  useEffect(() => {
    if (!rateMenuOpen) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    const selected = rateMenuRef.current?.querySelector('[aria-pressed="true"]') || rateMenuRef.current?.querySelector('.player-rate-item');
    if (keyboardOpenRef.current) selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect?.();
      const controls = controlsRef.current?.getBoundingClientRect?.();
      if (stage && controls) setRateMenuHeight(Math.max(80, Math.min(360, controls.top - stage.top - 16)));
    };
    const outside = event => { if (!rateMenuRef.current?.contains(event.target)) setRateMenuOpen(false); };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setRateMenuOpen(false); rateButtonRef.current?.focus();
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    stageWindow.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      stageDocument.removeEventListener('pointerdown', outside);
      stageDocument.removeEventListener('keydown', escape);
      stageWindow.removeEventListener('resize', measure);
    };
  }, [rateMenuOpen, expanded, floating, stageRef]);

  const toggleSelection = (panel, event) => {
    keyboardOpenRef.current = event?.detail === 0;
    setMenuOpen(false); setDanmakuOpen(false); setRateMenuOpen(false);
    setSelectionPanel(open => open === panel ? null : panel);
  };

  const closeDanmaku = () => { setDanmakuOpen(false); (mobile ? menuButtonRef : danmakuButtonRef).current?.focus(); };

  const togglePlay = async () => {
    const video = videoRef.current;
    if (!available || !video) return;
    try { if (video.paused) await video.play(); else video.pause(); }
    catch { onError?.('暂时无法播放，请重试本集'); }
  };
  const toggleFloating = async () => {
    const video = videoRef.current;
    if (!available || !video) return;
    try { await onToggleFloating?.(); }
    catch (error) { onError?.(error?.message || '无法切换悬浮窗，请重试'); }
  };
  const seek = event => {
    const video = videoRef.current;
    if (!available || !video || !media.duration) return;
    const target = Math.max(0, Math.min(media.duration, Number(event.target.value)));
    try {
      onSeek?.(target, media.duration);
      video.currentTime = target;
    }
    catch { onError?.('暂时无法跳转，请稍后重试'); }
  };
  const changeVolume = event => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = Number(event.target.value);
    video.muted = video.volume === 0;
  };

  const danmakuInputRef = useRef(null);

  const submitDanmaku = async event => {
    event?.preventDefault?.();
    const content = danmakuDraft.trim();
    if (!content || danmakuSending || !canSendDanmaku) return;
    setDanmakuFocused(false);
    danmakuInputRef.current?.blur();
    setDanmakuSending(true);
    try {
      const ok = await onSendDanmaku(content, Math.round((media.time || 0) * 1000), Math.round((media.duration || 0) * 1000));
      if (ok) setDanmakuDraft('');
    } finally {
      setDanmakuSending(false);
    }
  };

  return (
    <div className={`player-controls ${immersive ? 'player-controls-immersive' : ''} ${effectiveControlsHidden ? 'controls-hidden' : ''}`} role="group" aria-label={t("视频播放控制")}>
      {expanded && <div className="player-now-playing" aria-label={t("当前播放信息")}>
        <div className="player-now-title"><strong title={tc(seriesTitle)}>{(tc(seriesTitle) || t('正在播放'))}</strong><span>{grouping && t('大集 {0}/{1} · 原', [grouping.active.number, grouping.groups.length])}{t("第 {0} 集", [currentIndex])}</span></div>
        <div className="player-now-meta">{t(formatQualityMeta(media.width, media.height))}</div>
        <time className="player-clock" dateTime={clock} aria-label={t(`当前时间 ${clock}`)}>{t(clock)}</time>
      </div>}
      <div ref={controlsRef} className="player-controls-bar" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      {grouping ? <GroupSeek key={currentIndex} group={grouping.active} currentIndex={currentIndex}
        available={available} media={media} onGroupSeek={onGroupSeek} /> :
        <input className="player-controls-seek" type="range" aria-label={t("播放进度")} aria-valuetext={`${formatTime(media.time)} / ${formatTime(media.duration)}`} min="0" max={media.duration || 0} step="0.1" value={Math.min(media.time, media.duration)} disabled={!available || !media.duration} onChange={seek} />}
      <div className="player-controls-row">
        <button type="button" data-player-control aria-label={t(media.paused ? '播放' : '暂停')} title={t(`播放/暂停（${formatShortcut(shortcuts.play, t)}）`)} disabled={!available} onClick={togglePlay}>{media.paused ? <Play size={18} /> : <Pause size={18} />}</button>
        <button type="button" data-player-control aria-label={grouping ? t("下一大集") : t("下一集")} title={grouping ? t("下一大集") : t(`下一集（${formatShortcut(shortcuts.next, t)}）`)} disabled={!nextEpisode} onClick={() => nextEpisode && onEpisodeChange(nextEpisode.vid_index)}>
          <Icon><path d="m5 4 11 8-11 8V4Zm14 0v16" /></Icon>
        </button>
        <span className="player-controls-time">{grouping && t('大集 {0} · 原{1}　', [grouping.active.number, currentIndex])}{t(formatTime(media.time))} / {t(formatTime(media.duration))}</span>
        {danmaku && <div className="player-controls-danmaku">
          <button type="button" data-player-menu className={`danmaku-icon-button ${danmaku.enabled ? 'danmaku-enabled' : ''}`} aria-label={t(`${danmaku.enabled ? '关闭' : '开启'}${danmaku.sourceKind === 'official' ? '时间轴弹幕' : '本集评论'}`)} aria-pressed={danmaku.enabled}
            title={t(danmaku.supported ? (danmaku.sourceKind === 'official' ? '按视频时间展示时间轴弹幕' : '依次展示本集评论，与视频时间无对应') : '仅红果来源的当前集支持弹幕')} disabled={!danmaku.supported} onClick={danmaku.toggle}><span className="danmaku-symbol" aria-hidden="true">{t("弹")}<span className="danmaku-state-mark" /></span></button>
          <button type="button" data-player-menu className="danmaku-icon-button" ref={danmakuButtonRef} aria-label={t("弹幕设置")} title={t("弹幕来源与显示设置")} aria-haspopup="dialog" aria-expanded={danmakuOpen}
            onClick={() => { setMenuOpen(false); setSelectionPanel(null); setRateMenuOpen(false); setDanmakuOpen(open => !open); }}>
            <span className="danmaku-symbol" aria-hidden="true">{t("弹")}<span className="danmaku-settings-mark"><SettingsIcon size={10} /></span></span>
          </button>
          {danmakuOpen && <DanmakuSettings danmaku={danmaku} onClose={closeDanmaku} panelRef={danmakuPanelRef} maxHeight={danmakuHeight} />}
        </div>}
        {showBarDanmaku && (
          <form className="player-bar-danmaku" onSubmit={submitDanmaku} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <input
              ref={danmakuInputRef}
              type="text"
              maxLength={50}
              value={danmakuDraft}
              disabled={danmakuSending}
              aria-label={t('发送时间轴弹幕')}
              placeholder={t('发条弹幕…')}
              onFocus={() => setDanmakuFocused(true)}
              onBlur={() => setDanmakuFocused(false)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.blur();
                }
              }}
              onChange={event => setDanmakuDraft(event.target.value)}
            />
            <button type="submit" disabled={danmakuSending || !danmakuDraft.trim()}>{t(danmakuSending ? '发送中…' : '发送')}</button>
          </form>
        )}
        <div className="player-controls-selection" data-player-menu ref={selectionRef}>
          {immersive && onPictureModeChange && (() => {
            const currentMode = normalizePictureMode(pictureMode);
            const nextMode = nextPictureMode(currentMode);
            const currentMeta = PICTURE_MODE_META[currentMode];
            const nextMeta = PICTURE_MODE_META[nextMode];
            return <button type="button" className={`player-series-lock ${currentMode !== 'fit' ? 'active' : ''}`}
              aria-label={t('画面模式：{0}，点击切换为{1}', [t(currentMeta.label), t(nextMeta.label)])}
              aria-pressed={currentMode !== 'fit'}
              title={t('当前：{0}（点击切换：{1}）', [t(currentMeta.label), t(nextMeta.label)])}
              onClick={() => onPictureModeChange(nextMode)}>
              <span>{t(currentMeta.label)}</span>
            </button>;
          })()}
          {onToggleSeriesLock && <button type="button" className={`player-series-lock ${seriesLocked ? 'active' : ''}`}
            aria-label={t(seriesLocked ? '已锁定本剧' : '锁定本剧')} aria-pressed={seriesLocked}
            title={t(seriesLocked ? '滚轮和方向键切换本剧上下集' : '锁定后滚轮和方向键切换本剧上下集')}
            onClick={onToggleSeriesLock}>
            {seriesLocked ? <Lock size={15} /> : <Unlock size={15} />}<span>{t(seriesLocked ? '已锁定本剧' : '锁定本剧')}</span>
          </button>}
          {!!episodes.length && <button type="button" ref={episodeButtonRef} aria-label={t("选集")} aria-haspopup="dialog" aria-expanded={episodesOpen || selectionPanel === 'episodes'}
            onClick={event => mobile && !fullscreen && onOpenEpisodes ? onOpenEpisodes() : toggleSelection('episodes', event)}>{t("选集")}</button>}
          {onQualityChange && <span className="player-quality-anchor">
            {!mobile && <button type="button" ref={qualityButtonRef} aria-label={t("清晰度")} aria-haspopup="dialog" aria-expanded={selectionPanel === 'quality'}
              onClick={event => toggleSelection('quality', event)}>{t(onlineQuality === 'compat' ? (mobile ? '兼容' : '老电脑') : onlineQuality === 'auto' ? (media.width > 0 && media.height > 0 ? `${Math.min(media.width, media.height)}P` : '自动') : onlineQuality.toUpperCase())}</button>
            }
            {selectionPanel === 'quality' && <div className="player-controls-popover player-quality-popover" role="dialog" aria-label={t("清晰度面板")} style={{ maxHeight: selectionHeight }}>
              {!immersive && <div className="player-popover-heading"><strong>{t("清晰度")}</strong></div>}
              {!immersive && <p className="player-popover-note player-quality-current">{t("当前画面：")}{t(media.width > 0 && media.height > 0 ? `${Math.min(media.width, media.height)}P（${media.width} × ${media.height}）` : '等待视频信息')}</p>}
              <div className="player-popover-option-list" role="group" aria-label={t("选择播放清晰度")}>
                {ONLINE_QUALITY_OPTIONS.filter(quality => supportsOnlineQuality || quality === 'auto').map(quality => <button type="button" className="player-popover-option" key={quality} aria-label={t('选择 {0}', [t(onlineQualityLabel(quality, { mobile, compact: true }))])}
                  aria-pressed={onlineQuality === quality} onClick={() => { setSelectionPanel(null); qualityButtonRef.current?.focus(); if (quality !== onlineQuality) onQualityChange(quality); }}>
                  <span>{t(onlineQualityLabel(quality, { mobile, compact: immersive, supported: supportsOnlineQuality }))}</span><span className="player-popover-check" aria-hidden="true">{t(onlineQuality === quality ? '✓' : '')}</span>
                </button>)}
              </div>
              {!immersive && <p className="player-popover-note player-quality-hint">{t(supportsOnlineQuality ? mobile ? '自动优先1080P，失败后尝试720P与兼容片源；手动指定画质时保持固定。兼容片源优先H.264，画质可能降低。安卓使用系统解码，ByteVC2转换暂未接入。切换保留进度和暂停状态。' : '自动优先1080P，失败后尝试720P和兼容片源。老电脑优先H.264，画质可能降低；开启兼容模式时，已知H.265片源提前转码，CPU较慢仍需等待。手动720P / 1080P保持固定画质；切换保留进度和暂停状态。' : '此来源的清晰度由片源决定，暂不支持指定画质。当前画面分辨率不代表来源的最高画质。')}</p>}
            </div>}
          </span>}
          {selectionPanel === 'episodes' && <div className="player-controls-popover player-episode-popover" role="dialog" aria-label={t("选集面板")} style={{ maxHeight: selectionHeight }}>
            <div className="player-popover-heading"><strong>{t("选集")}</strong><span>{t("第 {0} 集 / 共 {1} 集", [currentIndex, episodes.length])}</span></div>
            {seriesId && typeof onSelectSeason === 'function' && (
              <SeasonSwitcher
                seriesId={seriesId}
                active={selectionPanel === 'episodes'}
                switchingId={switchingSeasonId}
                variant="popover"
                disableUpcoming
                hintText="共 {0} 季"
                onSelectSeason={season => {
                  if (!season || season.upcoming) return;
                  onSelectSeason(season);
                }}
              />
            )}
            <div className="player-episode-grid">
              {grouping && grouping.groups.map(item => <button type="button" key={'group-' + item.number}
                className="player-group-choice" aria-current={item === grouping.active ? 'true' : undefined}
                disabled={!item.playable.length} onClick={() => {
                  setSelectionPanel(null); episodeButtonRef.current?.focus(); onEpisodeChange(item.playable[0].vid_index, 0);
                }}>{t('大集 {0} · {1}', [item.number, item.range])}</button>)}
              {grouping && <span className="player-group-heading">{t("当前大集 · 原集")}</span>}
              {(grouping?.active.members || episodes).map(episode => <button type="button" key={episode.vid_index} aria-label={t(`播放第 ${episode.vid_index} 集`)} aria-current={episode.vid_index === currentIndex ? 'true' : undefined}
                disabled={episode.locked} title={t(episode.locked ? '来源未开放本集' : `播放第 ${episode.vid_index} 集`)}
                onClick={() => { setSelectionPanel(null); episodeButtonRef.current?.focus(); onEpisodeChange(episode.vid_index); }}>
                {t(episode.vid_index)}{episode.locked && <small>{t("未开放")}</small>}
              </button>)}
            </div>
          </div>}
        </div>
        <div className="player-controls-volume">
          <button type="button" data-player-control aria-label={t(media.muted ? '取消静音' : '静音')} onClick={() => { const video = videoRef.current; if (video) video.muted = !video.muted; }}>
            <Icon><path d="M11 5 6 9H3v6h3l5 4Z" />{media.muted ? <path d="m16 9 5 6m0-6-5 6" /> : <path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />}</Icon>
          </button>
          <input type="range" aria-label={t("音量")} title={shortcuts.volumeDown && shortcuts.volumeUp ? t('音量（减小 {0} / 增大 {1}）', [formatShortcut(shortcuts.volumeDown, t), formatShortcut(shortcuts.volumeUp, t)]) : undefined} aria-valuetext={`${Math.round((media.muted ? 0 : media.volume) * 100)}%`} min="0" max="1" step="0.05" value={media.muted ? 0 : media.volume} onChange={changeVolume} />
        </div>
        {!mobile && !floating && !expanded && onToggleLightsOff && <button type="button" data-player-control className={lightsOff ? 'player-control-active' : undefined} aria-label={t(lightsOff ? '开灯' : '关灯')} title={t(lightsOff ? '开灯（恢复周围亮度，也可按 Esc）' : '关灯：压暗周边界面，聚焦画面')} aria-pressed={lightsOff}
          onClick={() => onToggleLightsOff(!lightsOff)}>
          {lightsOff ? <Sun size={18} /> : <Moon size={18} />}
        </button>}
        {!mobile && !floating && !portrait && !fullscreen && !immersive && <button type="button" data-player-control aria-label={t(windowFill ? '退出窗口全屏' : '窗口全屏')} title={t(windowFill ? '退出窗口全屏（Esc）' : '铺满当前窗口，保留弹幕')} aria-pressed={windowFill}
          onClick={() => onWindowFill(!windowFill)}>
          <Icon><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M3 8h18" /></Icon>
        </button>}
        <button type="button" data-player-control aria-label={t(expanded ? '退出全屏' : '全屏')} title={t(expanded ? '退出全屏（{0}）' : portrait ? '填满当前窗口（{0}）' : '全屏（{0}）', [formatShortcut(shortcuts.fullscreen, t)])} onClick={onToggleFullscreen}>
          <Icon><path d={expanded ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6'} /></Icon>
        </button>
        <button type="button" data-player-control className="player-controls-pip" aria-label={t(floating ? '退出画中画' : '画中画')} aria-pressed={floating}
          title={t(floating ? '返回主窗口' : '画中画：在设置中选择系统原生或应用自带小窗')}
          disabled={!available} onClick={toggleFloating}>
          <PictureInPicture size={18} />
        </button>
        {mobile ? <select data-player-menu className="player-controls-rate" aria-label={t("播放速度")} value={rate} onChange={event => { idleDeadlineRef.current = Date.now() + controlsIdleMs; event.currentTarget.blur(); onRateChange(Number(event.target.value)); }}>
          {Array.from({ length: 16 }, (_, index) => (index + 1) / 4).map(value => <option key={value} value={value}>{t(value)}×</option>)}
        </select> : <span className="player-rate-anchor" data-player-menu ref={rateMenuRef}>
          <button type="button" ref={rateButtonRef} data-player-control className="player-controls-rate"
            aria-label={t("倍速选择")} aria-haspopup="dialog" aria-expanded={rateMenuOpen}
            title={t('倍速选择（当前 {0}×）', [t(rate)])}
            onClick={event => { keyboardOpenRef.current = event?.detail === 0; setMenuOpen(false); setDanmakuOpen(false); setSelectionPanel(null); setRateMenuOpen(open => !open); }}>
            {t(rate)}×
          </button>
          {rateMenuOpen && <div className="player-controls-popover player-rate-popover" role="dialog" aria-label={t("倍速面板")} style={{ maxHeight: rateMenuHeight }}>
            <div className="player-rate-list" role="group" aria-label={t("常用倍速")}>
              {RATE_PRESETS.map(value => {
                const selected = Math.abs(Number(rate) - value) < 0.001;
                return <button type="button" key={value} className="player-rate-item"
                  aria-label={t('选择 {0} 倍速', [t(value)])} aria-pressed={selected}
                  onClick={() => {
                    setRateMenuOpen(false);
                    rateButtonRef.current?.focus();
                    if (!selected) onRateChange(value);
                  }}>
                  <span>{t(value)}×</span>
                  <span className="player-rate-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                </button>;
              })}
            </div>
            <div className="player-rate-stepper" role="group" aria-label={t("微调倍速")}>
              <button type="button" aria-label={t("减慢 0.25 倍")} disabled={Number(rate) <= 0.25}
                onClick={() => onRateChange(Math.max(0.25, Math.round((Number(rate) - 0.25) * 100) / 100))}>−</button>
              <span>{t(rate)}×</span>
              <button type="button" aria-label={t("加快 0.25 倍")} disabled={Number(rate) >= 4}
                onClick={() => onRateChange(Math.min(4, Math.round((Number(rate) + 0.25) * 100) / 100))}>+</button>
            </div>
          </div>}
        </span>}
        <div className="player-controls-options" data-player-menu ref={menuRef}>
          <button type="button" ref={menuButtonRef} aria-label={t("更多播放选项")} title={t("更多播放选项")} aria-haspopup="dialog" aria-expanded={menuOpen} onClick={event => { keyboardOpenRef.current = event?.detail === 0; setDanmakuOpen(false); setSelectionPanel(null); setRateMenuOpen(false); setMenuOpen(open => !open); }}>
            <Icon><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></Icon>
          </button>
          {menuOpen && <div className="player-controls-popover player-controls-menu" style={{ maxHeight: menuHeight }} role="dialog" aria-label={t("播放选项")}>
            <div className="player-popover-heading">
              <strong>{t("播放选项")}</strong>
              <button type="button" className="player-popover-close" aria-label={t("关闭")} onClick={() => { setMenuOpen(false); menuButtonRef.current?.focus(); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </div>
            {mobile && <div className="player-popover-section player-popover-section-first player-popover-option-list">
              {onOpenDownloads && <button type="button" className="player-popover-option" onClick={() => { setMenuOpen(false); onOpenDownloads(); }}>{t("下载管理")}</button>}
              {onQualityChange && <button type="button" className="player-popover-option" ref={qualityButtonRef} aria-haspopup="dialog" aria-expanded={selectionPanel === 'quality'} onClick={() => toggleSelection('quality')}>{t("清晰度 · ")}{t(onlineQualityLabel(onlineQuality, { mobile, compact: true }))}</button>}
              {onDecoderChange && <label className="player-popover-row"><span>{t("解码方式")}</span><select value={decoderMode} disabled={decoderBusy} onChange={event => onDecoderChange(event.target.value)}>
                <option value="auto">{t("自动（系统解码）")}</option>
                <option value="software">{t("软件解码（CPU）")}</option>
              </select></label>}
              <button type="button" className="player-popover-option" disabled={!available} onClick={() => { setMenuOpen(false); toggleFloating(); }}>{t(floating ? '退出画中画' : '画中画')}</button>
              {danmaku && <>
                <button type="button" className="player-popover-option" disabled={!danmaku.supported} aria-pressed={danmaku.enabled} onClick={danmaku.toggle}>{t(danmaku.enabled ? '关闭弹幕' : '开启弹幕')}</button>
                <button type="button" className="player-popover-option" onClick={() => { setMenuOpen(false); setDanmakuOpen(true); }}>{t("弹幕设置")}</button>
              </>}
              {onToggleCacheNext && <button type="button" className="player-popover-option" aria-pressed={cacheNext} disabled={playbackSettingsBusy} onClick={onToggleCacheNext}>{grouping ? t("缓存后续 2 大集 · ") : t("缓存后续 2 集 · ")}{t(cacheNext ? '开' : '关')}</button>}
              {onToggleAutoNext && <button type="button" className="player-popover-option" aria-pressed={autoNext} onClick={onToggleAutoNext}>{grouping ? t("跨组连播 · ") : t("连播 · ")}{t(autoNext ? '开' : '关')}</button>}
              {onToggleAutoDelete && <button type="button" className="player-popover-option" aria-pressed={autoDelete} disabled={playbackSettingsBusy} onClick={onToggleAutoDelete}>{grouping ? t("组末清已看 · ") : t("看完自动删 · ")}{t(autoDelete ? '开' : '关')}</button>}
            </div>}
            {(!mobile || !immersive) && <div className={`player-popover-section ${mobile ? '' : 'player-popover-section-first'}`}>
              {!mobile && <label className="player-popover-row"><span>{t("播放速度")}</span><select ref={speedRef} aria-label={t("播放速度")} value={rate} onChange={event => onRateChange(Number(event.target.value))}>
                {Array.from({ length: 16 }, (_, index) => (index + 1) / 4).map(value => <option key={value} value={value}>{t(value)}×</option>)}
              </select></label>}
              {!immersive && <>
                <label className="player-popover-row player-picture-mode"><span>{t("画面模式")}</span><select aria-label={t("画面模式")} aria-describedby="picture-mode-hint" value={normalizePictureMode(pictureMode)} onChange={event => onPictureModeChange(event.target.value)}>
                  {PICTURE_MODES.map(mode => <option key={mode} value={mode}>{t(PICTURE_MODE_META[mode].label)}</option>)}
                </select></label>
                <span id="picture-mode-hint" className="player-popover-note">{t(PICTURE_MODE_META[normalizePictureMode(pictureMode)].hint)}</span>
              </>}
            </div>}
            {onSeriesSkipChange && <div className="player-popover-section player-series-skip" role="group" aria-label={t('本剧跳过片头与片尾')}>
              <strong>{t('本剧跳过片头与片尾')}</strong>
              <label className="player-popover-row"><span>{t('跳过片头')}</span><input type="number" inputMode="numeric" min="0" max={SERIES_SKIP_SECONDS_MAX} step="1" aria-label={t('跳过片头秒数')} value={skipDraft.intro}
                onChange={event => changeSkipDraft('intro', event.target.value)} onBlur={() => commitSkipDraft('intro')} onKeyDown={skipInputKeyDown('intro')} /></label>
              <label className="player-popover-row"><span>{t('跳过片尾')}</span><input type="number" inputMode="numeric" min="0" max={SERIES_SKIP_SECONDS_MAX} step="1" aria-label={t('跳过片尾秒数')} value={skipDraft.outro}
                onChange={event => changeSkipDraft('outro', event.target.value)} onBlur={() => commitSkipDraft('outro')} onKeyDown={skipInputKeyDown('outro')} /></label>
              <span className="player-popover-note">{t('单位：秒。0 为关闭；只对当前剧生效，片尾到点后按“连播”设置切集。')}</span>
            </div>}
            {!mobile && (onWindowOpacityChange || onToggleMousePassthrough || onFitPortraitWindow || onSaveScreenshot) && (
              <div className="player-popover-section player-desktop-tools" role="group" aria-label={t('窗口与截图工具')}>
                <strong>{t('窗口与截图')}</strong>
                {onWindowOpacityChange && <label className="player-popover-range player-opacity-row">
                  <span className="player-popover-range-head"><span>{t('窗口透明度')}</span><output>{Math.round(windowOpacity * 100)}%</output></span>
                  <input type="range" min="0.25" max="1" step="0.05" value={windowOpacity}
                    aria-label={t('窗口透明度')} onChange={event => onWindowOpacityChange(Number(event.target.value))} />
                </label>}
                <div className="player-desktop-tool-buttons">
                  {onToggleMousePassthrough && <button type="button" className="player-popover-chip" aria-pressed={mousePassthrough}
                    title={mousePassthroughKey ? t('开启后鼠标点击将穿透窗口，按 {0} 或托盘菜单恢复', [mousePassthroughKey]) : t('开启后鼠标点击将穿透窗口，可通过系统托盘菜单恢复')}
                    onClick={onToggleMousePassthrough}>{t(mousePassthrough ? '关闭鼠标穿透' : '鼠标穿透')}</button>}
                  {onFitPortraitWindow && <button type="button" className="player-popover-chip" aria-pressed={portraitFitted} onClick={() => { setMenuOpen(false); onFitPortraitWindow(); }}>{t(portraitFitted ? '恢复原窗口' : '贴合竖屏比例')}</button>}
                  {onSaveScreenshot && <button type="button" className="player-popover-chip" disabled={!available} onClick={() => { setMenuOpen(false); onSaveScreenshot(); }}>{t('高清截图')}</button>}
                </div>
              </div>
            )}
            {canSendDanmaku && <form className="player-danmaku-compose" onSubmit={submitDanmaku}>
              <strong>{t('发送时间轴弹幕')}</strong>
              <div className="player-danmaku-compose-row">
                <input type="text" maxLength={50} value={danmakuDraft} disabled={danmakuSending}
                  placeholder={t('输入弹幕内容（需登录红果账号）')} onChange={event => setDanmakuDraft(event.target.value)} />
                <button type="submit" disabled={danmakuSending || !danmakuDraft.trim()}>{t(danmakuSending ? '发送中…' : '发送')}</button>
              </div>
            </form>}
            {enhancement && <VideoEnhancementControls enhancement={enhancement} available={available} />}
            {onOpenSettings && <div className="player-popover-section">
              <button type="button" className="player-popover-action-btn" aria-label={t("播放设置")} onClick={() => { setMenuOpen(false); onOpenSettings(); }}>{t("播放设置")}</button>
            </div>}
            {!mobile && SHORTCUT_ACTIONS.length > 0 && <div className="player-popover-section player-shortcuts-section">
              <strong>{t("播放快捷键")}</strong>
              <div className="player-shortcut-list">
                {SHORTCUT_ACTIONS.map(action => <div className="player-shortcut-item" key={action.id}>
                  <span>{t(action.label)}</span>
                  <kbd className="player-shortcut-key">{t(formatShortcut(shortcuts[action.id], t))}</kbd>
                </div>)}
              </div>
            </div>}
          </div>}
        </div>
      </div>
      </div>
    </div>
  );
}
