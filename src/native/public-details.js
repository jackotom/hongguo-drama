const axios = require('axios');
const crypto = require('node:crypto');
const { readRouterData, publicMetadata } = require('./catalog');
const { normalizeCoverUrl } = require('./cover-url');
const { preserveLargeJsonIntegers, fetchAppEpisodeList } = require('./app-source');
const danmakuSign = require('./danmaku-sign');
const SITE = 'https://hongguoduanju.com';
const APP_COMMENT_BASE = 'https://api5-normal-sinfonlineb.fqnovel.com';
const APP_COMMENT_UA =
  'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; ' +
  'Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const MISSING_ROUTER_DATA_RE = /来源页面未返回目录数据|来源目录数据不完整/;
const REQUEST_HEADERS = {
  'User-Agent': UA,
  Referer: `${SITE}/`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};
let appCommentDevice = null;
const getAppCommentDevice = () => {
  if (!appCommentDevice) {
    appCommentDevice = { deviceId: danmakuSign.newDeviceId(), installId: danmakuSign.newDeviceId() };
  }
  return appCommentDevice;
};
const cache = new Map();
const pending = new Map();
const appStatsCache = new Map();
const appStatsPending = new Map();
const count = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;

async function fetchAppSocialStats(seriesId, vid = '', loader = fetchAppEpisodeList) {
  if (typeof loader !== 'function') return null;
  const useCache = loader === fetchAppEpisodeList;
  const cached = useCache ? appStatsCache.get(seriesId) : null;
  let detail = cached && cached.expires > Date.now() ? cached.data : null;
  if (!detail) {
    let req = useCache ? appStatsPending.get(seriesId) : null;
    if (!req) {
      req = Promise.resolve()
        .then(() => loader(seriesId))
        .then(res => {
          if (useCache && res && Array.isArray(res.episodes)) {
            appStatsCache.set(seriesId, { expires: Date.now() + 2 * 60 * 1000, data: res });
            if (appStatsCache.size > 48) appStatsCache.delete(appStatsCache.keys().next().value);
          }
          return res;
        })
        .catch(() => null)
        .finally(() => {
          if (useCache) appStatsPending.delete(seriesId);
        });
      if (useCache) appStatsPending.set(seriesId, req);
    }
    detail = await req;
  }
  if (!detail || !Array.isArray(detail.episodes)) return null;
  const ep = vid ? detail.episodes.find(item => String(item?.vid || '') === String(vid)) : detail.episodes[0];
  const epLike = count(ep?.like_count ?? ep?.digged_count);
  const seriesLike = count(detail.like_count);
  return {
    description: typeof detail.description === 'string' ? detail.description : '',
    cover: typeof detail.cover === 'string' ? detail.cover : '',
    like_count: seriesLike && seriesLike > 0 ? seriesLike : epLike,
    episode_like_count: vid ? epLike : null,
  };
}

// Export review limit adapted from jayeeliu's PR #61 (GPL-3.0).
function reviews(value, max = 50) {
  return { total: count(value?.total_count), items: (Array.isArray(value?.reviews) ? value.reviews : [])
    .filter(item => typeof item?.content === 'string' && item.content.trim()).slice(0, max).map(item => {
      const created = count(item.create_time);
      const commentId = /^\d{5,30}$/.test(String(item.comment_id || item.id || '').trim()) ? String(item.comment_id || item.id).trim() : '';
      const userId = /^\d{5,30}$/.test(String(item.user_id || item.author_id || '').trim()) ? String(item.user_id || item.author_id).trim() : '';
      return {
        author: typeof item.user_name === 'string' ? item.user_name.slice(0, 200) : '',
        avatar: normalizeCoverUrl(typeof item.user_avatar === 'string' ? item.user_avatar.slice(0, 4096) : ''),
        content: item.content.slice(0, 20000), created_at: created ? created * (created < 1e12 ? 1000 : 1) : null,
        likes: count(item.digg_count), rating: count(item.rating),
        ...(commentId ? { comment_id: commentId } : {}),
        ...(userId ? { user_id: userId } : {}),
      };
    }) };
}

