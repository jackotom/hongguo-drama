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

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const QUALITY_OPTIONS = [['auto', '自动'], ['720p', '720P'], ['1080p', '1080P']];

function formatTime(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const m = Math.floor(total / 60), s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// 「热播推荐」内嵌竖屏试播：默认有声音自动播放首集，单击播放/暂停，双击跳过试播进入正式播放。
// 第一集为快速试播；播完（或双击）后进入正式播放，支持选集、清晰度、倍速、进度与观看记录。
export default function DramaFeedPlayer({ item, active = true, variant = 'inline', hasPrev = false, hasNext = false, onPrev, onNext, onSeriesEnd, onFormalChange }) {
  useLanguage();
  const videoRef = useRef(null);
  const sessionRef = useRef(null);
  const generation = useRef(0);
  const mountedRef = useRef(true);
  const wheelRef = useRef(0);
  const dragRef = useRef(null);
  const lastClickRef = useRef(0);
  const lastTickRef = useRef(0);
  const pendingSeekRef = useRef(0);
  const episodesRef = useRef([]);
  const episodeIndexRef = useRef(0);
  const currentIndexRef = useRef(0);
  const formalRef = useRef(false);
  const qualityRef = useRef(ONLINE_QUALITY());
  const onSeriesEndRef = useRef(onSeriesEnd);
  onSeriesEndRef.current = onSeriesEnd;
  const onFormalChangeRef = useRef(onFormalChange);
  onFormalChangeRef.current = onFormalChange;

  const [status, setStatus] = useState('loading'); // loading | ready | error | empty | idle
  const [error, setError] = useState('');
  const [url, setUrl] = useState('');
  const [needsTap, setNeedsTap] = useState(false);
  const [formal, setFormal] = useState(false);
  const [progress, setProgress] = useState({ ct: 0, dur: 0 });
  const [currentEpisode, setCurrentEpisode] = useState(0);
  const [episodeList, setEpisodeList] = useState([]);
  const [showEpisodes, setShowEpisodes] = useState(false);
  const [quality, setQuality] = useState(qualityRef.current);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);

  const release = useCallback(() => {
    const s = sessionRef.current;
    sessionRef.current = null;
    if (s && window.electronAPI?.releaseOnlinePlay) {
      window.electronAPI.releaseOnlinePlay({ requestId: s.requestId, streamId: s.streamId }).catch(() => {});
    }
  }, []);

  const saveProgress = ended => {
    const video = videoRef.current;
    if (!formalRef.current || !video || currentIndexRef.current <= 0) return;
    try {
      window.electronAPI?.savePlaybackPosition?.(String(item.series_id), currentIndexRef.current, Number(video.currentTime) || 0,
        { duration: Number.isFinite(video.duration) ? video.duration : undefined, ...(ended ? { ended: true } : {}) })?.catch?.(() => {});
    } catch { /* 记录失败不影响观看 */ }
  };

  const enterFormal = useCallback(() => {
    if (formalRef.current) return;
    formalRef.current = true;
    setFormal(true);
    onFormalChangeRef.current?.(true);
    try { window.electronAPI?.registerPreviewSeries?.(String(item.series_id))?.catch?.(() => {}); } catch { /* 记录失败不影响播放 */ }
    const video = videoRef.current;
    if (video && video.paused) video.play?.().catch(() => {});
  }, [item.series_id]);

  const prepareEpisode = useCallback(async (index, options = {}) => {
    const token = generation.current;
    const ep = episodesRef.current[index];
    if (!ep) { onSeriesEndRef.current?.(); return; }
    const api = window.electronAPI;
    pendingSeekRef.current = Number(options.seekTo) || 0;
    episodeIndexRef.current = index;
    currentIndexRef.current = Number(ep.vid_index) || 0;
    setCurrentEpisode(Number(ep.vid_index) || 0);
    try {
      setStatus('loading'); setError('');
      // 试播（第一集）优先走官网 H.264 直链：直接流式起播，速度快。
      if (!formalRef.current && typeof api.preparePreviewStream === 'function') {
        const preview = await api.preparePreviewStream({
          vid: ep.vid, seriesId: String(item.series_id), vidIndex: Number(ep.vid_index),
          contentType: ep.content_type || item.content_type || '',
        });
        if (!mountedRef.current || token !== generation.current) return;
        if (!preview?.success || !preview.url) throw new Error(preview?.error || '该剧暂不支持快速试播，可下滑切换');
        release();
        sessionRef.current = preview.streamId ? { requestId: null, streamId: preview.streamId } : null;
        setUrl(preview.url);
        setStatus('ready');
        return;
      }
      // 正式播放：走完整播放链路，支持清晰度并可写入进度。
      const requestId = (window.crypto?.randomUUID?.() || String(Date.now()));
      const prepared = await api.prepareOnlinePlay({
        requestId, vid: ep.vid, seriesId: String(item.series_id), vidIndex: Number(ep.vid_index),
        contentType: ep.content_type || item.content_type || '', quality: qualityRef.current, allowLowerQuality: true,
      });
      if (!mountedRef.current || token !== generation.current) {
        if (prepared?.streamId) api.releaseOnlinePlay?.({ requestId, streamId: prepared.streamId })?.catch?.(() => {});
        return;
      }
      if (!prepared?.success) throw new Error(prepared?.error || '试播准备失败，可重试');
      release();
      sessionRef.current = { requestId, streamId: prepared.streamId };
      setUrl(prepared.url);
      setStatus('ready');
    } catch (cause) {
      if (mountedRef.current && token === generation.current) { setStatus('error'); setError(cause?.message || '试播暂不可用'); }
    }
  }, [item.series_id, item.content_type, release]);

  useEffect(() => {
    // StrictMode 会先执行一次清理再重跑；每次进入都重新标记已挂载。
    mountedRef.current = true;
    const token = ++generation.current;
    episodesRef.current = [];
    episodeIndexRef.current = 0;
    formalRef.current = false;
    setFormal(false);
    setShowEpisodes(false);
    setEpisodeList([]);
    setProgress({ ct: 0, dur: 0 });
    setCurrentEpisode(0);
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
        setEpisodeList(episodes);
        episodeIndexRef.current = 0;
        await prepareEpisode(0);
      } catch (cause) {
        if (!cancelled && token === generation.current) { setStatus('error'); setError(cause?.message || '试播暂不可用'); }
      }
    })();
    return () => { cancelled = true; mountedRef.current = false; release(); };
  }, [item?.series_id, item?.content_type, active, release, prepareEpisode]);

  // 加载兜底：准备超过 15 秒仍未就绪就提示。
  useEffect(() => {
    if (status !== 'loading') return undefined;
    const timer = setTimeout(() => {
      if (mountedRef.current) { setStatus('error'); setError('试播加载超时，可下滑切换或点刷新重试'); }
    }, 15000);
    return () => clearTimeout(timer);
  }, [status]);

  // 有声音自动播放；被策略拦截时转为「点击播放」。
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active && status === 'ready') {
      video.playbackRate = speed;
      video.play?.().then?.(() => setNeedsTap(false)).catch?.(() => setNeedsTap(true));
    } else {
      video.pause?.();
    }
  }, [active, status, url, speed]);

  // 正式播放时定期写进度。
  useEffect(() => {
    if (!formal) return undefined;
    const timer = setInterval(() => saveProgress(false), 5000);
    return () => { clearInterval(timer); saveProgress(false); };
  }, [formal, item.series_id]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    setNeedsTap(false);
    if (video.paused) video.play?.().catch(() => setNeedsTap(true));
    else video.pause?.();
  };

  const onLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video || !pendingSeekRef.current) return;
    try { video.currentTime = pendingSeekRef.current; } catch { /* ignore */ }
    pendingSeekRef.current = 0;
  };

  const onTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const now = Date.now();
    if (now - lastTickRef.current < 300) return;
    lastTickRef.current = now;
    setProgress({ ct: video.currentTime || 0, dur: Number.isFinite(video.duration) ? video.duration : 0 });
  };

  const onEnded = () => {
    const next = episodeIndexRef.current + 1;
    if (next < episodesRef.current.length) {
      if (!formalRef.current) enterFormal();
      episodeIndexRef.current = next;
      prepareEpisode(next);
    } else {
      saveProgress(true);
      onSeriesEndRef.current?.();
    }
  };

  const changeQuality = async event => {
    const next = event.target.value;
    qualityRef.current = next;
    setQuality(next);
    if (!formalRef.current) return;
    const video = videoRef.current;
    await prepareEpisode(episodeIndexRef.current, { seekTo: video ? video.currentTime : 0 });
  };

  const changeSpeed = event => {
    const next = Number(event.target.value) || 1;
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const selectEpisode = index => {
    setShowEpisodes(false);
    if (index === episodeIndexRef.current) return;
    prepareEpisode(index, { seekTo: 0 });
  };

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
    if (Math.abs(dy) < 8 && Math.abs(dx) < 8) {
      const now = Date.now();
      if (now - lastClickRef.current < 300) {
        lastClickRef.current = 0;
        if (!formalRef.current) enterFormal();
        return;
      }
      lastClickRef.current = now;
      togglePlay();
    }
  };
  const onDoubleClick = () => { if (!formalRef.current) enterFormal(); };
  const onKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); goNext(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); goPrev(); }
    else if (event.key === ' ') { event.preventDefault(); togglePlay(); }
  };

  const stopBar = event => { event.stopPropagation(); };

  return (
    <div className={`drama-feed-player ${variant === 'immersive' ? 'is-immersive' : ''}`} tabIndex={0} role="group" aria-label={t('竖屏试播')}
      onWheel={onWheel} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onDoubleClick={onDoubleClick} onKeyDown={onKeyDown}>
      {status === 'ready' && url
        ? <video ref={videoRef} className="drama-feed-player-video" src={url} playsInline autoPlay
            onEnded={onEnded} onTimeUpdate={onTimeUpdate} onLoadedMetadata={onLoadedMetadata}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
            onError={() => { release(); setStatus('error'); setError('试播播放失败，可下滑切换'); }} />
        : <DramaPoster item={item} className="drama-feed-player-poster" />}
      {status === 'loading' && <div className="drama-feed-player-state"><RefreshCw size={20} className="spin" /><span>{t('试播准备中…')}</span></div>}
      {(status === 'empty' || status === 'error') && <div className="drama-feed-player-state" role="status">
        <VideoChannel size={20} /><span>{t(error || '试播暂不可用')}</span>
      </div>}
      {status === 'ready' && needsTap && <button className="drama-feed-player-tap" onClick={togglePlay}><Play size={26} /><span>{t('单击播放')}</span></button>}

      {formal && showEpisodes && <div className="drama-formal-episodes" onPointerDown={stopBar} onPointerUp={stopBar}>
        <div className="drama-formal-episodes-head"><span>{t('选集')}</span><button type="button" onClick={() => setShowEpisodes(false)}>{t('收起')}</button></div>
        <div className="drama-formal-episodes-grid">
          {episodeList.map((ep, i) => (
            <button key={String(ep.vid) || i} type="button"
              className={`drama-formal-ep ${Number(ep.vid_index) === currentEpisode ? 'active' : ''}`}
              onClick={() => selectEpisode(i)}>{Number(ep.vid_index) || i + 1}</button>
          ))}
        </div>
      </div>}

      {formal && <div className="drama-formal-bar" onPointerDown={stopBar} onPointerUp={stopBar}>
        <span className="drama-formal-badge">{t('正式播放')}</span>
        <button type="button" className="drama-formal-btn" onClick={togglePlay}>{playing ? t('暂停') : t('播放')}</button>
        <input className="drama-formal-progress" type="range" min="0" max={progress.dur || 0} step="0.1" value={Math.min(progress.ct, progress.dur || 0)}
          aria-label={t('播放进度')} onChange={event => { const video = videoRef.current; if (video) { video.currentTime = Number(event.target.value); setProgress(prev => ({ ...prev, ct: Number(event.target.value) })); } }} />
        <span className="drama-formal-time">{formatTime(progress.ct)} / {formatTime(progress.dur)}</span>
        <span className="drama-formal-ep">{t('第{0}集', [currentEpisode])}</span>
        <button type="button" className="drama-formal-btn" onClick={() => setShowEpisodes(value => !value)}>{t('选集')}</button>
        <label className="drama-formal-field">{t('清晰度')}
          <select value={quality} onChange={changeQuality}>
            {QUALITY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
        <label className="drama-formal-field">{t('倍速')}
          <select value={speed} onChange={changeSpeed}>
            {SPEED_OPTIONS.map(value => <option key={value} value={value}>{value}x</option>)}
          </select>
        </label>
        <button type="button" className="drama-formal-btn" onClick={() => { formalRef.current = false; setFormal(false); setShowEpisodes(false); onFormalChangeRef.current?.(false); }}>{t('退出')}</button>
      </div>}
    </div>
  );
}
