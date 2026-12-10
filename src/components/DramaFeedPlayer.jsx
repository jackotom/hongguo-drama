import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t, useLanguage } from '../i18n';
import { Play, Pause, RefreshCw, VideoChannel } from './icons';
import { DramaPoster } from './RandomDrama';
import './DramaFeedPlayer.css';

const ONLINE_QUALITY = () => {
  try {
    const value = window.localStorage.getItem('hongguo:online-quality');
    return ['720p', '1080p', 'compat'].includes(value) ? value : 'auto';
  } catch { return 'auto'; }
};

// 「热播推荐」内嵌竖屏试播：自动静音播放首集，上下滑动/按钮切换下一部。
// 试播不写观看历史或进度；点「在剧库播放」才进入正式剧库记录。
export default function DramaFeedPlayer({ item, active = true, variant = 'inline', hasPrev = false, hasNext = false, onPrev, onNext }) {
  useLanguage();
  const videoRef = useRef(null);
  const sessionRef = useRef(null);
  const generation = useRef(0);
  const wheelRef = useRef(0);
  const dragRef = useRef(null);
  const [status, setStatus] = useState('loading'); // loading | ready | error | empty | idle
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(true);
  const [paused, setPaused] = useState(false);
  const [url, setUrl] = useState('');

  const release = useCallback(() => {
    const s = sessionRef.current;
    sessionRef.current = null;
    if (s && window.electronAPI?.releaseOnlinePlay) {
      window.electronAPI.releaseOnlinePlay({ requestId: s.requestId, streamId: s.streamId }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    const token = ++generation.current;
    let cancelled = false;
    release();
    setUrl('');
    setStatus('loading');
    setError('');
    setPaused(false);
    setMuted(true);
    if (!active || !item?.series_id) { setStatus('idle'); return undefined; }
    const api = window.electronAPI;
    (async () => {
      try {
        if (!api?.searchResolve || !api?.prepareOnlinePlay) { if (!cancelled) setStatus('empty'); return; }
        const resolved = await api.searchResolve(String(item.series_id), { contentType: item.content_type, ephemeral: true });
        if (cancelled || token !== generation.current) return;
        if (!resolved?.success) throw new Error(resolved?.error || '读取分集失败，可重试');
        const episodes = Array.isArray(resolved.data?.episodes) ? resolved.data.episodes : [];
        const first = episodes.find(ep => ep && !ep.locked && Number(ep.vid_index) > 0 && ep.vid);
        if (!first) { if (!cancelled) { setStatus('empty'); setError('这部剧暂无可试播分集'); } return; }
        const requestId = (window.crypto?.randomUUID?.() || String(Date.now()));
        const prepared = await api.prepareOnlinePlay({
          requestId, vid: first.vid, seriesId: String(item.series_id), vidIndex: Number(first.vid_index),
          contentType: first.content_type || item.content_type || '', quality: ONLINE_QUALITY(), allowLowerQuality: true,
        });
        if (cancelled || token !== generation.current) {
          if (prepared?.streamId) api.releaseOnlinePlay?.({ requestId, streamId: prepared.streamId })?.catch?.(() => {});
          return;
        }
        if (!prepared?.success) throw new Error(prepared?.error || '试播准备失败，可重试');
        sessionRef.current = { requestId, streamId: prepared.streamId };
        setUrl(prepared.url);
        setStatus('ready');
      } catch (cause) {
        if (!cancelled && token === generation.current) { setStatus('error'); setError(cause?.message || '试播暂不可用'); }
      }
    })();
    return () => { cancelled = true; release(); };
  }, [item?.series_id, item?.content_type, active, release]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active && status === 'ready' && !paused) video.play?.().catch(() => {});
    else video.pause?.();
  }, [active, status, paused, url]);

  const goNext = () => { if (hasNext) onNext?.(); };
  const goPrev = () => { if (hasPrev) onPrev?.(); };
  const onWheel = event => {
    if (status !== 'ready') return;
    wheelRef.current += event.deltaY;
    if (wheelRef.current > 80) { wheelRef.current = 0; goNext(); }
    else if (wheelRef.current < -80) { wheelRef.current = 0; goPrev(); }
  };
  const onPointerDown = event => { dragRef.current = { y: event.clientY, x: event.clientX }; };
  const onPointerUp = event => {
    const start = dragRef.current;
    dragRef.current = null;
    if (!start) return;
    const dy = event.clientY - start.y, dx = event.clientX - start.x;
    if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx)) { if (dy < 0) goNext(); else goPrev(); }
  };
  const onKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); goNext(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); goPrev(); }
    else if (event.key === ' ') { event.preventDefault(); setPaused(value => !value); }
  };

  return (
    <div className={`drama-feed-player ${variant === 'immersive' ? 'is-immersive' : ''}`} tabIndex={0} role="group" aria-label={t('竖屏试播')}
      onWheel={onWheel} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onKeyDown={onKeyDown}>
      {status === 'ready' && url
        ? <video ref={videoRef} className="drama-feed-player-video" src={url} muted={muted} loop playsInline autoPlay
            onPlay={() => setPaused(false)} onPause={() => setPaused(true)}
            onError={() => { release(); setStatus('error'); setError('试播播放失败，可重试'); }} />
        : <DramaPoster item={item} className="drama-feed-player-poster" />}
      {status === 'loading' && <div className="drama-feed-player-state"><RefreshCw size={20} className="spin" /><span>{t('试播准备中…')}</span></div>}
      {(status === 'empty' || status === 'error') && <div className="drama-feed-player-state" role="status">
        <VideoChannel size={20} /><span>{t(error || '试播暂不可用')}</span>
        {hasNext && <button className="btn btn-outline btn-sm" onClick={goNext}>{t('看下一部')}</button>}
      </div>}
      {status === 'ready' && <div className="drama-feed-player-controls">
        <button className="drama-feed-player-btn" onClick={() => setPaused(value => !value)} aria-label={t(paused ? '继续播放' : '暂停')}>
          {paused ? <Play size={16} /> : <Pause size={16} />}
        </button>
        <button className="drama-feed-player-btn" onClick={() => setMuted(value => !value)} aria-label={t(muted ? '取消静音' : '静音')}>
          {muted ? t('静音') : t('有声音')}
        </button>
        <span className="drama-feed-player-hint">{t('上下滑动切换')}</span>
      </div>}
    </div>
  );
}
