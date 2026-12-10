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

// 「热播推荐」内嵌竖屏试播：默认有声音播放首集，单击播放/暂停，双击直接进入正式播放。
// 第一集播完后自动进入「我的剧库」同款正式播放页（从第二集开始），复用完整播放器 UI。
export default function DramaFeedPlayer({ item, active = true, variant = 'inline', hasPrev = false, hasNext = false, onPrev, onNext, onSeriesEnd, onFormalRequest }) {
  useLanguage();
  const videoRef = useRef(null);
  const sessionRef = useRef(null);
  const generation = useRef(0);
  const mountedRef = useRef(true);
  const wheelRef = useRef(0);
  const dragRef = useRef(null);
  const lastClickRef = useRef(0);
  const episodesRef = useRef([]);
  const episodeIndexRef = useRef(0);
  const currentIndexRef = useRef(0);
  const formalRequestedRef = useRef(false);
  const onSeriesEndRef = useRef(onSeriesEnd);
  onSeriesEndRef.current = onSeriesEnd;
  const onFormalRequestRef = useRef(onFormalRequest);
  onFormalRequestRef.current = onFormalRequest;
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

  const requestFormal = useCallback(vidIndex => {
    if (formalRequestedRef.current) return;
    formalRequestedRef.current = true;
    onFormalRequestRef.current?.(Number(vidIndex) || 0);
  }, []);

  const prepareEpisode = useCallback(async index => {
    const token = generation.current;
    const ep = episodesRef.current[index];
    if (!ep) { onSeriesEndRef.current?.(); return; }
    episodeIndexRef.current = index;
    currentIndexRef.current = Number(ep.vid_index) || 0;
    const api = window.electronAPI;
    try {
      setStatus('loading'); setError('');
      if (/^\d{6,30}$/.test(String(item.series_id)) && typeof api.preparePreviewStream === 'function') {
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
    currentIndexRef.current = 0;
    formalRequestedRef.current = false;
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
    if (active && status === 'ready') video.play?.().then?.(() => setNeedsTap(false)).catch?.(() => setNeedsTap(true));
    else video.pause?.();
  }, [active, status, url]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    setNeedsTap(false);
    if (video.paused) video.play?.().catch(() => setNeedsTap(true));
    else video.pause?.();
  };

  // 第一集播完 → 进入正式播放（下一集）；整部播完 → 切下一部。
  const onEnded = () => {
    const next = episodeIndexRef.current + 1;
    if (next < episodesRef.current.length) requestFormal(Number(episodesRef.current[next].vid_index) || 0);
    else onSeriesEndRef.current?.();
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
        requestFormal(currentIndexRef.current);
        return;
      }
      lastClickRef.current = now;
      togglePlay();
    }
  };
  const onDoubleClick = () => requestFormal(currentIndexRef.current);
  const onKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); goNext(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); goPrev(); }
    else if (event.key === ' ') { event.preventDefault(); togglePlay(); }
  };

  return (
    <div className={`drama-feed-player ${variant === 'immersive' ? 'is-immersive' : ''}`} tabIndex={0} role="group" aria-label={t('竖屏试播')}
      onWheel={onWheel} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onDoubleClick={onDoubleClick} onKeyDown={onKeyDown}>
      {status === 'ready' && url
        ? <video ref={videoRef} className="drama-feed-player-video" src={url} playsInline autoPlay
            onEnded={onEnded}
            onError={() => { release(); setStatus('error'); setError('试播播放失败，可下滑切换'); }} />
        : <DramaPoster item={item} className="drama-feed-player-poster" />}
      {status === 'loading' && <div className="drama-feed-player-state"><RefreshCw size={20} className="spin" /><span>{t('试播准备中…')}</span></div>}
      {(status === 'empty' || status === 'error') && <div className="drama-feed-player-state" role="status">
        <VideoChannel size={20} /><span>{t(error || '试播暂不可用')}</span>
      </div>}
      {status === 'ready' && needsTap && <button className="drama-feed-player-tap" onClick={togglePlay}><Play size={26} /><span>{t('单击播放')}</span></button>}
    </div>
  );
}
