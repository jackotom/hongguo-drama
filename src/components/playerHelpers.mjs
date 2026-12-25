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
export const activeSoftwareStreamExtension = (streamExtension, compatUrl) => compatUrl ? '' : streamExtension || '';
export const SERIES_SKIP_SECONDS_MAX = 600;
const SERIES_SKIP_KEY_PREFIX = 'hongguo:series-skip:';

const normalizeSkipSeconds = value => {
  const seconds = Math.round(Number(value));
  return Number.isFinite(seconds) ? Math.max(0, Math.min(SERIES_SKIP_SECONDS_MAX, seconds)) : 0;
};

export const normalizeSeriesSkipSettings = value => ({
  intro: normalizeSkipSeconds(value?.intro),
  outro: normalizeSkipSeconds(value?.outro),
});

export const seriesIntroSeekTime = (requested, duration, intro) => {
  const start = Math.max(0, Number(requested) || 0);
  const limit = Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - 5) : Infinity;
  return Math.max(start, Math.min(normalizeSkipSeconds(intro), limit));
};

export const reachesSeriesOutro = (currentTime, duration, outro) => {
  const seconds = normalizeSkipSeconds(outro);
  return seconds > 0 && Number.isFinite(duration) && duration > 0
    && currentTime >= duration - Math.min(seconds, Math.max(0, duration - 5));
};

export const shouldTriggerSeriesOutro = (media, currentTime, duration, completionHandled) =>
  !media?.outroTriggered
  && completionHandled !== `${String(media?.seriesId)}:${media?.vidIndex}`
  && reachesSeriesOutro(currentTime, duration, media?.skip?.outro);

export const readSeriesSkipSettings = seriesId => {
  if (!seriesId) return { intro: 0, outro: 0 };
  try { return normalizeSeriesSkipSettings(JSON.parse(window.localStorage.getItem(`${SERIES_SKIP_KEY_PREFIX}${seriesId}`))); }
  catch { return { intro: 0, outro: 0 }; }
};

export const saveSeriesSkipSettings = (seriesId, value) => {
  if (!seriesId) return false;
  const normalized = normalizeSeriesSkipSettings(value);
  const key = `${SERIES_SKIP_KEY_PREFIX}${seriesId}`;
  try {
    if (!normalized.intro && !normalized.outro) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(normalized));
    return true;
  } catch { return false; }
};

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

// 本地进度每 5 秒（高倍速时最快 2.5 秒）刷新一次；云端账号同步保持 15 秒周期，避免高频上报。
export const LOCAL_SAVE_INTERVAL_MS = 5000;
export const FAST_RATE_SAVE_INTERVAL_MS = 2500;
export const LOCAL_SAVE_MIN_DELTA_SECONDS = 3;
export const FAST_RATE_SAVE_DELTA_SECONDS = 5;
export const CLOUD_SYNC_INTERVAL_MS = 15000;
export const SEEK_SAVE_DEBOUNCE_MS = 400;

export const shouldPersistPlaybackPosition = ({
  force = false,
  fromTimer = false,
  seconds,
  lastSavedSeconds = 0,
  now = Date.now(),
  lastSavedAt = 0,
}) => {
  if (!Number.isFinite(seconds) || seconds < 0) return false;
  if (force) return true;
  const delta = Math.abs(seconds - lastSavedSeconds);
  if (fromTimer) return delta >= LOCAL_SAVE_MIN_DELTA_SECONDS;
  const elapsed = now - lastSavedAt;
  return (elapsed >= LOCAL_SAVE_INTERVAL_MS && delta >= LOCAL_SAVE_MIN_DELTA_SECONDS)
    || (elapsed >= FAST_RATE_SAVE_INTERVAL_MS && delta >= FAST_RATE_SAVE_DELTA_SECONDS);
};

export const shouldSyncCloudProgress = ({
  force = false,
  seconds,
  lastReported,
  now = Date.now(),
  lastSyncAt = 0,
}) => {
  if (lastReported === seconds) return false;
  if (force) return true;
  return !lastSyncAt || (now - lastSyncAt >= CLOUD_SYNC_INTERVAL_MS);
};

// Group positions are presentation only. Media, history and cleanup keep the
// real episode identity, including when a provider has gaps or locked rows.
export function episodeGroups(episodes, size, currentIndex) {
  if (!Number.isSafeInteger(size) || size < 2 || !episodes.length) return null;
  const groups = [];
  let active = null;
  for (let i = 0; i < episodes.length; i += size) {
    const members = episodes.slice(i, i + size);
    const playable = members.filter(ep => !ep.locked);
    const first = members[0].vid_index, last = members[members.length - 1].vid_index;
    const group = { number: groups.length + 1, first, last, members, playable,
      range: first === last ? String(first) : first + '–' + last };
    groups.push(group);
    if (members.some(ep => ep.vid_index === currentIndex)) active = group;
  }
  if (!active) return null;
  const following = groups.slice(active.number).filter(group => group.playable.length);
  const previous = groups.slice(0, active.number - 1).reverse().find(group => group.playable.length);
  return { groups, active, next: following[0]?.playable[0], previous: previous?.playable[0],
    window: [active, ...following.slice(0, 2)].flatMap(group => group.members) };
}