function parsePublicDetails(html, seriesId, vid = '', options = {}) {
  const router = readRouterData(html);
  const data = Object.values(router.loaderData || {}).find(value => value?.seriesDetail && value.isSuccess !== false);
  if (!data) throw new Error('来源页面未返回公开剧集信息');
  if (String(data.seriesDetail.series_id) !== seriesId) throw new Error('来源页面剧集不匹配');
  if (vid && String(data.vid) !== vid) throw new Error('来源页面分集不匹配');
  const social = data.seriesSocialInfo || {};
  const heat = typeof social.hot_score_data?.text === 'string' ? social.hot_score_data.text.trim() : '';
  const rankLabel = typeof social.rank_label === 'string' ? social.rank_label.trim() : '';
  const episodeCount = count(data.seriesDetail.episode_cnt ?? data.seriesDetail.series_episode_info?.episode_cnt);
  const tags = Array.isArray(data.seriesDetail.tags)
    ? data.seriesDetail.tags.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()).slice(0, 8)
    : [];
  return { success: true, series_id: seriesId, episode_id: vid || null,
    ...publicMetadata(data.seriesDetail),
    ...(episodeCount !== null ? { episode_count: episodeCount } : {}),
    ...(tags.length ? { tags } : {}),
    ...(heat ? { heat } : {}),
    ...(rankLabel ? { rank_label: rankLabel } : {}),
    description: typeof data.seriesDetail.series_intro === 'string' ? data.seriesDetail.series_intro : '',
    cover: normalizeCoverUrl(data.seriesDetail.series_cover),
    rating: count(social.rating), rating_count: count(social.rating_count),
    like_count: count(social.series_like_count), favorite_count: count(social.series_favorite_count),
    reviews: reviews(social.reviews, options.reviewsLimit ?? 50), episode_reviews: vid ? reviews(data.episodeSocialInfo?.reviews, options.reviewsLimit ?? 50) : null,
    episode_like_count: vid ? count(data.episodeSocialInfo?.episode_like_count) : null,
    sourceUrl: vid ? `${SITE}/player/${seriesId}/${vid}` : `${SITE}/detail?series_id=${seriesId}` };
}

function parseAppCommentList(payload, max = 50) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {};
  const list = Array.isArray(data.data_list) ? data.data_list : [];
  const total = count(data.common_list_info?.total);
  const items = [];
  for (const row of list) {
    const comment = row?.comment;
    if (!comment || typeof comment !== 'object') continue;
    const common = comment.common && typeof comment.common === 'object' ? comment.common : {};
    if (common.status !== undefined && String(common.status) !== '1') continue;
    const text = typeof common.content?.text === 'string' ? common.content.text.trim() : '';
    if (!text) continue;
    const userInfo = common.user_info && typeof common.user_info === 'object' ? common.user_info : {};
    const base = userInfo.base_info && typeof userInfo.base_info === 'object' ? userInfo.base_info : {};
    const stat = comment.stat && typeof comment.stat === 'object' ? comment.stat : {};
    const created = count(common.create_timestamp ?? common.create_time);
    const commentId = /^\d{5,30}$/.test(String(comment.comment_id || '').trim()) ? String(comment.comment_id).trim() : '';
    const userId = /^\d{5,30}$/.test(String(userInfo.user_id || base.user_id || '').trim())
      ? String(userInfo.user_id || base.user_id).trim() : '';
    items.push({
      author: typeof base.user_name === 'string' ? base.user_name.slice(0, 200) : '',
      avatar: normalizeCoverUrl(typeof (base.user_avatar || base.expand_user_avatar) === 'string'
        ? String(base.user_avatar || base.expand_user_avatar).slice(0, 4096) : ''),
      content: text.slice(0, 20000),
      created_at: created ? created * (created < 1e12 ? 1000 : 1) : null,
      likes: count(stat.digg_count),
      rating: null,
      reply_count: count(stat.reply_count) || 0,
      ...(commentId ? { comment_id: commentId } : {}),
      ...(userId ? { user_id: userId } : {}),
    });
    if (items.length >= max) break;
  }
  return { total: total ?? items.length, items };
}

