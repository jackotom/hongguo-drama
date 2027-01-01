/**
 * 红果新剧专区（#317）与全站指标解析（#319）原生模块。
 * - parseSecondaryMetrics: 统一提取评分、热度、收藏数、点赞数、播放量、预约数、预计上线时间、季数角标
 * - parseAppTimestampMap: 解析 multi-detail 的地区/应用时间戳映射为毫秒时间戳
 * - fetchMultiDetailMap: 批量拉取 /reading/bookapi/multi-detail/v1/
 * - fetchNewDramaRecommendations: 新剧推荐（全部/男频/女频 × 剧种）
 * - fetchNewDramaCalendar: 上新日历（近期已上线 + 待上线排期，按北京时间分桶）
 * - fetchNewDramaReservations: 新剧预约榜（全部/真人剧/漫剧/AI剧，分页）
 */
const axios = require('axios');
const { signedMetadataRequest, signedAccountRequest, signedV5ReadRequest, parseSearchInteger, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');
const { cleanTitle, appCover } = require('./hongguo-app-search');
const { normalizeCoverUrl } = require('./cover-url');

const catalogCover = value => normalizeCoverUrl(value) || appCover(value);

const SITE = 'https://hongguoduanju.com';
const SUBSCRIBE_LIST_API = '/reading/user/subscribe/list/v1/';
const SUBSCRIBE_CALENDAR_HOST = 'api5-normal-lq.fqnovel.com';
const WEB_SUBSCRIBE_RANK_PATH = '/rank/subscribe-drama';
const WEB_SUBSCRIBE_RANK_UA = 'Googlebot';
const WEB_RANK_MAX_BYTES = 12 * 1024 * 1024;
const WEB_RANK_TOTAL_TIMEOUT_MS = 12000;
const WEB_RANK_ATTEMPT_TIMEOUT_MS = 6000;
const WEB_RANK_PAGE_SIZE = 20;
const WEB_RANK_MAX_CATEGORY_PAGES = 5;
const CALENDAR_CONCURRENCY = 14;
const API5_MAX_CONCURRENCY = 16;

function createConcurrencyLimiter(maxConcurrent = API5_MAX_CONCURRENCY) {
  const limit = Math.max(1, Number(maxConcurrent) || API5_MAX_CONCURRENCY);
  let active = 0;
  const queue = [];
  const next = () => {
    while (active < limit && queue.length > 0) {
      const task = queue.shift();
      active += 1;
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          next();
        });
    }
  };
  return {
    run(fn) {
      return new Promise((resolve, reject) => {
        queue.push({ fn, resolve, reject });
        next();
      });
    },
    get activeCount() { return active; },
    get pendingCount() { return queue.length; },
  };
}

const api5RequestLimiter = createConcurrencyLimiter(API5_MAX_CONCURRENCY);
const CATEGORY_API = '/reading/distribution/category/landpage/v/';
const RANK_API = '/reading/bookapi/bookmall/cell/change/v';
const MULTI_DETAIL_API = '/reading/bookapi/multi-detail/v1/';
const MULTI_DETAIL_HOST = 'api5-normal-lq.fqnovel.com';
const RANK_CELL_ID = '7470092475068071998';
const CACHE_TTL_MS = 120 * 1000;
const CALENDAR_SESSION_TTL_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
const CALENDAR_LIST_TIMEOUT_MS = 45000;
const CALENDAR_DETAIL_TIMEOUT_MS = 20000;
const MAX_CALENDAR_ROUNDS = 6;
const SUBSCRIBE_FUTURE_PAGE_SIZE = 24;
const SUBSCRIBE_FUTURE_INITIAL_PAGES = 60;
const SUBSCRIBE_TODAY_INITIAL_PAGES = 60;
const SUBSCRIBE_PAST_INITIAL_PAGES = 60;
const SUBSCRIBE_BURST_PAGES = 10;
const SUBSCRIBE_PARALLEL_BATCH = 6;
const MAX_SUBSCRIBE_DATE_PAGES = 60;
const MULTI_DETAIL_BATCH_SIZE = 80;
const MULTI_DETAIL_CONCURRENCY = 8;
const MAX_SESSIONS = 24;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const SHANGHAI_WEEKDAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const SHANGHAI_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hour12: false,
});
const WEB_RANK_CATEGORY_TAGS = {
  human: ['真人剧'],
  comic: ['漫剧'],
  ai: ['AI剧'],
};

const CALENDAR_SOURCES = [
  { key: 'land:short_play:online_time', kind: 'released', genre: 'short_play', sort: 'online_time', limit: 100, initialPages: 6, morePages: 4 },
  { key: 'land:short_play:hot_score', kind: 'released', genre: 'short_play', sort: 'hot_score', limit: 50, initialPages: 1, morePages: 1 },
  { key: 'land:comic_series:online_time', kind: 'released', genre: 'comic_series', sort: 'online_time', limit: 100, initialPages: 1, morePages: 2 },
  { key: 'land:comic_series:hot_score', kind: 'released', genre: 'comic_series', sort: 'hot_score', limit: 100, initialPages: 1, morePages: 1 },
  { key: 'land:ai_series:online_time', kind: 'released', genre: 'ai_series', sort: 'online_time', limit: 100, initialPages: 1, morePages: 2 },
  { key: 'land:ai_series:hot_score', kind: 'released', genre: 'ai_series', sort: 'hot_score', limit: 100, initialPages: 1, morePages: 1 },
  { key: 'sub:all', kind: 'upcoming', selected: 'all', subSelected: 'ranklist_subscribe', limit: 20, initialPages: 2, morePages: 3 },
  { key: 'sub:human', kind: 'upcoming', selected: 'human', subSelected: 'human_subscribe', limit: 20, initialPages: 1, morePages: 2 },
  { key: 'sub:comic', kind: 'upcoming', selected: 'comic_series_rank', subSelected: 'comic_series_subscribe', limit: 20, initialPages: 1, morePages: 2 },
  { key: 'sub:ai', kind: 'upcoming', selected: 'ai_playlet', subSelected: 'ai_playlet_subscribe', limit: 20, initialPages: 1, morePages: 2 },
];
const CALENDAR_RELEASED_SOURCES = CALENDAR_SOURCES.filter(s => s.kind === 'released');
const CALENDAR_RELEASED_TOTAL = CALENDAR_RELEASED_SOURCES.length;
const CALENDAR_UPCOMING_TOTAL = CALENDAR_SOURCES.filter(s => s.kind === 'upcoming').length;

const GENRE_SCENES = {
  short_play: 'default',
  comic_series: 'comic_series',
  ai_series: 'ai_series',
};

const SUBSCRIBE_RANKS = {
  all: ['all', 'ranklist_subscribe'],
  human: ['human', 'human_subscribe'],
  comic: ['comic_series_rank', 'comic_series_subscribe'],
  ai: ['ai_playlet', 'ai_playlet_subscribe'],
};

const recSessions = new Map();
const resSessions = new Map();
let webRankAllPagesCache = null;
let calendarCache = null;
let calendarSession = null;
let subscribeCalendarSession = null;
let fusedCalendarSession = null;
let fusedCalendarGeneration = 0;
let upcomingSearchCache = null;
let upcomingSearchInflight = null;

async function prewarmNewDramasDevice({
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
} = {}) {
  try {
    const identity = await identityRequest(accountRequest);
    return Boolean(identity && identity.device_id && identity.iid);
  } catch {
    return false;
  }
}

function appError(message, code = 'APP_NETWORK') {
  return Object.assign(new Error(message), { code });
}

function parseUnitCount(numStr, unit) {
  const num = Number(numStr);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const factor = unit === '亿' ? 1e8 : unit === '万' ? 1e4 : 1;
  return Math.round(num * factor);
}

function normalizeRating(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const match = String(raw).trim().match(/^(\d+(?:\.\d+)?)\s*分?$/);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0 || num > 10) return null;
  return Math.round(num * 10) / 10;
}

function parseJsonSafe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function parseSecondaryMetrics(video) {
  if (!video || typeof video !== 'object') return {};
  const result = {};

  const reasonObj = typeof video.recommend_reason_list === 'string'
    ? parseJsonSafe(video.recommend_reason_list)
    : (video.recommend_reason_list && typeof video.recommend_reason_list === 'object' ? video.recommend_reason_list : null);

  const secondaryEntries = [];
  if (Array.isArray(video.secondary_info_list)) secondaryEntries.push(...video.secondary_info_list);
  if (Array.isArray(reasonObj?.secondary_info_list)) secondaryEntries.push(...reasonObj.secondary_info_list);

  for (const entry of secondaryEntries) {
    const content = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text || '');
    if (!content) continue;
    if (result.rating == null) {
      const m = content.match(/评分\s*(\d+(?:\.\d+)?)/);
      if (m) {
        const r = normalizeRating(m[1]);
        if (r !== null) result.rating = r;
      }
    }
    if (!result.favorite_count) {
      const m = content.match(/^([\d.]+)\s*(亿|万)?\s*收藏$/);
      if (m) {
        const c = parseUnitCount(m[1], m[2]);
        if (c > 0) result.favorite_count = c;
      }
    }
    if (!result.like_count) {
      const m = content.match(/^([\d.]+)\s*(亿|万)?\s*次?点赞$/);
      if (m) {
        const c = parseUnitCount(m[1], m[2]);
        if (c > 0) result.like_count = c;
      }
    }
    if (!result.reservation_text) {
      const m = content.match(/([\d.]+)\s*(亿|万)?\s*人预约/);
      if (m) result.reservation_text = m[0].replace(/\s+/g, '');
    }
    if (!result.schedule_text) {
      const m = content.match(/(?:预计.+?(?:上线|上架)|敬请期待)/);
      if (m) result.schedule_text = cleanTitle(m[0]);
    }
  }

  // App 列表接口里的 score / final_score_v2 是内部基准分（常年停留在 8.0–8.6），
  // 与官网公开评分（seriesSocialInfo.rating）及榜单 secondary_info_list 的「评分X.X」不是同一口径；
  // 仅当接口明确提供 audience rating 字段或 secondary_info_list「评分」文案时才展示评分。
  if (result.rating == null) {
    const r = normalizeRating(video.rating);
    if (r !== null) result.rating = r;
  }

  const subEntries = [];
  if (Array.isArray(video.sub_title_list)) subEntries.push(...video.sub_title_list);
  if (Array.isArray(reasonObj?.sub_title_list)) subEntries.push(...reasonObj.sub_title_list);

  const recText = cleanTitle(video.rec_text_item?.RecommendText || reasonObj?.rec_text_item?.RecommendText || '');
  if (recText) {
    result.heat = recText;
    if (/期待/.test(recText)) result.expect_text = recText;
  }

  for (const entry of subEntries) {
    const content = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text || '');
    if (!content) continue;
    if (!result.season_badge && /^第\s*\d+\s*[季部]$/.test(content)) {
      result.season_badge = content.replace(/\s+/g, '');
    }
    if (!result.heat) {
      const m = content.match(/^([\d.,]+)\s*([万亿])(?:\s*(热度|推荐|在看|播放))?$/);
      if (m) result.heat = `${m[1]}${m[2]}${m[3] || '热度'}`;
    }
  }

  const playCount = parseSearchInteger(video.play_cnt ?? video.play_count ?? video.read_count ?? video.read_count_all);
  if (playCount !== null && playCount > 0) result.play_count = playCount;

  const favRaw = parseSearchInteger(video.favorite_count ?? video.collect_count ?? video.shelf_cnt_history);
  if (!result.favorite_count && favRaw !== null && favRaw > 0) result.favorite_count = favRaw;

  const likeRaw = parseSearchInteger(video.like_count ?? video.digg_count ?? video.series_like_count);
  if (!result.like_count && likeRaw !== null && likeRaw > 0) result.like_count = likeRaw;

  return result;
}

function parseAppTimestampMap(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  let value = 0;
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
    value = Number(raw);
  } else {
    const obj = typeof raw === 'string' ? parseJsonSafe(raw) : (typeof raw === 'object' ? raw : null);
    if (obj && typeof obj === 'object') {
      const picked = obj['8662'] ?? obj['0'] ?? Object.values(obj).find(v => Number(v) > 0);
      value = Number(picked) || 0;
    }
  }
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
}

function cleanTagsFromVideo(video, { excludeBadges = true } = {}) {
  const tags = [];
  const add = (val) => {
    const text = cleanTitle(val);
    if (!text) return;
    if (excludeBadges && (text === '新剧' || text === '今日上新')) return;
    if (/^[\d.,]+\s*[万亿](?:\s*(?:热度|推荐|在看|播放))?$/.test(text)) return;
    if (!tags.includes(text)) tags.push(text);
  };
  if (Array.isArray(video?.sub_title_list)) {
    for (const item of video.sub_title_list) add(item?.content);
  }
  if (!tags.length && typeof video?.category_schema === 'string') {
    const parsed = parseJsonSafe(video.category_schema);
    if (Array.isArray(parsed)) {
      for (const item of parsed) add(item?.name);
    }
  }
  return tags.slice(0, 4);
}

function toRecommendationCard(video, fallbackGenre = 'short_play') {
  if (!video || typeof video !== 'object') return null;
  const id = String(video.series_id ?? '');
  if (!/^\d{6,30}$/.test(id)) return null;
  const title = cleanTitle(video.title || video.series_title || video.series_name);
  if (!title) return null;
  const metrics = parseSecondaryMetrics(video);
  const subLabels = (Array.isArray(video.sub_title_list) ? video.sub_title_list : []).map(i => cleanTitle(i?.content));
  const releasedToday = subLabels.includes('今日上新') || cleanTitle(video.tag_info?.text) === '今日上新';
  const epCount = parseSearchInteger(video.episode_cnt) || 0;
  const contentType = String(video.content_type || (fallbackGenre === 'short_play' ? '1' : '1004'));
  return {
    series_id: id,
    series_title: title,
    cover: catalogCover(video.cover),
    episode_count: epCount,
    ...(metrics.rating != null ? { rating: metrics.rating } : {}),
    ...(metrics.heat ? { heat: metrics.heat } : {}),
    ...(metrics.play_count > 0 ? { play_count: metrics.play_count } : {}),
    ...(metrics.favorite_count > 0 ? { favorite_count: metrics.favorite_count } : {}),
    ...(metrics.like_count > 0 ? { like_count: metrics.like_count } : {}),
    ...(metrics.season_badge ? { season_badge: metrics.season_badge } : {}),
    tags: cleanTagsFromVideo(video),
    description: cleanTitle(video.video_desc || video.series_intro),
    released_today: releasedToday,
    new_release: true,
    content_type: contentType,
    source: 'hongguo',
    url: `${SITE}/detail?series_id=${id}`,
  };
}

function toReservationCard(video, rank) {
  if (!video || typeof video !== 'object') return null;
  const id = String(video.series_id ?? '');
  if (!/^\d{6,30}$/.test(id)) return null;
  const title = cleanTitle(video.title || video.series_title || video.series_name);
  if (!title) return null;
  const metrics = parseSecondaryMetrics(video);
  const epCount = parseSearchInteger(video.episode_cnt) || 0;
  return {
    rank,
    series_id: id,
    series_title: title,
    cover: catalogCover(video.cover),
    episode_count: epCount,
    description: cleanTitle(video.video_desc || video.series_intro),
    tags: cleanTagsFromVideo(video, { excludeBadges: false }),
    ...(metrics.rating != null ? { rating: metrics.rating } : {}),
    ...(metrics.heat ? { heat: metrics.heat } : {}),
    ...(metrics.schedule_text ? { schedule_text: metrics.schedule_text } : {}),
    ...(metrics.reservation_text ? { reservation_text: metrics.reservation_text } : {}),
    ...(metrics.expect_text ? { expect_text: metrics.expect_text } : {}),
    content_type: String(video.content_type || '1007'),
    upcoming: epCount === 0,
    source: 'hongguo',
    url: `${SITE}/detail?series_id=${id}`,
  };
}

async function defaultMetadataRequest(signed, deadline) {
  const remaining = Math.max(1, deadline - Date.now());
  return requestJson(
    signed.url,
    {
      method: signed.body ? 'POST' : 'GET',
      headers: signed.headers,
      ...(signed.body ? { data: signed.body } : {}),
    },
    deadline,
    AbortSignal.timeout(remaining),
  );
}

async function fetchMultiDetailMap(seriesIds, {
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  timeoutMs = 6000,
  concurrency = MULTI_DETAIL_CONCURRENCY,
  stats = null,
} = {}) {
  const map = new Map();
  const uniqueIds = [...new Set((Array.isArray(seriesIds) ? seriesIds : [])
    .map(id => String(id ?? '').trim())
    .filter(id => /^\d{6,30}$/.test(id)))];
  const chunks = [];
  for (let i = 0; i < uniqueIds.length; i += MULTI_DETAIL_BATCH_SIZE) {
    chunks.push(uniqueIds.slice(i, i + MULTI_DETAIL_BATCH_SIZE));
  }
  const track = stats && typeof stats === 'object' ? stats : null;
  if (track) {
    track.totalChunks = chunks.length;
    track.failedChunks = 0;
    track.error = null;
  }
  if (!uniqueIds.length) return map;

  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 6000);
  let identity = null;
  try {
    identity = await identityRequest(accountRequest);
  } catch (err) {
    if (typeof accountReadJson !== 'function') {
      if (track) {
        track.failedChunks = chunks.length;
        track.error ||= err;
      }
      throw err;
    }
  }

  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, Number(concurrency) || MULTI_DETAIL_CONCURRENCY), chunks.length);
  const runChunk = async (chunk) => {
    let payload = null;
    let lastError = null;
    if (identity) {
      try {
        const signed = signedAccountRequest(
          MULTI_DETAIL_API,
          { book_id: chunk.join(',') },
          identity,
          { host: MULTI_DETAIL_HOST },
        );
        const remaining = Math.max(500, deadline - Date.now());
        payload = await api5RequestLimiter.run(() => accountRequest(
          signed.url,
          {
            method: 'GET',
            headers: signed.headers,
            preserveLargeIntegerFields: ['book_id', 'series_id'],
          },
          deadline,
          AbortSignal.timeout(remaining),
        ));
      } catch (error) {
        lastError = error;
      }
    }
    const isValidPayload = p => p && typeof p === 'object' && (p.code === undefined || Number(p.code) === 0) && Array.isArray(p.data);
    if ((!isValidPayload(payload) || payload.data.length === 0) && typeof accountReadJson === 'function' && deadline - Date.now() > 400) {
      try {
        const acctPayload = await api5RequestLimiter.run(() => accountReadJson(
          MULTI_DETAIL_API,
          { book_id: chunk.join(',') },
          { host: MULTI_DETAIL_HOST, deadline, preserveLargeIntegerFields: ['book_id', 'series_id'] },
        ));
        if (isValidPayload(acctPayload) && (acctPayload.data.length > 0 || !isValidPayload(payload))) {
          payload = acctPayload;
        }
      } catch (error) {
        lastError ||= error;
      }
    }
    if (!isValidPayload(payload)) {
      throw lastError || appError('App 详情元数据异常', 'APP_SCHEMA');
    }
    for (const row of payload.data) {
      if (!row || typeof row !== 'object') continue;
      const id = String(row.book_id ?? row.series_id ?? '').trim();
      if (!/^\d{6,30}$/.test(id)) continue;
      // multi-detail 的 score / final_score_v2 是内部基准分而非观众公开评分，避免覆盖或伪造公开评分
      const rating = normalizeRating(row.rating);
      const playCount = parseSearchInteger(row.read_count ?? row.read_count_all) || 0;
      const favCount = parseSearchInteger(row.shelf_cnt_history ?? row.all_bookshelf_count ?? row.add_shelf_count_14d) || 0;
      const epCount = parseSearchInteger(row.drama_chapter_number ?? row.chapter_number ?? row.final_chapter_number) || 0;
      const scheduleTs = parseAppTimestampMap(row.schedule_publish_time);
      const onlineTs = parseAppTimestampMap(row.first_online_time) || parseAppTimestampMap(row.first_visible_time);
      const description = cleanTitle(row.book_abstract_v2 || row.abstract || '');
      const title = cleanTitle(row.book_name || row.series_title || row.title || '');
      const cover = catalogCover(row.thumb_url || row.cover || row.series_cover_url || '');
      const tags = typeof row.tags === 'string'
        ? row.tags.split(/[,，、]/).map(cleanTitle).filter(Boolean).slice(0, 4)
        : (row.category ? [cleanTitle(row.category)].filter(Boolean) : []);
      map.set(id, {
        ...(title ? { series_title: title } : {}),
        ...(cover ? { cover } : {}),
        ...(tags.length ? { tags } : {}),
        ...(rating !== null ? { rating } : {}),
        ...(playCount > 0 ? { play_count: playCount } : {}),
        ...(favCount > 0 ? { favorite_count: favCount } : {}),
        ...(epCount > 0 ? { episode_count: epCount } : {}),
        schedule_publish_time: scheduleTs,
        first_online_time: onlineTs,
        ...(description ? { description } : {}),
        status: String(row.status ?? ''),
        book_type: String(row.book_type ?? ''),
        gender: String(row.gender ?? ''),
      });
    }
  };

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIdx < chunks.length) {
      const idx = nextIdx++;
      const [result] = await Promise.allSettled([runChunk(chunks[idx])]);
      if (result.status !== 'fulfilled' && track) {
        track.failedChunks += 1;
        track.error ||= result.reason;
      }
    }
  }));

  return map;
}

