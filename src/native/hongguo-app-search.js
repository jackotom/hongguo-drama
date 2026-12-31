// Registered, signed App search; the caller chooses website/new-release fallback.
const crypto = require('node:crypto');
const { signedSearchRequest, signedMetadataRequest, signedV5ReadRequest, parseSearchInteger, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');

const SEARCH_TAB = 11;
const SEARCH_API_PATH = '/reading/bookapi/search/tab/v';
const DEFAULT_TIMEOUT_MS = 8000;
const SERIES_PLAN_PATH = '/reading/bookapi/plan/v';
const SERIES_PLAN_CACHE_TTL_MS = 5 * 60 * 1000;
const SERIES_PLAN_CACHE_LIMIT = 120;
const SERIES_PLAN_COOLDOWN_MS = 60 * 1000;
const SERIES_PLAN_FAILURE_THRESHOLD = 2;
const seriesSeasonsCache = new Map();
const seriesSeasonsPending = new Map();
let seriesSeasonsConsecutiveFailures = 0;
let seriesSeasonsCooldownUntil = 0;

function resetSeriesSeasonsState() {
  seriesSeasonsCache.clear();
  seriesSeasonsPending.clear();
  seriesSeasonsConsecutiveFailures = 0;
  seriesSeasonsCooldownUntil = 0;
}

function safeIdString(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
  return String(value ?? '');
}

function appError(message, code) {
  return Object.assign(new Error(message), { code });
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

const { normalizeCoverUrl } = require('./cover-url');

function appCover(value) {
  return normalizeCoverUrl(value);
}

function ratingOf(...sources) {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    let reasonObj = null;
    if (typeof src.recommend_reason_list === 'string') {
      try { reasonObj = JSON.parse(src.recommend_reason_list); } catch { reasonObj = null; }
    } else if (src.recommend_reason_list && typeof src.recommend_reason_list === 'object') {
      reasonObj = src.recommend_reason_list;
    }
    const secondaryEntries = [
      ...(Array.isArray(src.secondary_info_list) ? src.secondary_info_list : []),
      ...(Array.isArray(reasonObj?.secondary_info_list) ? reasonObj.secondary_info_list : []),
    ];
    for (const entry of secondaryEntries) {
      const text = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text);
      const match = text.match(/评分\s*(\d+(?:\.\d+)?)/);
      if (match) {
        const num = Number(match[1]);
        if (Number.isFinite(num) && num > 0 && num <= 10) return Math.round(num * 10) / 10;
      }
    }
    // App 搜索里的 score 字段是内部基准分（与官网观众评分 seriesSocialInfo.rating 口径不同），不作为观众评分展示
    if (src.rating != null && src.rating !== '') {
      const match = String(src.rating).trim().match(/^(\d+(?:\.\d+)?)\s*分?$/);
      if (match) {
        const num = Number(match[1]);
        if (Number.isFinite(num) && num > 0 && num <= 10) return Math.round(num * 10) / 10;
      }
    }
    if (Array.isArray(src.sub_title_list)) {
      for (const entry of src.sub_title_list) {
        const text = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text);
        const match = text.match(/^(\d+(?:\.\d+)?)\s*分$/);
        if (match) {
          const num = Number(match[1]);
          if (Number.isFinite(num) && num > 0 && num <= 10) return Math.round(num * 10) / 10;
        }
      }
    }
  }
  return null;
}

function formatHeatCount(num) {
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num >= 1e8) return `${(num / 1e8).toFixed(1).replace(/\.0$/, '')}亿热度`;
  if (num >= 1e4) return `${(num / 1e4).toFixed(1).replace(/\.0$/, '')}万热度`;
  return `${Math.round(num)}热度`;
}

function normalizeHeatText(value) {
  if (value == null) return '';
  if (typeof value === 'number') return formatHeatCount(value);
  const text = cleanTitle(value);
  if (!text) return '';
  if (/^\d+(?:\.\d+)?$/.test(text)) return formatHeatCount(Number(text));
  if (/^[\d.,]+\s*[万亿]$/.test(text)) return `${text.replace(/\s+/g, '')}热度`;
  if (/[\d.,]+\s*[万亿]?\s*(?:热度|在看|播放|人看|赞|收藏)/.test(text)) return text.slice(0, 32);
  return '';
}

