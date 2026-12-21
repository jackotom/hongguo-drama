import { t, useLanguage } from '../i18n';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createAnime4KRenderer, createAnime4KSession, effectiveEnhancementMode, normalizeEnhancement, sharpenKernel } from '../videoEnhancement';
import './VideoEnhancement.css';

const STORAGE_KEY = 'hongguo:video-enhancement';
// The player can remount when its window changes. The previous GPU release
// still belongs to this app session even if React replaces the canvas.
const anime4kSession = createAnime4KSession();
const GPU_FALLBACK_MESSAGE = '显卡增强未能安全释放；已恢复原画，重启应用后可再试';

export function usePlaybackGpuState() {
  const [state, setState] = useState(null);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api.getPlaybackGpuState) return;
    let listening = true;
    let receivedEvent = false;
    const unsubscribe = api.onPlaybackGpuState?.(next => {
      receivedEvent = true;
      setState(next);
    });
    api.getPlaybackGpuState().then(next => {
      if (listening && !receivedEvent) setState(next);
    }).catch(() => {});
    return () => { listening = false; unsubscribe?.(); };
  }, []);
  return state;
}

export function useVideoEnhancement(gpuState) {
  const [settings, setSettings] = useState(() => {
    try { return normalizeEnhancement(JSON.parse(localStorage.getItem(STORAGE_KEY))); }
    catch { return normalizeEnhancement(null); }
  });
  const [status, setStatus] = useState({ state: 'idle', message: '' });
  const [anime4kOptedIn, setAnime4KOptedIn] = useState(false);
  const anime4kRequiresOptIn = gpuState?.anime4kRequiresOptIn ?? (window.electronAPI.platform === 'darwin');
  const enhancementBlocked = useSyncExternalStore(anime4kSession.subscribe, anime4kSession.isBlocked);
  const anime4kSuspended = enhancementBlocked || (anime4kRequiresOptIn && gpuState?.gpuInterrupted === true);
  const [saveError, setSaveError] = useState(false);
  const update = useCallback(patch => {
    if (patch.mode === 'anime4k' && anime4kSuspended) return;
    if (patch.mode !== undefined) setAnime4KOptedIn(patch.mode === 'anime4k');
    setSettings(current => normalizeEnhancement({ ...current, ...patch }));
  }, [anime4kSuspended]);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); setSaveError(false); }
    catch { setSaveError(true); }
  }, [settings]);
  const mode = effectiveEnhancementMode(settings.mode, {
    requiresOptIn: anime4kRequiresOptIn, optedIn: anime4kOptedIn, suspended: anime4kSuspended,
  });
  return { ...settings, mode, anime4kRequiresOptIn, anime4kSuspended, update, status, setStatus, saveError };
}

export function VideoEnhancementControls({ enhancement, available = true }) {
  useLanguage();
  const { mode, strength, anime4kRequiresOptIn, anime4kSuspended, update, status, saveError } = enhancement;
  return <div className="player-popover-section video-enhancement-settings">
    <label className="player-popover-row"><span>{t("画质增强")}</span><select aria-label={t("画质增强")} value={mode} disabled={!available} onChange={event => update({ mode: event.target.value })}>
        <option value="original">{t("原画")}</option>
        <option value="sharpen">{t("锐化")}</option>
        <option value="anime4k" disabled={anime4kSuspended}>Anime4K 2×</option>
      </select>
    </label>
    {mode === 'sharpen' && <label className="player-popover-range video-enhancement-strength">
      <span className="player-popover-range-head"><span>{t("锐化强度")}</span><output>{strength}%</output></span>
      <input aria-label={t("锐化强度")} type="range" min="0" max="100" step="5" value={strength}
        disabled={!available} onChange={event => update({ strength: Number(event.target.value) })} />
    </label>}
    <p className="player-popover-note video-enhancement-note">{t("只增强播放画面，下载文件保持原画。")}</p>
    {anime4kSuspended ? (
      <p className="player-popover-note video-enhancement-note enhancement-error" role="status">{t("显卡发生异常，重启应用后可重新开启 Anime4K。")}</p>
    ) : anime4kRequiresOptIn && (
      <p className="player-popover-note video-enhancement-note">{t("此 macOS 版本需手动开启 Anime4K，仅在本次运行生效，可能导致显卡进程异常。")}</p>
    )}
    {mode === 'anime4k' && <p className="player-popover-note video-enhancement-note">{t("适合动漫；支持 1080p 及以下片源，真人画面可能偏平滑。")}</p>}
    {status.message && <p className={`player-popover-note video-enhancement-note ${status.state === 'error' ? 'enhancement-error' : ''}`} role="status">{t(status.message)}</p>}
    {saveError && <p className="player-popover-note video-enhancement-note" role="status">{t("设置未能保存，下次打开可能恢复默认。")}</p>}
  </div>;
}