function pruneMap(map, limit = MAX_SESSIONS) {
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

async function fetchLandpageSlice(genre, { gender = 'all', sort = 'online_time', limit = 20, cursor = null, deadline, request, host = '', identity = null }) {
  const reqScene = GENRE_SCENES[genre] || 'default';
  const offset = cursor?.offset || 0;
  const sessionId = cursor?.sessionId || '';
  const body = {
    filter_ids: '',
    req_scene: reqScene,
    offset,
    need_selector_panel: false,
    limit,
    select_items: {
      genre: [genre],
      sort: [sort],
      category_dim_theme: [],
      category_dim_role: [],
      category_dim_epoch: [],
      gender: gender === '1' || gender === '0' ? [gender] : [],
      online_time: ['days_7'],
      creation_status: [],
    },
    session_id: sessionId,
    req_type: offset ? 'only_content' : 'default',
    client_req_type: 3,
  };
  const isLiveDefault = request === defaultMetadataRequest;
  const hosts = host
    ? [host]
    : (isLiveDefault ? ['api5-normal-lq.fqnovel.com', 'api5-normal-sinfonlineb.fqnovel.com'] : ['']);
  let lastError = null;
  for (let i = 0; i < hosts.length; i += 1) {
    if (i > 0 && deadline - Date.now() <= 800) break;
    const targetHost = hosts[i];
    const signOpts = targetHost || identity
      ? { ...(targetHost ? { host: targetHost } : {}), ...(identity ? { identity } : {}) }
      : undefined;
    try {
      const signed = signOpts
        ? signedMetadataRequest(CATEGORY_API, {}, body, signOpts)
        : signedMetadataRequest(CATEGORY_API, {}, body);
      const runReq = () => request(signed, deadline);
      const payload = String(signed?.url || '').includes('api5-normal-lq.fqnovel.com')
        ? await api5RequestLimiter.run(runReq)
        : await runReq();
      if (!payload || typeof payload !== 'object' || Number(payload.code ?? 0) !== 0) {
        throw appError('App 新剧推荐暂不可用', 'APP_BUSINESS');
      }
      const data = payload.data;
      if (!data || !Array.isArray(data.video_data)) throw appError('App 新剧数据结构异常', 'APP_SCHEMA');
      const hasMore = data.has_more === true;
      const nextOffset = parseSearchInteger(data.next_offset);
      const nextSession = String(data.session_id || '');
      const nextCursor = hasMore && nextOffset !== null && nextOffset > offset && nextSession
        ? { offset: nextOffset, sessionId: nextSession }
        : null;
      return { rows: data.video_data, nextCursor, hasMore: Boolean(nextCursor), rawHasMore: hasMore, rawNextOffset: nextOffset };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || appError('App 新剧推荐暂不可用', 'APP_NETWORK');
}

async function fetchNewDramaRecommendations(options = {}) {
  const {
    gender = 'all',
    genre = 'all',
    page = 1,
    forceRefresh = false,
    request = defaultMetadataRequest,
    identityRequest = getPlaybackDevice,
    accountRequest = requestJson,
  } = options || {};
  const pg = parseSearchInteger(page) || 1;
  const normGender = gender === '1' || gender === '0' ? gender : 'all';
  const normGenre = Object.hasOwn(GENRE_SCENES, genre) ? genre : 'all';
  if (pg < 1 || pg > 20) return { success: false, error: '页码超出范围', items: [], page: pg, hasMore: false };

  const key = `${normGender}\0${normGenre}`;
  let state = recSessions.get(key);
  if (forceRefresh && pg === 1) { recSessions.delete(key); state = null; }
  if (state && state.expires <= Date.now()) { recSessions.delete(key); state = null; }
  if (!state) {
    if (pg !== 1) return { success: false, error: '分页已过期，请刷新后重试', items: [], page: pg, hasMore: false };
    state = { expires: Date.now() + CACHE_TTL_MS, pages: new Map(), cursors: new Map([[1, {}]]) };
    recSessions.set(key, state);
    pruneMap(recSessions);
  }
  if (!forceRefresh && state.pages.has(pg)) return state.pages.get(pg);
  const cursorMap = state.cursors.get(pg);
  if (!cursorMap) return { success: false, error: '分页游标已失效，请从第 1 页重新浏览', items: [], page: pg, hasMore: false };

  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  const genres = normGenre === 'all' ? Object.keys(GENRE_SCENES) : [normGenre];
  const limit = normGenre === 'all' ? 12 : 24;
  const identity = request === defaultMetadataRequest
    ? await Promise.resolve().then(() => identityRequest(accountRequest)).catch(() => null)
    : null;

  try {
    const settled = await Promise.allSettled(genres.map(async (g) => {
      if (pg > 1 && !cursorMap[g]) return { genre: g, rows: [], nextCursor: null, hasMore: false };
      const res = await fetchLandpageSlice(g, {
        gender: normGender,
        sort: 'online_time',
        limit,
        cursor: cursorMap[g] || null,
        deadline,
        request,
        identity,
      });
      return { genre: g, ...res };
    }));

    const seen = new Set();
    const items = [];
    const nextCursorMap = {};
    let hasMore = false;
    let firstError = null;
    for (const entry of settled) {
      if (entry.status !== 'fulfilled') {
        firstError ||= entry.reason;
        continue;
      }
      if (entry.value.nextCursor) {
        nextCursorMap[entry.value.genre] = entry.value.nextCursor;
        hasMore = true;
      }
      for (const row of entry.value.rows) {
        const card = toRecommendationCard(row, entry.value.genre);
        if (!card || seen.has(card.series_id)) continue;
        seen.add(card.series_id);
        items.push(card);
      }
    }
    if (!items.length && firstError) throw firstError;
    const response = { success: true, items, page: pg, hasMore: hasMore && pg < 20 };
    state.pages.set(pg, response);
    if (response.hasMore) state.cursors.set(pg + 1, nextCursorMap);
    return response;
  } catch (error) {
    return { success: false, error: error?.message || '新剧推荐加载失败，请重试', items: [], page: pg, hasMore: false };
  }
}

function extractRankCellView(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') return null;
  const tabCandidates = [];
  for (const list of [data.tab_list, data.tabs, data.rank_list]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (entry && typeof entry === 'object') {
        tabCandidates.push(entry.cell_view, entry);
      }
    }
  }
  const candidates = [
    data.cell_view,
    Array.isArray(data.cell_views) ? data.cell_views[0] : null,
    Array.isArray(data.cell_list) ? data.cell_list[0] : null,
    Array.isArray(data.cell_data) ? data : null,
    ...tabCandidates,
  ];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object' && Array.isArray(candidate.cell_data)) {
      return candidate;
    }
  }
  for (const container of [data.cell_view, data, ...tabCandidates]) {
    if (!container || typeof container !== 'object') continue;
    for (const listKey of ['video_data', 'subscribe_items', 'book_data']) {
      if (Array.isArray(container[listKey])) {
        return { ...container, cell_data: [{ video_data: container[listKey] }] };
      }
    }
  }
  return null;
}

function parseSubscribeRankPayload(payload, offset) {
  if (!payload || typeof payload !== 'object' || Number(payload.code ?? 0) !== 0) {
    throw appError('App 预约榜暂不可用', 'APP_BUSINESS');
  }
  const view = extractRankCellView(payload);
  if (!view) {
    const dataKeys = payload.data && typeof payload.data === 'object'
      ? Object.keys(payload.data).slice(0, 8).join(',')
      : typeof payload.data;
    const err = appError('App 预约榜结构异常', 'APP_SCHEMA');
    err.dataKeys = dataKeys;
    throw err;
  }
  const rows = view.cell_data.flatMap(cell => {
    if (Array.isArray(cell?.video_data)) return cell.video_data;
    if (cell?.video_data) return [cell.video_data];
    if (Array.isArray(cell?.subscribe_items)) return cell.subscribe_items;
    if (cell?.subscribe_item) return [cell.subscribe_item];
    if (cell?.series_id || cell?.title || cell?.series_title) return [cell];
    return [];
  });
  const hasMore = (view.has_more ?? payload.data?.has_more) === true;
  const nextOffset = parseSearchInteger(view.next_offset ?? payload.data?.next_offset);
  const nextSession = String(view.session_id || payload.data?.session_id || '');
  const nextCursor = hasMore && nextOffset !== null && nextOffset > offset && nextSession
    ? { offset: nextOffset, sessionId: nextSession }
    : null;
  return { rows, nextCursor, hasMore: Boolean(nextCursor) };
}