function heatOf(...sources) {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const key of ['heat_text', 'heatText', 'hot_text', 'hotText', 'rec_text', 'heat', 'popularity_text', 'read_count_text', 'play_count_text']) {
      const formatted = normalizeHeatText(src[key]);
      if (formatted) return formatted;
    }
    for (const key of ['hot_score', 'popularity', 'heat_value', 'heat_num', 'play_count', 'watch_count', 'read_count']) {
      const formatted = normalizeHeatText(src[key]);
      if (formatted) return formatted;
    }
    if (Array.isArray(src.sub_title_list)) {
      for (const entry of src.sub_title_list) {
        const formatted = normalizeHeatText(typeof entry === 'string' ? entry : entry?.content || entry?.text);
        if (formatted) return formatted;
      }
    }
  }
  return '';
}

async function defaultRequest(signed, deadline) {
  const remaining = Math.max(1, deadline - Date.now());
  try {
    return await requestJson(
      signed.url,
      { method: 'GET', headers: signed.headers, preserveLargeIntegerFields: ['series_id', 'album_id', 'book_id', 'item_id'] },
      deadline,
      AbortSignal.timeout(remaining)
    );
  } catch (error) {
    const code = error.code === 'ETIMEDOUT' || error.name === 'AbortError' || error.name === 'TimeoutError' ? 'APP_TIMEOUT'
      : /未返回有效数据|空响应/i.test(error.message) ? 'APP_EMPTY'
      : error.code || 'APP_NETWORK';
    throw appError(code === 'APP_TIMEOUT' ? 'App 搜索超时' : 'App 搜索暂不可用', code);
  }
}

function playableSeries(item) {
  const contentType = item?.content_type == null ? 1004 : Number(item.content_type);
  if (![1, 1003, 1004].includes(contentType)) return false;
  const seriesId = safeIdString(item?.series_id);
  if (contentType === 1003) {
    const albumId = safeIdString(item?.album_info?.album_id_str ?? item?.album_info?.album_id);
    return /^\d{1,30}$/.test(albumId) && albumId === seriesId
      && Number(item.album_info?.episode_cnt) > 0;
  }
  return /^\d{1,30}$/.test(seriesId);
}

function tagsFromVideo(video) {
  const raw = video?.category_schema || video?.video_detail?.category_schema;
  let parsed = [];
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try { parsed = JSON.parse(raw); } catch { parsed = []; }
  } else if (Array.isArray(raw)) {
    parsed = raw;
  }
  const tags = [];
  for (const entry of parsed) {
    const name = cleanTitle(typeof entry === 'string' ? entry : entry?.name || entry?.tag_name || entry?.title);
    if (name && !tags.includes(name)) tags.push(name);
    if (tags.length >= 4) break;
  }
  return tags;
}

function toSearchItem(video, cell = {}, extra = {}, { sharedCell = false } = {}) {
  const contentType = String(video.content_type ?? 1004);
  const album = contentType === '1003' ? video.album_info || {} : {};
  const detail = video.video_detail && typeof video.video_detail === 'object' ? video.video_detail : {};
  const seriesId = safeIdString(contentType === '1003' ? (album.album_id_str ?? album.album_id) : video.series_id);
  const cellScope = sharedCell ? null : cell;
  const highlightTitle = cleanTitle(cellScope?.search_high_light?.title?.text || '');
  const fullVideoTitle = cleanTitle(album.title || video.title || detail.series_title || '');
  // 系列剧横滑卡（show_type=659）的 search_high_light.title.text 仅是「第1季」这类短角标，
  // 而 video.title / detail.series_title 才是完整剧名，避免短季标覆盖完整剧名导致匹配与排序失真。
  const isBareSeasonLabel = /^(?:第\s*)?[一二三四五六七八九十百零两\d]+\s*[季部]$/.test(highlightTitle);
  const title = cleanTitle(
    (highlightTitle && !(isBareSeasonLabel && fullVideoTitle) ? highlightTitle : '')
    || fullVideoTitle
    || cellScope?.cell_name
    || ''
  );
  if (!title || !/^\d{1,30}$/.test(seriesId)) return null;
  const rating = cellScope ? ratingOf(album, video, detail, cellScope) : ratingOf(album, video, detail);
  const heat = cellScope ? heatOf(album, video, detail, cellScope) : heatOf(album, video, detail);
  const playRaw = Number(video?.play_cnt ?? video?.play_count ?? album?.play_cnt ?? detail?.play_cnt ?? 0);
  const favRaw = Number(video?.favorite_count ?? video?.collect_count ?? detail?.favorite_count ?? album?.favorite_count ?? 0);
  const likeRaw = Number(video?.like_count ?? video?.digg_count ?? detail?.like_count ?? album?.like_count ?? 0);
  const tags = tagsFromVideo(video);
  return {
    series_id: seriesId,
    series_title: title,
    cover: appCover(album.cover || video?.cover || detail.series_cover),
    episode_count: Number(album.episode_cnt ?? video?.episode_cnt ?? detail.episode_cnt ?? video?.episode_count ?? 0) || 0,
    ...(tags.length ? { tags } : {}),
    description: cleanTitle(album.intro || video?.series_intro || video?.video_desc || detail.series_intro || cellScope?.series_intro || ''),
    ...(rating !== null ? { rating } : {}),
    ...(heat ? { heat } : {}),
    ...(Number.isFinite(playRaw) && playRaw > 0 ? { play_count: Math.round(playRaw) } : {}),
    ...(Number.isFinite(favRaw) && favRaw > 0 ? { favorite_count: Math.round(favRaw) } : {}),
    ...(Number.isFinite(likeRaw) && likeRaw > 0 ? { like_count: Math.round(likeRaw) } : {}),
    content_type: contentType,
    source: 'hongguo',
    url: `https://hongguoduanju.com/detail?series_id=${seriesId}`,
    ...extra,
  };
}

