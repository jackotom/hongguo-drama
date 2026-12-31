/**
 * 发现/搜索/分享增强模块：
 * - 搜索联想词（/reading/bookapi/search/suggest/v）
 * - 手机红果分享短链解析（novelquickapp.com/s/... 安全跳转）与一键生成官方分享短链
 * - 刷剧偏好/屏蔽标签与「不感兴趣」过滤
 */
const { signedAccountRequest, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');
const { normalizeCoverUrl } = require('./cover-url');

const SHARE_ALLOWED_HOSTS = ['novelquickapp.com', 'hongguoduanju.com', 'fqnovel.com', 'snssdk.com'];
const SHARE_URL_RE = /https?:\/\/(?:(?:[a-z0-9-]+\.)?novelquickapp\.com\/[^\s"'<>]+|(?:[a-z0-9-]+\.)?hongguoduanju\.com\/[^\s"'<>]+)/i;

function isAllowedShareHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return SHARE_ALLOWED_HOSTS.some(domain => lower === domain || lower.endsWith(`.${domain}`));
}

function cleanText(value, limit = 160) {
  return String(value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function parseShareSeriesFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
    if (parsed.port && parsed.port !== defaultPort) return null;
    if (!isAllowedShareHost(parsed.hostname)) return null;
    const keys = ['series_id', 'book_id', 'drama_id', 'album_id', 'id'];
    let seriesId = '';
    for (const key of keys) {
      const candidate = String(parsed.searchParams.get(key) || '').trim();
      if (/^\d{6,30}$/.test(candidate)) { seriesId = candidate; break; }
    }
    if (!seriesId) {
      const pathMatch = parsed.pathname.match(/\/(?:video|series|short-play|detail|play)\/(\d{6,30})(?:\/|$)/i)
        || parsed.pathname.match(/(\d{15,24})/);
      if (pathMatch) seriesId = pathMatch[1];
    }
    if (!seriesId) return null;
    const epRaw = Number(parsed.searchParams.get('episode') || parsed.searchParams.get('vid_index') || parsed.searchParams.get('index') || 0);
    const vidIndex = Number.isInteger(epRaw) && epRaw > 0 && epRaw <= 10000 ? epRaw : 0;
    return { seriesId, vidIndex, resolvedUrl: parsed.href };
  } catch {
    return null;
  }
}

async function defaultHeadRequest(url) {
  const axios = require('axios');
  const response = await axios({
    url,
    method: 'GET',
    maxRedirects: 0,
    timeout: 8000,
    responseType: 'text',
    transformResponse: [data => data],
    maxContentLength: 512 * 1024,
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      Accept: 'text/html,application/xhtml+xml,*/*',
    },
    validateStatus: () => true,
  });
  return { status: response.status, headers: response.headers || {}, data: typeof response.data === 'string' ? response.data : '' };
}

async function resolveShareLink(input, { httpRequest = defaultHeadRequest } = {}) {
  const text = String(input || '').trim();
  if (!text) return { success: false, error: '请输入或粘贴红果分享链接' };
  const directId = /^\d{6,30}$/.test(text) ? text : '';
  if (directId) return { success: true, seriesId: directId, vidIndex: 0 };

  const match = SHARE_URL_RE.exec(text);
  if (!match) return { success: false, error: '未识别到红果分享链接' };
  let currentUrl = match[0].replace(/[),.;，。！？]+$/, '');
  if (/^http:\/\//i.test(currentUrl)) currentUrl = `https://${currentUrl.slice(7)}`;

  const direct = parseShareSeriesFromUrl(currentUrl);
  if (direct) return { success: true, ...direct };

  for (let hop = 0; hop < 5; hop += 1) {
    let parsed;
    try { parsed = new URL(currentUrl); } catch { return { success: false, error: '分享链接格式无效' }; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password
        || (parsed.port && parsed.port !== '443') || !isAllowedShareHost(parsed.hostname)) {
      return { success: false, error: '分享链接指向了不受支持的域名' };
    }
    const response = await httpRequest(parsed.href);
    const location = response?.headers?.location || response?.headers?.Location || '';
    if ([301, 302, 303, 307, 308].includes(response?.status) && location) {
      let nextUrl;
      try { nextUrl = new URL(location, parsed.href).href; } catch { return { success: false, error: '分享跳转地址无效' }; }
      const hit = parseShareSeriesFromUrl(nextUrl);
      if (hit) return { success: true, ...hit };
      currentUrl = /^http:\/\//i.test(nextUrl) ? `https://${nextUrl.slice(7)}` : nextUrl;
      continue;
    }
    const body = String(response?.data || '');
    const bodyMatch = body.match(/(?:series_id|book_id)["']?\s*[:=]\s*["']?(\d{10,24})/i);
    if (bodyMatch) {
      return { success: true, seriesId: bodyMatch[1], vidIndex: 0, resolvedUrl: parsed.href };
    }
    break;
  }
  return { success: false, error: '未能从该分享链接解析出剧集编号' };
}

function parseSearchSuggestions(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  const rows = Array.isArray(data?.query_result_v2) && data.query_result_v2.length ? data.query_result_v2
    : Array.isArray(data?.sug_list) ? data.sug_list
    : Array.isArray(data?.suggest_list) ? data.suggest_list
    : Array.isArray(data?.data_list) ? data.data_list
    : Array.isArray(data?.items) ? data.items : [];
  const items = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const book = row.book_info || row.video_detail || row.series_info || row;
    const seriesIdRaw = book.series_id_str || book.series_id || book.book_id_str || book.book_id
      || row.series_id || row.book_id || row.keyword || '';
    const seriesId = /^\d{6,30}$/.test(String(seriesIdRaw).trim()) ? String(seriesIdRaw).trim() : '';
    const text = cleanText(row.name || row.content || row.word || row.query || book.series_title || book.book_name || book.title || '', 80);
    if (!text) continue;
    const key = `${seriesId}:${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cover = normalizeCoverUrl(row.pic_url || book.series_cover || book.thumb_url || book.cover || row.cover || '');
    const subtitle = cleanText(row.sug_abstract || row.sub_title || row.tag || book.category || book.tags_text || '', 60);
    items.push({
      text,
      seriesId,
      cover,
      subtitle,
      kind: seriesId ? 'series' : 'keyword',
    });
    if (items.length >= 12) break;
  }
  if (!items.length && Array.isArray(data?.query_result)) {
    for (const raw of data.query_result) {
      const text = cleanText(raw, 80);
      if (!text) continue;
      const key = `:${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ text, seriesId: '', cover: '', subtitle: '', kind: 'keyword' });
      if (items.length >= 12) break;
    }
  }
  return items;
}

