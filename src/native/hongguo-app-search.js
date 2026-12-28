// Registered, signed App search; the caller chooses website/new-release fallback.
const { signedSearchRequest, signedMetadataRequest, parseSearchInteger, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');

const SEARCH_TAB = 11;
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
    for (const key of ['rating', 'score', 'series_score', 'book_score', 'score_text']) {
      const raw = src[key];
      if (raw == null || raw === '') continue;
      const match = String(raw).trim().match(/^(\d+(?:\.\d+)?)\s*分?$/);
      if (!match) continue;
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0 && num <= 10) return Math.round(num * 10) / 10;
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
  const title = cleanTitle(
    cellScope?.search_high_light?.title?.text
    || album.title
    || video.title
    || detail.series_title
    || cellScope?.cell_name
    || ''
  );
  if (!title || !/^\d{1,30}$/.test(seriesId)) return null;
  const rating = cellScope ? ratingOf(album, video, detail, cellScope) : ratingOf(album, video, detail);
  const heat = cellScope ? heatOf(album, video, detail, cellScope) : heatOf(album, video, detail);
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
    content_type: contentType,
    source: 'hongguo',
    url: `https://hongguoduanju.com/detail?series_id=${seriesId}`,
    ...extra,
  };
}

function toSubscribeSearchItem(sub, extra = {}) {
  if (!sub || typeof sub !== 'object') return null;
  const seriesId = safeIdString(sub.item_id_str ?? sub.item_id ?? sub.series_id);
  const title = cleanTitle(sub.name || sub.title || sub.series_title || '');
  if (!title || !/^\d{1,30}$/.test(seriesId)) return null;
  const tags = tagsFromVideo(sub);
  let heat = '';
  if (Array.isArray(sub.sub_title_list)) {
    for (const entry of sub.sub_title_list) {
      const text = cleanTitle(typeof entry === 'string' ? entry : entry?.content || entry?.text);
      if (!text) continue;
      if (!heat && /预约|热度|在看/.test(text)) {
        heat = text;
      } else if (!tags.includes(text) && tags.length < 4) {
        tags.push(text);
      }
    }
  }
  const publishRaw = Number(sub.schedule_publish_time || sub.expected_publish_time) || 0;
  const schedulePublishTime = publishRaw > 0 && publishRaw < 10_000_000_000 ? publishRaw * 1000 : publishRaw;
  const scheduleText = cleanTitle(sub.sub_info || sub.expected_rec_text || '');
  const previewBadge = cleanTitle(sub.title_left_icon?.text || '') || '预告';
  return {
    series_id: seriesId,
    series_title: title,
    cover: appCover(sub.cover),
    episode_count: 0,
    upcoming: true,
    preview_badge: previewBadge,
    ...(scheduleText ? { schedule_text: scheduleText } : {}),
    ...(schedulePublishTime > 0 ? { schedule_publish_time: schedulePublishTime } : {}),
    ...(tags.length ? { tags } : {}),
    description: cleanTitle(sub.item_desc || sub.video_desc || sub.intro || ''),
    ...(heat ? { heat } : {}),
    content_type: '1007',
    source: 'hongguo',
    url: `https://hongguoduanju.com/detail?series_id=${seriesId}`,
    ...extra,
  };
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
  for (const cell of Array.isArray(tab.data) ? tab.data : []) {
    const videos = Array.isArray(cell?.video_data) ? cell.video_data.filter(playableSeries) : [];
    const sharedCell = videos.length > 1;
    for (const video of videos) {
      pushItem(toSearchItem(video, cell, {}, { sharedCell }));
    }
    if (Array.isArray(cell?.subscribe_items)) {
      for (const sub of cell.subscribe_items) {
        pushItem(toSubscribeSearchItem(sub));
      }
    }
    const lynx = parseLynxCell(cell);
    const lynxName = String(cell?.cell_name || lynx?.cell_name || '');
    const lynxUrl = String(cell?.cell_url || lynx?.cell_url || '');
    const isSeriesCard = lynxName === '系列剧' || lynxUrl.includes('same_ip_same_series_land_page');
    const isAltVersionCard = lynxName === '其他版本' || lynxUrl.includes('same_ip_diff_series_land_page');
    if (Array.isArray(lynx?.cell_data) && (isSeriesCard || isAltVersionCard)) {
      for (const subCell of lynx.cell_data) {
        const subVideos = Array.isArray(subCell?.video_data) ? subCell.video_data.filter(playableSeries) : [];
        const subShared = subVideos.length > 1;
        for (const subVideo of subVideos) {
          pushItem(toSearchItem(subVideo, subCell, isSeriesCard ? { same_series: true } : {}, { sharedCell: subShared }));
        }
        if (Array.isArray(subCell?.subscribe_items)) {
          for (const sub of subCell.subscribe_items) {
            pushItem(toSubscribeSearchItem(sub, isSeriesCard ? { same_series: true } : {}));
          }
        }
      }
    }
  }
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

async function fetchSeriesSeasons(seriesId, { deadline = 0, maxPages = 5, request = defaultRequest, useCache } = {}) {
  const id = safeIdString(seriesId).trim();
  if (!/^\d{6,30}$/.test(id)) return { success: false, results: [], error: '无效的剧集 ID' };
  const isDefaultTransport = request === defaultRequest;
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
    const seen = new Set();
    const results = [];
    let offset = 0;
    let sessionId = '';
    let fetchedAnyPage = false;
    let completed = false;
    const pageLimit = Math.max(1, Math.min(10, Number(maxPages) || 5));
    for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
      if (budget <= Date.now()) break;
      const params = {
        scene: '10',
        from: 'same_ip_same_series_land_page',
        stick_ids: id,
        offset: String(offset),
      };
      if (sessionId) params.session_id = sessionId;
      const signed = signedMetadataRequest(SERIES_PLAN_PATH, params);
      const payload = await request(signed, budget);
      if (!payload || typeof payload !== 'object' || Number(payload.code ?? 0) !== 0) {
        if (pageIndex === 0) {
          recordFailure();
          return { success: false, results: [], error: '系列剧接口返回异常' };
        }
        break;
      }
      fetchedAnyPage = true;
      recordSuccess();
      const block = Array.isArray(payload.data) ? payload.data[0] : null;
      const cells = Array.isArray(block?.cell_data) ? block.cell_data : [];
      let addedOnPage = 0;
      for (const cell of cells) {
        const videos = Array.isArray(cell?.video_data) ? cell.video_data.filter(playableSeries) : [];
        const sharedCell = videos.length > 1;
        for (const video of videos) {
          const item = toSearchItem(video, cell, { same_series: true }, { sharedCell });
          if (item && !seen.has(item.series_id)) {
            seen.add(item.series_id);
            results.push(item);
            addedOnPage += 1;
          }
        }
        if (Array.isArray(cell?.subscribe_items)) {
          for (const sub of cell.subscribe_items) {
            const item = toSubscribeSearchItem(sub, { same_series: true });
            if (item && !seen.has(item.series_id)) {
              seen.add(item.series_id);
              results.push(item);
              addedOnPage += 1;
            }
          }
        }
      }
      if (block?.has_more !== true || !cells.length || addedOnPage === 0) {
        completed = true;
        break;
      }
      const nextOffset = parseSearchInteger(block.next_offset);
      if (nextOffset === null || nextOffset <= offset) {
        completed = true;
        break;
      }
      offset = nextOffset;
      if (block.session_id) sessionId = String(block.session_id);
      if (pageIndex === pageLimit - 1) completed = true;
    }
    if (!fetchedAnyPage) {
      return { success: false, results: [], error: '查询同系列季度超时' };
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

async function searchApp(keyword, { page = 1, cursor = null, deadline = 0, request = defaultRequest } = {}) {
  const kw = cleanTitle(keyword);
  if (!kw || kw.length > 80) throw appError('App 搜索词无效', 'APP_INPUT');
  const pg = parseSearchInteger(page);
  if (pg === null || pg < 1 || pg > 50) throw appError('App 搜索页码需为 1 至 50 的整数', 'APP_INPUT');
  if (pg > 1 && !cursor?.search_id && !cursor?.passback && parseSearchInteger(cursor?.next_offset) === null) {
    throw appError('App 搜索游标已失效，请重新搜索', 'APP_CURSOR');
  }
  const budget = Number(deadline) > 0 ? deadline : Date.now() + DEFAULT_TIMEOUT_MS;
  if (budget <= Date.now()) throw appError('App 搜索超时', 'APP_TIMEOUT');
  const identity = await getPlaybackDevice(requestJson);
  if (budget <= Date.now()) throw appError('App 搜索超时', 'APP_TIMEOUT');
  const signed = signedSearchRequest({ keyword: kw, page: pg, cursor, identity });
  const payload = await request(signed, budget);
  return parseSearchPayload(payload, { page: pg });
}

module.exports = { searchApp, fetchSeriesSeasons, resetSeriesSeasonsState, parseSearchPayload, cleanTitle, appCover, DEFAULT_TIMEOUT_MS };