function toSubscribeSearchItem(sub, extra = {}) {
  if (!sub || typeof sub !== 'object') return null;
  const nested = sub.subscribe_item && typeof sub.subscribe_item === 'object'
    ? sub.subscribe_item
    : (sub.subscribe_data && typeof sub.subscribe_data === 'object' ? sub.subscribe_data : {});
  const detail = sub.video_detail && typeof sub.video_detail === 'object'
    ? sub.video_detail
    : (nested.video_detail && typeof nested.video_detail === 'object' ? nested.video_detail : {});
  const seriesId = safeIdString(
    sub.series_id_str ?? sub.item_id_str ?? sub.item_id ?? sub.series_id
    ?? nested.series_id_str ?? nested.item_id_str ?? nested.series_id ?? nested.item_id
    ?? detail.series_id
  );
  const title = cleanTitle(
    sub.name || sub.title || sub.series_title || sub.series_name
    || nested.name || nested.title || nested.series_title || detail.series_title || ''
  );
  if (!title || !/^\d{1,30}$/.test(seriesId)) return null;
  const tags = tagsFromVideo(sub);
  if (!tags.length) tags.push(...tagsFromVideo(nested));
  let heat = '';
  let scheduleText = cleanTitle(
    sub.sub_info || sub.expected_rec_text
    || nested.sub_info || nested.expected_rec_text
    || detail.sub_info || detail.expected_rec_text || ''
  );
  const subTitles = [
    ...(Array.isArray(sub.sub_title_list) ? sub.sub_title_list : []),
    ...(Array.isArray(nested.sub_title_list) ? nested.sub_title_list : []),
  ];
  for (const entry of subTitles) {
    const text = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text);
    if (!text) continue;
    if (!heat && /预约|热度|在看/.test(text)) {
      heat = text;
    } else if (!scheduleText && /上线|定档|开播|敬请期待/.test(text)) {
      scheduleText = text;
    } else if (!tags.includes(text) && tags.length < 4) {
      tags.push(text);
    }
  }
  const publishRaw = Number(
    sub.schedule_publish_time || sub.expected_publish_time
    || nested.schedule_publish_time || nested.expected_publish_time
    || detail.schedule_publish_time || detail.expected_publish_time
  ) || 0;
  const schedulePublishTime = publishRaw > 0 && publishRaw < 10_000_000_000 ? publishRaw * 1000 : publishRaw;
  let previewBadge = cleanTitle(sub.title_left_icon?.text || nested.title_left_icon?.text || detail.title_left_icon?.text || '');
  if (!previewBadge && Array.isArray(sub.secondary_info_list)) {
    for (const entry of sub.secondary_info_list) {
      const text = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text);
      if (text && /预告|即将|敬请期待|待上线|预约/.test(text)) {
        previewBadge = text;
        break;
      }
    }
  }
  previewBadge ||= '预告';
  const rating = ratingOf(sub, nested, detail);
  return {
    series_id: seriesId,
    series_title: title,
    cover: appCover(sub.cover || sub.series_cover || nested.cover || nested.series_cover || detail.series_cover),
    episode_count: 0,
    upcoming: true,
    preview_badge: previewBadge,
    ...(scheduleText ? { schedule_text: scheduleText } : {}),
    ...(schedulePublishTime > 0 ? { schedule_publish_time: schedulePublishTime } : {}),
    ...(tags.length ? { tags } : {}),
    description: cleanTitle(sub.item_desc || sub.video_desc || sub.intro || nested.item_desc || nested.video_desc || detail.series_intro || ''),
    ...(rating !== null ? { rating } : {}),
    ...(heat ? { heat } : {}),
    content_type: '1007',
    source: 'hongguo',
    url: `https://hongguoduanju.com/detail?series_id=${seriesId}`,
    ...extra,
  };
}

