const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('node:url');
const { DOWNLOAD_QUALITY_OPTIONS, normalizeDownloadQuality } = require('./download-quality');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');
const { abortError, throwIfAborted, boundedSignal } = require('./request-signal');
const playbackSourceOrder = require('./source-order');
const { normalizeCoverUrl } = require('./cover-url');

const API_HOSTS = Object.freeze([
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-sinfonlinea.fqnovel.com',
  'api5-normal-sinfonlinec.fqnovel.com',
  'api5-normal-hl.fqnovel.com',
  'api5-normal-lf.fqnovel.com',
]);
const API = `https://${API_HOSTS[0]}`;
const UA = "com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)";
const VIDEO_REFERER = "https://novelquickapp.com/";

// ===== 优先使用官网网页版，App 接口保留为回退 =====
// 官网 player 页是服务端渲染的：完整分集 vid 列表与可直接下载的 MP4 直链
// 都内嵌在 HTML 里，无需任何签名。走的是官网对普通用户开放的同一层。
const SITE_ORIGIN = "https://hongguoduanju.com";
const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const WEB_REFERER = SITE_ORIGIN + "/";
const PUBLIC_FALLBACK_PLAY_URL = SITE_ORIGIN + "/api/video/protected/fallback-play-info";

const COMMON_QUERY = {
  ...Object.fromEntries([
    ['klink_egdi', process.env.HONGGUO_KLINK_EGDI],
    ['iid', process.env.HONGGUO_IID],
    ['device_id', process.env.HONGGUO_DEVICE_ID],
    ['cdid', process.env.HONGGUO_CDID],
  ].filter(([, value]) => value)),
  ac: "wifi",
  channel: "oppo_8662_64",
  aid: "8662",
  app_name: "novelread",
  version_code: "71532",
  version_name: "7.1.5.32",
  device_platform: "android",
  os: "android",
  ssmix: "a",
  device_type: "SM-N9860",
  device_brand: "Samsung",
  language: "zh",
  os_api: "28",
  os_version: "9",
  manifest_version_code: "71532",
  resolution: "900*1600",
  dpi: "320",
  update_version_code: "71532",
  host_abi: "arm64-v8a",
  dragon_device_type: "pad",
  pv_player: "71532",
  compliance_status: "0",
  need_personal_recommend: "1",
  player_so_load: "1",
  is_android_pad_screen: "0",
  rom_version: "PQ3A.190705.10241111+release-keys",
};

const HEADERS = {
  "User-Agent": UA,
  "Accept-Encoding": "gzip",
  "Accept": "application/json; charset=utf-8,application/x-protobuf",
  "Content-Type": "application/json; charset=utf-8",
};

const DETAIL_BIZ_PARAM = {
  detail_page_version: 0,
  disable_digg_stat: false,
  image_shrink_datas_str: "W3siaW1hZ2VfdHlwZSI6MywiaW1hZ2Vfd2lkdGgiOjkwMCwic2hyaW5rX3R5cGUiOjN9LHsiaW1hZ2VfdHlwZSI6NCwiaW1hZ2Vfd2lkdGgiOjcyLCJzaHJpbmtfdHlwZSI6NH1d\n",
  need_all_video_definition: false,
  need_mp4_align: false,
  screen_width_px: "900",
  source: 7,
  use_os_player: false,
  use_server_dns: false,
};

const MODEL_BIZ_PARAM = {
  detail_page_version: 0,
  device_level: 3,
  disable_digg_stat: false,
  need_all_video_definition: true,
  need_mp4_align: false,
  use_os_player: false,
  use_server_dns: false,
  video_platform: 1024,
};

/**
 * API 调用封装
 */
async function apiCall(apiPath, body, retries = 3, timeout = 25000, deadline = 0, requestSignal) {
  const attempts = Math.max(1, Number(retries) || 1);
  for (let i = 0; i < attempts; i++) {
    throwIfAborted(requestSignal);
    const host = API_HOSTS[i % API_HOSTS.length];
    const baseUrl = `https://${host}`;
    const q = { ...COMMON_QUERY, _rticket: Date.now().toString() };
    const remaining = deadline ? deadline - Date.now() : timeout;
    if (remaining <= 0) throw new Error('请求超时');
    const signal = {}; // 供错误信息回溯（HTTP 状态 / 字节数 / CDN logid）
    try {
      const res = await axios.post(baseUrl + apiPath, body, {
        params: q,
        headers: { ...HEADERS, Host: host },
        timeout: Math.min(timeout, remaining),
        signal: requestSignal,
        // 200 + 空 body 时 axios 会解析成 ''，这里统一按原始字节处理便于判断
        responseType: 'arraybuffer',
        transformResponse: [(d) => d],
      });
      throwIfAborted(requestSignal);
      signal.status = res.status;
      signal.logid = res.headers?.['x-tt-logid'];
      const buf = Buffer.from(res.data || []);
      signal.bytes = buf.length;
      if (res.status !== 200) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (buf.length === 0) {
        // 服务端返回 200 但无任何内容：网关在做业务处理前就丢弃了请求
        const err = new Error(
          `接口返回空响应（HTTP 200，0 字节）${signal.logid ? ' logid=' + signal.logid : ''}`
        );
        err.code = 'EMPTY_RESPONSE';
        err.emptyResponse = true;
        err.detail = signal;
        throw err;
      }
      const text = buf.toString('utf8');
      try {
        return JSON.parse(preserveLargeJsonIntegers(text, ['vid', 'video_id', 'series_id']));
      } catch (e) {
        const err = new Error(`响应不是合法 JSON（HTTP 200，${buf.length} 字节）: ${text.slice(0, 100)}`);
        err.detail = signal;
        throw err;
      }
    } catch (err) {
      throwIfAborted(requestSignal);
      if (requestSignal && err.code === 'ERR_CANCELED') throw abortError();
      if (i === attempts - 1) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      // A 200 with no body has no transient payload. Retrying the same request
      // only adds latency and misleading status text.
      if (err.emptyResponse) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      const wait = 2000 * (i + 1);
      if (deadline && Date.now() + wait >= deadline) {
        if (err.detail === undefined) err.detail = signal;
        throw err;
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          requestSignal?.removeEventListener('abort', onAbort);
          resolve();
        }, wait);
        timer.unref?.();
        const onAbort = () => {
          clearTimeout(timer);
          reject(abortError(requestSignal));
        };
        requestSignal?.addEventListener('abort', onAbort, { once: true });
        if (requestSignal?.aborted) onAbort();
      });
    }
  }
}

// ===== 官网网页版数据源实现 =====

const responseCache = new Map();
const pendingRequests = new Map();
const failedWebMedia = new Map();

/** A real media GET failed; keep retries off that episode's web CDN briefly. */
function markWebMediaFailure(playInfo) {
  if (playInfo?.source !== 'web' || !playInfo.vid) return;
  failedWebMedia.set(String(playInfo.vid), Date.now() + 5 * 60 * 1000);
  if (failedWebMedia.size > 128) failedWebMedia.delete(failedWebMedia.keys().next().value);
}

/** 仅保留短期成功结果；重复点击共享请求，失败后立即允许重试。 */
async function cachedRequest(key, ttl, load, { force = false, signal } = {}) {
  throwIfAborted(signal);
  const cached = responseCache.get(key);
  if (!force && cached && cached.expires > Date.now()) return cached.value;
  responseCache.delete(key);
  let job = !force && pendingRequests.get(key);
  if (!job) {
    job = { controller: new AbortController(), consumers: 0, pending: true };
    job.promise = Promise.resolve().then(() => {
      throwIfAborted(job.controller.signal);
      return load(job.controller.signal);
    });
    job.promise.then(() => { job.pending = false; }, () => { job.pending = false; });
    pendingRequests.set(key, job);
  }
  job.consumers++;
  let released = false, abort;
  const release = () => {
    if (released) return;
    released = true;
    if (--job.consumers === 0) {
      if (pendingRequests.get(key) === job) pendingRequests.delete(key);
      if (job.pending) job.controller.abort();
    }
  };
  try {
    const value = await new Promise((resolve, reject) => {
      abort = () => { release(); reject(abortError(signal)); };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      job.promise.then(resolve, reject);
    });
    throwIfAborted(signal);
    throwIfAborted(job.controller.signal);
    // Only a live consumer of the newest request may publish a cache entry.
    if (pendingRequests.get(key) === job) {
      responseCache.set(key, { value, expires: Date.now() + ttl });
      if (responseCache.size > 128) responseCache.delete(responseCache.keys().next().value);
    }
    return value;
  } finally {
    signal?.removeEventListener('abort', abort);
    release();
  }
}

/** MP4 直链：去掉 HTML 转义并剥掉 Range 头，让 CDN 回整段 */
function normalizeVideoUrl(raw) {
  return String(raw || '')
    .replace(/\\u002F/g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/([?&])Range=[^&]*/gi, '$1')
    .replace(/[?&]$/, '');
}

