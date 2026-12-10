export const localMediaKey = (seriesId, episode) => JSON.stringify([
  seriesId,
  episode?.vid,
  episode?.vid_index,
  episode?.fileUrl,
  episode?.fileSize,
  episode?.taskId,
]);

// 预取失败后短暂退避，避免 timeupdate 4Hz 反复撞同一个坏节点。
export const PREFETCH_RETRY_MS = 15 * 1000;

// 播放期间最多预取后续两集；跳到更远时再按新位置补齐。
export const PREFETCH_AHEAD = 2;

export const AUTO_ONLINE_QUALITIES = ['1080p', '720p', 'auto'];

export const playbackQualities = (quality, seriesId) => quality === 'auto' && !/^(xifan|hema|reelshort|dramabox|custom):/.test(seriesId)
  ? AUTO_ONLINE_QUALITIES
  : [quality === 'compat' ? 'auto' : quality];

export const rejectsPlaybackSource = result => /^(?:DEVICE_REGISTRATION_FAILED|BUSINESS_REJECTED|SECURITY_BLOCKED)$/.test(result?.code || '')
  || (Array.isArray(result?.sources) && result.sources.some(item => item.source === 'app'
    && /^(?:DEVICE_REGISTRATION_FAILED|HTTP_(?:403|429)|BUSINESS_REJECTED|SECURITY_BLOCKED)$/.test(item.code)));

// Every quality asks for the same complete model; a different tier cannot repair an empty response.
export const stopsQualityFallback = result => result?.cancelled === true
  || result?.code === 'ERR_CANCELED'
  || rejectsPlaybackSource(result)
  || result?.code === 'EMPTY_RESPONSE'
  || (Array.isArray(result?.sources)
    && result.sources.some(item => item.source === 'app' && item.code === 'EMPTY_RESPONSE'));

export const isHevc = codec => /^(hevc|h265|h265_hvc1|hvc1|hev1|bytevc1)$/i.test(codec || '');

export const isH264 = codec => /^(h264|avc|avc1)$/i.test(codec || '');

export const PLAYBACK_PREFERENCES_KEY = 'hongguo:playback-preferences';

export const readPlaybackPreferences = () => {
  let saved;
  try { saved = JSON.parse(window.localStorage.getItem(PLAYBACK_PREFERENCES_KEY)); } catch {}
  return {
    rate: Number.isFinite(saved?.rate) && saved.rate >= 0.25 && saved.rate <= 4 ? saved.rate : 1,
    volume: Number.isFinite(saved?.volume) && saved.volume >= 0 && saved.volume <= 1 ? saved.volume : 0.5,
    muted: saved?.muted === true,
  };
};

export const prefetchKey = (seriesId, vid, quality) => JSON.stringify([String(seriesId || ''), String(vid || ''), quality || 'auto']);

export const compatPrefetchKey = (seriesId, vid, vidIndex, quality) => JSON.stringify([
  String(seriesId || ''),
  String(vid || ''),
  Number(vidIndex),
  quality || 'auto',
]);