function isUpcomingVideoEntry(video) {
  if (!video || typeof video !== 'object') return false;
  if (Number(video.content_type) === 1007) return true;
  return Boolean(video.subscribe_item && typeof video.subscribe_item === 'object' && !(Number(video.episode_cnt ?? video.episode_count) > 0));
}

function collectUpcomingFromCell(cell, extra = {}) {
  const out = [];
  if (Array.isArray(cell?.subscribe_items)) {
    for (const sub of cell.subscribe_items) {
      const item = toSubscribeSearchItem(sub, extra);
      if (item) out.push(item);
    }
  }
  if (cell?.subscribe_item && typeof cell.subscribe_item === 'object') {
    const item = toSubscribeSearchItem(cell.subscribe_item, extra);
    if (item) out.push(item);
  }
  if (Array.isArray(cell?.video_data)) {
    for (const video of cell.video_data) {
      if (!isUpcomingVideoEntry(video)) continue;
      const item = toSubscribeSearchItem(video, extra);
      if (item) out.push(item);
    }
  }
  return out;
}

function parseLynxCell(cell) {
  if (!cell?.lynx_data) return null;
  if (typeof cell.lynx_data === 'object') return cell.lynx_data;
  if (typeof cell.lynx_data !== 'string') return null;
  try { return JSON.parse(cell.lynx_data); } catch { return null; }
}

function parseSearchPayload(payload, { page = 1 } = {}) {
  page = parseSearchInteger(page);
  if (page === null || page < 1 || page > 50) throw appError('App 搜索页码需为 1 至 50 的整数', 'APP_INPUT');
  if (!payload || typeof payload !== 'object') throw appError('App 搜索返回空响应', 'APP_EMPTY');
  if (Number(payload.code ?? 0) !== 0) throw appError('App 搜索返回业务错误', 'APP_BUSINESS');
  const tabs = Array.isArray(payload.search_tabs) ? payload.search_tabs : payload.data?.search_tabs;
  if (!Array.isArray(tabs)) throw appError('App 搜索数据结构异常', 'APP_SCHEMA');
  const tab = tabs.find(item => Number(item?.tab_type) === SEARCH_TAB);
  if (!tab) throw appError('App 搜索暂未返回短剧结果', 'APP_TAB_MISSING');
  const seen = new Set(), results = [];
  const pushItem = item => {
    if (!item || seen.has(item.series_id)) return;
    seen.add(item.series_id);
    results.push(item);
  };
  const expandNode = (node, depth = 0, extra = {}) => {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const entry of node) expandNode(entry, depth, extra);
      return;
    }
    if (typeof node !== 'object') return;
    const nodeName = String(node.cell_name || '');
    const nodeUrl = String(node.cell_url || '');
    const isSeriesCard = nodeName === '系列剧' || nodeUrl.includes('same_ip_same_series_land_page');
    const nextExtra = isSeriesCard && !extra.same_series ? { ...extra, same_series: true } : extra;

    const videos = Array.isArray(node.video_data) ? node.video_data.filter(playableSeries) : [];
    const sharedCell = videos.length > 1;
    for (const video of videos) {
      pushItem(toSearchItem(video, node, nextExtra, { sharedCell }));
    }
    if (!Array.isArray(node.video_data) && playableSeries(node)) {
      pushItem(toSearchItem(node, {}, nextExtra, { sharedCell: true }));
    }
    for (const item of collectUpcomingFromCell(node, nextExtra)) {
      pushItem(item);
    }
    for (const key of ['cell_data', 'data', 'items']) {
      if (Array.isArray(node[key])) {
        expandNode(node[key], depth + 1, nextExtra);
      }
    }
    const lynx = parseLynxCell(node);
    if (lynx) {
      const lynxName = String(lynx?.cell_name || nodeName);
      const lynxUrl = String(lynx?.cell_url || nodeUrl);
      const lynxSeries = lynxName === '系列剧' || lynxUrl.includes('same_ip_same_series_land_page');
      const lynxExtra = lynxSeries && !nextExtra.same_series ? { ...nextExtra, same_series: true } : nextExtra;
      expandNode(lynx, depth + 1, lynxExtra);
    }
  };
  expandNode(Array.isArray(tab.data) ? tab.data : [], 0, {});
  const hasMore = tab.has_more === true && page < 50;
  return {
    success: true,
    results,
    page,
    total: 0,
    totalPages: 0,
    hasMore,
    nextPage: hasMore ? page + 1 : null,
    channel: 'app',
    cursor: {
      search_id: String(tab.search_id || ''),
      passback: String(tab.passback || ''),
      next_offset: parseSearchInteger(tab.next_offset),
    },
  };
}