async function fetchAppComments(seriesId, vid = '', { limit = 50, transport = axios.post } = {}) {
  const groupId = vid || seriesId;
  const stampMs = Date.now();
  const stamp = Math.floor(stampMs / 1000);
  const nonce = crypto.randomBytes(danmakuSign.NONCE_BYTES);
  const { deviceId, installId } = getAppCommentDevice();
  const rawQuery = danmakuSign.buildQuery({ stampMs, deviceId, installId });
  const url = `${APP_COMMENT_BASE}/novel/commentapi/comment/list/${encodeURIComponent(groupId)}/v1/?${rawQuery}`;
  const body = {
    comment_source: 4,
    server_channel: 18,
    group_id: groupId,
    group_type: 30,
    comment_type: 4,
    sort: 1,
    count: Math.max(10, Math.min(50, Number(limit) || 20)),
    cursor: '',
    aid: 8662,
    compliance_status: 0,
    business_param: { book_id: seriesId, need_count: true, req_type: 0, insert_comment_ids: [] },
  };
  const response = await transport(url, JSON.stringify(body), {
    timeout: 10000,
    signal: AbortSignal.timeout(10000),
    maxRedirects: 0,
    responseType: 'text',
    transformResponse: [data => data],
    maxContentLength: 4 * 1024 * 1024,
    headers: {
      'User-Agent': APP_COMMENT_UA,
      Accept: 'application/json',
      'X-XS-From-Web': '0',
      'Sdk-Version': '2',
      'Content-Type': 'application/json; charset=utf-8',
      'Comment-Source': '4',
      'Server-Channel': '18',
      ...danmakuSign.signCommentHeaders({ rawQuery, stamp, nonce }),
    },
  });
  const payload = typeof response?.data === 'string'
    ? JSON.parse(preserveLargeJsonIntegers(response.data, ['comment_id', 'reply_id', 'user_id', 'author_id', 'group_id', 'book_id']))
    : response?.data;
  if (!payload || (payload.code !== undefined && Number(payload.code) !== 0)) {
    throw new Error('App 评论接口暂时不可用');
  }
  const parsed = parseAppCommentList(payload, limit);
  return {
    success: true,
    series_id: seriesId,
    episode_id: vid || null,
    episode_label: '',
    completion_status: 'unknown',
    published_at: null,
    description: '',
    cover: '',
    rating: null,
    rating_count: null,
    like_count: null,
    favorite_count: null,
    reviews: parsed,
    episode_reviews: vid ? parsed : null,
    episode_like_count: null,
    sourceUrl: `${SITE}/detail?series_id=${seriesId}`,
    via: 'app',
  };
}