function preserveLargeJsonIntegers(raw, fields) {
  const names = fields.map(field => String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return raw.replace(new RegExp(`("(?:${names})"\\s*:\\s*)(-?\\d{16,})(?=\\s*[,}\\]])`, 'g'), '$1"$2"');
}

/** 拉取官网页面 HTML */
async function fetchSiteHtml(url, timeout = 30000, signal, { trustedOfficialDns = false } = {}) {
  throwIfAborted(signal);
  let guarded = {};
  if (trustedOfficialDns) {
    try {
      if (new URL(url).origin === SITE_ORIGIN) {
        guarded = { ...webMediaRequestOptions(url, { trustedOfficialDns: true }), adapter: 'http' };
      }
    } catch (_) { /* a malformed URL is rejected by axios below */ }
  }
  const res = await axios.get(url, {
    ...guarded,
    headers: {
      'User-Agent': WEB_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': WEB_REFERER,
    },
    timeout,
    responseType: 'text',
    maxRedirects: 5,
    signal,
  });
  throwIfAborted(signal);
  return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
}

/**
 * 官网网页播放器使用的公开兜底接口。
 *
 * 2026-11-23 App 播放模型全链路返回 200/0 字节时，官网仍能通过该接口
 * 获取当前公开分集的完整 360p MP4。它不是 SEO 页里的 10 秒预览。
 */
const episodeIndexByVid = new Map();
const MAX_EPISODE_INDEX_CACHE = 4096;

function rememberEpisodeIndices(list) {
  const sid = String(list?.series_id || '');
  if (!/^\d{1,30}$/.test(sid) || !Array.isArray(list?.episodes)) return list;
  for (const ep of list.episodes) {
    const vid = String(ep?.vid || '');
    const idx = Number(ep?.vid_index);
    if (!/^\d{1,30}$/.test(vid) || !Number.isSafeInteger(idx) || idx < 1) continue;
    const key = `${sid}:${vid}`;
    episodeIndexByVid.delete(key);
    episodeIndexByVid.set(key, idx);
  }
  while (episodeIndexByVid.size > MAX_EPISODE_INDEX_CACHE) {
    episodeIndexByVid.delete(episodeIndexByVid.keys().next().value);
  }
  return list;
}

async function fetchWebPublicTokens(sid, signal) {
  if (!/^\d{1,30}$/.test(String(sid || ''))) return [];
  return cachedRequest(`web-tokens:${sid}`, 300000, async (reqSignal) => {
    const html = await fetchSiteHtml(`${SITE_ORIGIN}/player/${encodeURIComponent(sid)}`, 4000, reqSignal);
    throwIfAborted(reqSignal);
    const router = require('./catalog').readRouterData(html);
    const data = router.loaderData?.['player_(series_id)/page']
      ?? router.loaderData?.['player_(series_id)/(vid)/page']
      ?? router.loaderData?.detail_page;
    const detail = data?.seriesDetail;
    if (!data || data.isSuccess === false || String(detail?.series_id || '') !== String(sid)
        || !Array.isArray(detail?.vid_list)) {
      return [];
    }
    return detail.vid_list.map(String);
  }, { signal });
}

async function fetchPublicFallbackPlayUrl(vid, signal, canonicalVid = vid) {
  throwIfAborted(signal);
  const itemId = String(vid);
  if (!/^(?:\d{1,30}|v\d+_[A-Za-z0-9_-]{8,128})$/.test(itemId)) return null;
  if (typeof axios !== 'function') return null;
  const guarded = webMediaRequestOptions(PUBLIC_FALLBACK_PLAY_URL, { trustedOfficialDns: true });
  const response = await axios({
    ...guarded,
    url: PUBLIC_FALLBACK_PLAY_URL,
    method: 'POST',
    headers: {
      'User-Agent': WEB_UA,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Referer: WEB_REFERER,
    },
    data: { item_id: itemId },
    timeout: 6000,
    maxRedirects: 0,
    responseType: 'json',
    maxContentLength: 64 * 1024,
    validateStatus: () => true,
    signal,
  });
  throwIfAborted(signal);
  const payload = response?.data;
  if (response?.status !== 200 || !payload || typeof payload !== 'object'
      || Number(payload.base_resp?.StatusCode ?? payload.code ?? 0) !== 0) {
    const error = new Error('官网公开兜底接口未返回有效片源');
    const upstreamCode = String(payload?.error || '').trim().slice(0, 80);
    error.code = upstreamCode === 'public_fallback_unavailable'
      ? 'PUBLIC_ACCESS_LIMITED'
      : response?.status >= 400 ? `HTTP_${response.status}` : 'NO_PLAYABLE_SOURCE';
    if (upstreamCode) error.upstreamCode = upstreamCode;
    throw error;
  }
  let media;
  try { media = new URL(normalizeVideoUrl(payload.main_url)); } catch (_) { return null; }
  if (media.protocol !== 'https:' || media.username || media.password || !isPublicMediaUrl(media.href)
      || !/(^|\.)(?:qznovelvod|fqnovelvod|douyinvod)\.com$/i.test(media.hostname)) return null;
  const expires = Number(payload.url_expire);
  if (Number.isFinite(expires) && expires > 0 && expires * 1000 <= Date.now() + 5000) return null;
  return {
    url: media.href,
    spadeA: null,
    contentKey: null,
    codec: 'h264',
    source: 'web',
    vid: String(canonicalVid),
    quality: '360p',
    width: 360,
    height: 640,
    userAgent: WEB_UA,
    referer: WEB_REFERER,
  };
}

/**
 * 从官网 player 页内嵌 JSON 取完整分集列表
 * vid_list 按下标即集数顺序（下标 i → 第 i+1 集）
 */
function parseEpisodeListHtml(html, seriesId) {
  const router = require('./catalog').readRouterData(html);
  const data = router.loaderData?.['player_(series_id)/page']
    ?? router.loaderData?.['player_(series_id)/(vid)/page']
    ?? router.loaderData?.detail_page;
  const detail = data?.seriesDetail;
  // Read identity and episodes from the same current-player object, never recommendations.
  if (!data || data.isSuccess === false || !/^\d{1,30}$/.test(String(detail?.series_id || '')) ||
      String(detail.series_id) !== String(seriesId) ||
      (data.series_id != null && String(data.series_id) !== String(seriesId))) {
    throw new Error('官网返回的剧集与请求不一致或缺少剧集身份');
  }
  if (!Array.isArray(detail.vid_list)) throw new Error('官网页面未找到分集数据（vid_list）');
  const vids = detail.vid_list.map(String);
  if (vids.some(vid => !/^(?:\d{1,30}|v\d+_[A-Za-z0-9_-]{8,128})$/.test(vid)) || new Set(vids).size !== vids.length) {
    throw new Error('官网分集数据异常');
  }
  if (!vids.length) throw new Error('官网分集列表为空');

  const seriesTitle = typeof detail.series_name === 'string' ? detail.series_name : '未命名短剧';
  const cover = normalizeCoverUrl(detail.series_cover);
  const accessible = detail.accessible_episode_cnt;
  const webAccessibleEpisodes = accessible != null && /^\d+$/.test(String(accessible))
    ? Math.min(Number(accessible), vids.length) : null;
  const episodeCount = Number(detail.episode_cnt) || Number(detail.series_episode_info?.episode_cnt) || null;

  const episodes = vids.map((vid, i) => ({
    vid,
    vid_index: i + 1,
    title: '',
    series_id: String(seriesId),
    series_title: seriesTitle,
    cover: normalizeCoverUrl(cover),
    web_available: webAccessibleEpisodes === null ? null : i < webAccessibleEpisodes,
  }));

  return {
    series_id: String(seriesId),
    series_title: seriesTitle,
    cover: normalizeCoverUrl(cover) || (episodes[0] && episodes[0].cover) || '',
    total: episodes.length,
    episode_count: episodeCount,
    complete: episodeCount == null || episodes.length >= episodeCount,
    web_accessible_episodes: webAccessibleEpisodes,
    episodes,
    source: 'web', // 标记来源，便于排查
  };
}

/**
 * 从官网取单集可直接下载的 MP4 直链
 * 官网页里与当前分集绑定的 VideoObject.contentUrl 是明文 MP4，无 CENC 加密，
 * 因此不需要 spade_a / 解密这一步。
 * sid 已知时用 /player/{sid}/{vid}；未知时退回 /player/_/{vid} 再自行解析。
 */
async function fetchPlayUrlFromWeb(vid, sid, onFailure, signal) {
  const candidates = [];
  if (sid) candidates.push(`${SITE_ORIGIN}/player/${encodeURIComponent(sid)}/${encodeURIComponent(vid)}`);
  candidates.push(`${SITE_ORIGIN}/player/_/${encodeURIComponent(vid)}`);

  let lastErr = null;
  try {
    const publicFallback = await fetchPublicFallbackPlayUrl(vid, signal);
    if (publicFallback) return publicFallback;
  } catch (error) {
    throwIfAborted(signal);
    if (error.code === 'PUBLIC_ACCESS_LIMITED') {
      const epIndex = sid ? episodeIndexByVid.get(`${sid}:${vid}`) : null;
      let accessibleEpisodes = null;
      if (/^\d{1,30}$/.test(String(sid || ''))) {
        try {
          const tokens = await fetchWebPublicTokens(sid, signal);
          if (tokens.length > 0 && (!epIndex || epIndex > tokens.length)) {
            accessibleEpisodes = tokens.length;
          }
          if (epIndex >= 1 && epIndex <= 10) {
            const token = tokens[epIndex - 1];
            if (typeof token === 'string' && /^v\d+_[A-Za-z0-9_-]{8,128}$/.test(token)) {
              const tokenFallback = await fetchPublicFallbackPlayUrl(token, signal, vid);
              if (tokenFallback) return tokenFallback;
            }
          }
        } catch (tokenError) {
          throwIfAborted(signal);
          if (tokenError.code === 'PUBLIC_ACCESS_LIMITED') {
            if (accessibleEpisodes !== null) tokenError.accessibleEpisodes = accessibleEpisodes;
            onFailure?.(tokenError);
            return null;
          }
        }
      }
      if (accessibleEpisodes !== null) error.accessibleEpisodes = accessibleEpisodes;
      onFailure?.(error);
      return null;
    }
    lastErr = error;
  }
  for (const url of candidates) {
    throwIfAborted(signal);
    try {
      const html = await fetchSiteHtml(url, 4000, signal);
      throwIfAborted(signal);
      const router = require('./catalog').readRouterData(html);
      const data = router.loaderData?.['player_(series_id)/(vid)/page'];
      const actualSid = String(data?.series_id || '');
      lastErr = { code: !data ? 'MISSING_MODEL' : data.isSuccess === false ? 'BUSINESS_REJECTED'
        : data.publicVideoSeo?.available === false ? 'NO_PLAYABLE_SOURCE' : 'INVALID_RESPONSE' };
      if (!data || data.isSuccess === false || String(data.vid) !== String(vid) || !/^\d+$/.test(actualSid) ||
          (sid && actualSid !== String(sid)) || String(data.seriesDetail?.series_id) !== actualSid ||
          data.publicVideoSeo?.available !== true || String(data.publicVideoSeo.itemId) !== String(vid) ||
          String(data.publicVideoSeo.seriesId) !== actualSid) continue;
      // Protected pages expose a short SEO preview even when metadata claims the full duration.
      if (data.protectedPlayback === true) { lastErr = { code: 'PREVIEW_ONLY' }; break; }
      // Bind media to the current player, never a recommended video's URL elsewhere in the page.
      const matchesPlayer = (value, videoUrl) => {
        try {
          const target = new URL(value);
          return target.origin === SITE_ORIGIN && !target.username && !target.password &&
            (target.pathname === `/player/${actualSid}/${String(vid)}` ||
              // The current canonical page omits vid; its official media path must still identify this episode.
              target.pathname === `/player/${actualSid}` && videoUrl.origin === SITE_ORIGIN &&
                videoUrl.pathname.startsWith(`/video/public/${String(vid)}/`));
        } catch (_) { return false; }
      };
      for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (!/\btype\s*=\s*["']application\/ld\+json["']/i.test(script[1])) continue;
        let video;
        try { video = JSON.parse(script[2]); } catch (_) { continue; }
        if (video?.['@type'] !== 'VideoObject') continue;
        let videoUrl;
        try { videoUrl = new URL(normalizeVideoUrl(video.contentUrl)); } catch (_) { continue; }
        if (!matchesPlayer(video.url, videoUrl) || (video['@id'] && !matchesPlayer(video['@id'], videoUrl))) continue;
        if (!isPublicMediaUrl(videoUrl.href)) { lastErr = { code: 'SECURITY_BLOCKED' }; continue; }
        return { url: videoUrl.href, spadeA: null, codec: '', source: 'web', vid: String(vid), userAgent: WEB_UA, referer: WEB_REFERER };
      }
    } catch (e) {
      throwIfAborted(signal);
      if (signal && e.code === 'ERR_CANCELED') throw abortError();
      lastErr = e;
    }
  }
  if (lastErr) console.warn('[Web] 取播放直链失败:', sourceFailure('web', lastErr).message);
  onFailure?.(lastErr);
  return null;
}

/**
 * 分享链接 -> series_id
 */
function shareHttpUrl(value, base) {
  // Validate before Axios or URL parsing: network timeouts cannot stop synchronous data: parsing.
  if (typeof value !== 'string' || value.length > 4096 || /[\s\\]/.test(value)) {
    throw new Error('分享链接无效或过长');
  }
  let url;
  try { url = new URL(value, base); }
  catch (_) { throw new Error('请输入有效的 HTTP 或 HTTPS 分享链接'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 4096) {
    throw new Error('仅支持不含账号密码的 HTTP 或 HTTPS 分享链接');
  }
  if (!isPublicMediaUrl(url.href)) throw new Error('分享链接必须指向公网 HTTP 或 HTTPS 地址');
  return url.href;
}

/** 直接从分享 URL 里取剧集编号；取到就不需要再发网络请求。 */
function seriesIdFromShareUrl(value) {
  let url;
  try { url = new URL(value); } catch (_) { return ''; }
  const direct = url.searchParams.get('video_series_id') || url.searchParams.get('series_id');
  if (/^\d{1,30}$/.test(direct || '')) return direct;
  const player = url.pathname.match(/^\/player\/(\d{1,30})(?:\/|$)/);
  if (player) return player[1];
  const scheme = url.searchParams.get('schemeParams');
  if (scheme) {
    try {
      const raw = decodeURIComponent(scheme);
      const match = raw.match(/"video_id"\s*:\s*"(\d{1,30})"/);
      if (match) return match[1];
    } catch (_) { /* 可选参数损坏时继续走页面解析 */ }
  }
  return '';
}

async function resolveSeriesId(shareUrl) {
  if (typeof shareUrl !== 'string' || shareUrl.length > 8192) throw new Error('分享内容无效或过长');
  const trimmed = shareUrl.trim();
  if (trimmed.startsWith('reelshort:')) return require('./reelshort').resolveSeriesId(trimmed);
  if (trimmed.startsWith('dramabox:')) return require('./dramabox').resolveSeriesId(trimmed);
  if (trimmed.startsWith('custom:')) {
    if (!/^custom:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}:\d{1,30}$/i.test(trimmed)) throw new Error('自定义剧集编号无效');
    require('./custom-source').assertEnabled(trimmed);
    return trimmed.toLowerCase();
  }
  if (/^\d{1,30}$/.test(trimmed)) return trimmed;
  const linkPattern = /https?:\/\/[^\s<>"'，。！？；、【】（）]+/gi;
  // An explicit ID outside URLs is local input; attached links need not be visited or validated.
  const textId = trimmed.replace(linkPattern, ' ').match(/(?:^|[^A-Za-z0-9_])(?:video_)?series_id["']?\s*[:=]\s*["']?(\d{1,30})(?![A-Za-z0-9_])/i)?.[1];
  if (textId) return textId;
  const link = trimmed.match(linkPattern)?.[0];
  let finalUrl = link ? shareHttpUrl(link.replace(/[),.;!]+$/, '')) : '';
  // Decode URL values separately so encoded digits cannot be truncated by the text matcher.
  if (finalUrl && new URL(finalUrl).origin === 'https://www.reelshort.com') return require('./reelshort').resolveSeriesId(finalUrl);
  if (finalUrl && ['https://www.dramabox.com', 'https://www.dramaboxdb.com'].includes(new URL(finalUrl).origin)) return require('./dramabox').resolveSeriesId(finalUrl);
  const initialId = finalUrl ? seriesIdFromShareUrl(finalUrl) : '';
  if (initialId) return initialId;
  if (!finalUrl) throw new Error('请输入有效的 HTTP 或 HTTPS 分享链接，或剧集 ID');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let bodyText;
  try {
    for (let redirects = 0; ; redirects++) {
      const res = await axios.get(finalUrl, {
        ...webMediaRequestOptions(finalUrl),
        headers: { 'User-Agent': WEB_UA },
        adapter: 'http',
        timeout: 25000,
        signal: controller.signal,
        responseType: 'text',
        transformResponse: [(data) => data],
        maxContentLength: 2 * 1024 * 1024,
        maxBodyLength: 1024,
        // Follow manually so every Location is bounded and validated before Axios sees it.
        maxRedirects: 0,
        validateStatus: (status) => (status >= 200 && status < 300) || [301, 302, 303, 307, 308].includes(status),
      });
      if (res.status >= 300 && res.status < 400) {
        if (redirects >= 5) throw new Error('分享链接跳转次数过多');
        finalUrl = shareHttpUrl(res.headers.location, finalUrl);
        const redirectId = seriesIdFromShareUrl(finalUrl);
        if (redirectId) return redirectId;
        continue;
      }
      bodyText = typeof res.data === 'string' ? res.data : '';
      break;
    }
  } catch (error) {
    const reason = controller.signal.aborted
      ? '分享链接加载超时，请重试'
      : `分享链接加载失败：${error.message || '请检查链接后重试'}`;
    throw new Error(reason);
  } finally { clearTimeout(timer); }

  const urlId = seriesIdFromShareUrl(finalUrl);
  if (urlId) return urlId;
  const match = bodyText.match(/video_series_id=(\d{1,30})(?!\d)/)
    || bodyText.match(/"(?:video_id|series_id)"\s*:\s*"(\d{1,30})"/);
  if (match) return match[1];
  throw new Error('无法从分享链接解析剧集 ID');
}

/**
 * 获取全集剧集列表
 */
async function fetchEpisodeList(seriesId, options = {}) {
  if (String(seriesId).startsWith('dramabox:')) return require('./dramabox').fetchEpisodeList(seriesId, options);
  if (String(seriesId).startsWith('reelshort:')) return require('./reelshort').fetchEpisodeList(seriesId);
  if (String(seriesId).startsWith('custom:')) return require('./custom-source').fetchEpisodeList(seriesId);
  if (String(seriesId).startsWith('hema:')) return require('./hema').fetchEpisodeList(seriesId);
  if (String(seriesId).startsWith('xifan:')) return require('./xifan').fetchEpisodeList(seriesId);
  if (String(options.content_type || options.contentType || '') === '1003') {
    return require('./hongguo-creator-album').fetchCreatorAlbum(seriesId, { deadline: Date.now() + 15000 });
  }
  return cachedRequest(`episodes:${seriesId}`, 60000,
    async () => {
      try {
        return rememberEpisodeIndices(await fetchEpisodeListFresh(seriesId, {
          deadline: Number(options.deadline) || 0,
          content_type: options.content_type || options.contentType,
        }));
      } catch (error) {
        if (!/^\d{1,30}$/.test(String(seriesId))) throw error;
        try {
          return rememberEpisodeIndices(await require('./hongguo-creator-album').fetchCreatorAlbum(seriesId, { deadline: Date.now() + 5000 }));
        } catch {
          throw error;
        }
      }
    },
    { force: options.force === true });
}

function describeWebLoadError(error) {
  const message = String(error?.message || '');
  if (error?.code === 'ERR_CANCELED' || /aborted|canceled|timeout|ECONNABORTED|ETIMEDOUT/i.test(message)) {
    return '加载超时或连接中断';
  }
  return message || '加载失败';
}

async function fetchEpisodeListFromWeb(seriesId, deadline = 0) {
  // Some /player pages are served from a broken CDN edge (hang then abort), while the
  // detail route for the same series is healthy. Race both; parse whichever is valid.
  const id = String(seriesId);
  const race = async (timeout, trustedOfficialDns) => {
    const budget = deadline ? Math.min(timeout, deadline - Date.now()) : timeout;
    if (budget <= 0) throw new Error('加载超时或连接中断');
    const controller = new AbortController();
    const attempts = [
      () => fetchSiteHtml(`${SITE_ORIGIN}/player/${encodeURIComponent(id)}`, budget, controller.signal, { trustedOfficialDns }),
      () => fetchSiteHtml(`${SITE_ORIGIN}/detail?series_id=${encodeURIComponent(id)}`, budget, controller.signal, { trustedOfficialDns }),
    ].map(run => run().then(html => parseEpisodeListHtml(html, id)));
    attempts.forEach(promise => promise.catch(() => {}));
    try { return await Promise.any(attempts); }
    catch (aggregate) { throw aggregate.errors?.[0] || aggregate; }
    finally { controller.abort(); }
  };
  // A healthy page normally returns in well under a second. Do not leave the user
  // staring at a hung CDN edge for eight seconds; retry on fresh connections sooner.
  let firstValue = null;
  let firstError = null;
  let hedgeTimer = null;
  const hedgeCancel = new AbortController();
  const first = race(1500, true).then(value => {
    firstValue = value;
    clearTimeout(hedgeTimer);
    hedgeCancel.abort();
    return value;
  }, error => {
    firstError = error; throw error;
  });
  const hedge = (async () => {
    // Give the first attempt a short head start. A hung CDN edge usually reveals
    // itself within this window; a healthy page has already returned by then.
    const wait = deadline ? Math.min(600, Math.max(0, deadline - Date.now())) : 600;
    await new Promise(resolve => {
      hedgeTimer = setTimeout(resolve, wait);
      hedgeTimer.unref?.();
      hedgeCancel.signal.addEventListener('abort', () => { clearTimeout(hedgeTimer); resolve(); }, { once: true });
    });
    if (firstValue) return firstValue; // the first attempt won; do not add traffic
    if (deadline && Date.now() >= deadline) throw new Error('加载超时或连接中断');
    // Keep trusted DNS for speed, but also retry the ordinary resolver so a blocked
    // DoH endpoint cannot take the whole episode list down.
    return Promise.any([race(3500, true), race(3500, false)]);
  })();
  try { return await Promise.any([first, hedge]); }
  catch (aggregate) {
    const nested = (aggregate.errors || [aggregate]).flatMap(error => error?.errors || [error]);
    const second = nested.find(error => error !== firstError) || nested[0] || aggregate;
    throw new Error(`${describeWebLoadError(firstError)}；重试失败：${describeWebLoadError(second)}`);
  } finally {
    clearTimeout(hedgeTimer);
    hedgeCancel.abort();
  }
}

const OPENHONGGUO_LIST_TIMEOUT_MS = 9000;
const APP_DETAIL_LIST_TIMEOUT_MS = 9000;

function describeListSourceError(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || code === 'TIMEOUT' || error?.name === 'TimeoutError'
      || /超时|timeout/i.test(message)) {
    return '请求超时';
  }
  if (code === 'ERR_CANCELED' || /aborted|canceled/i.test(message)) {
    return '加载超时或连接中断';
  }
  if (code === 'ANONYMOUS_LIMITED') return '匿名设备暂时受限';
  if (code === 'DEVICE_REJECTED') return '匿名设备被拒';
  if (code === 'DEVICE_REGISTRATION_FAILED') return '匿名设备注册失败';
  if (code === 'RATE_LIMITED') return '请求过于频繁';
  if (code === 'BUSINESS_REJECTED') return '接口暂时拒绝请求';
  if (code === 'EMPTY_RESPONSE') return '接口返回空响应';
  if (code === 'SECURITY_BLOCKED') return '请求被安全校验阻止';
  if (code === 'INVALID_OPTIONS') return '剧集编号无效';
  if (code === 'INVALID_RESPONSE') return '分集列表不完整或数据异常';
  if (code === 'CONTENT_UNAVAILABLE') return '剧集暂不可用';
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_NETWORK', 'TRANSPORT'].includes(code)) {
    return '网络连接失败';
  }
  return '暂不可用';
}

async function fetchEpisodeListFresh(seriesId, { deadline = 0, content_type } = {}) {
  let sdkError;
  const remaining = deadline ? deadline - Date.now() : OPENHONGGUO_LIST_TIMEOUT_MS;
  if (deadline && remaining <= 0) {
    sdkError = Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' });
  } else {
    const sdkTimeout = deadline
      ? Math.min(OPENHONGGUO_LIST_TIMEOUT_MS, Math.max(1, Math.floor(remaining * 0.5)))
      : OPENHONGGUO_LIST_TIMEOUT_MS;
    const budget = boundedSignal(undefined, sdkTimeout);
    try {
      return await require('./openhongguo-source').fetchEpisodeList(seriesId, {
        deadline,
        content_type,
        signal: budget.signal,
      });
    } catch (error) {
      sdkError = budget.signal.aborted ? abortError(budget.signal) : error;
    } finally {
      budget.dispose();
    }
  }
  let appError = null;
  const appSource = require('./app-source');
  if (typeof appSource?.fetchAppEpisodeList === 'function') {
    const appRemaining = deadline ? deadline - Date.now() : APP_DETAIL_LIST_TIMEOUT_MS;
    if (deadline && appRemaining <= 0) {
      appError = Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' });
    } else {
      const appTimeout = deadline
        ? Math.min(APP_DETAIL_LIST_TIMEOUT_MS, Math.max(1, Math.floor(appRemaining * 0.6)))
        : APP_DETAIL_LIST_TIMEOUT_MS;
      const appBudget = boundedSignal(undefined, appTimeout);
      try {
        return await appSource.fetchAppEpisodeList(seriesId, {
          deadline: Date.now() + appTimeout,
          content_type,
          signal: appBudget.signal,
        });
      } catch (error) {
        appError = appBudget.signal.aborted ? abortError(appBudget.signal) : error;
      } finally {
        appBudget.dispose();
      }
    }
  }
  let webError;
  try {
    const web = await fetchEpisodeListFromWeb(seriesId, deadline);
    if (web.complete !== false) return web;
    webError = new Error(`官网仅返回 ${web.episodes.length}/${web.episode_count} 集预览`);
  } catch (error) {
    webError = error;
  }
  const body = {
    biz_param: DETAIL_BIZ_PARAM,
    dr_scene: "preload",
    series_id: seriesId,
  };
  let j;
  try {
    j = await apiCall("/novel/player/multi_video_detail/preload/v1", body, 3, 25000, deadline);
  } catch (e) {
    const appPart = appError ? `，App详情（${describeListSourceError(appError)}）` : '';
    throw new Error(`获取分集失败：openhongguo（${describeListSourceError(sdkError)}）${appPart}，官网数据源（${webError.message}），备用接口（${e.message}）`);
  }
  if (!j || j.code !== 0) {
    throw new Error("detail API 失败: " + JSON.stringify(j || {}).slice(0, 200));
  }
  const d = j.data || {};
  const requested = String(seriesId);
  // Never take the first key from an object: a mismatched response must fail closed.
  const sid = Object.prototype.hasOwnProperty.call(d, requested) ? requested : '';
  if (!sid) {
    throw new Error("备用接口返回的剧集与请求不一致");
  }
  const vd = d[sid]?.video_data || {};
  if (vd.series_id && String(vd.series_id) !== sid) {
    throw new Error("备用接口返回的剧集与请求不一致");
  }
  const vl = vd.video_list || [];
  if (vl.some(item => item?.series_id && String(item.series_id) !== sid)) {
    throw new Error("备用接口返回了其他剧集的分集");
  }
  const eps = vl.map((item, index) => {
    const vid = String(item.vid);
    if (!/^\d{1,30}$/.test(vid)) throw new Error("备用接口分集编号无效");
    const vidIndex = Number(item.vid_index);
    return {
      vid,
      vid_index: Number.isSafeInteger(vidIndex) && vidIndex > 0 ? vidIndex : index + 1,
      title: item.title || '',
      series_id: String(item.series_id || sid),
      series_title: vd.series_title || '',
      cover: normalizeCoverUrl(vd.series_cover || vd.cover_url || item.cover_url),
    };
  });
  if (!eps.length) throw new Error('备用接口分集列表为空');
  if (new Set(eps.map(item => item.vid)).size !== eps.length
      || new Set(eps.map(item => item.vid_index)).size !== eps.length) {
    throw new Error('备用接口分集编号重复');
  }
  eps.sort((a, b) => a.vid_index - b.vid_index);
  return {
    series_id: String(sid),
    series_title: vd.series_title || '未命名短剧',
    cover: normalizeCoverUrl(vd.series_cover || vd.cover_url) || (eps[0] && eps[0].cover) || '',
    total: eps.length,
    episodes: eps,
  };
}

/**
 * 单条视频流的清晰度评分
 * 返回 { defNum, pixels, bitrate }，数值越大越清晰
 */
function streamScore(v) {
  const meta = v.video_meta || {};
  const defStr = String(meta.definition || '');
  let defNum = 0;
  const m = defStr.match(/(\d+)\s*p/i);
  if (m) {
    defNum = parseInt(m[1], 10);
  } else {
    const map = { '4k': 2160, '2k': 1440, 'fhd': 1080, 'fullhd': 1080, 'hd': 720, 'sd': 480, 'ld': 360 };
    defNum = map[defStr.toLowerCase()] || 0;
  }
  const w = parseInt(meta.vwidth, 10) || 0;
  const h = parseInt(meta.vheight, 10) || 0;
  if (w > 0 && h > 0) defNum = Math.min(w, h);
  const bitrate = parseInt(meta.bitrate || meta.real_bitrate, 10) || 0;
  return { defNum, pixels: w * h, bitrate };
}

/**
 * 解析单个 video_model JSON
 * 选流优先级：默认短边分辨率（无尺寸时用标签） > H.264 兼容性 > 像素 > 码率；preferH264 时先比较 H.264 兼容性
 */
function parseModelVideo(vm, { preferH264 = false, preferCodec = '' } = {}) {
  if (typeof vm !== 'string') return [null, null, null];
  let vmj;
  try {
    vmj = JSON.parse(vm);
  } catch (e) {
    return [null, null, null];
  }
  const vl = vmj.video_list || [];
  const preferHevc = !preferH264 && preferCodec === 'hevc';
  const rank = (codec) => {
    if (['h264', 'avc', 'avc1'].includes(codec)) return preferHevc ? 1 : 0;
    if (['h265', 'h265_hvc1', 'hevc', 'hvc1', 'hev1', 'bytevc1'].includes(codec)) return preferHevc ? 0 : 1;
    return 2;
  };
  // 比较两条流：返回 >0 表示 a 更适合播放
  const cmp = (a, b) => {
    if (preferH264 && a.codecRank !== b.codecRank) return b.codecRank - a.codecRank; // rank 越小越好
    if (a.defNum !== b.defNum) return a.defNum - b.defNum;
    if (!preferH264 && a.codecRank !== b.codecRank) return b.codecRank - a.codecRank;
    if (a.pixels !== b.pixels) return a.pixels - b.pixels;
    return a.bitrate - b.bitrate;
  };
  let best = null;
  let bestScore = null;
  for (const v of Object.values(vl)) {
    let url;
    for (const raw of [v.main_url, v.backup_url]) {
      try {
        const candidate = new URL(normalizeVideoUrl(raw));
        if (['https:', 'http:'].includes(candidate.protocol) && !candidate.username && !candidate.password
            && isPublicMediaUrl(candidate.href)) {
          url = candidate.href;
          break;
        }
      } catch (_) {}
    }
    if (!url) continue;
    const codec = String(v.video_meta?.codec_type || '').toLowerCase();
    const ei = v.encrypt_info || {};
    const s = { ...streamScore(v), codecRank: rank(codec) };
    if (!bestScore || cmp(s, bestScore) > 0) {
      bestScore = s;
      best = [url, ei.spade_a || null, codec];
    }
  }
  return best || [null, null, null];
}

/**
 * 获取单集播放直链与 spade_a 加密 key
 */
async function fetchPlayUrlSingle(vid, sid, options = {}) {
  try {
    throwIfAborted(options.signal);
    const quality = normalizeDownloadQuality(options.quality);
    if (String(vid).startsWith('reelshort:') || String(sid).startsWith('reelshort:')) return require('./reelshort').fetchPlayUrlSingle(vid, sid, options);
    if (String(vid).startsWith('dramabox:') || String(sid).startsWith('dramabox:')) return require('./dramabox').fetchPlayUrlSingle(vid, sid, options);
    if (String(vid).startsWith('custom:') || String(sid).startsWith('custom:')) return require('./custom-source').fetchPlayUrlSingle(vid, sid, options);
    if (String(vid).startsWith('hema:') || String(sid).startsWith('hema:')) return require('./hema').fetchPlayUrlSingle(vid, sid, options);
    if (String(vid).startsWith('xifan:') || String(sid).startsWith('xifan:')) return require('./xifan').fetchPlayUrlSingle(vid, sid, options);
    const skipWeb = (failedWebMedia.get(String(vid)) || 0) > Date.now();
    const allowLowerQuality = options.allowLowerQuality === true && quality !== 'auto';
    const preferH264 = options.preferH264 === true;
    const preferCodec = !preferH264 && (options.preferCodec === 'h264' || options.preferCodec === 'hevc') ? options.preferCodec : '';
    const avoidBytevc2 = options.avoidBytevc2 === true;
    const contentType = ['1001', '1004'].includes(String(options.content_type || options.contentType)) ? String(options.content_type || options.contentType) : '1004';
    const sdkBatchVids = Array.isArray(options.sdkBatchVids) ? options.sdkBatchVids : undefined;
    const sdkFresh = options.sdkFresh === true;
    const sourceOrder = options.sourceOrder
      ? (options.strictSourceOrder === true
          ? (Array.isArray(options.sourceOrder) ? options.sourceOrder.map(String).filter(id => playbackSourceOrder.SOURCE_IDS.includes(id)) : [])
          : playbackSourceOrder.normalizeSourceOrder(options.sourceOrder))
      : playbackSourceOrder.getEnabledSourceOrder();
    const cacheKey = `play:${sid || ''}:${vid}${quality === 'auto' ? '' : `:${quality}`}${contentType === '1004' ? '' : `:type-${contentType}`}${skipWeb ? ':fallback' : ''}${allowLowerQuality ? ':lower-quality' : ''}${preferH264 ? ':h264' : ''}${preferCodec === 'hevc' ? ':hevc' : ''}${avoidBytevc2 ? ':no-bytevc2' : ''}:order-${sourceOrder.join('-')}`;
    const result = options.bypassCache === true
      ? await fetchPlayUrlFresh(
          vid, sid, skipWeb, options.signal, quality, allowLowerQuality, contentType,
          options.sdkPriority === true, sdkBatchVids, sdkFresh, sourceOrder, preferH264, preferCodec, avoidBytevc2,
        )
      : await cachedRequest(cacheKey, 30000, signal => fetchPlayUrlFresh(
          vid, sid, skipWeb, signal, quality, allowLowerQuality, contentType,
          options.sdkPriority === true, sdkBatchVids, sdkFresh, sourceOrder, preferH264, preferCodec, avoidBytevc2,
        ), options);
    throwIfAborted(options.signal);
    // Last-resort web 360P fallback must not stay cached when App providers are enabled,
    // so the next retry immediately attempts high-resolution App sources again.
    if (result.source === 'web' && (skipWeb || sourceOrder.some(id => id !== 'web'))
        && responseCache.get(cacheKey)?.value === result) {
      responseCache.delete(cacheKey);
    }
    return result;
  } catch (error) {
    if (options.signal?.aborted) error = abortError(options.signal);
    if (error.code === 'ERR_CANCELED') return { url: null, spadeA: null, codec: null, error: '已取消 App 片源请求', code: 'ERR_CANCELED' };
    return { url: null, spadeA: null, codec: null, error: error.message,
      ...(error.code === 'ETIMEDOUT' ? { code: error.code } : {}),
      ...(error.code === 'SOURCE_UNAVAILABLE' ? { code: error.code, sources: error.sources } : {}) };
  }
}

function sourceFailure(source, error) {
  const failure = classifySourceFailure(source, error);
  if (!error?.sdkFailure || failure.code === 'ERR_CANCELED') return failure;
  return { ...failure, sdkFailure: true, message: `${failure.message}；${error.sdkFailure.message}` };
}

function classifySourceFailure(source, error) {
  const message = String(error?.message || '');
  const code = String(error?.code || '');
  if (code === 'ERR_CANCELED') return { source, code, message: '已取消 App 片源请求' };
  if (code === 'PUBLIC_ACCESS_LIMITED' || code === 'public_fallback_unavailable'
      || code === 'protected_playback_unavailable') {
    const accessibleEpisodes = Number(error?.accessibleEpisodes);
    return {
      source,
      code: 'PUBLIC_ACCESS_LIMITED',
      message: '官网公开片源不提供本集，需在官方 App 观看',
      ...(Number.isSafeInteger(accessibleEpisodes) && accessibleEpisodes > 0 ? { accessibleEpisodes } : {}),
    };
  }
  const networkDetails = { DNS: 'DNS 解析失败', CONNECTION: '连接失败', TLS: 'TLS 证书或握手失败' };
  const network = typeof error?.networkFailure === 'string' && Object.hasOwn(networkDetails, error.networkFailure)
    ? { networkFailure: error.networkFailure } : {};
  if (code === 'DEVICE_REGISTRATION_FAILED') {
    const reason = String(error.registrationFailure || '');
    const safeReason = /^(?:TIMEOUT|NETWORK_ERROR|EMPTY_RESPONSE|INVALID_RESPONSE|BUSINESS_REJECTED|SECURITY_BLOCKED|HTTP_[3-5]\d{2})$/.test(reason)
      ? reason : 'INVALID_RESPONSE';
    const descriptions = { TIMEOUT: '请求超时', NETWORK_ERROR: '网络连接失败', EMPTY_RESPONSE: '上游返回空响应',
      INVALID_RESPONSE: '上游未返回有效设备编号', BUSINESS_REJECTED: '上游拒绝注册', SECURITY_BLOCKED: '注册请求被安全校验阻止' };
    const detail = reason === 'NETWORK_ERROR' && network.networkFailure ? networkDetails[network.networkFailure]
      : Object.hasOwn(descriptions, reason) ? descriptions[reason]
      : /^HTTP_[3-5]\d{2}$/.test(reason) ? `HTTP ${reason.slice(5)}` : '';
    const transient = /^(?:TIMEOUT|NETWORK_ERROR|HTTP_(?:408|5\d\d))$/.test(reason);
    return { source, code: /^(?:TIMEOUT|NETWORK_ERROR|HTTP_[3-5]\d{2})$/.test(safeReason) ? safeReason : code, registrationFailure:safeReason,
      ...(reason === 'NETWORK_ERROR' ? network : {}),
      message: `匿名播放设备注册失败${detail ? `（${detail}）` : ''}${transient ? '，请检查网络，10 秒后重试' : '；本机冷却 10 秒后可手动重试，上游何时恢复暂无法确认'}` };
  }
  const status = Number(error?.status || error?.response?.status || message.match(/HTTP\s+(\d{3})/)?.[1]);
  if (status >= 300 && status <= 599) return { source, code: `HTTP_${status}`, message: `请求失败（HTTP ${status}）` };
  if (code === 'SECURITY_BLOCKED' || code.startsWith('ERR_WEB_MEDIA_')) return { source, code: 'SECURITY_BLOCKED', message: '片源地址被安全校验阻止' };
  if (code === 'EMPTY_RESPONSE' || error?.emptyResponse || /接口返回空响应/.test(message)) {
    return { source, code: 'EMPTY_RESPONSE', message: '播放接口返回空响应，原因尚未确认' };
  }
  if (['ECONNABORTED', 'ETIMEDOUT', 'TIMEOUT'].includes(code) || /超时|timeout/i.test(message)) return { source, code: 'TIMEOUT', message: '请求超时' };
  if (network.networkFailure || ['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_NETWORK'].includes(code)) return { source, code: 'NETWORK_ERROR', ...network,
    message: network.networkFailure ? `${networkDetails[network.networkFailure]}，请稍后重试` : '网络连接失败，请稍后重试' };
  if (code === 'PREVIEW_ONLY') return { source, code, message: '网页仅提供预览，未作为完整片源' };
  if (code === 'ANONYMOUS_LIMITED') return { source, code, message: '匿名设备暂时受限，已短暂跳过该来源' };
  if (code === 'QUALITY_UNAVAILABLE') return { source, code, message: DOWNLOAD_QUALITY_OPTIONS.includes(error?.quality)
    ? `本集暂无尺寸可确认且满足 ${error.quality} 的 H.264/HEVC 片源，未降级` : '未取得满足所选清晰度的片源，未降级' };
  if (code === 'NO_COMPATIBLE_SOURCE') return { source, code, message: '本集暂未提供兼容的 H.264/HEVC 片源' };
  if (code === 'BUSINESS_REJECTED') return { source, code, message: '接口暂时拒绝本次请求' };
  if (code === 'MISSING_MODEL' || /未返回目录数据/.test(message)) return { source, code: 'MISSING_MODEL', message: '接口未返回本集片源模型' };
  if (code === 'INVALID_RESPONSE' || /空响应|有效数据|目录数据不完整|JSON/.test(message)) return { source, code: 'INVALID_RESPONSE', message: '片源数据无法解析' };
  return { source, code: 'NO_PLAYABLE_SOURCE', message: '暂未取得有效片源' };
}

function unavailableSources(sources, quality = 'auto') {
  const names = { web: '网页', app: 'App', app_race: 'App 多节点竞速', sdk: 'SDK', openhongguo: 'openhongguo', api: '旧接口' };
  const publicLimited = sources.some(item => item.code === 'PUBLIC_ACCESS_LIMITED');
  const sdkFailure = sources.find(item => item.sdkFailure);
  const message = sdkFailure
    ? `本集取源失败${quality === 'auto' ? '' : `（所选清晰度 ${quality}，未降级）`}：${sdkFailure.message}${publicLimited ? '；官网公开片源也不提供本集' : ''}。请稍后重试或在官方 App 确认可播情况。`
    : publicLimited
      ? `官网公开片源不提供本集，当前 App 取源也未返回完整地址。请稍后重试；若该集只对官方 App 开放，请在官方 App 观看。`
    : `本集取源失败${quality === 'auto' ? '' : `（所选清晰度 ${quality}，未降级）`}：${sources.map(item => `${names[item.source]}：${item.message}`).join('；')}。请重试或在官方 App 确认可播情况。`;
  const error = new Error(message);
  error.code = 'SOURCE_UNAVAILABLE';
  error.sources = sources;
  return error;
}

function resultShortSide(result) {
  const w = Number(result?.width);
  const h = Number(result?.height);
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) return Math.min(w, h);
  const match = String(result?.quality || '').match(/(\d+)\s*p/i);
  return match ? Number(match[1]) : 0;
}

function meetsRequestedQuality(result, quality, preferH264 = false) {
  if (!result?.url) return false;
  if (quality === 'auto') {
    if (preferH264) return true;
    const pixels = resultShortSide(result);
    return pixels === 0 || pixels >= 1080;
  }
  const target = Number.parseInt(quality, 10) || 0;
  return !target || resultShortSide(result) >= target;
}

async function fetchPlayUrlFresh(vid, sid, skipWeb = false, signal, quality = 'auto', allowLowerQuality = false,
  contentType = '1004', sdkPriority = false, sdkBatchVids = undefined, sdkFresh = false, sourceOrderOverride = null,
  preferH264 = false, preferCodec = '', avoidBytevc2 = false) {
  throwIfAborted(signal);
  const sources = [];
  const requestedOrder = sourceOrderOverride || playbackSourceOrder.getEnabledSourceOrder();
  const isWebTokenVid = /^v\d+_[A-Za-z0-9_-]{8,128}$/.test(String(vid || ''));
  let order = skipWeb && requestedOrder.includes('web')
    ? [...requestedOrder.filter(item => item !== 'web'), 'web']
    : requestedOrder;
  if (quality !== 'auto' && allowLowerQuality && order.includes('web')) {
    order = [...order.filter(item => item !== 'web'), 'web'];
  }
  if (isWebTokenVid && order.includes('web')) {
    order = ['web'];
  }

  const fetchApp = async (attemptSignal) => {
    try {
      return await require('./app-source').fetchAppPlayUrl(String(vid), {
        quality, allowLowerQuality, preferH264, preferCodec, avoidBytevc2, allowV8: true, allowSdk: false,
        sdkPriority, contentType, signal: attemptSignal,
      });
    } catch (error) {
      throwIfAborted(signal);
      if (error.code === 'ERR_CANCELED') throw error;
      sources.push(sourceFailure('app', error));
      if (error.code === 'EMPTY_RESPONSE') return null;
    }
    if (quality !== 'auto' && !allowLowerQuality) return null;
    const body = {
      biz_param: MODEL_BIZ_PARAM,
      dr_scene: 'preload',
      mixed_video_id_map: { [contentType]: [vid] },
    };
    try {
      const j = await apiCall('/novel/player/multi_video_model/preload/v1', body, 1, 6000, 0, attemptSignal);
      throwIfAborted(signal);
      const item = j?.data?.[vid] || {};
      const [url, spadeA, codec] = parseModelVideo(item.video_model, { preferH264, preferCodec });
      if (url) return { url, spadeA, codec, source: 'api', vid: String(vid), userAgent: UA };
      sources.push(sourceFailure('api'));
    } catch (e) {
      throwIfAborted(signal);
      if (e.code === 'ERR_CANCELED') throw e;
      sources.push(sourceFailure('api', e));
    }
    return null;
  };

  // Per-provider timeout budgets prevent stalled early providers from exhausting the 30s outer deadline.
  // SDK retains 20s to accommodate Windows PyInstaller/Unicorn cold-start on first episode.
  const providerBudgets = { openhongguo: 9000, sdk: 20000, app: 12000, app_race: 11000, web: 8000 };
  let bestLower = null;
  const deferLowerQuality = allowLowerQuality || (quality === 'auto' && !preferH264);
  const acceptOrDefer = result => {
    if (!result?.url) return null;
    const isBytevc2 = String(result.codec || '').toLowerCase() === 'bytevc2';
    if (avoidBytevc2 && isBytevc2) return null;
    if (!isBytevc2 && (!deferLowerQuality || meetsRequestedQuality(result, quality, preferH264))) return result;
    const resultPixels = resultShortSide(result);
    const bestPixels = bestLower ? resultShortSide(bestLower) : -1;
    const bestIsBytevc2 = bestLower ? String(bestLower.codec || '').toLowerCase() === 'bytevc2' : false;
    if (!bestLower || resultPixels > bestPixels || (resultPixels === bestPixels && bestIsBytevc2 && !isBytevc2)) {
      bestLower = result;
    }
    return null;
  };

  for (const provider of order) {
    throwIfAborted(signal);
    if (provider === 'web' && bestLower) break;
    const budget = boundedSignal(signal, providerBudgets[provider] || 15000);
    const attemptSignal = budget.signal;
    try {
      if (provider === 'app') {
        const result = await fetchApp(attemptSignal);
        const accepted = acceptOrDefer(result);
        if (accepted) return accepted;
      } else if (provider === 'app_race') {
        try {
          const result = await require('./app-race-source').fetchAppRacePlayUrl(String(vid), {
            quality, allowLowerQuality, preferH264, preferCodec, avoidBytevc2, contentType,
            batchVids: sdkBatchVids, bypassCache: sdkFresh === true, signal: attemptSignal,
          });
          throwIfAborted(signal);
          const accepted = acceptOrDefer(result);
          if (accepted) return accepted;
          if (!result?.url) sources.push(sourceFailure('app_race'));
        } catch (error) {
          throwIfAborted(signal);
          if (error.code === 'ERR_CANCELED' && !attemptSignal.aborted) throw error;
          sources.push(sourceFailure('app_race', attemptSignal.aborted ? abortError(attemptSignal) : error));
        }
      } else if (provider === 'sdk') {
        try {
          const result = await require('./app-source').fetchAppPlayUrl(String(vid), {
            quality, allowLowerQuality, preferH264, preferCodec, avoidBytevc2, allowV8: false, allowSdk: true,
            preferSdk: true, parallelSdk: true, sdkPriority: sdkPriority === true,
            contentType, sdkBatchVids, sdkFresh, signal: attemptSignal,
          });
          throwIfAborted(signal);
          const accepted = acceptOrDefer(result);
          if (accepted) return accepted;
        } catch (error) {
          throwIfAborted(signal);
          if (error.code === 'ERR_CANCELED' && !attemptSignal.aborted) throw error;
          sources.push(sourceFailure('sdk', attemptSignal.aborted ? abortError(attemptSignal) : error));
        }
      } else if (provider === 'web') {
        if (quality !== 'auto' && !allowLowerQuality) {
          sources.push({ source: 'web', code: 'QUALITY_UNAVAILABLE', message: `未选择允许降级到官网公开片源（${quality}）` });
          continue;
        }
        const web = await fetchPlayUrlFromWeb(vid, sid, error => sources.push(sourceFailure('web', error)), attemptSignal);
        throwIfAborted(signal);
        const accepted = acceptOrDefer(web);
        if (accepted) return accepted;
      } else if (provider === 'openhongguo') {
        try {
          const result = await require('./openhongguo-source').fetchPlayUrlSingle(String(vid), {
            quality, allowLowerQuality, preferH264, preferCodec, signal: attemptSignal,
          });
          throwIfAborted(signal);
          const accepted = acceptOrDefer(result);
          if (accepted) return accepted;
          if (!result?.url) sources.push(sourceFailure('openhongguo'));
        } catch (error) {
          throwIfAborted(signal);
          if (error.code === 'ERR_CANCELED' && !attemptSignal.aborted) throw error;
          sources.push(sourceFailure('openhongguo', attemptSignal.aborted ? abortError(attemptSignal) : error));
        }
      }
    } finally {
      budget.dispose();
    }
  }
  if (bestLower) return bestLower;
  throw unavailableSources(sources, allowLowerQuality ? 'auto' : quality);
}

/**
 * FFmpeg 兼容 Base64 解码
 */
function avBase64Decode(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = {};
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  const dst = [];
  let i = 0;
  while (i + 4 <= s.length) {
    const vals = [];
    let ok = true;
    for (let j = 0; j < 4; j++) {
      const c = s.charCodeAt(i + j);
      if (c in table) {
        vals.push(table[c]);
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) {
      let v = 0;
      for (let j2 = 0; j2 < vals.length; j2++) {
        v = (v << 6) | vals[j2];
      }
      if (vals.length === 3) {
        dst.push((v >> 10) & 0xff);
        dst.push((v >> 2) & 0xff);
      } else if (vals.length === 2) {
        dst.push((v >> 4) & 0xff);
      }
      break;
    }
    const v = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
    dst.push((v >> 16) & 0xff);
    dst.push((v >> 8) & 0xff);
    dst.push(v & 0xff);
    i += 4;
  }
  return Buffer.from(dst);
}

/**
 * spade_a -> 16 字节 AES Key
 */
function deriveKey(spadeA) {
  if (!spadeA) return null;
  const buf = avBase64Decode(spadeA);
  const L = buf.length;
  if (L < 3) return null;

  const key0 = buf[0] ^ buf[1] ^ buf[2];
  const x27 = key0 - 0x30;
  const w22 = L - key0 + 0x2f;
  if (x27 < 2 || w22 < 2 || w22 > L - 1) return null;

  const x21 = Buffer.from(buf.subarray(1, 1 + w22));
  let w11 = 0x55, w12 = 0xfa, w10 = 0xeb;
  for (let i = 0; i < x21.length; i++) {
    const w13 = x21[i];
    const pc = i.toString(2).split('1').length - 1;
    const w14 = (i & 1) === 0 ? w12 : w11;
    if ((i & 1) === 1) {
      w11 = w13;
    } else {
      w12 = w13;
    }
    const w13_xor = w14 ^ x21[i];
    const w14_sub = w10 - pc;
    x21[i] = (w14_sub + w13_xor) & 0xff;
  }

  const c0 = x21[0];
  let hval = 0;
  if (0x30 <= c0 && c0 <= 0x39) {
    hval = c0 - 0x30;
  } else if (0x61 <= c0 && c0 <= 0x7a) {
    hval = c0 - 0x57;
  } else {
    return null;
  }

  const w9 = w22 - hval;
  if (w9 < 2) return null;

  const strA = x21.subarray(1, 1 + w9 - 1).toString('ascii');
  if (strA.length !== 32) return null;

  try {
    return Buffer.from(strA, 'hex');
  } catch (e) {
    return null;
  }
}

/**
 * AES-128-ECB 加密
 */
function aes128EcbEncrypt(key16, data) {
  const cipher = crypto.createCipheriv('aes-128-ecb', key16, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

/**
 * CENC-AES-CTR 解密 sample
 */
function decryptSample(key, nonce, cipher) {
  if (!cipher || cipher.length === 0) return Buffer.alloc(0);
  const nblocks = Math.ceil(cipher.length / 16);
  const full = Buffer.alloc(nblocks * 16);
  for (let k = 0; k < nblocks; k++) {
    nonce.copy(full, k * 16, 0, 8);
    full.writeBigUInt64BE(BigInt(k), k * 16 + 8);
  }
  const ks = aes128EcbEncrypt(key, full);
  const plain = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i++) {
    plain[i] = cipher[i] ^ ks[i];
  }
  return plain;
}

/**
 * MP4 Box 结构解析
 */
function parseBoxes(data, start, end) {
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < hdr || off + size > end) break;
    let children = null;
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'meta'].includes(typ)) {
      children = parseBoxes(data, off + hdr, off + size);
    }
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  return boxes;
}