function writeSeriesSeasonsCache(key, value) {
  if (seriesSeasonsCache.size >= SERIES_PLAN_CACHE_LIMIT) {
    const oldest = seriesSeasonsCache.keys().next().value;
    if (oldest !== undefined) seriesSeasonsCache.delete(oldest);
  }
  seriesSeasonsCache.set(key, { at: Date.now(), value });
}

function extractSeasonsFromBlock(block, pushSeason) {
  const blockVideos = Array.isArray(block?.video_data) ? block.video_data.filter(playableSeries) : [];
  const blockShared = blockVideos.length > 1;
  for (const video of blockVideos) {
    pushSeason(toSearchItem(video, block, { same_series: true }, { sharedCell: blockShared }));
  }
  for (const item of collectUpcomingFromCell(block, { same_series: true })) {
    pushSeason(item);
  }
  const cells = Array.isArray(block?.cell_data) ? block.cell_data : [];
  for (const cell of cells) {
    const videos = Array.isArray(cell?.video_data) ? cell.video_data.filter(playableSeries) : [];
    const sharedCell = videos.length > 1;
    for (const video of videos) {
      pushSeason(toSearchItem(video, cell, { same_series: true }, { sharedCell }));
    }
    for (const item of collectUpcomingFromCell(cell, { same_series: true })) {
      pushSeason(item);
    }
    const lynx = parseLynxCell(cell);
    for (const item of collectUpcomingFromCell(lynx, { same_series: true })) {
      pushSeason(item);
    }
    if (Array.isArray(lynx?.cell_data)) {
      for (const subCell of lynx.cell_data) {
        const subVideos = Array.isArray(subCell?.video_data) ? subCell.video_data.filter(playableSeries) : [];
        const subShared = subVideos.length > 1;
        for (const subVideo of subVideos) {
          pushSeason(toSearchItem(subVideo, subCell, { same_series: true }, { sharedCell: subShared }));
        }
        for (const item of collectUpcomingFromCell(subCell, { same_series: true })) {
          pushSeason(item);
        }
      }
    }
  }
  return cells.length + blockVideos.length;
}