async function fetchPublicDetails(seriesId, vid = '', options = {}) {
  seriesId = String(seriesId || '');
  vid = String(vid || '');
  const reviewsLimit = Number.isInteger(options.reviewsLimit) && options.reviewsLimit > 0 ? options.reviewsLimit : 50;
  const allowAppFallback = options.allowAppFallback === true;
  if (!/^\d{6,30}$/.test(seriesId) || (vid && !/^\d{6,30}$/.test(vid))) return { success: false, error: '仅支持有效的红果剧集和分集编号' };
  const url = vid ? `${SITE}/player/${seriesId}/${vid}` : `${SITE}/detail?series_id=${seriesId}`;
  const cacheKey = `${url}#r${reviewsLimit}${allowAppFallback ? '#app' : ''}`;
  if (cache.get(cacheKey)?.expires > Date.now()) return cache.get(cacheKey).data;
  if (pending.has(cacheKey)) return pending.get(cacheKey);
  const request = (async () => {
    try {
      // Axios defaults preserve the app's configured proxy; no cookies or account headers are added.
      const fetchOnce = async targetUrl => axios.get(targetUrl, {
        timeout: 10000, signal: AbortSignal.timeout(10000),
        maxRedirects: 0, responseType: 'text', maxContentLength: 8 * 1024 * 1024,
        headers: REQUEST_HEADERS,
      });
      let data;
      let lastParseError = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 350));
        const response = await fetchOnce(url);
        try {
          data = parsePublicDetails(response.data, seriesId, vid, { reviewsLimit });
          lastParseError = null;
          break;
        } catch (parseError) {
          lastParseError = parseError;
          if (!MISSING_ROUTER_DATA_RE.test(String(parseError?.message || ''))) throw parseError;
        }
      }
      if (!data && vid && lastParseError && MISSING_ROUTER_DATA_RE.test(String(lastParseError.message || ''))) {
        // 单集页偶发无 _ROUTER_DATA 时回退整剧详情页，避免评论区直接报错空屏。
        const fallbackUrl = `${SITE}/detail?series_id=${seriesId}`;
        const fallbackResp = await fetchOnce(fallbackUrl);
        const fallbackData = parsePublicDetails(fallbackResp.data, seriesId, '', { reviewsLimit });
        data = { ...fallbackData, episode_id: vid, episode_reviews: fallbackData.reviews };
      } else if (!data && lastParseError) {
        throw lastParseError;
      }
      if (allowAppFallback && data && ((vid && data.episode_like_count == null) || data.like_count == null)) {
        const detailLoader = options.appDetailLoader || (options.appTransport ? null : fetchAppEpisodeList);
        const appStats = detailLoader ? await fetchAppSocialStats(seriesId, vid, detailLoader) : null;
        if (appStats) {
          data = {
            ...data,
            like_count: data.like_count ?? appStats.like_count ?? null,
            episode_like_count: data.episode_like_count ?? appStats.episode_like_count ?? null,
          };
        }
      }
      if (allowAppFallback && data && (data.play_count == null || data.rating == null || data.favorite_count == null)) {
        const multiLoader = options.multiDetailLoader || (options.appTransport ? null : require('./hongguo-new-dramas').fetchMultiDetailMap);
        if (typeof multiLoader === 'function') {
          try {
            const multiMap = await multiLoader([seriesId], { timeoutMs: 3500 });
            const extra = multiMap?.get?.(seriesId);
            if (extra) {
              data = {
                ...data,
                ...(data.play_count == null && extra.play_count > 0 ? { play_count: extra.play_count } : {}),
                ...(data.rating == null && extra.rating != null ? { rating: extra.rating } : {}),
                ...(data.favorite_count == null && extra.favorite_count > 0 ? { favorite_count: extra.favorite_count } : {}),
                ...(!data.episode_count && extra.episode_count > 0 ? { episode_count: extra.episode_count } : {}),
              };
            }
          } catch (_) { /* silent fallback: never fail public details */ }
        }
      }
      cache.set(cacheKey, { expires: Date.now() + 30000, data });
      if (cache.size > 64) cache.delete(cache.keys().next().value);
      return data;
    } catch (error) {
      if (allowAppFallback) {
        try {
          const detailLoader = options.appDetailLoader || (options.appTransport ? null : fetchAppEpisodeList);
          const [appData, detailMeta, appStats] = await Promise.all([
            fetchAppComments(seriesId, vid, { limit: reviewsLimit, transport: options.appTransport }),
            vid
              ? axios.get(`${SITE}/detail?series_id=${seriesId}`, {
                  timeout: 6000, signal: AbortSignal.timeout(6000),
                  maxRedirects: 0, responseType: 'text', maxContentLength: 8 * 1024 * 1024,
                  headers: REQUEST_HEADERS,
                }).then(resp => parsePublicDetails(resp.data, seriesId, '', { reviewsLimit: 1 })).catch(() => null)
              : Promise.resolve(null),
            detailLoader ? fetchAppSocialStats(seriesId, vid, detailLoader) : Promise.resolve(null),
          ]);
          const merged = {
            ...appData,
            description: appData.description || detailMeta?.description || appStats?.description || '',
            cover: appData.cover || detailMeta?.cover || appStats?.cover || '',
            episode_count: appData.episode_count ?? detailMeta?.episode_count ?? undefined,
            tags: (appData.tags?.length ? appData.tags : detailMeta?.tags) || undefined,
            heat: appData.heat || detailMeta?.heat || undefined,
            rank_label: appData.rank_label || detailMeta?.rank_label || undefined,
            rating: appData.rating ?? detailMeta?.rating ?? null,
            rating_count: appData.rating_count ?? detailMeta?.rating_count ?? null,
            like_count: appData.like_count ?? detailMeta?.like_count ?? appStats?.like_count ?? null,
            favorite_count: appData.favorite_count ?? detailMeta?.favorite_count ?? null,
            episode_like_count: appData.episode_like_count ?? appStats?.episode_like_count ?? null,
          };
          cache.set(cacheKey, { expires: Date.now() + 30000, data: merged });
          if (cache.size > 64) cache.delete(cache.keys().next().value);
          return merged;
        } catch (_) {
          // App 评论回退失败时保留原始官网错误提示
        }
      }
      if (vid && error.response?.status === 302) {
        try {
          const redirect = new URL(error.response.headers?.location, SITE);
          if (redirect.origin === SITE && !redirect.username && !redirect.password &&
              new RegExp(`^/player/${seriesId}/\\d{6,30}$`).test(redirect.pathname) &&
              redirect.searchParams.get('pc_locked_episode') === vid) {
            return { success: false, sourceUrl: url, source_limited: true,
              code: 'EPISODE_COMMENTS_UNAVAILABLE', error: '官网未开放本集评论，请到红果短剧 App 查看。' };
          }
        } catch (_) {}
      }
      const safeMsg = String(error?.message || '公开评论加载失败')
        .replace(/https?:\/\/\S+/gi, '[地址]')
        .replace(/(?:cookie|authorization|x-tt-token)\s*:\s*[^\r\n]+/gi, '[已隐藏]')
        .slice(0, 160);
      return { success: false, sourceUrl: url, error: ['ECONNABORTED', 'ERR_CANCELED'].includes(error.code)
        ? '公开评论加载超时，请重试' : error.response ? `公开评论加载失败（HTTP ${error.response.status}）` : safeMsg };
    } finally { pending.delete(cacheKey); }
  })();
  pending.set(cacheKey, request);
  return request;
}

module.exports = { fetchPublicDetails, parsePublicDetails, parseAppCommentList, fetchAppComments };