async function fetchSearchSuggest(keyword, {
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
  accountReadJson = null,
  signal,
} = {}) {
  const q = cleanText(keyword, 60);
  if (!q) return { success: true, items: [] };
  const params = { query: q, tab_type: '11' };
  const preserveLargeIntegerFields = ['keyword', 'series_id', 'book_id', 'series_id_str', 'book_id_str'];
  const deadline = Date.now() + 6000;
  if (typeof accountReadJson === 'function') {
    try {
      const payload = await accountReadJson('/reading/bookapi/search/suggest/v', params, {
        host: 'api5-normal-lq.fqnovel.com',
        deadline,
        signal,
        preserveLargeIntegerFields,
      });
      const items = parseSearchSuggestions(payload);
      if (items.length) return { success: true, items };
    } catch {
      // 账号会话不可用时静默回退匿名设备联想。
    }
  }
  const identity = await identityRequest(accountRequest, { signal });
  const signed = signedAccountRequest('/reading/bookapi/search/suggest/v', params, identity, { host: 'api5-normal-lq.fqnovel.com' });
  const payload = await accountRequest(signed.url, {
    method: 'GET',
    headers: signed.headers,
    preserveLargeIntegerFields,
  }, deadline, signal);
  return { success: true, items: parseSearchSuggestions(payload) };
}