async function fetchSubscribeRankSlice(selected, subSelected, {
  limit = 20,
  offset = 0,
  sessionId = '',
  page = 1,
  deadline,
  request,
  fallbackEnabled = request === defaultMetadataRequest,
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
}) {
  const values = {
    tab_type: page === 1 ? '26' : '18',
    client_req_type: '2',
    client_template: '2',
    background_selected_items: '',
    category_id: '0',
    limit: String(limit),
    cell_sub_id: '0',
    gender: '2',
    cell_id: RANK_CELL_ID,
    selected_items: selected,
    sub_selected_items: subSelected,
    panel_selected_items: '',
    offset: String(offset),
    session_id: sessionId,
    filter_ids: '',
    unlimited_selector_change_type: '0',
  };
  const fallbackValues = { ...values, tab_type: '18' };
  const isLiveDefault = request === defaultMetadataRequest;
  let lastError = null;
  let emptyResult = null;
  let identity = null;
  const loadIdentity = async () => {
    if (identity !== null) return identity;
    try {
      identity = await identityRequest(accountRequest);
    } catch {
      identity = false;
    }
    return identity;
  };

  // 真实网络环境下优先走 api5-normal-lq 的 V5 签名 + tab_type=18（单次返回 20 条且耗时约 600ms，比 sinfonlineb tab_type=26 快 3 倍）。
  // 单元测试注入自定义 request 时保持先走 signedMetadataRequest 的既定契约。
  if (isLiveDefault && fallbackEnabled) {
    const id = await loadIdentity();
    if (id) {
      try {
        const signed = signedV5ReadRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-lq.fqnovel.com' });
        const payload = await request(signed, deadline);
        const parsed = parseSubscribeRankPayload(payload, offset);
        if (parsed.rows.length > 0 || offset > 0) return parsed;
        emptyResult = parsed;
      } catch (error) {
        lastError = error;
      }
    }
    // 若用户已登录红果账号，匿名设备在境外节点返回结构异常/空列表时，立即借用已登录账号会话请求预约榜。
    if (typeof accountReadJson === 'function' && deadline - Date.now() > 1200) {
      for (const acctValues of [fallbackValues, values]) {
        if (deadline - Date.now() <= 1200) break;
        try {
          const payload = await accountReadJson(RANK_API, acctValues, { host: 'api5-normal-lq.fqnovel.com', deadline });
          if (!payload) break;
          const parsed = parseSubscribeRankPayload(payload, offset);
          if (parsed.rows.length > 0 || offset > 0) return parsed;
          emptyResult ||= parsed;
        } catch (error) {
          lastError = error;
        }
      }
    }
  } else {
    try {
      const signed = signedMetadataRequest(RANK_API, values, null);
      const payload = await request(signed, deadline);
      const parsed = parseSubscribeRankPayload(payload, offset);
      if (parsed.rows.length > 0 || offset > 0 || !fallbackEnabled) return parsed;
      emptyResult = parsed;
    } catch (error) {
      lastError = error;
    }
  }

  if (!fallbackEnabled || deadline - Date.now() <= 1200) {
    if (emptyResult) return emptyResult;
    throw lastError;
  }

  const id = await loadIdentity();
  const attempts = [];
  if (id) {
    if (!isLiveDefault) {
      attempts.push(() => signedV5ReadRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-lq.fqnovel.com' }));
    }
    // 兼容 xiaomi_8662_64 / 74332 设备画像（不强制写死 store-region 头），应对境外地区实验分流。
    attempts.push(() => signedV5ReadRequest(RANK_API, fallbackValues, id, {
      host: 'api5-normal-lq.fqnovel.com',
      channel: 'xiaomi_8662_64',
      versionCode: '74332',
      versionName: '7.4.3.32',
      includeRegionHeaders: false,
      userAgent: 'okhttp/4.12.0',
    }));
    if (values.tab_type !== fallbackValues.tab_type) {
      attempts.push(() => signedV5ReadRequest(RANK_API, values, id, { host: 'api5-normal-lq.fqnovel.com' }));
    }
    attempts.push(() => signedV5ReadRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-hl.fqnovel.com', channel: 'xiaomi_8662_64', versionCode: '74332', versionName: '7.4.3.32', includeRegionHeaders: false }));
    attempts.push(() => signedV5ReadRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-sinfonlineb.fqnovel.com' }));
    attempts.push(() => signedV5ReadRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-lf.fqnovel.com' }));
    attempts.push(() => signedAccountRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-lq.fqnovel.com' }));
    attempts.push(() => signedAccountRequest(RANK_API, fallbackValues, id, { host: 'api5-normal-sinfonlinea.fqnovel.com' }));
  }
  if (isLiveDefault) {
    attempts.push(() => signedMetadataRequest(RANK_API, values, null));
  }
  attempts.push(() => signedMetadataRequest(RANK_API, fallbackValues, null, { host: 'api5-normal-lq.fqnovel.com' }));
  if (!isLiveDefault && typeof accountReadJson === 'function') {
    attempts.push(async () => ({ __directPayload: await accountReadJson(RANK_API, fallbackValues, { host: 'api5-normal-lq.fqnovel.com', deadline }) }));
  }

  for (const buildSigned of attempts) {
    if (deadline - Date.now() <= 1200) break;
    try {
      const built = await buildSigned();
      const payload = built && Object.prototype.hasOwnProperty.call(built, '__directPayload')
        ? built.__directPayload
        : await request(built, deadline);
      if (!payload) continue;
      const parsed = parseSubscribeRankPayload(payload, offset);
      if (parsed.rows.length > 0 || offset > 0) return parsed;
      emptyResult ||= parsed;
    } catch (error) {
      lastError = error;
    }
  }
  if (emptyResult) return emptyResult;
  if (lastError?.code === 'APP_SCHEMA') {
    console.warn(`[NewDramas] 预约榜结构异常 (${selected}/${subSelected}): dataKeys=${lastError.dataKeys || ''}`);
  }
  throw lastError;
}

function warmUpcomingSearchCache(cards) {
  if (!Array.isArray(cards) || !cards.length) return;
  const existing = upcomingSearchCache && upcomingSearchCache.expires > Date.now() ? upcomingSearchCache.items : [];
  const merged = new Map();
  for (const item of existing) {
    if (item?.series_id && item.upcoming) merged.set(String(item.series_id), item);
  }
  for (const item of cards) {
    if (!item?.series_id || !item.upcoming) continue;
    const id = String(item.series_id);
    const prev = merged.get(id);
    merged.set(id, prev ? { ...prev, ...item, reservation_text: item.reservation_text || prev.reservation_text, schedule_text: item.schedule_text || prev.schedule_text } : item);
  }
  if (merged.size > 0) {
    upcomingSearchCache = { expires: Date.now() + CACHE_TTL_MS, items: [...merged.values()] };
  }
}

function normalizeCompactDateKey(raw) {
  const digits = String(raw ?? '').trim().replace(/-/g, '');
  if (!/^\d{8}$/.test(digits)) return '';
  const y = Number(digits.slice(0, 4));
  const m = Number(digits.slice(4, 6));
  const d = Number(digits.slice(6, 8));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function toCompactDateString(dateKey) {
  const norm = normalizeCompactDateKey(dateKey);
  return norm ? norm.replace(/-/g, '') : '';
}

function extractRouterData(html) {
  const text = typeof html === 'string' ? html : Buffer.isBuffer(html) ? html.toString('utf8') : '';
  const marker = '_ROUTER_DATA';
  const pos = text.indexOf(marker);
  if (pos < 0) throw appError('页面缺少 _ROUTER_DATA', 'WEB_RANK_FORMAT');
  let start = pos + marker.length;
  while (start < text.length && /[\s=]/.test(text[start])) start += 1;
  while (start < text.length && text[start] !== '{' && text[start] !== '[') start += 1;
  if (start >= text.length) throw appError('_ROUTER_DATA JSON 起点无效', 'WEB_RANK_FORMAT');
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) throw appError('_ROUTER_DATA JSON 未闭合', 'WEB_RANK_FORMAT');
  try {
    return JSON.parse(text.slice(start, end));
  } catch {
    throw appError('解析 _ROUTER_DATA 失败', 'WEB_RANK_FORMAT');
  }
}

function findObjectByKey(value, key) {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findObjectByKey(item, key);
      if (found) return found;
    }
    return null;
  }
  if (value[key] && typeof value[key] === 'object' && !Array.isArray(value[key])) {
    return value[key];
  }
  for (const nested of Object.values(value)) {
    const found = findObjectByKey(nested, key);
    if (found) return found;
  }
  return null;
}

function parseWebReservationRankHtml(html, { page = 1 } = {}) {
  const pg = Math.max(1, parseSearchInteger(page) || 1);
  const router = extractRouterData(html);
  const content = findObjectByKey(router, 'content');
  if (!content || !Array.isArray(content.rankList)) {
    throw appError('官网预约榜数据结构异常', 'WEB_RANK_FORMAT');
  }
  if (Object.prototype.hasOwnProperty.call(content, 'isSuccess') && content.isSuccess === false) {
    throw appError('官网预约榜返回失败状态', 'WEB_RANK_FORMAT');
  }
  const pagination = content.pagination && typeof content.pagination === 'object' ? content.pagination : {};
  const pageNum = parseSearchInteger(pagination.pageNum) || pg;
  const totalPages = Math.max(1, parseSearchInteger(pagination.totalPages) || 1);
  const seen = new Set();
  const items = [];
  for (const row of content.rankList) {
    if (!row || typeof row !== 'object' || row.reservationOnly !== true) continue;
    const seriesId = String(row.seriesId ?? row.series_id ?? row.id ?? '').trim();
    const title = cleanTitle(row.title || row.seriesTitle || row.series_title || '');
    if (!/^\d{6,30}$/.test(seriesId) || !title || seen.has(seriesId)) continue;
    seen.add(seriesId);
    const reservationIdRaw = String(row.item_id ?? row.itemId ?? row.seriesId ?? row.id ?? seriesId).trim();
    const reservationId = /^\d{6,30}$/.test(reservationIdRaw) && reservationIdRaw !== '0' ? reservationIdRaw : seriesId;
    const tags = Array.isArray(row.tags)
      ? row.tags.map(cleanTitle).filter(Boolean).slice(0, 4)
      : [];
    const scheduleText = cleanTitle(row.expectedPublishText || row.expected_publish_text || row.publishText || '');
    const reservationText = cleanTitle(row.subscribeText || row.subscribe_text || row.reservationText || '');
    const expectText = cleanTitle(row.primaryMetricText || row.primary_metric_text || '');
    let favoriteCount = 0;
    const favMatch = cleanTitle(row.favoriteText || '').match(/^([\d.]+)\s*(亿|万)?\s*收藏$/);
    if (favMatch) favoriteCount = parseUnitCount(favMatch[1], favMatch[2]);
    const rawRank = parseSearchInteger(row.rank);
    items.push({
      rank: rawRank && rawRank > 0 ? rawRank : ((pg - 1) * WEB_RANK_PAGE_SIZE + items.length + 1),
      series_id: seriesId,
      reservation_id: reservationId,
      series_title: title,
      cover: catalogCover(row.cover || row.seriesCover || ''),
      episode_count: 0,
      description: cleanTitle(row.description || row.intro || row.seriesIntro || ''),
      tags,
      ...(expectText ? { heat: expectText, expect_text: expectText } : {}),
      ...(favoriteCount > 0 ? { favorite_count: favoriteCount } : {}),
      ...(scheduleText ? { schedule_text: scheduleText } : {}),
      ...(reservationText ? { reservation_text: reservationText } : {}),
      content_type: '1007',
      upcoming: true,
      source: 'hongguo',
      url: `${SITE}/detail?series_id=${seriesId}`,
    });
  }
  return {
    items,
    page: pageNum,
    totalPages,
    hasMore: pg < totalPages,
  };
}

async function defaultWebRankRequest(url, { timeoutMs = WEB_RANK_ATTEMPT_TIMEOUT_MS } = {}) {
  const response = await axios.get(url, {
    headers: {
      'User-Agent': WEB_SUBSCRIBE_RANK_UA,
      Accept: 'text/html',
    },
    timeout: Math.max(1000, timeoutMs),
    responseType: 'text',
    transformResponse: [data => data],
    maxContentLength: WEB_RANK_MAX_BYTES,
    maxRedirects: 3,
    validateStatus: () => true,
  });
  return {
    status: response.status,
    data: typeof response.data === 'string' ? response.data : '',
  };
}

async function fetchWebReservationRankPage(page = 1, {
  deadline = Date.now() + WEB_RANK_TOTAL_TIMEOUT_MS,
  ssrRequest = defaultWebRankRequest,
} = {}) {
  const pg = Math.max(1, Math.min(100, parseSearchInteger(page) || 1));
  const url = pg > 1
    ? `${SITE}${WEB_SUBSCRIBE_RANK_PATH}?page=${pg}`
    : `${SITE}${WEB_SUBSCRIBE_RANK_PATH}`;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining < 600) {
      lastError ||= appError('官网预约榜请求超时', 'WEB_RANK_TIMEOUT');
      break;
    }
    try {
      const resp = await ssrRequest(url, {
        timeoutMs: Math.min(WEB_RANK_ATTEMPT_TIMEOUT_MS, remaining),
        page: pg,
      });
      const status = Number(resp?.status ?? 200);
      if (status < 200 || status >= 300) {
        const err = appError(`官网预约榜返回 HTTP ${status}`, 'WEB_RANK_HTTP');
        err.status = status;
        err.retryable = status >= 500 && status <= 599;
        throw err;
      }
      const html = typeof resp === 'string' ? resp : String(resp?.data || '');
      if (!html.trim()) throw appError('官网预约榜响应为空', 'WEB_RANK_FORMAT');
      return parseWebReservationRankHtml(html, { page: pg });
    } catch (error) {
      lastError = error;
      const isFormat = error?.code === 'WEB_RANK_FORMAT';
      const isClientHttp = error?.code === 'WEB_RANK_HTTP' && !error.retryable;
      if (isFormat || isClientHttp || attempt === 1) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  throw lastError || appError('官网预约榜加载失败', 'WEB_RANK_NETWORK');
}

async function loadAllWebReservationRankItems({
  forceRefresh = false,
  deadline = Date.now() + WEB_RANK_TOTAL_TIMEOUT_MS,
  ssrRequest = defaultWebRankRequest,
} = {}) {
  const useCache = ssrRequest === defaultWebRankRequest;
  if (useCache && !forceRefresh && webRankAllPagesCache && webRankAllPagesCache.expires > Date.now()) {
    return webRankAllPagesCache.items;
  }
  const first = await fetchWebReservationRankPage(1, { deadline, ssrRequest });
  const totalPages = Math.min(WEB_RANK_MAX_CATEGORY_PAGES, Math.max(1, first.totalPages || 1));
  const pages = [first];
  if (totalPages > 1 && deadline - Date.now() > 1000) {
    const rest = await Promise.allSettled(
      Array.from({ length: totalPages - 1 }, (_, i) => fetchWebReservationRankPage(i + 2, { deadline, ssrRequest })),
    );
    for (const entry of rest) {
      if (entry.status === 'fulfilled') pages.push(entry.value);
    }
  }
  const seen = new Set();
  const items = [];
  for (const pageResult of pages) {
    for (const item of pageResult.items) {
      if (seen.has(item.series_id)) continue;
      seen.add(item.series_id);
      items.push(item);
    }
  }
  if (useCache && items.length > 0) {
    webRankAllPagesCache = { expires: Date.now() + CACHE_TTL_MS, items };
  }
  return items;
}

function matchesWebRankCategory(item, category) {
  if (category === 'all') return true;
  const targets = WEB_RANK_CATEGORY_TAGS[category];
  if (!targets) return true;
  const tags = Array.isArray(item?.tags) ? item.tags : [];
  return tags.some(tag => targets.includes(tag));
}

function parseSubscribeCalendarItem(entry, fallbackDateKey = '') {
  if (!entry || typeof entry !== 'object') return null;
  const sub = entry.subscribe_data && typeof entry.subscribe_data === 'object' ? entry.subscribe_data : null;
  const detail = sub?.video_detail && typeof sub.video_detail === 'object' ? sub.video_detail : null;
  const itemIdRaw = String(entry.item_id_str ?? entry.item_id ?? '').trim();
  const isOnline = entry.is_online === true;
  const seriesId = String(
    sub?.series_id_str ?? sub?.series_id ?? detail?.series_id ?? (itemIdRaw && itemIdRaw !== '0' ? itemIdRaw : '') ?? entry.recommend_group_id ?? '',
  ).trim();
  if (!/^\d{6,30}$/.test(seriesId)) return null;
  const title = cleanTitle(
    sub?.title || detail?.series_title || entry.name || entry.title || '',
  );
  if (!title) return null;
  const reservationId = /^\d{6,30}$/.test(itemIdRaw) && itemIdRaw !== '0' ? itemIdRaw : seriesId;
  const cover = catalogCover(
    sub?.cover || detail?.series_cover || entry.cover || '',
  );
  const description = cleanTitle(
    sub?.video_desc || detail?.series_intro || entry.item_desc || entry.description || '',
  );
  const epCount = parseSearchInteger(sub?.episode_cnt ?? detail?.episode_cnt ?? entry.episode_cnt) || 0;
  const upcoming = !isOnline;
  const rawPub = parseAppTimestampMap(entry.schedule_publish_time)
    || parseAppTimestampMap(entry.expected_publish_time)
    || parseAppTimestampMap(sub?.schedule_publish_time)
    || parseAppTimestampMap(sub?.first_online_time);
  const tags = [];
  const pushTag = (value) => {
    const text = cleanTitle(value);
    if (!text || text === '新剧' || text === '今日上新') return;
    if (/^[\d.,]+\s*(?:亿|万)?\s*(?:热度|推荐|在看|播放|人预约)$/.test(text)) return;
    if (!tags.includes(text) && tags.length < 4) tags.push(text);
  };
  if (Array.isArray(entry.categories)) {
    for (const cat of entry.categories) pushTag(cat);
  }
  if (Array.isArray(entry.sub_title_list)) {
    for (const item of entry.sub_title_list) pushTag(typeof item === 'string' ? item : item?.content || item?.text);
  }
  if (!tags.length && sub) {
    for (const tag of cleanTagsFromVideo(sub)) pushTag(tag);
  }
  const metrics = parseSecondaryMetrics({
    ...(sub || {}),
    ...(detail || {}),
    sub_title_list: [
      ...(Array.isArray(entry.sub_title_list) ? entry.sub_title_list : []),
      ...(Array.isArray(sub?.sub_title_list) ? sub.sub_title_list : []),
    ],
    secondary_info_list: [
      ...(Array.isArray(entry.secondary_info_list) ? entry.secondary_info_list : []),
      ...(Array.isArray(sub?.secondary_info_list) ? sub.secondary_info_list : []),
    ],
  });
  let heat = metrics.heat || '';
  let reservationText = metrics.reservation_text || '';
  const candidateTexts = [
    entry.expected_rec_text,
    ...(Array.isArray(entry.rec_tags) ? entry.rec_tags.map(t => (typeof t === 'string' ? t : t?.content || t?.text)) : []),
    ...(Array.isArray(entry.sub_title_list) ? entry.sub_title_list.map(t => (typeof t === 'string' ? t : t?.content || t?.text)) : []),
  ];
  for (const rawText of candidateTexts) {
    const text = cleanTitle(rawText);
    if (!text) continue;
    if (!reservationText) {
      const m = text.match(/([\d.]+)\s*(亿|万)?\s*人预约/);
      if (m) reservationText = m[0].replace(/\s+/g, '');
    }
    if (!heat && /[\d.,]+\s*[万亿]?\s*(?:热度|期待|推荐|在看|播放)/.test(text)) {
      heat = text;
    }
  }
  const scheduleText = cleanTitle(entry.sub_info || metrics.schedule_text || (!reservationText ? entry.expected_rec_text : '') || '');
  const playCount = metrics.play_count || parseSearchInteger(detail?.series_play_cnt ?? sub?.play_cnt) || 0;
  const favCount = metrics.favorite_count || parseSearchInteger(detail?.followed_cnt) || 0;
  const dateParts = rawPub > 0 ? shanghaiParts(rawPub) : null;
  const resolvedDateKey = fallbackDateKey || dateParts?.dateKey || '';
  return {
    series_id: seriesId,
    reservation_id: reservationId,
    series_title: title,
    cover,
    episode_count: upcoming ? 0 : epCount,
    description,
    tags,
    ...(metrics.rating != null ? { rating: metrics.rating } : {}),
    ...(heat ? { heat } : {}),
    ...(playCount > 0 ? { play_count: playCount } : {}),
    ...(favCount > 0 ? { favorite_count: favCount } : {}),
    ...(reservationText ? { reservation_text: reservationText } : {}),
    ...(scheduleText ? { schedule_text: scheduleText } : {}),
    ...(rawPub > 0 ? { publish_at: rawPub, schedule_publish_time: rawPub } : {}),
    ...(dateParts ? { publish_time_text: `${dateParts.md} ${dateParts.hm}` } : {}),
    ...(resolvedDateKey ? { date_key: resolvedDateKey } : {}),
    reserved: entry.has_subscribed === true,
    upcoming,
    ...(upcoming ? { preview_badge: cleanTitle(entry.title_left_icon?.text) || '预告' } : {}),
    content_type: String(sub?.content_type || (upcoming ? '1007' : '1')),
    source: 'hongguo',
    url: `${SITE}/detail?series_id=${seriesId}`,
  };
}

function parseSubscribeCalendarPayload(payload, { offset = 0, subscribeOffset = null, fallbackDateKey = '' } = {}) {
  if (!payload || typeof payload !== 'object' || Number(payload.code ?? 0) !== 0) {
    throw appError('App 上新日历接口暂不可用', 'APP_BUSINESS');
  }
  const data = payload.data;
  const hasListField = data && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, 'subscribe_items');
  const rawItems = hasListField && data.subscribe_items == null ? [] : data?.subscribe_items;
  if (!data || typeof data !== 'object' || !Array.isArray(rawItems)) {
    throw appError('App 上新日历结构异常', 'APP_SCHEMA');
  }
  const schema = data.calendar_schema && typeof data.calendar_schema === 'object' ? data.calendar_schema : null;
  const calendar = schema ? {
    dates: Array.isArray(schema.date_list)
      ? [...new Set(schema.date_list.map(normalizeCompactDateKey).filter(Boolean))].sort()
      : [],
    defaultDate: normalizeCompactDateKey(schema.default_date),
    currentDate: normalizeCompactDateKey(schema.current_date),
  } : null;
  const itemFallbackDate = fallbackDateKey || calendar?.defaultDate || calendar?.currentDate || '';
  const items = [];
  const seen = new Set();
  for (const row of rawItems) {
    const parsed = parseSubscribeCalendarItem(row, itemFallbackDate);
    if (!parsed || seen.has(parsed.series_id)) continue;
    seen.add(parsed.series_id);
    items.push(parsed);
  }
  const loc = data.calendar_loc_info && typeof data.calendar_loc_info === 'object' ? data.calendar_loc_info : null;
  const nextOffset = parseSearchInteger(data.next_offset) ?? 0;
  const nextSubscribeOffset = loc && Object.prototype.hasOwnProperty.call(loc, 'subscribe_offset')
    ? parseSearchInteger(loc.subscribe_offset)
    : null;
  const downHasMore = loc?.down_has_more === true;
  const rawHasMore = data.has_more === true || downHasMore;
  const advancesOffset = nextOffset > offset;
  const advancesSub = nextSubscribeOffset !== null
    && (subscribeOffset === null || subscribeOffset === undefined || subscribeOffset === '' || nextSubscribeOffset > Number(subscribeOffset));
  const hasMore = rawHasMore && (advancesOffset || advancesSub);
  return {
    items,
    calendar,
    sessionId: String(data.session_id || ''),
    nextOffset,
    subscribeOffset: nextSubscribeOffset,
    downHasMore,
    hasMore,
  };
}

async function fetchSubscribeCalendarPage({
  offset = 0,
  subscribeOffset = null,
  sessionId = '',
  targetDate = '',
  deadline = Date.now() + REQUEST_TIMEOUT_MS,
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  calendarRequest = null,
} = {}) {
  const normOffset = Math.max(0, parseSearchInteger(offset) || 0);
  const compactDate = targetDate ? toCompactDateString(targetDate) : '';
  const fallbackDateKey = compactDate ? normalizeCompactDateKey(compactDate) : '';
  const params = {
    tab_type: '5',
    tab_style: '2',
    active_panel: '6',
    gender_type: '2',
    need_calendar_schema: 'true',
    offset: String(normOffset),
    session_id: String(sessionId || ''),
  };
  // 首页必须省略 subscribe_offset（传 0 会跳过当日已上线剧集），仅在服务端返回游标后再透传。
  if (subscribeOffset !== null && subscribeOffset !== undefined && subscribeOffset !== '') {
    const subNum = parseSearchInteger(subscribeOffset);
    if (subNum !== null) params.subscribe_offset = String(subNum);
  }
  if (compactDate) params.target_date = compactDate;

  const preserveFields = ['item_id', 'item_id_str', 'series_id', 'series_id_str', 'book_id', 'vid'];
  const sendSigned = async (signed) => api5RequestLimiter.run(() => {
    if (typeof calendarRequest === 'function') {
      return calendarRequest(signed, deadline, params);
    }
    const remaining = Math.max(500, deadline - Date.now());
    return accountRequest(
      signed.url,
      {
        method: 'GET',
        headers: signed.headers,
        preserveLargeIntegerFields: preserveFields,
      },
      deadline,
      AbortSignal.timeout(remaining),
    );
  });
  let payload = null;
  let lastError = null;
  let identity = null;
  try {
    identity = await identityRequest(accountRequest);
  } catch (error) {
    lastError = error;
  }

  // 优先走 V5 74532（含国内区请求头 X-Tt-Store-Region: cn / did），可拉出各未来/历史日期完整漫剧+真人+AI 排期
  // （旧版 72232 会在未来日期被上游截断到仅 ~24-37 部）；失败时平滑回退旧版 72232 签名与已登录账号会话。
  if (identity) {
    const signers = [
      () => signedV5ReadRequest(SUBSCRIBE_LIST_API, params, identity, { host: SUBSCRIBE_CALENDAR_HOST }),
      ...(typeof calendarRequest !== 'function'
        ? [() => signedAccountRequest(SUBSCRIBE_LIST_API, params, identity, { host: SUBSCRIBE_CALENDAR_HOST })]
        : []),
    ];
    for (let i = 0; i < signers.length; i += 1) {
      if (i > 0 && deadline - Date.now() <= 600) break;
      try {
        const signed = signers[i]();
        payload = await sendSigned(signed);
        return parseSubscribeCalendarPayload(payload, {
          offset: normOffset,
          subscribeOffset,
          fallbackDateKey,
        });
      } catch (error) {
        lastError = error;
      }
    }
  }

  if (typeof accountReadJson === 'function' && deadline - Date.now() > 800) {
    try {
      const acctPayload = await api5RequestLimiter.run(() => accountReadJson(SUBSCRIBE_LIST_API, params, {
        host: SUBSCRIBE_CALENDAR_HOST,
        deadline,
        preserveLargeIntegerFields: preserveFields,
      }));
      if (acctPayload) {
        return parseSubscribeCalendarPayload(acctPayload, {
          offset: normOffset,
          subscribeOffset,
          fallbackDateKey,
        });
      }
    } catch (error) {
      lastError ||= error;
    }
  }
  throw lastError || appError('App 上新日历加载失败', 'APP_NETWORK');
}

async function fetchNewDramaReservations(options = {}) {
  const {
    category = 'all',
    page = 1,
    forceRefresh = false,
    request = defaultMetadataRequest,
    fallbackEnabled = request === defaultMetadataRequest || Boolean(options?.identityRequest),
    identityRequest = getPlaybackDevice,
    accountRequest = requestJson,
    accountReadJson = null,
    ssrRequest = null,
  } = options || {};
  const pg = parseSearchInteger(page) || 1;
  const normCategory = Object.hasOwn(SUBSCRIBE_RANKS, category) ? category : 'all';
  if (pg < 1 || pg > 20) return { success: false, error: '页码超出范围', items: [], page: pg, hasMore: false };

  const usePrimaryWebRank = typeof ssrRequest === 'function' || request === defaultMetadataRequest;
  const key = `${usePrimaryWebRank ? 'ssr' : 'app'}:${normCategory}`;
  let state = resSessions.get(key);
  if (forceRefresh && pg === 1) { resSessions.delete(key); state = null; }
  if (state && state.expires <= Date.now()) { resSessions.delete(key); state = null; }

  if (usePrimaryWebRank) {
    if (!forceRefresh && state?.pages.has(pg)) return state.pages.get(pg);
    const deadline = Date.now() + WEB_RANK_TOTAL_TIMEOUT_MS;
    const effectiveSsr = typeof ssrRequest === 'function' ? ssrRequest : defaultWebRankRequest;
    try {
      let items = [];
      let hasMore = false;
      if (normCategory === 'all') {
        const parsed = await fetchWebReservationRankPage(pg, { deadline, ssrRequest: effectiveSsr });
        items = parsed.items;
        hasMore = parsed.hasMore && pg < 20;
      } else {
        const allItems = await loadAllWebReservationRankItems({
          forceRefresh: forceRefresh && pg === 1,
          deadline,
          ssrRequest: effectiveSsr,
        });
        const filtered = allItems
          .filter(item => matchesWebRankCategory(item, normCategory))
          .map((item, idx) => ({ ...item, rank: idx + 1 }));
        const start = (pg - 1) * WEB_RANK_PAGE_SIZE;
        items = filtered.slice(start, start + WEB_RANK_PAGE_SIZE);
        hasMore = start + WEB_RANK_PAGE_SIZE < filtered.length && pg < 20;
      }
      if (!state) {
        state = { expires: Date.now() + CACHE_TTL_MS, pages: new Map(), cursors: new Map(), counts: new Map() };
        resSessions.set(key, state);
        pruneMap(resSessions);
      }
      if (request === defaultMetadataRequest && items.length > 0) {
        warmUpcomingSearchCache(items);
      }
      const response = { success: true, items, page: pg, hasMore, channel: 'web-ssr' };
      state.pages.set(pg, response);
      return response;
    } catch (ssrError) {
      if (typeof ssrRequest === 'function' && !fallbackEnabled) {
        return { success: false, error: ssrError?.message || '预约榜加载失败，请重试', items: [], page: pg, hasMore: false };
      }
      console.warn(`[NewDramas] 官网预约榜 SSR 不可用 (${normCategory}/p${pg})，平滑回退 App 通道:`, ssrError?.message || ssrError);
    }
  }

  const legacyKey = `app:${normCategory}`;
  state = resSessions.get(legacyKey);
  if (forceRefresh && pg === 1) { resSessions.delete(legacyKey); state = null; }
  if (state && state.expires <= Date.now()) { resSessions.delete(legacyKey); state = null; }
  if (!state) {
    if (pg !== 1) return { success: false, error: '分页已过期，请刷新后重试', items: [], page: pg, hasMore: false };
    state = { expires: Date.now() + CACHE_TTL_MS, pages: new Map(), cursors: new Map([[1, { offset: 0, sessionId: '' }]]), counts: new Map([[1, 0]]) };
    resSessions.set(legacyKey, state);
    pruneMap(resSessions);
  }
  if (!forceRefresh && state.pages.has(pg)) return state.pages.get(pg);
  const cursor = state.cursors.get(pg);
  if (!cursor) return { success: false, error: '分页游标已失效，请从第 1 页重新浏览', items: [], page: pg, hasMore: false };

  const [selected, subSelected] = SUBSCRIBE_RANKS[normCategory];
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  try {
    const res = await fetchSubscribeRankSlice(selected, subSelected, {
      limit: 20,
      offset: cursor.offset,
      sessionId: cursor.sessionId,
      page: pg,
      deadline,
      request,
      fallbackEnabled,
      identityRequest,
      accountRequest,
      accountReadJson,
    });
    const baseRank = state.counts.get(pg) || 0;
    const seen = new Set();
    const items = [];
    for (const row of res.rows) {
      const card = toReservationCard(row, baseRank + items.length + 1);
      if (!card || seen.has(card.series_id)) continue;
      seen.add(card.series_id);
      items.push(card);
    }
    if (request === defaultMetadataRequest && items.length > 0) {
      warmUpcomingSearchCache(items);
    }
    const response = { success: true, items, page: pg, hasMore: res.hasMore && pg < 20 };
    state.pages.set(pg, response);
    if (response.hasMore) {
      state.cursors.set(pg + 1, res.nextCursor);
      state.counts.set(pg + 1, baseRank + items.length);
    }
    return response;
  } catch (error) {
    return { success: false, error: error?.message || '预约榜加载失败，请重试', items: [], page: pg, hasMore: false };
  }
}

function shanghaiParts(timestampMs) {
  const rawParts = SHANGHAI_PARTS_FORMATTER.formatToParts(new Date(timestampMs));
  let year = '';
  let month = '';
  let day = '';
  let hour = '';
  let minute = '';
  let weekday = '';
  for (let i = 0; i < rawParts.length; i += 1) {
    const p = rawParts[i];
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value;
    else if (p.type === 'day') day = p.value;
    else if (p.type === 'hour') hour = p.value;
    else if (p.type === 'minute') minute = p.value;
    else if (p.type === 'weekday') weekday = p.value;
  }
  const normHour = hour === '24' ? '00' : hour;
  return {
    dateKey: `${year}-${month}-${day}`,
    md: `${month}/${day}`,
    hm: `${normHour}:${minute}`,
    weekday: WEEKDAYS[SHANGHAI_WEEKDAY_MAP[weekday] ?? 0] || '',
  };
}

function shiftDateKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function parseReservationSortNum(text) {
  const m = String(text || '').match(/([\d.]+)\s*(亿|万)?/);
  if (!m) return 0;
  return parseUnitCount(m[1], m[2]);
}

/**
 * 上新日历单日剧集统一确定性排序（#317）：
 * - 待上线（upcoming）排在已上线（released）之前；
 * - 待上线：按预计上线时间（publish_at）升序（即将/最早上线在前；无精确时间戳排后），
 *   同时间点按预约人数降序 → 收藏数降序 → series_id 稳定兜底；
 * - 已上线：按上线时间（publish_at）降序（最新上线在前；无精确时间戳排后），
 *   同时间点按播放量降序 → 收藏数降序 → series_id 稳定兜底。
 */
function compareCalendarDayItems(a, b) {
  const ua = Boolean(a?.upcoming);
  const ub = Boolean(b?.upcoming);
  if (ua !== ub) return ua ? -1 : 1;
  const pa = Number(a?.publish_at) || 0;
  const pb = Number(b?.publish_at) || 0;
  if (ua && ub) {
    if ((pa > 0) !== (pb > 0)) return pa > 0 ? -1 : 1;
    if (pa !== pb) return pa - pb;
    const resDiff = parseReservationSortNum(b?.reservation_text) - parseReservationSortNum(a?.reservation_text);
    if (resDiff !== 0) return resDiff;
    const favDiff = (Number(b?.favorite_count) || 0) - (Number(a?.favorite_count) || 0);
    if (favDiff !== 0) return favDiff;
    return String(a?.series_id || '').localeCompare(String(b?.series_id || ''));
  }
  if ((pa > 0) !== (pb > 0)) return pa > 0 ? -1 : 1;
  if (pb !== pa) return pb - pa;
  const playDiff = (Number(b?.play_count) || 0) - (Number(a?.play_count) || 0);
  if (playDiff !== 0) return playDiff;
  const favDiff = (Number(b?.favorite_count) || 0) - (Number(a?.favorite_count) || 0);
  if (favDiff !== 0) return favDiff;
  return String(a?.series_id || '').localeCompare(String(b?.series_id || ''));
}

function parseScheduleTextDateKey(scheduleText, todayKey) {
  const m = String(scheduleText || '').match(/预计\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(?:上线|上架)/);
  if (!m) return '';
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (!Number.isInteger(month) || month < 1 || month > 12) return '';
  if (!Number.isInteger(day) || day < 1 || day > 31) return '';
  const [ty, tm, td] = String(todayKey || '').split('-').map(Number);
  if (!ty || !tm || !td) return '';
  const year = (month < tm || (month === tm && day < td)) ? ty + 1 : ty;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateKeyMeta(dateKey, todayKey, tomorrowKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    dateKey,
    md: `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`,
    weekday: WEEKDAYS[dt.getUTCDay()] || '',
    isToday: dateKey === todayKey,
    isTomorrow: dateKey === tomorrowKey,
    isFuture: dateKey > todayKey,
  };
}

async function fetchCalendarSourcePages(source, startCursor, {
  maxPages,
  deadline,
  request,
  fallbackEnabled,
  identityRequest,
  accountRequest,
  accountReadJson,
  identity = null,
  onPageRows,
  parallelOffsets = false,
  preloadedPage0 = null,
}) {
  const rows = [];
  let cursor = startCursor ? { ...startCursor } : { offset: 0, sessionId: '', page: 1 };
  let timedOut = false;
  let partialError = null;
  let parallelFallbackUsed = false;

  const emitPageRows = (rawRows) => {
    const pageRecords = [];
    for (const row of rawRows) {
      const record = source.kind === 'released'
        ? { kind: 'released', genre: source.genre, row }
        : { kind: 'upcoming', row };
      pageRecords.push(record);
    }
    if (pageRecords.length && typeof onPageRows === 'function') {
      try { onPageRows(pageRecords); } catch {}
    }
    return pageRecords;
  };

  // 对于 landpage 已上线多页源，优先并发拉取各 offset 切片；若服务端忽略无 session_id 的 offset
  // （返回重复率 >= 50% 或非首页异常），自动无缝回退到带 session_id 的串行翻页。
  const canParallelLandpage = Boolean(
    parallelOffsets
    && source.kind === 'released'
    && maxPages > 1
    && (preloadedPage0 || ((cursor.offset || 0) === 0 && !cursor.sessionId)),
  );

  if (canParallelLandpage) {
    const startPage = cursor.page || 1;
    const baseOffset = cursor.offset || 0;
    const page0Promise = preloadedPage0
      ? Promise.resolve({ res: preloadedPage0, preloaded: true })
      : fetchLandpageSlice(source.genre, {
          sort: source.sort,
          limit: source.limit,
          cursor: baseOffset || cursor.sessionId ? cursor : null,
          deadline,
          request,
          identity,
        }).then((res) => {
          emitPageRows(res.rows);
          return { res, preloaded: false };
        });

    const skipTail = Boolean(preloadedPage0 && !preloadedPage0.nextCursor);
    const tailBaseOffset = preloadedPage0?.nextCursor?.offset ?? (baseOffset + source.limit);
    const pagePromises = [page0Promise];
    if (!skipTail) {
      for (let p = 1; p < maxPages; p += 1) {
        const targetOffset = tailBaseOffset + (p - 1) * source.limit;
        pagePromises.push(
          fetchLandpageSlice(source.genre, {
            sort: source.sort,
            limit: source.limit,
            cursor: { offset: targetOffset, sessionId: '' },
            deadline,
            request,
            identity,
          }).then((res) => {
            emitPageRows(res.rows);
            return { res, preloaded: false };
          }),
        );
      }
    }

    const settled = await Promise.allSettled(pagePromises);
    const firstSettled = settled[0];
    if (firstSettled.status !== 'fulfilled') {
      return { source, ok: false, rows: [], nextCursor: cursor, error: firstSettled.reason, timedOut: false, parallelFallbackUsed: false };
    }
    const page0Res = firstSettled.value.res;
    const seenIds = new Set();
    for (const row of page0Res.rows) {
      const id = String(row?.series_id ?? '').trim();
      if (id) seenIds.add(id);
      rows.push({ kind: 'released', genre: source.genre, row });
    }
    if (!page0Res.nextCursor) {
      return { source, ok: true, rows, nextCursor: null, partialError: null, timedOut: false, parallelFallbackUsed: false };
    }

    let finalCursor = { ...page0Res.nextCursor, page: startPage + 1 };
    let needsSerialFallback = false;
    const acceptedTailRows = [];

    for (let p = 1; p < settled.length; p += 1) {
      const entry = settled[p];
      if (entry.status !== 'fulfilled') {
        needsSerialFallback = true;
        break;
      }
      const pageRes = entry.value.res;
      const pageIds = [];
      let overlapCount = 0;
      for (const row of pageRes.rows) {
        const id = String(row?.series_id ?? '').trim();
        if (!id) continue;
        pageIds.push(id);
        if (seenIds.has(id)) overlapCount += 1;
      }
      if (pageIds.length > 0 && (overlapCount / pageIds.length) >= 0.5) {
        needsSerialFallback = true;
        break;
      }
      for (const row of pageRes.rows) {
        const id = String(row?.series_id ?? '').trim();
        if (id && seenIds.has(id)) continue;
        if (id) seenIds.add(id);
        acceptedTailRows.push({ kind: 'released', genre: source.genre, row });
      }
      const pageHasMore = pageRes.rawHasMore !== undefined
        ? pageRes.rawHasMore
        : Boolean(pageRes.nextCursor);
      const nextOff = pageRes.nextCursor?.offset ?? pageRes.rawNextOffset;
      const nextSess = pageRes.nextCursor?.sessionId || page0Res.nextCursor.sessionId || '';
      if (!pageHasMore) {
        finalCursor = null;
        break;
      }
      finalCursor = nextOff !== null && nextOff !== undefined && nextSess
        ? { offset: nextOff, sessionId: nextSess, page: startPage + p + 1 }
        : null;
    }

    if (!needsSerialFallback) {
      rows.push(...acceptedTailRows);
      return { source, ok: true, rows, nextCursor: finalCursor, partialError: null, timedOut: false, parallelFallbackUsed: false };
    }

    // 回退到带 session_id 的串行翻页（从 page 0 返回的 nextCursor 续拉剩余 maxPages - 1 页）
    parallelFallbackUsed = true;
    cursor = { ...page0Res.nextCursor, page: startPage + 1 };
    for (let pageStep = 1; pageStep < maxPages; pageStep += 1) {
      if (Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      try {
        const res = await fetchLandpageSlice(source.genre, {
          sort: source.sort,
          limit: source.limit,
          cursor: cursor.offset || cursor.sessionId ? cursor : null,
          deadline,
          request,
          identity,
        });
        const uniqueRaw = [];
        for (const row of res.rows) {
          const id = String(row?.series_id ?? '').trim();
          if (id && seenIds.has(id)) continue;
          if (id) seenIds.add(id);
          uniqueRaw.push(row);
          rows.push({ kind: 'released', genre: source.genre, row });
        }
        if (uniqueRaw.length) emitPageRows(uniqueRaw);
        if (!res.nextCursor) {
          cursor = null;
          break;
        }
        cursor = { ...res.nextCursor, page: (cursor.page || 1) + 1 };
      } catch (error) {
        partialError = error;
        break;
      }
    }
    return { source, ok: true, rows, nextCursor: cursor, partialError, timedOut, parallelFallbackUsed };
  }

  // 非并行路径（单页源、翻页 loadMore、或预约榜通道）
  let startStep = 0;
  if (preloadedPage0 && source.kind === 'released') {
    for (const row of preloadedPage0.rows) {
      rows.push({ kind: 'released', genre: source.genre, row });
    }
    if (!preloadedPage0.nextCursor) {
      return { source, ok: true, rows, nextCursor: null, partialError: null, timedOut: false, parallelFallbackUsed: false };
    }
    cursor = { ...preloadedPage0.nextCursor, page: (cursor.page || 1) + 1 };
    startStep = 1;
  }

  for (let pageStep = startStep; pageStep < maxPages; pageStep++) {
    if (Date.now() >= deadline) {
      timedOut = true;
      break;
    }
    try {
      const res = source.kind === 'released'
        ? await fetchLandpageSlice(source.genre, {
            sort: source.sort,
            limit: source.limit,
            cursor: cursor.offset || cursor.sessionId ? cursor : null,
            deadline,
            request,
            identity,
          })
        : await fetchSubscribeRankSlice(source.selected, source.subSelected, {
            limit: source.limit,
            offset: cursor.offset || 0,
            sessionId: cursor.sessionId || '',
            page: cursor.page || 1,
            deadline,
            request,
            fallbackEnabled,
            identityRequest,
            accountRequest,
            accountReadJson,
          });
      const pageRecords = emitPageRows(res.rows);
      rows.push(...pageRecords);
      if (!res.nextCursor) {
        cursor = null;
        break;
      }
      cursor = { ...res.nextCursor, page: (cursor.page || 1) + 1 };
    } catch (error) {
      if (pageStep === 0) {
        return { source, ok: false, rows: [], nextCursor: cursor, error, timedOut: false, parallelFallbackUsed: false };
      }
      partialError = error;
      break;
    }
  }
  return { source, ok: true, rows, nextCursor: cursor, partialError, timedOut, parallelFallbackUsed };
}

function buildCalendarPayload(session, { now, failedScopes, failedCount, partialErrorOverride = '' }) {
  const todayParts = shanghaiParts(now);
  const todayKey = todayParts.dateKey;
  const tomorrowKey = shiftDateKey(todayKey, 1);
  const minPastKey = shiftDateKey(todayKey, -7);

  const dayBuckets = new Map();
  const unscheduled = [];
  const undatedReleased = [];

  const ensureBucket = (dateKey, meta = null) => {
    if (!dayBuckets.has(dateKey)) {
      const info = meta || dateKeyMeta(dateKey, todayKey, tomorrowKey);
      dayBuckets.set(dateKey, {
        dateKey: info.dateKey,
        md: info.md,
        weekday: info.weekday,
        isToday: info.isToday,
        isTomorrow: info.isTomorrow,
        isFuture: info.isFuture,
        items: [],
      });
    }
    return dayBuckets.get(dateKey);
  };

  for (const item of session.byId.values()) {
    const detail = session.detailMap.get(item.series_id);
    const merged = detail ? {
      ...item,
      ...(item.rating == null && detail.rating != null ? { rating: detail.rating } : {}),
      ...(!item.play_count && detail.play_count > 0 ? { play_count: detail.play_count } : {}),
      ...(!item.favorite_count && detail.favorite_count > 0 ? { favorite_count: detail.favorite_count } : {}),
      ...(!item.episode_count && detail.episode_count > 0 ? { episode_count: detail.episode_count } : {}),
      ...(!item.description && detail.description ? { description: detail.description } : {}),
    } : { ...item };

    const ts = merged.upcoming
      ? (detail?.schedule_publish_time || 0)
      : (detail?.first_online_time || detail?.schedule_publish_time || 0);

    if (ts > 0) {
      const parts = shanghaiParts(ts);
      if (!merged.upcoming && parts.dateKey < minPastKey) continue;
      if (merged.upcoming && parts.dateKey < todayKey) {
        unscheduled.push(merged);
        continue;
      }
      merged.publish_at = ts;
      merged.publish_time_text = `${parts.md} ${parts.hm}`;
      merged.date_key = parts.dateKey;
      ensureBucket(parts.dateKey, {
        dateKey: parts.dateKey,
        md: parts.md,
        weekday: parts.weekday,
        isToday: parts.dateKey === todayKey,
        isTomorrow: parts.dateKey === tomorrowKey,
        isFuture: parts.dateKey > todayKey,
      }).items.push(merged);
    } else if (merged.upcoming) {
      const fallbackDateKey = parseScheduleTextDateKey(merged.schedule_text, todayKey);
      if (fallbackDateKey && fallbackDateKey >= todayKey) {
        const meta = dateKeyMeta(fallbackDateKey, todayKey, tomorrowKey);
        merged.date_key = fallbackDateKey;
        merged.publish_time_text = meta.md;
        ensureBucket(fallbackDateKey, meta).items.push(merged);
      } else {
        unscheduled.push(merged);
      }
    } else if (merged.released_today === true) {
      const meta = dateKeyMeta(todayKey, todayKey, tomorrowKey);
      merged.date_key = todayKey;
      ensureBucket(todayKey, meta).items.push(merged);
    } else {
      undatedReleased.push(merged);
    }
  }

  const days = [...dayBuckets.values()]
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey))
    .map(day => {
      day.items.sort(compareCalendarDayItems);
      day.count = day.items.length;
      return day;
    });

  const hasMore = session.cursors.size > 0 && session.round < MAX_CALENDAR_ROUNDS;
  const partial = failedScopes.length > 0;
  return {
    success: true,
    todayKey,
    days,
    unscheduled,
    undatedReleased,
    hasMore,
    partial,
    partialError: partial ? partialErrorOverride : '',
    failedScopes,
    failedCount,
    totalLoaded: session.byId.size,
  };
}

function resolveCalendarPartialError({ releasedFailed, upcomingFailed, detailFailed, loadMoreNoProgress = false }) {
  if (loadMoreNoProgress) return '部分数据加载失败，未能加载更多排期，请重试。';
  if (upcomingFailed >= CALENDAR_UPCOMING_TOTAL) return '部分数据加载失败：待上线排期获取失败，未来日期可能缺失，请重试。';
  if (releasedFailed >= CALENDAR_RELEASED_TOTAL) return '部分数据加载失败：近期已上线剧集获取失败，请重试。';
  if (detailFailed && releasedFailed === 0 && upcomingFailed === 0) return '部分数据加载失败：部分剧集上线时间获取失败，日期归档可能不完整，请重试。';
  return '部分数据加载失败，当前展示的剧集或日期可能不完整，请重试。';
}

function buildSubscribeCalendarPayload(session, { now, failedDates = [], partialErrorOverride = '' }) {
  const todayKey = session.todayKey || shanghaiParts(now).dateKey;
  const tomorrowKey = shiftDateKey(todayKey, 1);
  const allDateKeys = [...new Set([...session.dateOrder, ...session.daysByKey.keys()])].sort();
  const days = [];
  let totalLoaded = 0;
  let hasMore = false;
  for (const dateKey of allDateKeys) {
    const bucket = session.daysByKey.get(dateKey);
    const items = bucket ? [...bucket.itemsById.values()] : [];
    items.sort(compareCalendarDayItems);
    const meta = dateKeyMeta(dateKey, todayKey, tomorrowKey);
    const dayHasMore = Boolean(bucket?.cursor?.hasMore);
    if (dayHasMore) hasMore = true;
    totalLoaded += items.length;
    days.push({
      ...meta,
      items,
      count: items.length,
      hasMore: dayHasMore,
    });
  }
  const partial = failedDates.length > 0 || Boolean(partialErrorOverride);
  return {
    success: true,
    todayKey,
    days,
    unscheduled: [],
    undatedReleased: [],
    hasMore: hasMore && session.round < MAX_CALENDAR_ROUNDS,
    partial,
    partialError: partial ? (partialErrorOverride || '部分日期的上新排期加载失败，当前展示可能不完整，请重试。') : '',
    failedScopes: partial ? ['calendar'] : [],
    failedCount: failedDates.length,
    totalLoaded,
    calendarSource: 'subscribe-list',
  };
}

function ensureSubscribeDayBucket(session, dateKey) {
  if (!session.daysByKey.has(dateKey)) {
    session.daysByKey.set(dateKey, {
      itemsById: new Map(),
      loaded: false,
      pagesLoaded: 0,
      cursor: { nextOffset: 0, subscribeOffset: null, sessionId: '', hasMore: false },
    });
  }
  return session.daysByKey.get(dateKey);
}

function applySubscribePageToBucket(session, dateKey, pageData) {
  const bucket = ensureSubscribeDayBucket(session, dateKey);
  bucket.loaded = true;
  bucket.pagesLoaded = (bucket.pagesLoaded || 0) + 1;
  let added = 0;
  for (const item of pageData.items) {
    const id = String(item.series_id);
    const existing = bucket.itemsById.get(id);
    if (!existing) added += 1;
    bucket.itemsById.set(id, existing ? { ...existing, ...item } : { ...item, date_key: item.date_key || dateKey });
  }
  bucket.cursor = {
    nextOffset: pageData.nextOffset,
    subscribeOffset: pageData.subscribeOffset,
    sessionId: pageData.sessionId || bucket.cursor.sessionId || '',
    hasMore: Boolean(pageData.hasMore) && bucket.pagesLoaded < MAX_SUBSCRIBE_DATE_PAGES,
  };
  return added;
}

function createSubscribeCalendarSessionFromFirst(first, { fallbackTodayKey, normTargetDate = '' }) {
  const todayKey = first.calendar?.currentDate || first.calendar?.defaultDate || fallbackTodayKey;
  const defaultDateKey = first.calendar?.defaultDate || todayKey;
  const dateOrder = first.calendar?.dates?.length ? [...first.calendar.dates] : [defaultDateKey];
  if (!dateOrder.includes(defaultDateKey)) dateOrder.push(defaultDateKey);
  if (normTargetDate && !dateOrder.includes(normTargetDate)) dateOrder.push(normTargetDate);
  dateOrder.sort();

  const session = {
    expires: Date.now() + CALENDAR_SESSION_TTL_MS,
    round: 1,
    todayKey,
    defaultDateKey,
    dateOrder,
    daysByKey: new Map(),
    inflightDates: new Map(),
  };
  for (const dk of dateOrder) ensureSubscribeDayBucket(session, dk);
  applySubscribePageToBucket(session, defaultDateKey, first);
  return session;
}

async function loadSubscribeCalendarDate(session, dk, {
  isMore = false,
  deadline,
  identityRequest,
  accountRequest,
  accountReadJson,
  calendarRequest,
}) {
  if (!session.dateOrder.includes(dk)) {
    session.dateOrder.push(dk);
    session.dateOrder.sort();
  }
  const bucket = ensureSubscribeDayBucket(session, dk);
  if (!isMore && bucket.loaded) return { ok: true, skipped: true };
  const inflightKey = isMore ? `${dk}:more:${bucket.cursor.nextOffset}:${bucket.cursor.subscribeOffset ?? ''}` : `${dk}:init`;
  if (session.inflightDates?.has(inflightKey)) {
    return session.inflightDates.get(inflightKey);
  }
  const task = (async () => {
    const isInitialDateLoad = !bucket.loaded;
    const pageData = await fetchSubscribeCalendarPage({
      offset: isInitialDateLoad ? 0 : bucket.cursor.nextOffset,
      subscribeOffset: isInitialDateLoad ? null : bucket.cursor.subscribeOffset,
      sessionId: isInitialDateLoad ? '' : bucket.cursor.sessionId,
      targetDate: dk,
      deadline,
      identityRequest,
      accountRequest,
      accountReadJson,
      calendarRequest,
    });
    const added = applySubscribePageToBucket(session, dk, pageData);
    if (added === 0) bucket.cursor.hasMore = false;
    return { ok: true, pageData, added };
  })().finally(() => {
    session.inflightDates?.delete(inflightKey);
  });
  session.inflightDates?.set(inflightKey, task);
  return task;
}

async function loadSubscribeCalendarDateBurst(session, dk, {
  maxPages = 1,
  deadline,
  identityRequest,
  accountRequest,
  accountReadJson,
  calendarRequest,
  parallelFuture = true,
} = {}) {
  const targetPages = Math.max(1, Math.min(MAX_SUBSCRIBE_DATE_PAGES, Number(maxPages) || 1));
  if (!session.dateOrder.includes(dk)) {
    session.dateOrder.push(dk);
    session.dateOrder.sort();
  }
  const bucket = ensureSubscribeDayBucket(session, dk);
  const inflightKey = `${dk}:burst:${bucket.loaded ? bucket.cursor.nextOffset : 'init'}:${bucket.cursor.subscribeOffset ?? ''}`;
  if (session.inflightDates?.has(inflightKey)) {
    return session.inflightDates.get(inflightKey);
  }
  const task = (async () => {
    let fetchedPages = 0;
    let totalAdded = 0;
    const todayKey = session.todayKey || '';
    const isFutureDate = Boolean(todayKey && dk > todayKey);
    const isTodayDate = Boolean(todayKey && dk === todayKey);

    // 若尚未加载第 1 页，先拉第 1 页以获取初始 sessionId / nextOffset / hasMore
    if (!bucket.loaded) {
      const firstPage = await fetchSubscribeCalendarPage({
        offset: 0,
        subscribeOffset: null,
        sessionId: '',
        targetDate: dk,
        deadline,
        identityRequest,
        accountRequest,
        accountReadJson,
        calendarRequest,
      });
      totalAdded += applySubscribePageToBucket(session, dk, firstPage);
      fetchedPages += 1;
      if (!bucket.cursor.hasMore || fetchedPages >= targetPages) {
        return { ok: true, fetchedPages, added: totalAdded };
      }
    } else if (!bucket.cursor.hasMore) {
      return { ok: true, fetchedPages: 0, added: 0, skipped: true };
    }

    if ((bucket.pagesLoaded || 0) >= MAX_SUBSCRIBE_DATE_PAGES) {
      bucket.cursor.hasMore = false;
      return { ok: true, fetchedPages, added: totalAdded };
    }

    // 今日日期（=== todayKey）前 1-2 页为已上线剧集（subscribeOffset === null），上游按会话状态分页，
    // 须先串行推进直到进入待上线区（subscribeOffset !== null），之后待上线区同样支持无重复并行 24 步长拉取。
    if (parallelFuture && isTodayDate && bucket.cursor.subscribeOffset === null) {
      while (
        fetchedPages < targetPages
        && bucket.cursor.hasMore
        && bucket.cursor.subscribeOffset === null
        && (bucket.pagesLoaded || 0) < MAX_SUBSCRIBE_DATE_PAGES
        && Date.now() < deadline - 400
      ) {
        let pageData;
        try {
          pageData = await fetchSubscribeCalendarPage({
            offset: bucket.cursor.nextOffset,
            subscribeOffset: bucket.cursor.subscribeOffset,
            sessionId: bucket.cursor.sessionId,
            targetDate: dk,
            deadline,
            identityRequest,
            accountRequest,
            accountReadJson,
            calendarRequest,
          });
        } catch (error) {
          if (fetchedPages === 0) throw error;
          return { ok: true, fetchedPages, added: totalAdded };
        }
        const added = applySubscribePageToBucket(session, dk, pageData);
        totalAdded += added;
        fetchedPages += 1;
        if (added === 0) {
          bucket.cursor.hasMore = false;
          return { ok: true, fetchedPages, added: totalAdded };
        }
      }
      if (!bucket.cursor.hasMore || fetchedPages >= targetPages || (bucket.pagesLoaded || 0) >= MAX_SUBSCRIBE_DATE_PAGES) {
        if ((bucket.pagesLoaded || 0) >= MAX_SUBSCRIBE_DATE_PAGES) bucket.cursor.hasMore = false;
        return { ok: true, fetchedPages, added: totalAdded };
      }
    }

    const remainingPages = Math.min(
      targetPages - fetchedPages,
      Math.max(0, MAX_SUBSCRIBE_DATE_PAGES - (bucket.pagesLoaded || 0)),
    );
    if (remainingPages <= 0 || Date.now() >= deadline - 400) {
      return { ok: true, fetchedPages, added: totalAdded };
    }

    // 未来日期（> todayKey）及今日进入 subscribe_offset 后的待上线段在 V5 74532 下均支持无重复并行 offset（步长 24）；
    // 历史日期（< todayKey）上游为会话状态分页，保持串行。
    // 若并行页出现异常、步长偏移或重复率 >= 50%，自动平滑回退到串行 session_id 翻页。
    const canParallel = Boolean(
      parallelFuture
      && remainingPages > 1
      && bucket.cursor.nextOffset > 0
      && (isFutureDate || (isTodayDate && bucket.cursor.subscribeOffset !== null)),
    );

    if (canParallel) {
      let needsSerialFallback = false;
      let pagesLeft = remainingPages;
      const step = SUBSCRIBE_FUTURE_PAGE_SIZE;
      while (pagesLeft > 0 && bucket.cursor.hasMore && Date.now() < deadline - 400) {
        const waveSize = Math.min(SUBSCRIBE_PARALLEL_BATCH, pagesLeft);
        const baseOffset = bucket.cursor.nextOffset;
        const baseSubOffset = bucket.cursor.subscribeOffset;
        const baseSessionId = bucket.cursor.sessionId || '';
        const settled = await Promise.allSettled(
          Array.from({ length: waveSize }, (_, idx) => fetchSubscribeCalendarPage({
            offset: baseOffset + idx * step,
            subscribeOffset: baseSubOffset !== null ? baseSubOffset + idx * step : null,
            sessionId: baseSessionId,
            targetDate: dk,
            deadline,
            identityRequest,
            accountRequest,
            accountReadJson,
            calendarRequest,
          })),
        );
        for (let i = 0; i < settled.length; i += 1) {
          const entry = settled[i];
          if (entry.status !== 'fulfilled') {
            if (fetchedPages === 0 && i === 0) throw entry.reason;
            needsSerialFallback = true;
            break;
          }
          const pageData = entry.value;
          const pageIds = pageData.items.map(item => String(item.series_id));
          const overlapCount = pageIds.filter(id => bucket.itemsById.has(id)).length;
          if (pageIds.length > 0 && (overlapCount / pageIds.length) >= 0.5) {
            needsSerialFallback = true;
            break;
          }
          const reqOffset = baseOffset + i * step;
          const reqSubOffset = baseSubOffset !== null ? baseSubOffset + i * step : null;
          const added = applySubscribePageToBucket(session, dk, pageData);
          totalAdded += added;
          fetchedPages += 1;
          pagesLeft -= 1;
          if (!bucket.cursor.hasMore || added === 0) {
            bucket.cursor.hasMore = false;
            return { ok: true, fetchedPages, added: totalAdded };
          }
          if (
            i < settled.length - 1
            && (
              pageData.nextOffset !== reqOffset + step
              || (reqSubOffset !== null && pageData.subscribeOffset !== reqSubOffset + step)
            )
          ) {
            needsSerialFallback = true;
            break;
          }
        }
        if (needsSerialFallback) break;
      }
      if (!needsSerialFallback) {
        return { ok: true, fetchedPages, added: totalAdded };
      }
    }

    // 串行翻页（历史日期 / 今日 / 并行检测回退）
    while (
      fetchedPages < targetPages
      && bucket.cursor.hasMore
      && (bucket.pagesLoaded || 0) < MAX_SUBSCRIBE_DATE_PAGES
      && Date.now() < deadline - 400
    ) {
      let pageData;
      try {
        pageData = await fetchSubscribeCalendarPage({
          offset: bucket.cursor.nextOffset,
          subscribeOffset: bucket.cursor.subscribeOffset,
          sessionId: bucket.cursor.sessionId,
          targetDate: dk,
          deadline,
          identityRequest,
          accountRequest,
          accountReadJson,
          calendarRequest,
        });
      } catch (error) {
        if (fetchedPages === 0) throw error;
        break;
      }
      const added = applySubscribePageToBucket(session, dk, pageData);
      totalAdded += added;
      fetchedPages += 1;
      if (added === 0) {
        bucket.cursor.hasMore = false;
        break;
      }
    }
    return { ok: true, fetchedPages, added: totalAdded };
  })().finally(() => {
    session.inflightDates?.delete(inflightKey);
  });
  session.inflightDates?.set(inflightKey, task);
  return task;
}

async function fetchSubscribeCalendarRemainingDates(session, {
  deadline,
  identityRequest,
  accountRequest,
  accountReadJson,
  calendarRequest,
  concurrency = CALENDAR_CONCURRENCY,
  initialPagesForDate = null,
} = {}) {
  const todayKey = session.todayKey || '';
  const resolveTargetPages = (dk) => {
    if (typeof initialPagesForDate === 'function') return Math.max(1, Number(initialPagesForDate(dk, todayKey)) || 1);
    if (Number.isInteger(initialPagesForDate) && initialPagesForDate > 0) return initialPagesForDate;
    return 1;
  };
  const pendingDates = session.dateOrder.filter(dk => {
    const bucket = session.daysByKey.get(dk);
    const wanted = resolveTargetPages(dk);
    if (!bucket || !bucket.loaded) return true;
    return bucket.cursor.hasMore && (bucket.pagesLoaded || 0) < wanted;
  });
  // 优先拉取最接近今天的日期（明天、昨天、今天余页、后天……），保证即使在弱网下核心邻近日期也最先补齐
  if (todayKey && pendingDates.length > 1) {
    const toDayNum = (dk) => Math.floor(Date.parse(`${dk}T00:00:00Z`) / 86400000);
    const todayNum = toDayNum(todayKey);
    pendingDates.sort((a, b) => {
      const da = toDayNum(a) - todayNum;
      const db = toDayNum(b) - todayNum;
      const prio = (d) => (d === 1 ? 0 : d === 0 ? 1 : d === -1 ? 2 : d > 1 ? 3 + d : 20 + Math.abs(d));
      return prio(da) - prio(db) || a.localeCompare(b);
    });
  }
  const failedDates = [];
  if (pendingDates.length > 0 && deadline - Date.now() > 800) {
    let nextIdx = 0;
    const workerCount = Math.min(Math.max(1, concurrency), pendingDates.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (nextIdx < pendingDates.length) {
        if (Date.now() >= deadline - 400) {
          failedDates.push(pendingDates[nextIdx++]);
          continue;
        }
        const dk = pendingDates[nextIdx++];
        const bucket = session.daysByKey.get(dk);
        const wanted = resolveTargetPages(dk);
        const remaining = bucket?.loaded ? Math.max(0, wanted - (bucket.pagesLoaded || 0)) : wanted;
        if (remaining <= 0) continue;
        try {
          if (remaining === 1 && !bucket?.loaded) {
            await loadSubscribeCalendarDate(session, dk, {
              isMore: false,
              deadline,
              identityRequest,
              accountRequest,
              accountReadJson,
              calendarRequest,
            });
          } else {
            await loadSubscribeCalendarDateBurst(session, dk, {
              maxPages: remaining,
              deadline,
              identityRequest,
              accountRequest,
              accountReadJson,
              calendarRequest,
            });
          }
        } catch {
          failedDates.push(dk);
        }
      }
    }));
  }
  return failedDates;
}