async function fetchSeriesSeasons(seriesId, { deadline = 0, maxPages = 5, request = defaultRequest, useCache, identityRequest = getPlaybackDevice, v5Fallback } = {}) {
  const id = safeIdString(seriesId).trim();
  if (!/^\d{6,30}$/.test(id)) return { success: false, results: [], error: '无效的剧集 ID' };
  const isDefaultTransport = request === defaultRequest;
  const allowV5Fallback = v5Fallback === undefined ? isDefaultTransport : v5Fallback === true;
  const caching = useCache === undefined ? isDefaultTransport : useCache === true;
  const budget = Number(deadline) > 0 ? deadline : Date.now() + DEFAULT_TIMEOUT_MS;
  if (caching) {
    const cached = seriesSeasonsCache.get(id);
    if (cached && Date.now() - cached.at < SERIES_PLAN_CACHE_TTL_MS) {
      return { success: true, results: cached.value.map(item => ({ ...item })) };
    }
    const existing = seriesSeasonsPending.get(id);
    if (existing && existing.budget >= Math.min(budget, Date.now() + 2000)) {
      const shared = await existing.promise;
      return { ...shared, results: (shared.results || []).map(item => ({ ...item })) };
    }
  }
  if (isDefaultTransport && Date.now() < seriesSeasonsCooldownUntil) {
    return { success: false, results: [], error: '系列剧接口冷却中' };
  }
  if (budget <= Date.now()) {
    return { success: false, results: [], error: '查询同系列季度超时' };
  }
  const recordFailure = () => {
    if (!isDefaultTransport) return;
    seriesSeasonsConsecutiveFailures += 1;
    if (seriesSeasonsConsecutiveFailures >= SERIES_PLAN_FAILURE_THRESHOLD) {
      seriesSeasonsCooldownUntil = Date.now() + SERIES_PLAN_COOLDOWN_MS;
    }
  };
  const recordSuccess = () => {
    if (!isDefaultTransport) return;
    seriesSeasonsConsecutiveFailures = 0;
    seriesSeasonsCooldownUntil = 0;
  };
  let pendingEntry = null;
  const run = (async () => {
    let landPageFailed = false;
    const seen = new Set();
    const results = [];
    const pushSeason = item => {
      if (item && !seen.has(item.series_id)) {
        seen.add(item.series_id);
        results.push(item);
        return true;
      }
      return false;
    };
    let offset = 0;
    let sessionId = '';
    let fetchedAnyPage = false;
    let completed = false;
    const pageLimit = Math.max(1, Math.min(10, Number(maxPages) || 5));
    // 真实网络环境下直接用已注册设备 V5 74532 走 api5-normal-lq：一次请求即可带出含 1007 预告季的同系列全季，
    // 彻底消除「匿名 73532 land_page -> 匿名 single_col -> V5 single_col -> V5 land_page」4 次串行瀑布流。
    let v5Identity = null;
    if (isDefaultTransport && allowV5Fallback) {
      try {
        v5Identity = await identityRequest(requestJson);
      } catch {
        v5Identity = null;
      }
    }
    const useDirectV5 = Boolean(isDefaultTransport && allowV5Fallback && v5Identity);
    for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
      if (budget <= Date.now()) break;
      const params = {
        scene: '10',
        from: 'same_ip_same_series_land_page',
        stick_ids: id,
        offset: String(offset),
      };
      if (sessionId) params.session_id = sessionId;
      const signed = useDirectV5
        ? signedV5ReadRequest(SERIES_PLAN_PATH, params, v5Identity, { host: 'api5-normal-lq.fqnovel.com' })
        : signedMetadataRequest(
            SERIES_PLAN_PATH,
            params,
            null,
            isDefaultTransport ? { host: 'api5-normal-lq.fqnovel.com' } : undefined,
          );
      const payload = await request(signed, budget);
      if (!payload || typeof payload !== 'object' || Number(payload.code ?? 0) !== 0) {
        if (pageIndex === 0) {
          landPageFailed = true;
        }
        break;
      }
      fetchedAnyPage = true;
      recordSuccess();
      const blocks = Array.isArray(payload.data) ? payload.data : [];
      let addedOnPage = 0;
      let totalCells = 0;
      const pushPageSeason = item => {
        if (pushSeason(item)) addedOnPage += 1;
      };
      for (const block of blocks) {
        totalCells += extractSeasonsFromBlock(block, pushPageSeason);
      }
      const paginationBlock = blocks.find(item => item?.has_more === true) || blocks[0] || null;
      if (paginationBlock?.has_more !== true || totalCells === 0 || addedOnPage === 0) {
        completed = true;
        break;
      }
      const nextOffset = parseSearchInteger(paginationBlock.next_offset);
      if (nextOffset === null || nextOffset <= offset) {
        completed = true;
        break;
      }
      offset = nextOffset;
      if (paginationBlock.session_id) sessionId = String(paginationBlock.session_id);
      if (pageIndex === pageLimit - 1) completed = true;
    }
    // 直连 V5 74532 场景：单季剧（results.length === 0 且未失败）立即止步，不再串行追加补查；
    // 仅在多季剧尚无预告项或 land_page 失败时，用 V5 补查 1 次 single_col_same_ip_series。
    if (useDirectV5) {
      const needsV5SingleCol = !results.some(item => item.upcoming)
        && (landPageFailed || results.length > 0)
        && budget - Date.now() > 400;
      if (needsV5SingleCol) {
        try {
          const singleColSigned = signedV5ReadRequest(SERIES_PLAN_PATH, {
            scene: '10',
            from: 'single_col_same_ip_series',
            book_id: id,
            filter_ids: id,
            user_is_login: '0',
            session_uuid: crypto.randomUUID(),
          }, v5Identity, { host: 'api5-normal-lq.fqnovel.com' });
          const singleColPayload = await request(singleColSigned, budget);
          if (singleColPayload && typeof singleColPayload === 'object' && Number(singleColPayload.code ?? 0) === 0) {
            const singleColBlocks = Array.isArray(singleColPayload.data) ? singleColPayload.data : [];
            for (const block of singleColBlocks) {
              extractSeasonsFromBlock(block, pushSeason);
            }
            if (!fetchedAnyPage) {
              fetchedAnyPage = true;
              completed = true;
              recordSuccess();
            }
          }
        } catch {
          // 单季剧或网络抖动时安静忽略补查异常，保留主请求结果。
        }
      }
    } else {
      // 非 V5 直连路径（单元测试自定义 request 或设备身份未就绪回退）：保持原渐进补查契约
      const needsSingleColSupplement = (!results.some(item => item.upcoming) && (completed || landPageFailed))
        && budget - Date.now() > 300;
      if (needsSingleColSupplement) {
        try {
          const singleColSigned = signedMetadataRequest(SERIES_PLAN_PATH, {
            scene: '10',
            from: 'single_col_same_ip_series',
            book_id: id,
            filter_ids: id,
            user_is_login: '0',
            session_uuid: crypto.randomUUID(),
          }, null, isDefaultTransport ? { host: 'api5-normal-lq.fqnovel.com' } : undefined);
          const singleColPayload = await request(singleColSigned, budget);
          if (singleColPayload && typeof singleColPayload === 'object' && Number(singleColPayload.code ?? 0) === 0) {
            const singleColBlocks = Array.isArray(singleColPayload.data) ? singleColPayload.data : [];
            for (const block of singleColBlocks) {
              extractSeasonsFromBlock(block, pushSeason);
            }
            if (!fetchedAnyPage) {
              fetchedAnyPage = true;
              completed = true;
              recordSuccess();
            }
          }
        } catch {
          // 单季剧或网络抖动时安静忽略补查异常，保留主请求结果。
        }
      }
      if (allowV5Fallback && !results.some(item => item.upcoming) && budget - Date.now() > 600) {
        try {
          const identity = await identityRequest(requestJson);
          const v5Attempts = [
            {
              scene: '10',
              from: 'single_col_same_ip_series',
              book_id: id,
              filter_ids: id,
              user_is_login: '0',
              session_uuid: crypto.randomUUID(),
            },
            {
              scene: '10',
              from: 'same_ip_same_series_land_page',
              stick_ids: id,
              offset: '0',
            },
          ];
          for (const v5Params of v5Attempts) {
            if (results.some(item => item.upcoming) || budget - Date.now() <= 400) break;
            const v5Signed = signedV5ReadRequest(SERIES_PLAN_PATH, v5Params, identity, { host: 'api5-normal-lq.fqnovel.com' });
            const v5Payload = await request(v5Signed, budget);
            if (v5Payload && typeof v5Payload === 'object' && Number(v5Payload.code ?? 0) === 0) {
              const v5Blocks = Array.isArray(v5Payload.data) ? v5Payload.data : [];
              for (const block of v5Blocks) {
                extractSeasonsFromBlock(block, pushSeason);
              }
              if (!fetchedAnyPage) {
                fetchedAnyPage = true;
                completed = true;
                recordSuccess();
              }
            }
          }
        } catch {
          // 安静忽略 V5 补查异常，保留已有结果。
        }
      }
    }
    if (!fetchedAnyPage) {
      if (landPageFailed) recordFailure();
      return { success: false, results: [], error: landPageFailed ? '系列剧接口返回异常' : '查询同系列季度超时' };
    }
    if (caching && completed) writeSeriesSeasonsCache(id, results);
    return { success: true, results, ...(completed ? {} : { partial: true }) };
  })().catch(error => {
    recordFailure();
    return { success: false, results: [], error: error?.message || '查询同系列季度失败' };
  }).finally(() => {
    if (caching && seriesSeasonsPending.get(id) === pendingEntry) seriesSeasonsPending.delete(id);
  });

  if (caching && !seriesSeasonsPending.has(id)) {
    pendingEntry = { promise: run, budget };
    seriesSeasonsPending.set(id, pendingEntry);
  }
  const outcome = await run;
  return { ...outcome, results: (outcome.results || []).map(item => ({ ...item })) };
}