async function generateShareLink({ seriesId, seriesTitle = '', vidIndex = 0 } = {}, {
  identityRequest = getPlaybackDevice,
  accountRequest = requestJson,
} = {}) {
  const sid = String(seriesId || '').trim();
  if (!/^\d{6,30}$/.test(sid)) return { success: false, error: '剧集编号无效，无法生成分享链接' };
  const ep = Number(vidIndex) > 0 ? Math.floor(Number(vidIndex)) : 0;
  const fallbackUrl = `https://hongguoduanju.com/video/${sid}`;
  const longUrl = `https://novelquickapp.com/hongguo/ug/pages/short-play?series_id=${sid}${ep > 0 ? `&vid_index=${ep}` : ''}`;
  let shortUrl = fallbackUrl;
  try {
    const identity = await identityRequest(accountRequest);
    const signed = signedAccountRequest('/reading/user/share/short_url/', {
      url: longUrl,
      series_id: sid,
    }, identity, { host: 'api5-normal-lq.fqnovel.com' });
    const payload = await accountRequest(signed.url, {
      method: 'GET',
      headers: signed.headers,
    }, Date.now() + 8000);
    const candidate = typeof payload?.data === 'string'
      ? payload.data.trim()
      : String(payload?.data?.short_url || payload?.data?.url || '').trim();
    if (candidate.length <= 512 && !/[\x00-\x1f\x7f\s]/.test(candidate)
        && /^https:\/\/(?:[a-z0-9-]+\.)?(?:novelquickapp\.com|hongguoduanju\.com)\/\S+$/i.test(candidate)) {
      shortUrl = candidate;
    }
  } catch {
    // 短链服务不可用时回退官方网页直达链接，保证复制分享始终可用。
  }
  const titlePart = cleanText(seriesTitle, 80);
  const label = [titlePart ? `《${titlePart}》` : '', ep > 0 ? `第${ep}集` : ''].filter(Boolean).join('');
  const shareText = `${label ? `${label} - ` : ''}免费好剧，尽在红果 ${shortUrl} 复制后打开「红果短剧」即可观看`;
  return { success: true, url: shortUrl, text: shareText };
}

function normalizeTagList(list) {
  const arr = Array.isArray(list)
    ? list
    : typeof list === 'string'
      ? list.split(/[,，、\n\r]+/)
      : [];
  return [...new Set(arr.map(item => cleanText(item, 24)).filter(Boolean))].slice(0, 30);
}

function itemTagCorpus(item) {
  const parts = [
    item?.series_title || item?.title || '',
    item?.category || '',
    item?.genre || '',
    item?.intro || item?.series_intro || item?.description || item?.desc || '',
    ...(Array.isArray(item?.tags) ? item.tags : []),
  ];
  return parts.join(' ').toLowerCase();
}

function filterByTaste(items, { preferTags = [], blockTags = [], dislikedIds = [] } = {}) {
  const list = Array.isArray(items) ? items : [];
  const blocked = normalizeTagList(blockTags).map(s => s.toLowerCase());
  const preferred = normalizeTagList(preferTags).map(s => s.toLowerCase());
  const disliked = new Set((Array.isArray(dislikedIds) ? dislikedIds : []).map(id => String(id || '').trim()).filter(Boolean));

  const kept = list.filter(item => {
    const sid = String(item?.series_id || item?.book_id || item?.id || '').trim();
    if (sid && disliked.has(sid)) return false;
    if (!blocked.length) return true;
    const corpus = itemTagCorpus(item);
    return !blocked.some(tag => corpus.includes(tag));
  });
  if (!preferred.length) return kept;
  const scored = kept.map((item, idx) => {
    const corpus = itemTagCorpus(item);
    const hits = preferred.reduce((acc, tag) => acc + (corpus.includes(tag) ? 1 : 0), 0);
    return { item, hits, idx };
  });
  scored.sort((a, b) => (b.hits - a.hits) || (a.idx - b.idx));
  return scored.map(entry => entry.item);
}

module.exports = {
  SHARE_ALLOWED_HOSTS,
  parseShareSeriesFromUrl,
  resolveShareLink,
  parseSearchSuggestions,
  fetchSearchSuggest,
  generateShareLink,
  normalizeTagList,
  filterByTaste,
};