/**
 * 重建 moov box
 */
function rebuildMoov(data, moovOff, moovSize, top) {
  const moovBox = top.find(b => b.typ === 'moov');
  if (!moovBox) throw new Error('no moov box');

  function clone(box) {
    return {
      typ: box.typ,
      off: box.off,
      size: box.size,
      hdr: box.hdr,
      children: box.children ? box.children.map(clone) : null
    };
  }

  function prune(box) {
    if (!box.children) return box;
    const keep = [];
    for (const c of box.children) {
      if (['senc', 'saio', 'saiz', 'sgpd', 'sbgp'].includes(c.typ)) continue;
      keep.push(prune(c));
    }
    box.children = keep;
    return box;
  }

  const tree = prune(clone(moovBox));

  function* walkChildren(box) {
    for (const c of (box.children || [])) {
      yield c;
      for (const x of walkChildren(c)) yield x;
    }
  }

  const patches = {};
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stsd') {
      const content = b.off + 8;
      const count = data.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        let esize = data.readUInt32BE(p);
        const etyp = data.subarray(p + 4, p + 8).toString('latin1');
        if (etyp === 'encv' || etyp === 'enca') {
          const hdrSize = etyp === 'encv' ? 78 : 28;
          const children = parseBoxes(data, p + 8 + hdrSize, p + esize);
          let newType = 'mp4a';
          if (etyp === 'encv') {
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            const original = frma && frma.size === frma.hdr + 4
              ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            const avc = children.some(child => child.typ === 'avcC');
            const hevc = children.some(child => child.typ === 'hvcC');
            newType = original || (avc && !hevc ? 'avc1' : hevc && !avc ? 'hvc1' : null);
            if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(newType)
              || (newType.startsWith('avc') ? !avc || hevc : !hevc || avc)) {
              throw new Error('无法确定加密视频的原始编码（codec），请更换片源重试。');
            }
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.writeUInt32BE(0, 0);
          entry.write(newType, 4, 4, 'latin1');
          data.copy(entry, 8, p + 8, p + 8 + hdrSize);

          const entryExtra = Buffer.concat(children.filter(child => child.typ !== 'sinf')
            .map(child => data.subarray(child.off, child.off + child.size)));
          const fullEntry = Buffer.concat([entry, entryExtra]);
          fullEntry.writeUInt32BE(fullEntry.length, 0);
          entries.push(fullEntry);
        } else {
          entries.push(data.subarray(p, p + esize));
        }
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      data.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }

  function serialize(box) {
    if (!box.children) {
      return patches[box.off] || data.subarray(box.off, box.off + box.size);
    }
    const body = Buffer.concat(box.children.map(serialize));
    const hdrb = Buffer.alloc(box.hdr);
    data.copy(hdrb, 0, box.off, box.off + box.hdr);
    if (box.hdr === 8) {
      hdrb.writeUInt32BE(8 + body.length, 0);
    } else {
      hdrb.writeUInt32BE(1, 0);
      hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8);
    }
    return Buffer.concat([hdrb, body]);
  }

  const first = serialize(tree);
  const delta = moovSize - first.length;

  for (const b of walkChildren(tree)) {
    if (b.typ === 'stco') {
      const nc = data.readUInt32BE(b.off + 12);
      for (let i = 0; i < nc; i++) {
        const v = data.readUInt32BE(b.off + 16 + i * 4);
        if (v >= moovOff + moovSize) {
          data.writeUInt32BE(v - delta, b.off + 16 + i * 4);
        }
      }
    }
  }

  return serialize(tree);
}