const normalizeMatchTitle = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

function buildV5SearchRequest({ keyword, page = 1, cursor = null, identity, host = 'api5-normal-lq.fqnovel.com' }) {
  const offset = parseSearchInteger(cursor?.next_offset) ?? (page - 1) * 20;
  const params = {
    query: String(keyword || '').slice(0, 80),
    count: '20',
    tab_type: String(SEARCH_TAB),
    bookshelf_search_plan: '4',
    use_correct: 'true',
    user_is_login: '0',
    offset: String(offset),
  };
  if (cursor?.search_id) params.search_id = cursor.search_id;
  if (cursor?.passback) params.passback = cursor.passback;
  return signedV5ReadRequest(SEARCH_API_PATH, params, identity, { host });
}

async function searchApp(keyword, { page = 1, cursor = null, deadline = 0, request = defaultRequest, identityRequest = getPlaybackDevice, v5Fallback, host = '' } = {}) {
  const kw = cleanTitle(keyword);
  if (!kw || kw.length > 80) throw appError('App 搜索词无效', 'APP_INPUT');
  const pg = parseSearchInteger(page);
  if (pg === null || pg < 1 || pg > 50) throw appError('App 搜索页码需为 1 至 50 的整数', 'APP_INPUT');
  if (pg > 1 && !cursor?.search_id && !cursor?.passback && parseSearchInteger(cursor?.next_offset) === null) {
    throw appError('App 搜索游标已失效，请重新搜索', 'APP_CURSOR');
  }
  const budget = Number(deadline) > 0 ? deadline : Date.now() + DEFAULT_TIMEOUT_MS;
  if (budget <= Date.now()) throw appError('App 搜索超时', 'APP_TIMEOUT');
  const identity = await identityRequest(requestJson);
  if (budget <= Date.now()) throw appError('App 搜索超时', 'APP_TIMEOUT');
  const isDefaultTransport = request === defaultRequest;
  const allowV5 = v5Fallback === undefined ? isDefaultTransport : v5Fallback === true;
  // 真实网络环境下直接优先走 V5 74532（api5-normal-lq + X-Tt-Store-Region: cn / did），
  // 单次请求即可返回完整已上线剧集与 1007 预告季，消除旧版 72232 -> 串行 V5 74532 的双倍往返耗时；
  // 仅当 V5 异常失败时回退旧版 72232 签名。单元测试自定义 request 保持原有契约。
  const primaryHost = host || (isDefaultTransport ? 'api5-normal-lq.fqnovel.com' : '');
  if (isDefaultTransport && allowV5 && !host) {
    try {
      const v5Signed = buildV5SearchRequest({ keyword: kw, page: pg, cursor, identity, host: primaryHost });
      const v5Payload = await request(v5Signed, budget);
      return parseSearchPayload(v5Payload, { page: pg });
    } catch (v5Error) {
      if (budget - Date.now() <= 800) throw v5Error;
      const legacySigned = signedSearchRequest({ keyword: kw, page: pg, cursor, identity, host: primaryHost });
      const legacyPayload = await request(legacySigned, budget);
      return parseSearchPayload(legacyPayload, { page: pg });
    }
  }
  const signed = signedSearchRequest({ keyword: kw, page: pg, cursor, identity, ...(primaryHost ? { host: primaryHost } : {}) });
  let primary = null;
  let primaryError = null;
  try {
    const payload = await request(signed, budget);
    primary = parseSearchPayload(payload, { page: pg });
  } catch (error) {
    primaryError = error;
  }
  if (!primary) {
    if (!allowV5 || budget - Date.now() <= 800) throw primaryError;
    const v5Signed = buildV5SearchRequest({ keyword: kw, page: pg, cursor, identity });
    const v5Payload = await request(v5Signed, budget);
    return parseSearchPayload(v5Payload, { page: pg });
  }
  const kwNorm = normalizeMatchTitle(kw);
  const hasExactMatch = kwNorm.length >= 2 && primary.results.some(item => normalizeMatchTitle(item.series_title) === kwNorm);
  const hasUpcoming = primary.results.some(item => item.upcoming === true);
  if (allowV5 && pg === 1 && !hasExactMatch && !hasUpcoming && budget - Date.now() > 1200) {
    try {
      const v5Signed = buildV5SearchRequest({ keyword: kw, page: 1, cursor: null, identity });
      const v5Payload = await request(v5Signed, budget);
      const v5Parsed = parseSearchPayload(v5Payload, { page: 1 });
      if (v5Parsed.results.length) {
        const seen = new Set(primary.results.map(item => String(item.series_id)));
        const extras = [];
        for (const item of v5Parsed.results) {
          const id = String(item.series_id);
          if (seen.has(id)) continue;
          const titleNorm = normalizeMatchTitle(item.series_title);
          if (item.upcoming === true || (kwNorm.length >= 2 && titleNorm.includes(kwNorm))) {
            seen.add(id);
            extras.push(item);
          }
        }
        if (extras.length) {
          primary = { ...primary, results: [...extras, ...primary.results] };
        }
      }
    } catch {
      // 保留首轮搜索结果。
    }
  }
  return primary;
}

module.exports = { searchApp, fetchSeriesSeasons, resetSeriesSeasonsState, parseSearchPayload, cleanTitle, appCover, DEFAULT_TIMEOUT_MS };