async function fetchNewDramaCalendarViaSubscribeList({
  forceRefresh = false,
  loadMore = false,
  targetDateKey = '',
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  calendarRequest = null,
  initialPagesForDate = null,
  now = Date.now(),
} = {}) {
  const normTargetDate = normalizeCompactDateKey(targetDateKey);
  const fallbackTodayKey = shanghaiParts(now).dateKey;
  const isFresh = forceRefresh || !loadMore || !subscribeCalendarSession || subscribeCalendarSession.expires <= Date.now();
  const deadline = Date.now() + CALENDAR_LIST_TIMEOUT_MS;

  if (isFresh) {
    const first = await fetchSubscribeCalendarPage({
      offset: 0,
      subscribeOffset: null,
      sessionId: '',
      targetDate: '',
      deadline,
      identityRequest,
      accountRequest,
      accountReadJson,
      calendarRequest,
    });
    const session = createSubscribeCalendarSessionFromFirst(first, { fallbackTodayKey, normTargetDate });
    const failedDates = await fetchSubscribeCalendarRemainingDates(session, {
      deadline,
      identityRequest,
      accountRequest,
      accountReadJson,
      calendarRequest,
      concurrency: CALENDAR_CONCURRENCY,
      initialPagesForDate,
    });

    subscribeCalendarSession = session;
    const allUpcoming = [];
    for (const bucket of session.daysByKey.values()) {
      for (const item of bucket.itemsById.values()) {
        if (item.upcoming) allUpcoming.push(item);
      }
    }
    if (allUpcoming.length > 0 && typeof calendarRequest !== 'function') {
      warmUpcomingSearchCache(allUpcoming);
    }
    return buildSubscribeCalendarPayload(session, { now, failedDates });
  }

  const session = subscribeCalendarSession;
  session.expires = Date.now() + CALENDAR_SESSION_TTL_MS;
  const targets = [];
  if (normTargetDate) {
    if (!session.dateOrder.includes(normTargetDate)) {
      session.dateOrder.push(normTargetDate);
      session.dateOrder.sort();
    }
    const bucket = ensureSubscribeDayBucket(session, normTargetDate);
    if (!bucket.loaded || bucket.cursor.hasMore) targets.push(normTargetDate);
  } else {
    const todayKey = session.todayKey || fallbackTodayKey;
    const candidates = [...session.dateOrder].filter(dk => {
      const b = session.daysByKey.get(dk);
      return !b || !b.loaded || b.cursor.hasMore;
    });
    candidates.sort((a, b) => {
      const rankOf = (dk) => (dk === todayKey ? 0 : dk > todayKey ? 1 : 2);
      return rankOf(a) - rankOf(b) || a.localeCompare(b);
    });
    targets.push(...candidates.slice(0, 4));
  }

  if (!targets.length) {
    return buildSubscribeCalendarPayload(session, { now });
  }

  const failedDates = [];
  let anySucceeded = false;
  await Promise.all(targets.map(async (dk) => {
    const bucket = ensureSubscribeDayBucket(session, dk);
    const isMore = bucket.loaded;
    try {
      await loadSubscribeCalendarDate(session, dk, {
        isMore,
        deadline,
        identityRequest,
        accountRequest,
        accountReadJson,
        calendarRequest,
      });
      anySucceeded = true;
    } catch {
      failedDates.push(dk);
    }
  }));

  if (anySucceeded) session.round += 1;
  const partialErrorOverride = !anySucceeded
    ? '部分数据加载失败，未能加载更多排期，请重试。'
    : '';
  return buildSubscribeCalendarPayload(session, { now, failedDates, partialErrorOverride });
}