/**
 * 解密 CENC-AES-CTR 加密的 MP4（内存版）
 * 输入一个完整的加密 MP4 Buffer，返回解密并重建过 moov 的 Buffer。
 * 注意：会就地修改传入的 Buffer（调用方应独占它）。
 */
function decryptMp4Buffer(data, key) {
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find(b => b.typ === 'moov');
  if (!moov) throw new Error('no moov box found in MP4');

  function getBox(boxes, typ) {
    return (boxes || []).find(b => b.typ === typ);
  }

  function* walkBoxes(boxes) {
    for (const b of boxes) {
      if (b.children) {
        for (const x of walkBoxes(b.children)) yield x;
      }
      yield b;
    }
  }

  const stbls = Array.from(walkBoxes(top)).filter(b => b.typ === 'stbl');
  const trackInfo = [];
  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, 'stsz');
    const stco = getBox(stbl.children, 'stco');
    const stsc = getBox(stbl.children, 'stsc');
    const senc = getBox(stbl.children, 'senc');
    if (!stsz || !stco || !stsc) continue;

    const ss = data.readUInt32BE(stsz.off + 12);
    const n = data.readUInt32BE(stsz.off + 16);
    let sizes = [];
    if (ss === 0) {
      for (let i = 0; i < n; i++) {
        sizes.push(data.readUInt32BE(stsz.off + 20 + i * 4));
      }
    } else {
      sizes = new Array(n).fill(ss);
    }

    const nc = data.readUInt32BE(stco.off + 12);
    const chunkOffs = [];
    for (let i = 0; i < nc; i++) {
      chunkOffs.push(data.readUInt32BE(stco.off + 16 + i * 4));
    }

    const ns = data.readUInt32BE(stsc.off + 12);
    const stscTab = [];
    for (let i = 0; i < ns; i++) {
      stscTab.push([
        data.readUInt32BE(stsc.off + 16 + i * 12),
        data.readUInt32BE(stsc.off + 20 + i * 12),
        data.readUInt32BE(stsc.off + 24 + i * 12),
      ]);
    }

    const ivs = [];
    if (senc) {
      const sc = data.readUInt32BE(senc.off + 12);
      for (let i = 0; i < sc; i++) {
        ivs.push(data.subarray(senc.off + 16 + i * 8, senc.off + 24 + i * 8));
      }
    }

    const chunkSpc = {};
    for (let i = 0; i < stscTab.length; i++) {
      const fc = stscTab[i][0];
      const spc = stscTab[i][1];
      const nxt = (i + 1 < stscTab.length) ? stscTab[i + 1][0] : (nc + 1);
      for (let ci = fc - 1; ci < nxt - 1; ci++) {
        chunkSpc[ci] = spc;
      }
    }

    const sampleOffs = [];
    let si = 0;
    for (let ci = 0; ci < nc; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc; s++) {
        if (si >= n) break;
        sampleOffs.push(off);
        off += sizes[si];
        si++;
      }
    }

    trackInfo.push({ sizes, offs: sampleOffs, ivs, stco });
  }

  for (const ti of trackInfo) {
    for (let i = 0; i < ti.offs.length; i++) {
      const off = ti.offs[i];
      const sz = ti.sizes[i];
      if (off + sz > total) continue;
      if (i < ti.ivs.length) {
        const nonce = ti.ivs[i].subarray(0, 8);
        const cipher = data.subarray(off, off + sz);
        const plain = decryptSample(key, nonce, cipher);
        plain.copy(data, off);
      }
    }
  }

  const newMoov = rebuildMoov(data, moov.off, moov.size, top);
  const out = [];
  let off = 0;
  while (off + 8 <= total) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      if (off + 16 > total) break;
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = total - off;
    }
    if (!Number.isSafeInteger(size) || size < hdr || off + size > total) break;
    if (typ === 'moov') {
      out.push(newMoov);
    } else {
      out.push(data.subarray(off, off + size));
    }
    off += size;
  }

  return Buffer.concat(out);
}

/**
 * 解密 MP4 文件并保存
 */
function decryptMp4File(srcPath, dstPath, key) {
  const data = fs.readFileSync(srcPath);
  const finalBuf = decryptMp4Buffer(data, key);
  fs.writeFileSync(dstPath, finalBuf);
}

function clearResponseCache() {
  responseCache.clear();
}

module.exports = {
  resolveSeriesId,
  fetchEpisodeList,
  fetchEpisodeListFromWeb,
  fetchPublicFallbackPlayUrl,
  fetchPlayUrlSingle,
  fetchPlayUrlFromWeb,
  clearResponseCache,
  deriveKey,
  decryptMp4File,
  decryptMp4Buffer,
  VIDEO_REFERER,
  UA,
  WEB_UA,
  WEB_REFERER,
  markWebMediaFailure,
  classifySourceFailure,
};
