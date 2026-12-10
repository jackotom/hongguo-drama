import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t, useLanguage } from '../i18n';
import { Play, RefreshCw, VideoChannel } from './icons';
import { DramaPoster } from './RandomDrama';
import './DramaFeedPlayer.css';

const PREVIEW_SECONDS = 15;

const ONLINE_QUALITY = () => {
  try {
    const value = window.localStorage.getItem('hongguo:online-quality');
    return ['720p', '1080p', 'compat'].includes(value) ? value : 'auto';
  } catch { return 'auto'; }
};

// 「热播推荐」内嵌竖屏试播：默认有声音自动播放首集，单击播放/暂停，滚轮或上下滑切换。
// 预览满 PREVIEW_SECONDS 秒后自动进入剧目正式播放（onPreviewEnd）。
export default function DramaFeedPlayer({ item, active = true, variant = 'inline', hasPrev = false, hasNext = false, onPrev, onNext, onPreviewEnd }) {
  useLanguage();
  const videoRef = useRef(null);
  const sessionRef = useRef(null);
  const generation = useRef(0);
  const wheelRef = useRef(0);
  const dragRef = useRef(null);
  const previewDoneRef = useRef(false);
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

  useEffect(() => {
    const token = ++generation.current;
    let cancelled = false;
    previewDoneRef.current = false;
    release();
    setUrl('');
    setStatus('loading');
    setError('');
    setNeedsTap(false);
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
    if (!video || previewDoneRef.current) return;
    if (video.currentTime >= PREVIEW_SECONDS) {
      previewDoneRef.current = true;
      onPreviewEnd?.();
    }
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
        ? <video ref={videoRef} className="drama-feed-player-video" src={url} loop playsInline autoPlay
            onTimeUpdate={onTimeUpdate}
            onError={() => { release(); setStatus('error'); setError('试播播放失败，可重试'); }} />
        : <DramaPoster item={item} className="drama-feed-player-poster" />}
      {status === 'loading' && <div className="drama-feed-player-state"><RefreshCw size={20} className="spin" /><span>{t('试播准备中…')}</span></div>}
      {(status === 'empty' || status === 'error') && <div className="drama-feed-player-state" role="status">
        <VideoChannel size={20} /><span>{t(error || '试播暂不可用')}</span>
      </div>}
      {status === 'ready' && needsTap && <button className="drama-feed-player-tap" onClick={togglePlay}><Play size={26} /><span>{t('单击播放')}</span></button>}
    </div>
  );
}