function mergeCalendarRecord({ id, releasedItem = null, subscribeItem = null, webUpcomingItem = null, detail = null }) {
  const hasReleased = Boolean(releasedItem) || Boolean(subscribeItem && subscribeItem.upcoming === false);
  const upcoming = !hasReleased;
  const pickText = (...values) => {
    for (const v of values) {
      const s = cleanTitle(v);
      if (s) return s;
    }
    return '';
  };
  const pickTags = (...lists) => {
    for (const list of lists) {
      if (Array.isArray(list) && list.length > 0) return list;
    }
    return [];
  };
  const maxInt = (...values) => {
    let best = 0;
    for (const v of values) {
      const n = Number(v) || 0;
      if (n > best) best = n;
    }
    return best;
  };
  const pickRating = (...values) => {
    for (const v of values) {
      if (v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) > 0) return Number(v);
    }
    return null;
  };

  const title = pickText(
    releasedItem?.series_title,
    subscribeItem?.series_title,
    webUpcomingItem?.series_title,
    detail?.series_title,
  );
  if (!title) return null;

  const cover = releasedItem?.cover || subscribeItem?.cover || webUpcomingItem?.cover || detail?.cover || '';
  const description = pickText(
    releasedItem?.description,
    subscribeItem?.description,
    detail?.description,
    webUpcomingItem?.description,
  );
  const tags = pickTags(releasedItem?.tags, subscribeItem?.tags, webUpcomingItem?.tags, detail?.tags);
  const rating = pickRating(releasedItem?.rating, subscribeItem?.rating, webUpcomingItem?.rating, detail?.rating);
  const heat = pickText(releasedItem?.heat, subscribeItem?.heat, webUpcomingItem?.heat);
  const expectText = pickText(subscribeItem?.expect_text, webUpcomingItem?.expect_text, releasedItem?.expect_text);
  const playCount = maxInt(releasedItem?.play_count, subscribeItem?.play_count, detail?.play_count);
  const favCount = maxInt(releasedItem?.favorite_count, subscribeItem?.favorite_count, webUpcomingItem?.favorite_count, detail?.favorite_count);
  const likeCount = maxInt(releasedItem?.like_count, subscribeItem?.like_count);
  const epCount = upcoming ? 0 : maxInt(releasedItem?.episode_count, subscribeItem?.episode_count, detail?.episode_count);
  const reservationText = pickText(subscribeItem?.reservation_text, webUpcomingItem?.reservation_text, releasedItem?.reservation_text);
  const scheduleText = pickText(subscribeItem?.schedule_text, webUpcomingItem?.schedule_text, releasedItem?.schedule_text);
  const reservationId = subscribeItem?.reservation_id || webUpcomingItem?.reservation_id || id;
  const seasonBadge = releasedItem?.season_badge || subscribeItem?.season_badge || '';
  const previewBadge = upcoming ? (subscribeItem?.preview_badge || webUpcomingItem?.preview_badge || '预告') : '';
  const contentType = String(
    releasedItem?.content_type
      || subscribeItem?.content_type
      || webUpcomingItem?.content_type
      || (upcoming ? '1007' : '1'),
  );

  return {
    series_id: id,
    reservation_id: reservationId,
    series_title: title,
    cover,
    episode_count: epCount,
    description,
    tags,
    ...(rating !== null ? { rating } : {}),
    ...(heat ? { heat } : {}),
    ...(expectText ? { expect_text: expectText } : {}),
    ...(playCount > 0 ? { play_count: playCount } : {}),
    ...(favCount > 0 ? { favorite_count: favCount } : {}),
    ...(likeCount > 0 ? { like_count: likeCount } : {}),
    ...(reservationText ? { reservation_text: reservationText } : {}),
    ...(scheduleText ? { schedule_text: scheduleText } : {}),
    ...(seasonBadge ? { season_badge: seasonBadge } : {}),
    ...(previewBadge ? { preview_badge: previewBadge } : {}),
    ...(releasedItem?.released_today === true ? { released_today: true } : {}),
    reserved: Boolean(subscribeItem?.reserved),
    upcoming,
    content_type: contentType,
    source: 'hongguo',
    url: `${SITE}/detail?series_id=${id}`,
  };
}

