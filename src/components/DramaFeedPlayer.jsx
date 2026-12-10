import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t, useLanguage } from '../i18n';
import { Play, RefreshCw, VideoChannel } from './icons';
import { DramaPoster } from './RandomDrama';
import './DramaFeedPlayer.css';

const ONLINE_QUALITY = () => {
  try {
    const value = window.localStorage.getItem('hongguo:online-quality');
    return ['720p', '1080p', 'compat'].includes(value) ? value : 'auto';
  } catch { return 'auto'; }
};

// 「热播推荐」内嵌竖屏试播：默认有声音自动播放首集，单击播放/暂停，滚轮或上下滑切换。
// 本集播放完后在当前页继续连播下一集（不跳转剧库）；整部播完由 onSeriesEnd 切到下一部试播。
export default function DramaFeedPlayer({ item, active = true, variant = 'inline', hasPrev = false, hasNext = false, onPrev, onNext, onSeriesEnd, onFormalChange }) {
  useLanguage();
  const videoRef = useRef(null);
  const sessionRef = useRef(null);
  const generation = useRef(0);
  const mountedRef = useRef(true);
  const wheelRef = useRef(0);
  const dragRef = useRef(null);
  const episodesRef = useRef([]);
  const episodeIndexRef = useRef(0);
  const onSeriesEndRef = useRef(onSeriesEnd);
  onSeriesEndRef.current = onSeriesEnd;
  const onFormalChangeRef = useRef(onFormalChange);
  onFormalChangeRef.current = onFormalChange;
  const formalRef = useRef(false);
  const currentIndexRef = useRef(0);
  const lastTickRef = useRef(0);
  const [formal, setFormal] = useState(false);
  const [progress, setProgress] = useState({ ct: 0, dur: 0 });
  const [status, setStatus] = useState('loading'); // loading | ready | error | empty | idle
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [needsTap, setNeedsTap] = useState(false);

  const release = useCallback(() => {
    const s = sessionRef.current;
    sessionRef.current = null;
    if (s && window.electronAPI?.releaseOnlinePlay) {
      window.electronAPI.releaseOnlinePlay({ requestId: s.requestId, streamId: s.streamId }).catch(() => {});
    }
  }, []);

  const prepareEpisode = useCallback(async index => {
    const token = generation.current;
    const ep = episodesRef.current[index];
    if (!ep) { onSeriesEndRef.current?.(); return; }
    const api = window.electronAPI;
    try {
      setStatus('loading'); setError('');
      // 优先走官网公开 H.264 直链：直接流式起播，速度快、失败率低。
      if (typeof api.preparePreviewStream === 'function') {
        const preview = await api.preparePreviewStream({
          vid: ep.vid, seriesId: String(item.series_id), vidIndex: Number(ep.vid_index),
          contentType: ep.content_type || item.content_type || '',
        });
        if (!mountedRef.current || token !== generation.current) return;
        if (!preview?.success || !preview.url) throw new Error(preview?.error || '该剧暂不支持快速试播，可下滑切换');
        release();
        sessionRef.current = preview.streamId ? { requestId: null, streamId: preview.streamId } : null;
        currentIndexRef.current = Number(ep.vid_index) || 0;
        setUrl(preview.url);
        setStatus('ready');
        return;
      }
      const requestId = (window.crypto?.randomUUID?.() || String(Date.now()));
      const prepared = await api.prepareOnlinePlay({
        requestId, vid: ep.vid, seriesId: String(item.series_id), vidIndex: Number(ep.vid_index),
        contentType: ep.content_type || item.content_type || '', quality: ONLINE_QUALITY(), allowLowerQuality: true,
      });
      if (!mountedRef.current || token !== generation.current) {
        if (prepared?.streamId) api.releaseOnlinePlay?.({ requestId, streamId: prepared.streamId })?.catch?.(() => {});
        return;
      }
      if (!prepared?.success) throw new Error(prepared?.error || '试播准备失败，可重试');
      release();
      sessionRef.current = { requestId, streamId: prepared.streamId };
      currentIndexRef.current = Number(ep.vid_index) || 0;
      setUrl(prepared.url);
      setStatus('ready');
    } catch (cause) {
      if (mountedRef.current && token === generation.current) { setStatus('error'); setError(cause?.message || '试播暂不可用'); }
    }
  }, [item.series_id, item.content_type, release]);

  useEffect(() => {
    // StrictMode 会先执行一次清理再重跑；每次进入都重新标记已挂载，避免误判为卸载而卡在准备中。
    mountedRef.current = true;
    const token = ++generation.current;
    episodesRef.current = [];
    episodeIndexRef.current = 0;
    formalRef.current = false;
    setFormal(false);
    setProgress({ ct: 0, dur: 0 });
    currentIndexRef.current = 0;
    release();
    setUrl('');
    setStatus('loading');
    setError('');
    setNeedsTap(false);
    if (!active || !item?.series_id) { setStatus('idle'); return undefined; }
    const api = window.electronAPI;
    let cancelled = false;
    (async () => {
      try {
        if (!api?.searchResolve || !api?.prepareOnlinePlay) { if (!cancelled) setStatus('empty'); return; }
        const resolved = await api.searchResolve(String(item.series_id), { contentType: item.content_type, ephemeral: true });
        if (cancelled || token !== generation.current) return;
        if (!resolved?.success) throw new Error(resolved?.error || '读取分集失败，可重试');
        const episodes = (Array.isArray(resolved.data?.episodes) ? resolved.data.episodes : [])
          .filter(ep => ep && !ep.locked && Number(ep.vid_index) > 0 && ep.vid);
        if (!episodes.length) { if (!cancelled) { setStatus('empty'); setError('这部剧暂无可试播分集'); } return; }
        episodesRef.current = episodes;
        episodeIndexRef.current = 0;
        await prepareEpisode(0);
      } catch (cause) {
        if (!cancelled && token === generation.current) { setStatus('error'); setError(cause?.message || '试播暂不可用'); }
      }
    })();
    return () => { cancelled = true; mountedRef.current = false; release(); };
  }, [item?.series_id, item?.content_type, active, release, prepareEpisode]);

  // 加载兜底：准备超过 15 秒仍未就绪就提示，避免一直卡在「试播准备中」。
  useEffect(() => {
    if (status !== 'loading') return undefined;
    const timer = setTimeout(() => {
      if (mountedRef.current) { setStatus('error'); setError('试播加载超时，可下滑切换或点刷新重试'); }
    }, 15000);
    return () => clearTimeout(timer);
  }, [status]);

  // 有声音自动播放；被浏览器策略拦截时转为「点击播放」。
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active && status === 'ready') {
      video.play?.().then?.(() => setNeedsTap(false)).catch?.(() => setNeedsTap(true));
    } else {
      video.pause?.();
    }
  }, [active, status, url]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    setNeedsTap(false);
    if (video.paused) video.play?.().catch(() => setNeedsTap(true));
    else video.pause?.();
  };

  const onTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const now = Date.now();
    if (now - lastTickRef.current < 300) return;
    lastTickRef.current = now;
    setProgress({ ct: video.currentTime || 0, dur: Number.isFinite(video.duration) ? video.duration : 0 });
  };

  // 本集播完 → 同集页面连播：第一集为试播，第二集起为正式播放。
  const onEnded = () => {
    const next = episodeIndexRef.current + 1;
    const api = window.electronAPI;
    if (next < episodesRef.current.length) {
      // 第一集试播结束 → 从第二集起进入正式播放：登记剧目、写观看记录/进度。
      if (!formalRef.current) {
        formalRef.current = true;
        setFormal(true);
        onFormalChangeRef.current?.(true);
        try { api?.registerPreviewSeries?.(String(item.series_id))?.catch?.(() => {}); } catch { /* 记录失败不影响播放 */ }
      }
      episodeIndexRef.current = next;
      prepareEpisode(next);
    } else {
      saveProgress(true);
      onSeriesEndRef.current?.();
    }
  };

  const saveProgress = ended => {
    const video = videoRef.current;
    if (!formalRef.current || !video || currentIndexRef.current <= 0) return;
    try {
      window.electronAPI?.savePlaybackPosition?.(String(item.series_id), currentIndexRef.current, Number(video.currentTime) || 0,
        { duration: Number.isFinite(video.duration) ? video.duration : undefined, ...(ended ? { ended: true } : {}) })?.catch?.(() => {});
    } catch { /* 记录失败不影响观看 */ }
  };

  useEffect(() => {
    if (!formal) return undefined;
    const timer = setInterval(() => saveProgress(false), 5000);
    return () => { clearInterval(timer); saveProgress(false); };
  }, [formal, item.series_id]);

  const goNext = () => { if (hasNext) onNext?.(); };
  const goPrev = () => { if (hasPrev) onPrev?.(); };
  const onWheel = event => {
    wheelRef.current += event.deltaY;
    if (wheelRef.current > 60) { wheelRef.current = 0; goNext(); }
    else if (wheelRef.current < -60) { wheelRef.current = 0; goPrev(); }
  };
  const onPointerDown = event => { dragRef.current = { y: event.clientY, x: event.clientX }; };
  const onPointerUp = event => {
    const start = dragRef.current;
    dragRef.current = null;
    if (!start) return;
    const dy = event.clientY - start.y, dx = event.clientX - start.x;
    if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx)) { if (dy < 0) goNext(); else goPrev(); return; }
    if (Math.abs(dy) < 8 && Math.abs(dx) < 8) togglePlay();
  };
  const onKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); goNext(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); goPrev(); }
    else if (event.key === ' ') { event.preventDefault(); togglePlay(); }
  };

  return (
    <div className={`drama-feed-player ${variant === 'immersive' ? 'is-immersive' : ''}`} tabIndex={0} role="group" aria-label={t('竖屏试播')}
      onWheel={onWheel} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onKeyDown={onKeyDown}>
      {status === 'ready' && url
        ? <video ref={videoRef} className="drama-feed-player-video" src={url} playsInline autoPlay
            onEnded={onEnded} onTimeUpdate={onTimeUpdate}
            onError={() => { release(); setStatus('error'); setError('试播播放失败，可下滑切换'); }} />
        : <DramaPoster item={item} className="drama-feed-player-poster" />}
      {status === 'loading' && <div className="drama-feed-player-state"><RefreshCw size={20} className="spin" /><span>{t('试播准备中…')}</span></div>}
      {(status === 'empty' || status === 'error') && <div className="drama-feed-player-state" role="status">
        <VideoChannel size={20} /><span>{t(error || '试播暂不可用')}</span>
      </div>}
      {status === 'ready' && needsTap && <button className="drama-feed-player-tap" onClick={togglePlay}><Play size={26} /><span>{t('单击播放')}</span></button>}
      {formal && <div className="drama-formal-bar" onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}>
        <span className="drama-formal-badge">{t('正式播放')}</span>
        <button type="button" className="drama-formal-btn" onClick={togglePlay}>{videoRef.current?.paused ? t('播放') : t('暂停')}</button>
        <input className="drama-formal-progress" type="range" min="0" max={progress.dur || 0} step="0.1" value={Math.min(progress.ct, progress.dur || 0)}
          aria-label={t('播放进度')} onChange={event => { const video = videoRef.current; if (video) { video.currentTime = Number(event.target.value); setProgress(prev => ({ ...prev, ct: Number(event.target.value) })); } }} />
        <span className="drama-formal-time">{formatTime(progress.ct)} / {formatTime(progress.dur)}</span>
        <span className="drama-formal-ep">{t('第{0}集', [currentIndexRef.current])}</span>
        <button type="button" className="drama-formal-btn" onClick={() => { formalRef.current = false; setFormal(false); onFormalChangeRef.current?.(false); }}>{t('退出')}</button>
      </div>}
    </div>
  );
}

function formatTime(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const m = Math.floor(total / 60), s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