export default function VideoEnhancement({ videoRef, source, available = true, enhancement }) {
  useLanguage();
  const { mode, strength, setStatus } = enhancement;
  const canvasRef = useRef(null);
  const filterId = `video-sharpen-${useId().replace(/:/g, '')}`;

  useLayoutEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const originalFilter = video.style.filter;
    canvas.style.visibility = 'hidden';
    setStatus({ state: 'idle', message: '' });
    if (!available || !source || mode === 'original') return;
    if (mode === 'sharpen') {
      video.style.filter = `url(#${filterId})`;
      setStatus({ state: 'ready', message: '锐化已开启' });
      return () => { video.style.filter = originalFilter; };
    }

    const abort = new AbortController();
    let renderer;
    let pending = null;
    let failed = false;
    let frameId = null;
    let rafId = null;
    let drawing = false;
    let redraw = false;
    let revision = 0;
    const visible = () => !document.hidden && document.pictureInPictureElement !== video;
    const cancelFrame = () => {
      if (frameId !== null) video.cancelVideoFrameCallback?.(frameId);
      if (rafId !== null) cancelAnimationFrame(rafId);
      frameId = rafId = null;
    };
    const retireRenderer = () => {
      anime4kSession.retire(renderer, pending);
      renderer = null;
    };
    const fail = error => {
      if (error.code === 'GPU_DEVICE_LOST' || error.code === 'GPU_RELEASE_FAILED') anime4kSession.block();
      if (abort.signal.aborted || failed) return;
      failed = true;
      cancelFrame();
      canvas.style.visibility = 'hidden';
      retireRenderer();
      setStatus({ state: 'error', message: error.name === 'SecurityError'
        ? '此片源限制画面处理；已恢复原画，可改用锐化'
        : (/^[\u4e00-\u9fff]/.test(error.message || '') ? error.message : '此片源暂不支持画质增强；已恢复原画，可改用锐化') });
    };
    const schedule = () => {
      cancelFrame();
      if (abort.signal.aborted || failed || !visible() || video.paused || video.ended || video.seeking) return;
      if (video.requestVideoFrameCallback) frameId = video.requestVideoFrameCallback(() => { frameId = null; draw(); });
      else rafId = requestAnimationFrame(() => { rafId = null; draw(); });
    };
    const draw = async () => {
      if (abort.signal.aborted || failed || !visible() || video.seeking || video.readyState < 2) return;
      if (!renderer) { await initialize(); return; }
      if (drawing) { redraw = true; return; }
      drawing = true;
      const drawRevision = revision;
      try {
        const rendered = await renderer.draw();
        if (!abort.signal.aborted && !failed && visible() && !video.seeking && drawRevision === revision && rendered) {
          canvas.style.visibility = 'visible';
          setStatus(current => current.state === 'ready' ? current : { state: 'ready', message: 'Anime4K 2× 已开启' });
        }
      } catch (error) {
        if (error?.code === 'DIMENSION_CHANGED') {
          revision++;
          canvas.style.visibility = 'hidden';
          retireRenderer();
          redraw = false;
          if (!abort.signal.aborted && !failed) void initialize();
          return;
        }
        fail(error);
      }
      finally {
        drawing = false;
        if (redraw) { redraw = false; draw(); }
        else schedule();
      }
    };
    const initialize = () => {
      if (pending || renderer || failed || abort.signal.aborted || !visible() || video.readyState < 2 || !video.videoWidth) return;
      pending = (async () => {
        const ready = await anime4kSession.ready(abort.signal);
        if (failed || !visible()) return;
        if (!ready) { fail(new Error(GPU_FALLBACK_MESSAGE)); return; }
        setStatus({ state: 'loading', message: '正在准备 Anime4K…' });
        const next = await createAnime4KRenderer(video, canvas, { signal: abort.signal, onError: fail });
        if (abort.signal.aborted || failed) return next.dispose();
        renderer = next;
      })().catch(error => {
        if (error.name !== 'AbortError') fail(error);
      }).finally(() => {
        pending = null;
        if (renderer) void draw();
      });
    };
    const invalidate = () => { revision++; cancelFrame(); canvas.style.visibility = 'hidden'; };
    const refresh = () => { cancelFrame(); draw(); };
    const visibilityChange = () => { if (visible()) refresh(); else invalidate(); };
    const events = ['loadeddata', 'seeked', 'play', 'pause', 'ended', 'resize'];
    events.forEach(event => video.addEventListener(event, refresh));
    video.addEventListener('seeking', invalidate);
    video.addEventListener('emptied', invalidate);
    video.addEventListener('enterpictureinpicture', visibilityChange);
    video.addEventListener('leavepictureinpicture', visibilityChange);
    document.addEventListener('visibilitychange', visibilityChange);
    initialize();
    return () => {
      invalidate();
      abort.abort();
      retireRenderer();
      events.forEach(event => video.removeEventListener(event, refresh));
      video.removeEventListener('seeking', invalidate);
      video.removeEventListener('emptied', invalidate);
      video.removeEventListener('enterpictureinpicture', visibilityChange);
      video.removeEventListener('leavepictureinpicture', visibilityChange);
      document.removeEventListener('visibilitychange', visibilityChange);
    };
  }, [videoRef, source, available, mode, filterId, setStatus]);

  return <>
    <svg className="video-enhancement-filter" aria-hidden="true" focusable="false">
      <defs><filter id={filterId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feConvolveMatrix order="3" kernelMatrix={sharpenKernel(strength).join(' ')} divisor="1" bias="0" edgeMode="duplicate" preserveAlpha="true" />
      </filter></defs>
    </svg>
    <canvas ref={canvasRef} className="video-enhancement-canvas" aria-hidden="true" />
  </>;
}