function buildFusedCalendarPayload(session, {
  now,
  failedScopes = [],
  failedCount = 0,
  partialErrorOverride = '',
  stage = 'complete',
  syncing = false,
  suppressUndatedReleased = false,
} = {}) {
  const todayKey = session.subscribeSession?.todayKey || shanghaiParts(now).dateKey;
  const tomorrowKey = shiftDateKey(todayKey, 1);
  const minPastKey = shiftDateKey(todayKey, -7);

  const dayBuckets = new Map();
  const unscheduled = [];
  const undatedReleased = [];

  const ensureBucket = (dateKey, meta = null) => {
    if (!dayBuckets.has(dateKey)) {
      const info = meta || dateKeyMeta(dateKey, todayKey, tomorrowKey);
      dayBuckets.set(dateKey, {
        dateKey: info.dateKey,
        md: info.md,
        weekday: info.weekday,
        isToday: info.isToday,
        isTomorrow: info.isTomorrow,
        isFuture: info.isFuture,
        items: [],
      });
    }
    return dayBuckets.get(dateKey);
  };

  // 先建立官方 15 天日历骨架，并收集官方日历中每部剧对应的记录与日期
  const subscribeById = new Map();
  const subscribeDateById = new Map();
  if (session.subscribeSession) {
    for (const dk of session.subscribeSession.dateOrder) {
      ensureBucket(dk);
    }
    for (const [dk, bucket] of session.subscribeSession.daysByKey.entries()) {
      ensureBucket(dk);
      for (const [id, item] of bucket.itemsById.entries()) {
        const prev = subscribeById.get(id);
        if (!prev || (prev.upcoming && !item.upcoming)) {
          subscribeById.set(id, item);
          subscribeDateById.set(id, item.date_key || dk);
        }
      }
    }
  }

  const officialReleasedDates = new Set();
  if (session.subscribeSession) {
    for (const [dk, bucket] of session.subscribeSession.daysByKey.entries()) {
      for (const item of bucket.itemsById.values()) {
        if (item && item.upcoming === false) {
          officialReleasedDates.add(item.date_key || dk);
          break;
        }
      }
    }
  }
  const allIds = new Set([
    ...session.releasedById.keys(),
    ...subscribeById.keys(),
    ...session.webUpcomingById.keys(),
  ]);

  for (const id of allIds) {
    const releasedItem = session.releasedById.get(id) || null;
    const subscribeItem = subscribeById.get(id) || null;
    const subscribeDateKey = subscribeDateById.get(id) || '';
    const webUpcomingItem = session.webUpcomingById.get(id) || null;
    const detail = session.detailMap.get(id) || null;

    // #317 修复：当官方上新日历已为对应日期返回官方已上线剧集时，过滤掉 landpage 未入选且无「今日上新」角标的
    // 批量 UGC 漫剧/AI 剧（content_type !== '1'），避免「今日上新」飙到 650+ 部失真；官方日历缺失时仍保留回退。
    if (releasedItem && !subscribeItem && !webUpcomingItem && String(releasedItem.content_type || '1') !== '1' && releasedItem.released_today !== true) {
      const candidateTs = detail?.first_online_time || detail?.schedule_publish_time || 0;
      const candidateDateKey = candidateTs > 0 ? shanghaiParts(candidateTs).dateKey : '';
      if (candidateDateKey && officialReleasedDates.has(candidateDateKey)) {
        continue;
      }
    }

    const merged = mergeCalendarRecord({ id, releasedItem, subscribeItem, webUpcomingItem, detail });
    if (!merged) continue;

    if (!merged.upcoming) {
      const ts = detail?.first_online_time || subscribeItem?.publish_at || detail?.schedule_publish_time || 0;
      if (ts > 0) {
        const parts = shanghaiParts(ts);
        if (parts.dateKey < minPastKey && !subscribeDateKey) continue;
        merged.publish_at = ts;
        merged.publish_time_text = `${parts.md} ${parts.hm}`;
        merged.date_key = parts.dateKey;
        ensureBucket(parts.dateKey, {
          dateKey: parts.dateKey,
          md: parts.md,
          weekday: parts.weekday,
          isToday: parts.dateKey === todayKey,
          isTomorrow: parts.dateKey === tomorrowKey,
          isFuture: parts.dateKey > todayKey,
        }).items.push(merged);
      } else if (subscribeDateKey) {
        merged.date_key = subscribeDateKey;
        if (subscribeItem?.publish_time_text) merged.publish_time_text = subscribeItem.publish_time_text;
        ensureBucket(subscribeDateKey).items.push(merged);
      } else if (merged.released_today === true) {
        merged.date_key = todayKey;
        ensureBucket(todayKey).items.push(merged);
      } else if (!suppressUndatedReleased) {
        undatedReleased.push(merged);
      }
    } else {
      const ts = subscribeItem?.publish_at || detail?.schedule_publish_time || 0;
      if (ts > 0) {
        const parts = shanghaiParts(ts);
        if (parts.dateKey >= todayKey) {
          merged.publish_at = ts;
          merged.publish_time_text = `${parts.md} ${parts.hm}`;
          merged.date_key = parts.dateKey;
          ensureBucket(parts.dateKey, {
            dateKey: parts.dateKey,
            md: parts.md,
            weekday: parts.weekday,
            isToday: parts.dateKey === todayKey,
            isTomorrow: parts.dateKey === tomorrowKey,
            isFuture: parts.dateKey > todayKey,
          }).items.push(merged);
        } else if (subscribeDateKey && subscribeDateKey >= todayKey) {
          merged.date_key = subscribeDateKey;
          if (subscribeItem?.publish_time_text) merged.publish_time_text = subscribeItem.publish_time_text;
          ensureBucket(subscribeDateKey).items.push(merged);
        } else {
          unscheduled.push(merged);
        }
      } else if (subscribeDateKey && subscribeDateKey >= todayKey) {
        merged.date_key = subscribeDateKey;
        if (subscribeItem?.publish_time_text) merged.publish_time_text = subscribeItem.publish_time_text;
        ensureBucket(subscribeDateKey).items.push(merged);
      } else {
        const fallbackDateKey = parseScheduleTextDateKey(merged.schedule_text, todayKey);
        if (fallbackDateKey && fallbackDateKey >= todayKey) {
          const meta = dateKeyMeta(fallbackDateKey, todayKey, tomorrowKey);
          merged.date_key = fallbackDateKey;
          merged.publish_time_text = meta.md;
          ensureBucket(fallbackDateKey, meta).items.push(merged);
        } else {
          unscheduled.push(merged);
        }
      }
    }
  }

  let totalLoaded = unscheduled.length + undatedReleased.length;
  let anySubscribeHasMore = false;
  const days = [...dayBuckets.values()]
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey))
    .map(day => {
      day.items.sort(compareCalendarDayItems);
      const subBucket = session.subscribeSession?.daysByKey.get(day.dateKey);
      const dayHasMore = Boolean(subBucket?.cursor?.hasMore);
      if (dayHasMore) anySubscribeHasMore = true;
      day.count = day.items.length;
      day.hasMore = dayHasMore;
      day.loaded = !syncing || Boolean(subBucket?.loaded) || day.items.length > 0;
      day.synced = !syncing;
      totalLoaded += day.count;
      return day;
    });

  const hasMore = anySubscribeHasMore || (session.releasedCursors.size > 0 && session.round < MAX_CALENDAR_ROUNDS);
  const partial = failedScopes.length > 0 || Boolean(partialErrorOverride);
  return {
    success: true,
    todayKey,
    days,
    unscheduled,
    undatedReleased,
    hasMore,
    partial,
    partialError: partial ? partialErrorOverride : '',
    failedScopes,
    failedCount,
    totalLoaded,
    calendarSource: 'hybrid',
    stage,
    syncing: Boolean(syncing),
    calendarGeneration: session.generation || 0,
  };
}

async function fetchNewDramaCalendarFused({
  forceRefresh = false,
  loadMore = false,
  targetDateKey = '',
  progressive = false,
  onUpdate = null,
  parallelOffsets = true,
  subscribeInitialPages = null,
  subscribeBurstPages = null,
  request = defaultMetadataRequest,
  fallbackEnabled = request === defaultMetadataRequest,
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  multiDetailLoader = fetchMultiDetailMap,
  calendarRequest = null,
  ssrRequest = null,
  now = Date.now(),
} = {}) {
  const normTargetDate = normalizeCompactDateKey(targetDateKey);
  const fallbackTodayKey = shanghaiParts(now).dateKey;
  const isFresh = forceRefresh || !loadMore || !fusedCalendarSession || fusedCalendarSession.expires <= Date.now();
  const listDeadline = Date.now() + CALENDAR_LIST_TIMEOUT_MS;
  const useProgressive = Boolean(isFresh && progressive && typeof onUpdate === 'function');
  const isLiveCalendar = typeof calendarRequest !== 'function';
  const resolveSubscribeInitialPages = (dk, tKey) => {
    if (typeof subscribeInitialPages === 'function') return subscribeInitialPages(dk, tKey);
    if (Number.isInteger(subscribeInitialPages) && subscribeInitialPages > 0) return subscribeInitialPages;
    if (!isLiveCalendar) return 1;
    if (tKey && dk > tKey) return SUBSCRIBE_FUTURE_INITIAL_PAGES;
    if (tKey && dk === tKey) return SUBSCRIBE_TODAY_INITIAL_PAGES;
    return SUBSCRIBE_PAST_INITIAL_PAGES;
  };
  const effectiveBurstPages = Number.isInteger(subscribeBurstPages) && subscribeBurstPages > 0
    ? subscribeBurstPages
    : (isLiveCalendar ? SUBSCRIBE_BURST_PAGES : 1);

  let session;
  let gen;
  if (isFresh) {
    gen = ++fusedCalendarGeneration;
    session = {
      generation: gen,
      expires: Date.now() + CALENDAR_SESSION_TTL_MS,
      round: 0,
      phase2Completed: false,
      releasedById: new Map(),
      releasedCursors: new Map(CALENDAR_RELEASED_SOURCES.map(src => [src.key, { offset: 0, sessionId: '', page: 1 }])),
      detailMap: new Map(),
      subscribeSession: null,
      webUpcomingById: new Map(),
      lastFailedScopes: [],
      lastFailedCount: 0,
      lastPartialError: '',
    };
    fusedCalendarSession = session;
    subscribeCalendarSession = null;
    if (forceRefresh) calendarCache = null;
  } else {
    session = fusedCalendarSession;
    gen = session.generation;
    session.expires = Date.now() + CALENDAR_SESSION_TTL_MS;
    if (session.round >= MAX_CALENDAR_ROUNDS && session.releasedCursors.size === 0 && !normTargetDate) {
      return buildFusedCalendarPayload(session, { now, stage: 'complete', syncing: !session.phase2Completed });
    }
  }

  const isCurrentGeneration = () => gen === fusedCalendarGeneration && fusedCalendarSession === session;

  const sharedIdentity = await Promise.resolve()
    .then(() => identityRequest(accountRequest))
    .catch(() => null);
  const effectiveIdentityRequest = sharedIdentity
    ? async () => sharedIdentity
    : identityRequest;

  const ingestReleasedRecords = (records) => {
    for (const record of records) {
      const row = record.row;
      const id = String(row?.series_id ?? '');
      if (!/^\d{6,30}$/.test(id)) continue;
      const card = toRecommendationCard(row, record.genre || 'short_play');
      if (!card) continue;
      const existing = session.releasedById.get(id);
      session.releasedById.set(id, existing ? { ...existing, ...card, upcoming: false } : { ...card, upcoming: false });
    }
  };

  const warmUpcomingFromData = (data) => {
    if (request !== defaultMetadataRequest || typeof calendarRequest === 'function') return;
    const upcomingCards = [];
    for (const day of data.days) {
      for (const item of day.items) {
        if (item?.upcoming === true) upcomingCards.push(item);
      }
    }
    for (const item of data.unscheduled) {
      if (item?.upcoming === true) upcomingCards.push(item);
    }
    if (upcomingCards.length > 0) warmUpcomingSearchCache(upcomingCards);
  };

  const commitCalendarCache = (data) => {
    if (!isCurrentGeneration()) return;
    if (!data.partial && (data.days.length > 0 || data.unscheduled.length > 0 || data.undatedReleased.length > 0)) {
      calendarCache = { expires: Date.now() + CACHE_TTL_MS, data };
    } else if (data.partial) {
      calendarCache = null;
    }
  };

  const emitUpdateSafe = (payload) => {
    if (!isCurrentGeneration() || typeof onUpdate !== 'function') return;
    try { onUpdate(payload); } catch {}
  };

  // 非新鲜请求且指定了具体日期：仅对该日期做多页突发拉取（未来日并行多页，历史日串行多页），
  // 若该日已加载完且无更多分页则直接返回当前稳定结果，绝不触发全量重拉或扰动其他日期计数。
  if (!isFresh && normTargetDate && session.subscribeSession) {
    const subBucket = session.subscribeSession.daysByKey.get(normTargetDate);
    if (subBucket && subBucket.loaded && !subBucket.cursor.hasMore) {
      return buildFusedCalendarPayload(session, {
        now,
        failedScopes: session.lastFailedScopes || [],
        failedCount: session.lastFailedCount || 0,
        partialErrorOverride: session.lastPartialError || '',
        stage: session.phase2Completed ? 'complete' : 'initial',
        syncing: !session.phase2Completed,
        suppressUndatedReleased: !session.phase2Completed,
      });
    }
    if (!subBucket || !subBucket.loaded || subBucket.cursor.hasMore) {
      try {
        await loadSubscribeCalendarDateBurst(session.subscribeSession, normTargetDate, {
          maxPages: !subBucket?.loaded
            ? resolveSubscribeInitialPages(normTargetDate, session.subscribeSession.todayKey || fallbackTodayKey)
            : effectiveBurstPages,
          deadline: listDeadline,
          identityRequest: effectiveIdentityRequest,
          accountRequest,
          accountReadJson,
          calendarRequest,
        });
        const updated = buildFusedCalendarPayload(session, {
          now,
          failedScopes: session.lastFailedScopes || [],
          failedCount: session.lastFailedCount || 0,
          partialErrorOverride: session.lastPartialError || '',
          stage: session.phase2Completed ? 'complete' : 'initial',
          syncing: !session.phase2Completed,
          suppressUndatedReleased: !session.phase2Completed,
        });
        if (session.phase2Completed) {
          warmUpcomingFromData(updated);
          commitCalendarCache(updated);
        }
        return updated;
      } catch {
        return buildFusedCalendarPayload(session, {
          now,
          failedScopes: [...new Set([...(session.lastFailedScopes || []), 'upcoming'])],
          failedCount: (session.lastFailedCount || 0) + 1,
          partialErrorOverride: '部分数据加载失败，未能加载更多排期，请重试。',
          stage: session.phase2Completed ? 'complete' : 'initial',
          syncing: !session.phase2Completed,
          suppressUndatedReleased: !session.phase2Completed,
        });
      }
    }
  }

  const todayKey = session.subscribeSession?.todayKey || fallbackTodayKey;
  const shouldFetchReleased = isFresh || (!normTargetDate || normTargetDate <= todayKey);
  const activeReleasedSources = shouldFetchReleased
    ? CALENDAR_RELEASED_SOURCES.filter(src => session.releasedCursors.has(src.key))
    : [];

  const pipelineDetails = multiDetailLoader === fetchMultiDetailMap && request === defaultMetadataRequest;
  const pipelinedIds = new Set();
  const detailTasks = [];
  let detailFailed = false;
  let detailFailedCount = 0;

  const enqueueDetailBatch = (ids, targetQueue = detailTasks) => {
    const fresh = ids.filter(id => !session.detailMap.has(id) && !pipelinedIds.has(id));
    if (!fresh.length) return null;
    for (const id of fresh) pipelinedIds.add(id);
    const stats = { totalChunks: 0, failedChunks: 0, error: null };
    const p = Promise.resolve()
      .then(() => multiDetailLoader(fresh, {
        timeoutMs: CALENDAR_DETAIL_TIMEOUT_MS,
        identityRequest: effectiveIdentityRequest,
        accountRequest,
        accountReadJson,
        stats,
      }))
      .then((fetched) => {
        if (fetched instanceof Map) {
          for (const [id, info] of fetched.entries()) session.detailMap.set(id, info);
        }
        if (stats.failedChunks > 0 && targetQueue === detailTasks) {
          detailFailed = true;
          detailFailedCount += stats.failedChunks;
        }
      })
      .catch(() => {
        if (targetQueue === detailTasks) {
          detailFailed = true;
          detailFailedCount += Math.max(1, stats.failedChunks);
        }
      });
    if (Array.isArray(targetQueue)) targetQueue.push(p);
    return p;
  };

  // 补充通道 C：官网 SSR 新剧预约榜（补充 15 天窗口之外的远期排期与待定档预约剧）
  // 在渐进模式下彻底移出主 Promise.all，作为后台独立补丁完成后合入，绝不阻断首屏或 Phase 2。
  const shouldRunWebUpcoming = isFresh && (typeof ssrRequest === 'function' || request === defaultMetadataRequest);
  const startBackgroundSsr = () => {
    if (!shouldRunWebUpcoming) return Promise.resolve({ ok: true, count: 0, skipped: true });
    return loadAllWebReservationRankItems({
      forceRefresh,
      deadline: Math.min(listDeadline, Date.now() + WEB_RANK_TOTAL_TIMEOUT_MS),
      ...(typeof ssrRequest === 'function' ? { ssrRequest } : {}),
    })
      .then(async (items) => {
        if (!isCurrentGeneration()) return { ok: true, count: 0, stale: true };
        const ids = [];
        for (const item of items) {
          if (!item?.series_id || !item.upcoming) continue;
          session.webUpcomingById.set(String(item.series_id), item);
          ids.push(String(item.series_id));
        }
        if (ids.length > 0) {
          const detailPromise = enqueueDetailBatch(ids, null);
          if (detailPromise) await detailPromise;
        }
        if (useProgressive && session.phase2Completed && isCurrentGeneration() && ids.length > 0) {
          const patched = buildFusedCalendarPayload(session, {
            now,
            failedScopes: session.lastFailedScopes || [],
            failedCount: session.lastFailedCount || 0,
            partialErrorOverride: session.lastPartialError || '',
            stage: 'complete',
            syncing: false,
            suppressUndatedReleased: false,
          });
          warmUpcomingFromData(patched);
          commitCalendarCache(patched);
          emitUpdateSafe({ ...patched, ssrPatched: true });
        }
        return { ok: true, count: ids.length };
      })
      .catch(() => ({ ok: false, count: 0 }));
  };

  // ==================== 渐进模式（Phase 1 <1s 秒开首屏 + Phase 2 后台全量无损补齐） ====================
  if (useProgressive) {
    const shortPlaySource = activeReleasedSources.find(src => src.key === 'land:short_play:online_time') || activeReleasedSources[0] || null;

    const fetchSourceTask = (src, preloadedPage0 = null) => fetchCalendarSourcePages(
      src,
      session.releasedCursors.get(src.key),
      {
        maxPages: src.initialPages,
        deadline: listDeadline,
        request,
        fallbackEnabled,
        identityRequest: effectiveIdentityRequest,
        accountRequest,
        accountReadJson,
        identity: sharedIdentity,
        parallelOffsets,
        preloadedPage0,
        onPageRows: pipelineDetails
          ? (pageRecords) => {
              const ids = pageRecords
                .map(rec => String(rec?.row?.series_id ?? '').trim())
                .filter(id => /^\d{6,30}$/.test(id));
              if (ids.length) enqueueDetailBatch(ids);
            }
          : null,
      },
    );

    // Phase 1 仅并发 2 个首屏关键请求（零带宽/连接竞争，确保 <1s 秒出内容）：
    // 1) subscribe/list DEFAULT -> 15 天日历骨架 + 今日官方排期（含今日待上线）
    // 2) landpage short_play:online_time (offset=0) -> 今日首批真人新剧（凭 released_today 角标直接归入今日）
    const todayPriorityKeys = new Set(['land:comic_series:online_time', 'land:ai_series:online_time']);
    const subFirstPromise = fetchSubscribeCalendarPage({
      offset: 0,
      subscribeOffset: null,
      sessionId: '',
      targetDate: '',
      deadline: listDeadline,
      identityRequest: effectiveIdentityRequest,
      accountRequest,
      accountReadJson,
      calendarRequest,
    }).then(
      value => ({ status: 'fulfilled', value }),
      reason => ({ status: 'rejected', reason }),
    );
    const shortPlayFirstPromise = shortPlaySource
      ? fetchLandpageSlice(shortPlaySource.genre, {
          sort: shortPlaySource.sort,
          limit: shortPlaySource.limit,
          cursor: null,
          deadline: listDeadline,
          request,
          identity: sharedIdentity,
        }).then(
          value => ({ status: 'fulfilled', value }),
          reason => ({ status: 'rejected', reason }),
        )
      : Promise.resolve({ status: 'fulfilled', value: null });

    // 首路成功到达后，给另一路最多 120ms 合并窗口：既通常一次带齐「15天骨架 + 今日77部」，又防止慢路拖过 1s。
    const PHASE1_COALESCE_MS = 120;
    let subFirstSettled = null;
    let shortPlayFirstSettled = null;
    const waitSub = subFirstPromise.then((res) => { subFirstSettled = res; return { which: 'sub', res }; });
    const waitShortPlay = shortPlayFirstPromise.then((res) => { shortPlayFirstSettled = res; return { which: 'shortPlay', res }; });

    const firstDone = await Promise.race([waitSub, waitShortPlay]);
    const firstSucceeded = firstDone.res.status === 'fulfilled' && Boolean(firstDone.res.value);
    const otherWait = firstDone.which === 'sub' ? waitShortPlay : waitSub;
    if (firstSucceeded) {
      let timer = null;
      await Promise.race([
        otherWait,
        new Promise((resolve) => { timer = setTimeout(resolve, PHASE1_COALESCE_MS); }),
      ]);
      if (timer) clearTimeout(timer);
    } else {
      await otherWait;
    }

    const applySubFirst = (settled) => {
      if (!settled || settled.status !== 'fulfilled' || !settled.value) return false;
      if (!session.subscribeSession) {
        session.subscribeSession = createSubscribeCalendarSessionFromFirst(settled.value, {
          fallbackTodayKey,
          normTargetDate,
        });
        subscribeCalendarSession = session.subscribeSession;
      }
      return true;
    };

    let preloadedShortPlayPage0 = null;
    const applyShortPlayFirst = (settled) => {
      if (!shortPlaySource || !settled || settled.status !== 'fulfilled' || !settled.value) return false;
      if (!preloadedShortPlayPage0) {
        preloadedShortPlayPage0 = settled.value;
        const page0Records = preloadedShortPlayPage0.rows.map(row => ({
          kind: 'released',
          genre: shortPlaySource.genre,
          row,
        }));
        ingestReleasedRecords(page0Records);
        if (pipelineDetails) {
          const ids = page0Records
            .map(rec => String(rec?.row?.series_id ?? '').trim())
            .filter(id => /^\d{6,30}$/.test(id));
          if (ids.length) enqueueDetailBatch(ids);
        }
      }
      return true;
    };

    const subFirstOkNow = applySubFirst(subFirstSettled);
    const shortPlayFirstOkNow = applyShortPlayFirst(shortPlayFirstSettled);

    const runPhase2 = async () => {
      try {
        // 官网 SSR 在 Phase 2 启动（独立主机，非阻塞不进主 Promise.all）
        const webUpcomingPromise = startBackgroundSsr();
        session.ssrPromise = webUpcomingPromise;

        // 通道 A：其余 5 路与 short_play 尾页 [100,200,300] 全部并发启动（多页源走并发 offset，异常自动回退串行 session_id）
        const todayPriorityTasks = [];
        const releasedPromise = Promise.all(activeReleasedSources.map(async (src) => {
          if (shortPlaySource && src.key === shortPlaySource.key) {
            const finalShortPlay = shortPlayFirstSettled || await shortPlayFirstPromise;
            if (!applyShortPlayFirst(finalShortPlay)) {
              return {
                source: src,
                ok: false,
                rows: [],
                nextCursor: session.releasedCursors.get(src.key),
                error: finalShortPlay?.reason || appError('App 新剧推荐暂不可用', 'APP_NETWORK'),
                timedOut: false,
              };
            }
            return fetchSourceTask(src, preloadedShortPlayPage0);
          }
          const task = fetchSourceTask(src, null);
          if (todayPriorityKeys.has(src.key)) todayPriorityTasks.push(task);
          return task;
        }));

        // 今日 480 部早鸟推送：当 short_play p1 + comic + ai 及其对应 multi-detail 先于全量 Phase 2 就绪时，提前推送一次完整今日列表
        if (todayPriorityTasks.length > 0 && pipelineDetails) {
          void Promise.allSettled([
            shortPlayFirstPromise,
            subFirstPromise,
            ...todayPriorityTasks,
          ]).then(async () => {
            if (!isCurrentGeneration() || session.phase2Completed) return;
            applySubFirst(subFirstSettled);
            applyShortPlayFirst(shortPlayFirstSettled);
            for (const p of todayPriorityTasks) {
              const r = await p.catch(() => null);
              if (r?.ok && Array.isArray(r.rows)) ingestReleasedRecords(r.rows);
            }
            if (detailTasks.length > 0) await Promise.all([...detailTasks]);
            if (!isCurrentGeneration() || session.phase2Completed) return;
            const midData = buildFusedCalendarPayload(session, {
              now,
              failedScopes: [],
              failedCount: 0,
              partialErrorOverride: '',
              stage: 'today',
              syncing: true,
              suppressUndatedReleased: true,
            });
            emitUpdateSafe(midData);
          }).catch(() => {});
        }

        // 通道 B：若 subFirst 在 Phase 1 仍在途则等待它完成后并发拉齐其余 14 天
        const remainingSubscribePromise = (async () => {
          const finalSub = subFirstSettled || await subFirstPromise;
          if (!applySubFirst(finalSub) || !session.subscribeSession) {
            return { hardFailed: true, error: finalSub?.reason || null, failedDates: [] };
          }
          const failedDates = await fetchSubscribeCalendarRemainingDates(session.subscribeSession, {
            deadline: listDeadline,
            identityRequest: effectiveIdentityRequest,
            accountRequest,
            accountReadJson,
            calendarRequest,
            concurrency: CALENDAR_CONCURRENCY,
            initialPagesForDate: resolveSubscribeInitialPages,
          });
          return { hardFailed: false, error: null, failedDates };
        })();

        const [releasedResults, subOutcome] = await Promise.all([
          releasedPromise,
          remainingSubscribePromise,
        ]);
        const subscribeHardFailed = subOutcome.hardFailed;
        const subscribeFailedDates = subOutcome.failedDates;
        const subFirstError = subOutcome.error;

        if (!isCurrentGeneration()) return null;

        let releasedSucceeded = false;
        let releasedFailed = 0;
        let failedCount = 0;
        let firstError = subFirstError || null;

        for (const res of releasedResults) {
          if (!res.ok) {
            firstError ||= res.error;
            releasedFailed += 1;
            failedCount += 1;
            continue;
          }
          releasedSucceeded = true;
          if (res.partialError || res.timedOut) {
            releasedFailed += 1;
            failedCount += 1;
          }
          if (res.nextCursor === null) session.releasedCursors.delete(res.source.key);
          else session.releasedCursors.set(res.source.key, res.nextCursor);
          ingestReleasedRecords(res.rows);
        }

        const subscribeSucceeded = !subscribeHardFailed;
        const subscribePartialFailed = subscribeFailedDates.length > 0;
        if (subscribeHardFailed) {
          failedCount += 1;
        } else if (subscribePartialFailed) {
          failedCount += subscribeFailedDates.length;
        }

        if (detailTasks.length > 0) {
          await Promise.all(detailTasks);
          failedCount += detailFailedCount;
        }

        const idsNeedingDetail = [...session.releasedById.keys()]
          .filter(id => !session.detailMap.has(id) && !pipelinedIds.has(id));
        const uniqueNeedingDetail = [...new Set(idsNeedingDetail)];
        if (uniqueNeedingDetail.length > 0) {
          const detailStats = { totalChunks: 0, failedChunks: 0, error: null };
          try {
            const fetched = await multiDetailLoader(uniqueNeedingDetail, {
              timeoutMs: CALENDAR_DETAIL_TIMEOUT_MS,
              identityRequest: effectiveIdentityRequest,
              accountRequest,
              accountReadJson,
              stats: detailStats,
            });
            if (fetched instanceof Map) {
              for (const [id, info] of fetched.entries()) session.detailMap.set(id, info);
            }
            if (detailStats.failedChunks > 0) {
              detailFailed = true;
              failedCount += detailStats.failedChunks;
            }
          } catch {
            detailFailed = true;
            failedCount += Math.max(1, detailStats.failedChunks);
          }
        }

        if (!isCurrentGeneration()) return null;

        const anyChannelSucceeded = releasedSucceeded || subscribeSucceeded || session.webUpcomingById.size > 0;
        if (!anyChannelSucceeded) {
          fusedCalendarSession = null;
          throw firstError || appError('上新日历暂不可用');
        }

        session.round += 1;
        session.phase2Completed = true;

        const failedScopes = [];
        if (releasedFailed > 0) failedScopes.push('released');
        if (subscribeHardFailed || subscribePartialFailed) failedScopes.push('upcoming');
        if (detailFailed) failedScopes.push('details');

        let partialErrorOverride = '';
        if (failedScopes.length > 0) {
          if (releasedFailed >= CALENDAR_RELEASED_TOTAL && subscribeSucceeded) {
            partialErrorOverride = '部分数据加载失败：全量最新上新源暂不可用，当前仅展示官方精选排期，请重试。';
          } else if (subscribeHardFailed && releasedSucceeded) {
            partialErrorOverride = '部分数据加载失败：官方预约日历暂不可用，未来日期可能不完整，请重试。';
          } else {
            partialErrorOverride = resolveCalendarPartialError({
              releasedFailed,
              upcomingFailed: subscribeHardFailed ? CALENDAR_UPCOMING_TOTAL : (subscribePartialFailed ? 1 : 0),
              detailFailed,
            });
          }
        }

        session.lastFailedScopes = failedScopes;
        session.lastFailedCount = failedCount;
        session.lastPartialError = partialErrorOverride;

        const fullData = buildFusedCalendarPayload(session, {
          now,
          failedScopes,
          failedCount,
          partialErrorOverride,
          stage: 'complete',
          syncing: false,
          suppressUndatedReleased: false,
        });

        warmUpcomingFromData(fullData);
        commitCalendarCache(fullData);
        return fullData;
      } catch (err) {
        if (isCurrentGeneration()) {
          session.phase2Completed = true;
        }
        throw err;
      }
    };

    if (subFirstOkNow || shortPlayFirstOkNow) {
      const phase1Data = buildFusedCalendarPayload(session, {
        now,
        failedScopes: [],
        failedCount: 0,
        partialErrorOverride: '',
        stage: 'initial',
        syncing: true,
        suppressUndatedReleased: true,
      });
      const phase2Promise = runPhase2()
        .then((fullData) => {
          if (fullData) emitUpdateSafe(fullData);
          return fullData;
        })
        .catch(() => {
          // Phase 1 已出首屏，Phase 2 异常时降级保留当前已展示数据并解除同步态
          if (!isCurrentGeneration()) return null;
          const degraded = buildFusedCalendarPayload(session, {
            now,
            failedScopes: ['calendar'],
            failedCount: 1,
            partialErrorOverride: '部分数据加载失败，当前展示的剧集或日期可能不完整，请重试。',
            stage: 'complete',
            syncing: false,
            suppressUndatedReleased: false,
          });
          emitUpdateSafe(degraded);
          return degraded;
        });
      session.phase2Promise = phase2Promise;
      return phase1Data;
    }

    // 若 Phase 1 两路同时失败，退回同步执行 Phase 2（给其余 comic/ai 通道或 SSR 兜底机会）
    const fullData = await runPhase2();
    return fullData;
  }

  // ==================== 非渐进单次返回模式（兼容现有单测与同步调用，同样享有并发 Offset 与并发 14 提速） ====================
  const releasedTask = activeReleasedSources.length > 0
    ? Promise.all(activeReleasedSources.map(src => fetchCalendarSourcePages(
        src,
        session.releasedCursors.get(src.key),
        {
          maxPages: isFresh ? src.initialPages : src.morePages,
          deadline: listDeadline,
          request,
          fallbackEnabled,
          identityRequest: effectiveIdentityRequest,
          accountRequest,
          accountReadJson,
          identity: sharedIdentity,
          parallelOffsets: isFresh && parallelOffsets,
          onPageRows: pipelineDetails
            ? (pageRecords) => {
                const ids = pageRecords
                  .map(rec => String(rec?.row?.series_id ?? '').trim())
                  .filter(id => /^\d{6,30}$/.test(id));
                if (ids.length) enqueueDetailBatch(ids);
              }
            : null,
        },
      )))
    : Promise.resolve([]);

  // 通道 B：官方 15 天上新预约日历（/reading/user/subscribe/list/v1/，tab_type=5）
  const shouldRunSubscribe = isFresh || Boolean(session.subscribeSession);
  const subscribeTask = shouldRunSubscribe
    ? (async () => {
        try {
          if (!isFresh && session.subscribeSession) {
            subscribeCalendarSession = session.subscribeSession;
          }
          const subData = await fetchNewDramaCalendarViaSubscribeList({
            forceRefresh: isFresh,
            loadMore: !isFresh,
            targetDateKey: normTargetDate,
            identityRequest: effectiveIdentityRequest,
            accountRequest,
            accountReadJson,
            calendarRequest,
            initialPagesForDate: resolveSubscribeInitialPages,
            now,
          });
          session.subscribeSession = subscribeCalendarSession;
          return { ok: true, data: subData, error: null };
        } catch (error) {
          return { ok: false, data: null, error };
        }
      })()
    : Promise.resolve({ ok: true, data: null, error: null, skipped: true });

  const webUpcomingTask = startBackgroundSsr();

  const [releasedResults, subscribeResult] = await Promise.all([
    releasedTask,
    subscribeTask,
    webUpcomingTask,
  ]);

  let releasedSucceeded = false;
  let releasedFailed = 0;
  let failedCount = 0;
  let firstError = null;

  for (const res of releasedResults) {
    if (!res.ok) {
      firstError ||= res.error;
      releasedFailed += 1;
      failedCount += 1;
      continue;
    }
    releasedSucceeded = true;
    if (res.partialError || res.timedOut) {
      releasedFailed += 1;
      failedCount += 1;
    }
    if (res.nextCursor === null) session.releasedCursors.delete(res.source.key);
    else session.releasedCursors.set(res.source.key, res.nextCursor);
    ingestReleasedRecords(res.rows);
  }

  const subscribeSucceeded = subscribeResult.ok && !subscribeResult.skipped;
  const subscribeHardFailed = !subscribeResult.ok;
  const subscribePartialFailed = Boolean(subscribeResult.ok && subscribeResult.data?.partial);
  if (subscribeHardFailed) {
    firstError ||= subscribeResult.error;
    failedCount += 1;
  } else if (subscribePartialFailed) {
    failedCount += Math.max(1, Number(subscribeResult.data?.failedCount) || 1);
  }

  const anyChannelSucceeded = releasedSucceeded || subscribeSucceeded || session.webUpcomingById.size > 0;
  if (isFresh && !anyChannelSucceeded) {
    fusedCalendarSession = null;
    throw firstError || appError('上新日历暂不可用');
  }

  if (!isFresh && !releasedSucceeded && (!subscribeSucceeded || subscribeResult.data?.partialError)) {
    const failedScopes = [];
    if (releasedFailed > 0) failedScopes.push('released');
    if (subscribeHardFailed || subscribePartialFailed) failedScopes.push('upcoming');
    calendarCache = null;
    return buildFusedCalendarPayload(session, {
      now,
      failedScopes: failedScopes.length ? failedScopes : ['calendar'],
      failedCount: Math.max(1, failedCount),
      partialErrorOverride: '部分数据加载失败，未能加载更多排期，请重试。',
      stage: 'complete',
      syncing: false,
    });
  }

  session.round += 1;
  session.phase2Completed = true;

  if (detailTasks.length > 0) {
    await Promise.all(detailTasks);
    failedCount += detailFailedCount;
  }

  const idsNeedingDetail = [
    ...session.releasedById.keys(),
    ...session.webUpcomingById.keys(),
  ].filter(id => !session.detailMap.has(id) && !pipelinedIds.has(id));
  const uniqueNeedingDetail = [...new Set(idsNeedingDetail)];
  if (uniqueNeedingDetail.length > 0) {
    const detailStats = { totalChunks: 0, failedChunks: 0, error: null };
    try {
      const fetched = await multiDetailLoader(uniqueNeedingDetail, {
        timeoutMs: CALENDAR_DETAIL_TIMEOUT_MS,
        identityRequest: effectiveIdentityRequest,
        accountRequest,
        accountReadJson,
        stats: detailStats,
      });
      if (fetched instanceof Map) {
        for (const [id, info] of fetched.entries()) {
          session.detailMap.set(id, info);
        }
      }
      if (detailStats.failedChunks > 0) {
        detailFailed = true;
        failedCount += detailStats.failedChunks;
      }
    } catch {
      detailFailed = true;
      failedCount += Math.max(1, detailStats.failedChunks);
    }
  }

  const failedScopes = [];
  if (releasedFailed > 0) failedScopes.push('released');
  if (subscribeHardFailed || subscribePartialFailed) failedScopes.push('upcoming');
  if (detailFailed) failedScopes.push('details');

  let partialErrorOverride = '';
  if (failedScopes.length > 0) {
    if (releasedFailed >= CALENDAR_RELEASED_TOTAL && subscribeSucceeded) {
      partialErrorOverride = '部分数据加载失败：全量最新上新源暂不可用，当前仅展示官方精选排期，请重试。';
    } else if (subscribeHardFailed && releasedSucceeded) {
      partialErrorOverride = '部分数据加载失败：官方预约日历暂不可用，未来日期可能不完整，请重试。';
    } else {
      partialErrorOverride = resolveCalendarPartialError({
        releasedFailed,
        upcomingFailed: subscribeHardFailed ? CALENDAR_UPCOMING_TOTAL : (subscribePartialFailed ? 1 : 0),
        detailFailed,
      });
    }
  }

  session.lastFailedScopes = failedScopes;
  session.lastFailedCount = failedCount;
  session.lastPartialError = partialErrorOverride;

  const data = buildFusedCalendarPayload(session, {
    now,
    failedScopes,
    failedCount,
    partialErrorOverride,
    stage: 'complete',
    syncing: false,
  });

  warmUpcomingFromData(data);
  commitCalendarCache(data);
  return data;
}

async function fetchNewDramaCalendar(options = {}) {
  const {
    forceRefresh = false,
    loadMore = false,
    targetDateKey = '',
    progressive = false,
    onUpdate = null,
    parallelOffsets = true,
    subscribeInitialPages = null,
    subscribeBurstPages = null,
    request = defaultMetadataRequest,
    fallbackEnabled = request === defaultMetadataRequest || Boolean(options?.identityRequest),
    identityRequest = getPlaybackDevice,
    accountRequest = requestJson,
    accountReadJson = null,
    multiDetailLoader = fetchMultiDetailMap,
    calendarRequest = null,
    ssrRequest = null,
    fused = null,
    now = Date.now(),
  } = options || {};

  const normTargetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(targetDateKey || '').trim())
    ? String(targetDateKey).trim()
    : '';
  const todayKey = shanghaiParts(now).dateKey;

  if (!forceRefresh && !loadMore && !normTargetDate && calendarCache && !calendarCache.data.partial && calendarCache.expires > Date.now()) {
    return { ...calendarCache.data, stage: 'complete', syncing: false };
  }

  const hasCustomRequest = request !== defaultMetadataRequest;
  const hasCustomCalendar = typeof calendarRequest === 'function';
  const useFusedCalendar = fused === true
    || (fused !== false && ((!hasCustomRequest && !hasCustomCalendar) || (hasCustomRequest && hasCustomCalendar)));

  if (useFusedCalendar) {
    try {
      return await fetchNewDramaCalendarFused({
        forceRefresh,
        loadMore,
        targetDateKey: normTargetDate,
        progressive,
        onUpdate,
        parallelOffsets,
        subscribeInitialPages,
        subscribeBurstPages,
        request,
        fallbackEnabled,
        identityRequest,
        accountRequest,
        accountReadJson,
        multiDetailLoader,
        calendarRequest,
        ssrRequest,
        now,
      });
    } catch (fusedError) {
      return {
        success: false,
        error: fusedError?.message || '上新日历加载失败，请重试',
        todayKey,
        days: [],
        unscheduled: [],
        undatedReleased: [],
        hasMore: false,
        partial: false,
        partialError: '',
        failedScopes: [],
        failedCount: 0,
        totalLoaded: 0,
      };
    }
  }

  const usePrimarySubscribeCalendar = hasCustomCalendar;
  if (usePrimarySubscribeCalendar) {
    try {
      const data = await fetchNewDramaCalendarViaSubscribeList({
        forceRefresh,
        loadMore,
        targetDateKey: normTargetDate,
        identityRequest,
        accountRequest,
        accountReadJson,
        calendarRequest,
        now,
      });
      if (!data.partial && data.days.length > 0) {
        calendarCache = { expires: Date.now() + CACHE_TTL_MS, data };
      } else if (data.partial) {
        calendarCache = null;
      }
      return data;
    } catch (primaryError) {
      if (typeof calendarRequest === 'function' && !fallbackEnabled) {
        return {
          success: false,
          error: primaryError?.message || '上新日历加载失败，请重试',
          todayKey,
          days: [],
          unscheduled: [],
          undatedReleased: [],
          hasMore: false,
          partial: false,
          partialError: '',
          failedScopes: [],
          failedCount: 0,
          totalLoaded: 0,
        };
      }
      console.warn('[NewDramas] 官方上新日历接口暂不可用，降级到旧版聚合通道:', primaryError?.message || primaryError);
    }
  }

  const isFresh = forceRefresh || !loadMore || !calendarSession || calendarSession.expires <= Date.now();
  let session;
  if (isFresh) {
    session = {
      expires: Date.now() + CALENDAR_SESSION_TTL_MS,
      round: 0,
      byId: new Map(),
      detailMap: new Map(),
      cursors: new Map(CALENDAR_SOURCES.map(src => [src.key, { offset: 0, sessionId: '', page: 1 }])),
      initialFailedKeys: new Set(),
    };
    calendarSession = session;
    if (forceRefresh) calendarCache = null;
  } else {
    session = calendarSession;
    session.expires = Date.now() + CALENDAR_SESSION_TTL_MS;
    if (session.round >= MAX_CALENDAR_ROUNDS && session.cursors.size === 0) {
      return buildCalendarPayload(session, { now, failedScopes: [], failedCount: 0 });
    }
  }

  const remainingSources = CALENDAR_SOURCES.filter(src => session.cursors.has(src.key));
  let activeSources = remainingSources;
  if (!isFresh && normTargetDate) {
    const preferredKind = normTargetDate > todayKey ? 'upcoming' : 'released';
    const preferred = remainingSources.filter(src => src.kind === preferredKind);
    if (preferred.length > 0) activeSources = preferred;
  }

  if (!activeSources.length) {
    return buildCalendarPayload(session, { now, failedScopes: [], failedCount: 0 });
  }

  const listDeadline = Date.now() + CALENDAR_LIST_TIMEOUT_MS;
  // 流水线化 multi-detail：真实网络请求下，每收到一批新剧 ID 立刻并发拉取上线时间，
  // 避免等全部列表翻页完再串行拉取 multi-detail，显著缩短首屏耗时。
  const pipelineDetails = multiDetailLoader === fetchMultiDetailMap && request === defaultMetadataRequest;
  const pipelinedIds = new Set();
  const detailTasks = [];
  let detailFailed = false;
  let detailFailedCount = 0;
  const enqueueDetailBatch = (ids) => {
    const fresh = ids.filter(id => !session.detailMap.has(id) && !pipelinedIds.has(id));
    if (!fresh.length) return;
    for (const id of fresh) pipelinedIds.add(id);
    const stats = { totalChunks: 0, failedChunks: 0, error: null };
    const p = Promise.resolve()
      .then(() => multiDetailLoader(fresh, {
        timeoutMs: CALENDAR_DETAIL_TIMEOUT_MS,
        identityRequest,
        accountRequest,
        accountReadJson,
        stats,
      }))
      .then((fetched) => {
        if (fetched instanceof Map) {
          for (const [id, info] of fetched.entries()) session.detailMap.set(id, info);
        }
        if (stats.failedChunks > 0) {
          detailFailed = true;
          detailFailedCount += stats.failedChunks;
        }
      })
      .catch(() => {
        detailFailed = true;
        detailFailedCount += Math.max(1, stats.failedChunks);
      });
    detailTasks.push(p);
  };

  try {
    const results = await Promise.all(activeSources.map(src => fetchCalendarSourcePages(
      src,
      session.cursors.get(src.key),
      {
        maxPages: isFresh ? src.initialPages : src.morePages,
        deadline: listDeadline,
        request,
        fallbackEnabled,
        identityRequest,
        accountRequest,
        accountReadJson,
        onPageRows: pipelineDetails
          ? (pageRecords) => {
              const ids = pageRecords
                .map(rec => String(rec?.row?.series_id ?? '').trim())
                .filter(id => /^\d{6,30}$/.test(id));
              if (ids.length) enqueueDetailBatch(ids);
            }
          : null,
      },
    )));

    let anySourceSucceeded = false;
    let releasedFailed = 0;
    let upcomingFailed = 0;
    let failedCount = 0;
    let firstError = null;

    for (const res of results) {
      if (!res.ok) {
        firstError ||= res.error;
        failedCount += 1;
        if (res.source.kind === 'released') releasedFailed += 1;
        else upcomingFailed += 1;
        if (isFresh) session.initialFailedKeys.add(res.source.key);
        continue;
      }
      anySourceSucceeded = true;
      session.initialFailedKeys.delete(res.source.key);
      if (res.partialError || res.timedOut) {
        failedCount += 1;
        if (res.source.kind === 'released') releasedFailed += 1;
        else upcomingFailed += 1;
      }
      if (res.nextCursor === null) session.cursors.delete(res.source.key);
      else session.cursors.set(res.source.key, res.nextCursor);

      for (const record of res.rows) {
        const row = record.row;
        const id = String(row?.series_id ?? '');
        if (!/^\d{6,30}$/.test(id)) continue;
        const epCount = parseSearchInteger(row.episode_cnt) || 0;
        const isUpcoming = record.kind === 'upcoming' && epCount === 0;
        const existing = session.byId.get(id);
        if (existing) {
          if (existing.upcoming && !isUpcoming) {
            const converted = toRecommendationCard(row, record.genre);
            if (converted) session.byId.set(id, { ...existing, ...converted, upcoming: false });
          }
          continue;
        }
        if (isUpcoming) {
          const card = toReservationCard(row, 0);
          if (card) session.byId.set(id, { ...card, upcoming: true });
        } else {
          const card = toRecommendationCard(row, record.genre || 'short_play');
          if (card) session.byId.set(id, { ...card, upcoming: false });
        }
      }
    }

    if (isFresh && !anySourceSucceeded) {
      calendarSession = null;
      throw firstError || appError('上新日历暂不可用');
    }

    if (!isFresh && !anySourceSucceeded && session.byId.size > 0) {
      const failedScopes = [];
      if (releasedFailed > 0) failedScopes.push('released');
      if (upcomingFailed > 0) failedScopes.push('upcoming');
      calendarCache = null;
      return buildCalendarPayload(session, {
        now,
        failedScopes,
        failedCount,
        partialErrorOverride: resolveCalendarPartialError({ releasedFailed, upcomingFailed, detailFailed: false, loadMoreNoProgress: true }),
      });
    }

    session.round += 1;

    if (detailTasks.length > 0) {
      await Promise.all(detailTasks);
      failedCount += detailFailedCount;
    }

    const newIds = [...session.byId.keys()].filter(id => !session.detailMap.has(id) && !pipelinedIds.has(id));
    if (newIds.length > 0) {
      const detailStats = { totalChunks: 0, failedChunks: 0, error: null };
      try {
        const fetched = await multiDetailLoader(newIds, {
          timeoutMs: CALENDAR_DETAIL_TIMEOUT_MS,
          identityRequest,
          accountRequest,
          accountReadJson,
          stats: detailStats,
        });
        if (fetched instanceof Map) {
          for (const [id, info] of fetched.entries()) {
            session.detailMap.set(id, info);
          }
        }
        if (detailStats.failedChunks > 0) {
          detailFailed = true;
          failedCount += detailStats.failedChunks;
        }
      } catch {
        detailFailed = true;
        failedCount += Math.max(1, detailStats.failedChunks);
      }
    }

    if (request === defaultMetadataRequest) {
      const upcomingCards = [...session.byId.values()].filter(item => item?.upcoming === true);
      if (upcomingCards.length > 0) warmUpcomingSearchCache(upcomingCards);
    }

    const failedScopes = [];
    if (releasedFailed > 0) failedScopes.push('released');
    if (upcomingFailed > 0) failedScopes.push('upcoming');
    if (detailFailed) failedScopes.push('details');

    const data = buildCalendarPayload(session, {
      now,
      failedScopes,
      failedCount,
      partialErrorOverride: failedScopes.length > 0
        ? resolveCalendarPartialError({ releasedFailed, upcomingFailed, detailFailed })
        : '',
    });

    if (!data.partial && (data.days.length > 0 || data.unscheduled.length > 0 || data.undatedReleased.length > 0)) {
      calendarCache = { expires: Date.now() + CACHE_TTL_MS, data };
    } else if (data.partial) {
      calendarCache = null;
    }
    return data;
  } catch (error) {
    return {
      success: false,
      error: error?.message || '上新日历加载失败，请重试',
      todayKey,
      days: [],
      unscheduled: [],
      undatedReleased: [],
      hasMore: false,
      partial: false,
      partialError: '',
      failedScopes: [],
      failedCount: 0,
      totalLoaded: 0,
    };
  }
}

const normalizeUpcomingTitle = value => String(value ?? '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[\s\p{P}\p{S}]+/gu, '');

function matchUpcomingReservations(items, keyword) {
  const query = normalizeUpcomingTitle(keyword);
  if (query.length < 2 || !Array.isArray(items) || !items.length) return [];
  const baseQuery = query.replace(/(?:第?[一二三四五六七八九十百零两\d]+[季部]|season\d+)$/i, '');
  const matched = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || !item.upcoming) continue;
    const title = normalizeUpcomingTitle(item.series_title);
    if (!title) continue;
    let score = -1;
    if (title === query) score = 0;
    else if (title.includes(query)) score = 1;
    else if (baseQuery.length >= 2 && baseQuery !== query && title.includes(baseQuery)) score = 2;
    if (score >= 0) matched.push({ item, score });
  }
  return matched
    .sort((a, b) => a.score - b.score || (a.item.rank || 9999) - (b.item.rank || 9999))
    .map(entry => ({ ...entry.item, preview_badge: entry.item.preview_badge || '预告' }))
    .slice(0, 12);
}

async function listUpcomingReservationsPool({
  deadline = 0,
  maxPages = 3,
  request = defaultMetadataRequest,
  fallbackEnabled = request === defaultMetadataRequest,
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  ssrRequest = null,
  useCache = request === defaultMetadataRequest,
} = {}) {
  if (useCache && upcomingSearchCache && upcomingSearchCache.expires > Date.now()) {
    return upcomingSearchCache.items;
  }
  if (useCache && upcomingSearchInflight) return upcomingSearchInflight;
  const budget = Number(deadline) > 0 ? deadline : Date.now() + 6000;
  const task = (async () => {
    const usePrimaryWebRank = typeof ssrRequest === 'function' || request === defaultMetadataRequest;
    if (usePrimaryWebRank) {
      try {
        const effectiveSsr = typeof ssrRequest === 'function' ? ssrRequest : defaultWebRankRequest;
        const pageCount = Math.max(1, Math.min(WEB_RANK_MAX_CATEGORY_PAGES, Number(maxPages) || 3));
        const settled = await Promise.allSettled(
          Array.from({ length: pageCount }, (_, i) => fetchWebReservationRankPage(i + 1, { deadline: budget, ssrRequest: effectiveSsr })),
        );
        const seen = new Set();
        const ssrItems = [];
        for (const entry of settled) {
          if (entry.status !== 'fulfilled') continue;
          for (const item of entry.value.items) {
            if (!item.upcoming || seen.has(item.series_id)) continue;
            seen.add(item.series_id);
            ssrItems.push(item);
          }
        }
        if (ssrItems.length > 0) {
          if (useCache) warmUpcomingSearchCache(ssrItems);
          return ssrItems;
        }
      } catch {
        // SSR 不可用时继续走下方 App 预约榜回退。
      }
    }
    const seen = new Set();
    const items = [];
    const slices = [
      ['all', 'ranklist_subscribe', maxPages],
      ['comic_series_rank', 'comic_series_subscribe', Math.min(2, maxPages)],
      ['human', 'human_subscribe', Math.min(2, maxPages)],
      ['ai_playlet', 'ai_playlet_subscribe', Math.min(2, maxPages)],
    ];
    await Promise.allSettled(slices.map(async ([selected, subSelected, pages]) => {
      let offset = 0;
      let sessionId = '';
      for (let pg = 1; pg <= pages; pg += 1) {
        if (Date.now() >= budget - 300) break;
        const res = await fetchSubscribeRankSlice(selected, subSelected, {
          limit: 20,
          offset,
          sessionId,
          page: pg,
          deadline: budget,
          request,
          fallbackEnabled,
          identityRequest,
          accountRequest,
          accountReadJson,
        });
        for (const row of res.rows) {
          const card = toReservationCard(row, items.length + 1);
          if (!card || !card.upcoming || seen.has(card.series_id)) continue;
          seen.add(card.series_id);
          items.push(card);
        }
        if (!res.nextCursor) break;
        offset = res.nextCursor.offset;
        sessionId = res.nextCursor.sessionId;
      }
    }));
    if (useCache && items.length > 0) {
      warmUpcomingSearchCache(items);
    }
    return items;
  })();
  if (useCache) {
    upcomingSearchInflight = task;
    task.finally(() => { if (upcomingSearchInflight === task) upcomingSearchInflight = null; }).catch(() => {});
  }
  return task;
}

const SUGGEST_API = '/reading/bookapi/search/suggest/v';

function formatScheduleTextFromTs(tsMs) {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '';
  const parts = shanghaiParts(tsMs);
  const [m, d] = parts.md.split('/').map(Number);
  if (!m || !d) return '';
  return `预计${m}月${d}日上线`;
}

async function searchUpcomingViaSuggest(keyword, {
  deadline = 0,
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  multiDetailLoader = fetchMultiDetailMap,
} = {}) {
  const kw = cleanTitle(keyword);
  const queryNorm = normalizeUpcomingTitle(kw);
  if (queryNorm.length < 2) return [];
  const budget = Number(deadline) > 0 ? deadline : Date.now() + 4500;
  if (budget - Date.now() < 400) return [];

  const baseTitle = kw.replace(/(?:第?[一二三四五六七八九十百零两\d]+[季部]|season\s*\d+)$/i, '').trim();
  const baseNorm = normalizeUpcomingTitle(baseTitle);
  const queries = [kw];
  if (baseTitle && baseNorm.length >= 2 && baseNorm !== queryNorm) queries.push(baseTitle);

  let identityPromise = null;
  const loadIdentity = () => {
    if (!identityPromise) {
      identityPromise = Promise.resolve()
        .then(() => identityRequest(accountRequest))
        .catch(() => null);
    }
    return identityPromise;
  };

  const fetchSuggest = async (q) => {
    const remaining = Math.max(400, budget - Date.now());
    if (typeof accountReadJson === 'function') {
      try {
        const res = await accountReadJson(SUGGEST_API, { query: q, tab_type: '11' }, {
          host: MULTI_DETAIL_HOST,
          deadline: budget,
          preserveLargeIntegerFields: ['keyword', 'series_id', 'book_id'],
        });
        if (res && Number(res.code ?? 0) === 0 && Array.isArray(res.data?.query_result_v2) && res.data.query_result_v2.length > 0) {
          return res;
        }
      } catch {}
    }
    if (budget - Date.now() < 300) return null;
    const identity = await loadIdentity();
    if (!identity) return null;
    const signed = signedAccountRequest(SUGGEST_API, { query: q, tab_type: '11' }, identity, { host: MULTI_DETAIL_HOST });
    return accountRequest(signed.url, {
      method: 'GET',
      headers: signed.headers,
      preserveLargeIntegerFields: ['keyword', 'series_id', 'book_id'],
    }, budget, AbortSignal.timeout(Math.max(400, budget - Date.now())));
  };

  const settled = await Promise.allSettled(queries.map(fetchSuggest));
  const candidates = new Map();
  for (const entry of settled) {
    if (entry.status !== 'fulfilled' || !entry.value) continue;
    const rows = Array.isArray(entry.value?.data?.query_result_v2) ? entry.value.data.query_result_v2 : [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const id = String(row.keyword ?? '').trim();
      const title = cleanTitle(row.name || '');
      if (!/^\d{6,30}$/.test(id) || !title) continue;
      const titleNorm = normalizeUpcomingTitle(title);
      const matches = titleNorm === queryNorm
        || titleNorm.includes(queryNorm)
        || (baseNorm.length >= 2 && titleNorm.includes(baseNorm));
      if (!matches) continue;
      const hasVideoData = Boolean(row.video_data && typeof row.video_data === 'object' && row.video_data.vid);
      if (hasVideoData) continue;
      if (!candidates.has(id)) {
        candidates.set(id, { series_id: id, series_title: title });
      }
    }
  }
  if (!candidates.size || budget - Date.now() < 300) return [];

  let detailMap = null;
  try {
    detailMap = await multiDetailLoader([...candidates.keys()], {
      timeoutMs: Math.max(500, budget - Date.now()),
      identityRequest,
      accountRequest,
      accountReadJson,
    });
  } catch {
    return [];
  }
  if (!(detailMap instanceof Map)) return [];

  const upcomingItems = [];
  for (const [id, cand] of candidates.entries()) {
    const detail = detailMap.get(id);
    if (!detail) continue;
    const epCount = Number(detail.episode_count) || 0;
    const scheduleTs = Number(detail.schedule_publish_time) || 0;
    if (epCount > 0 || scheduleTs <= 0) continue;
    const scheduleText = formatScheduleTextFromTs(scheduleTs);
    upcomingItems.push({
      series_id: id,
      series_title: detail.series_title || cand.series_title,
      cover: detail.cover || '',
      episode_count: 0,
      description: detail.description || '',
      tags: Array.isArray(detail.tags) ? detail.tags : [],
      ...(scheduleText ? { schedule_text: scheduleText } : {}),
      schedule_publish_time: scheduleTs,
      preview_badge: '预告',
      content_type: '1007',
      upcoming: true,
      source: 'hongguo',
      url: `${SITE}/detail?series_id=${id}`,
    });
  }
  return matchUpcomingReservations(upcomingItems, kw);
}

async function searchUpcomingReservations(keyword, options = {}) {
  const query = normalizeUpcomingTitle(keyword);
  if (query.length < 2) return [];
  const isLiveDefault = (options?.request === undefined || options.request === defaultMetadataRequest)
    && typeof options?.ssrRequest !== 'function';
  const enableSuggest = options?.suggestFallback !== undefined
    ? options.suggestFallback === true
    : isLiveDefault;

  // 真实搜索场景下避免每次冷搜都并发抓取 3 页官网 SSR 预约榜（海外可能慢/超时拖慢搜索）：
  // 先零耗时查内存热缓存 + 轻量 api5-normal-lq 联想词/multi-detail；仅两者皆未命中时再带紧预算查预约榜池。
  if (isLiveDefault && enableSuggest) {
    const warmPoolMatches = upcomingSearchCache && upcomingSearchCache.expires > Date.now()
      ? matchUpcomingReservations(upcomingSearchCache.items, keyword)
      : [];
    const suggestMatches = await searchUpcomingViaSuggest(keyword, options).catch(() => []);
    if (warmPoolMatches.length || suggestMatches.length) {
      if (!suggestMatches.length) return warmPoolMatches;
      if (!warmPoolMatches.length) return suggestMatches;
      const merged = new Map();
      for (const item of warmPoolMatches) merged.set(String(item.series_id), item);
      for (const item of suggestMatches) {
        const id = String(item.series_id);
        const existing = merged.get(id);
        merged.set(id, existing ? {
          ...item,
          ...existing,
          cover: existing.cover || item.cover || '',
          description: existing.description || item.description || '',
          schedule_text: existing.schedule_text || item.schedule_text || '',
          ...(existing.schedule_publish_time || item.schedule_publish_time
            ? { schedule_publish_time: existing.schedule_publish_time || item.schedule_publish_time }
            : {}),
        } : item);
      }
      return matchUpcomingReservations([...merged.values()], keyword);
    }
    const baseBudget = Number(options?.deadline) > 0 ? options.deadline : Date.now() + 2500;
    const poolBudget = Math.min(baseBudget, Date.now() + 1800);
    if (poolBudget - Date.now() < 400) return [];
    const poolItems = await listUpcomingReservationsPool({ ...options, deadline: poolBudget, maxPages: 2 }).catch(() => []);
    return matchUpcomingReservations(poolItems, keyword);
  }

  const [poolResult, suggestResult] = await Promise.allSettled([
    listUpcomingReservationsPool(options),
    enableSuggest ? searchUpcomingViaSuggest(keyword, options) : Promise.resolve([]),
  ]);
  const poolMatches = poolResult.status === 'fulfilled' ? matchUpcomingReservations(poolResult.value, keyword) : [];
  const suggestMatches = suggestResult.status === 'fulfilled' && Array.isArray(suggestResult.value) ? suggestResult.value : [];
  if (!suggestMatches.length) return poolMatches;
  if (!poolMatches.length) return suggestMatches;
  const merged = new Map();
  for (const item of poolMatches) merged.set(String(item.series_id), item);
  for (const item of suggestMatches) {
    const id = String(item.series_id);
    const existing = merged.get(id);
    if (!existing) {
      merged.set(id, item);
    } else {
      merged.set(id, {
        ...item,
        ...existing,
        cover: existing.cover || item.cover || '',
        description: existing.description || item.description || '',
        schedule_text: existing.schedule_text || item.schedule_text || '',
        ...(existing.schedule_publish_time || item.schedule_publish_time
          ? { schedule_publish_time: existing.schedule_publish_time || item.schedule_publish_time }
          : {}),
      });
    }
  }
  return matchUpcomingReservations([...merged.values()], keyword);
}

function clearNewDramasCache() {
  recSessions.clear();
  resSessions.clear();
  webRankAllPagesCache = null;
  calendarCache = null;
  calendarSession = null;
  subscribeCalendarSession = null;
  fusedCalendarSession = null;
  fusedCalendarGeneration += 1;
  upcomingSearchCache = null;
  upcomingSearchInflight = null;
}

module.exports = {
  parseSecondaryMetrics,
  parseAppTimestampMap,
  extractRankCellView,
  extractRouterData,
  parseWebReservationRankHtml,
  fetchWebReservationRankPage,
  parseSubscribeCalendarItem,
  parseSubscribeCalendarPayload,
  fetchSubscribeCalendarPage,
  fetchCalendarSourcePages,
  fetchMultiDetailMap,
  fetchNewDramaRecommendations,
  fetchNewDramaCalendar,
  fetchNewDramaReservations,
  prewarmNewDramasDevice,
  searchUpcomingReservations,
  searchUpcomingViaSuggest,
  clearNewDramasCache,
  shanghaiParts,
  compareCalendarDayItems,
  CALENDAR_SESSION_TTL_MS,
  API5_MAX_CONCURRENCY,
  createConcurrencyLimiter,
};
