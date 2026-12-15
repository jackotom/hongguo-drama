const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { signedAccountRequest, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');
const { isPublicMediaUrl } = require('./web-media-guard');
const { boundedSignal, withAbort } = require('./request-signal');

const WEB_BASE = 'https://hongguoduanju.com';
const ACCOUNT_READ_HOSTS = [
  'api5-normal-sinfonlinea.fqnovel.com',
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-sinfonlinec.fqnovel.com',
];
const RETRYABLE_ACCOUNT_STATUSES = new Set([429, 502, 503, 504]);
const RETRYABLE_ACCOUNT_CODES = new Set(['ETIMEDOUT', 'ECONNABORTED']);
const WEB_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const WEB_QUERY = {
  aid: '513755', passport_jssdk_version: '3.4.10', passport_jssdk_type: 'normal',
  account_sdk_source: 'web', is_from_ttaccountsdk: '1', language: 'zh',
};

function safeMessage(error, fallback = '账号操作失败，请稍后重试') {
  return String(error?.message || fallback)
    .replace(/https?:\/\/\S+/gi, '[地址]')
    .replace(/(?:sessionid_ss|sessionid|sid_tt|sid_guard|uid_tt_ss|uid_tt|odin_tt|passport_csrf_token)=[^;\s]+/gi, '$1=[已隐藏]')
    .replace(/(?:cookie|authorization)\s*:\s*[^\r\n]+/gi, '[已隐藏]')
    .slice(0, 160);
}

function withTimeout(promise, timeout, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeout); }),
  ]).finally(() => clearTimeout(timer));
}

function cleanText(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

function cleanCover(value) {
  const text = String(value || '').trim();
  const url = text.startsWith('//') ? `https:${text}` : text;
  if (!isPublicMediaUrl(url)) return '';
  try {
    const parsed = new URL(url);
    if (/\.heic$/i.test(parsed.pathname) && /-reading-sign\.fqnovelpic\.com$/i.test(parsed.hostname)) {
      const source = parsed.pathname.split('~tplv-', 1)[0];
      return `https://p3-novel.byteimg.com${source}~tplv-shrink:320:0.webp`;
    }
    return /\.heic$/i.test(parsed.pathname) ? '' : url;
  } catch { return ''; }
}

function responseData(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('红果账号接口返回格式异常');
  if (payload.message && String(payload.message).trim().toLowerCase() !== 'success') {
    const description = payload.data?.description || payload.message;
    throw new Error(cleanText(description) || '红果账号操作未完成');
  }
  if (payload.code !== undefined && Number(payload.code) !== 0) {
    throw new Error(cleanText(payload.message || payload.msg) || `红果账号接口返回错误（${payload.code}）`);
  }
  if (!payload.data || typeof payload.data !== 'object') throw new Error('红果账号接口返回内容为空');
  return payload.data;
}

/**
 * 与 responseData 相同，但把 `data:null` 视为「空」而不是错误。
 * 官方部分接口（如已被 list 取代的 bookshelf/video/info）在空书架或版本变化后会返回
 * `code:0 + data:null`，旧逻辑抛「返回内容为空」，用户侧表现为「读取收藏失败」。
 */
function responseDataAllowingEmpty(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('红果账号接口返回格式异常');
  if (payload.message && String(payload.message).trim().toLowerCase() !== 'success') {
    const description = payload.data?.description || payload.message;
    throw new Error(cleanText(description) || '红果账号操作未完成');
  }
  if (payload.code !== undefined && Number(payload.code) !== 0) {
    throw new Error(cleanText(payload.message || payload.msg) || `红果账号接口返回错误（${payload.code}）`);
  }
  if (payload.data === null || payload.data === undefined) return null;
  if (typeof payload.data !== 'object') throw new Error('红果账号接口返回格式异常');
  return payload.data;
}

function pickField(source, keys) {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function pickNumber(source, keys) {
  for (const key of keys) {
    const value = Number(source?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

/**
 * 解析官方「我的 → 收藏」云端书架。
 *
 * 新版官方把「追剧/书架」快照搬到 `/reading/bookapi/bookshelf/video/list/v1/`；旧的
 * `/reading/bookapi/bookshelf/video/info/v1/` 在部分账号上直接返回 `code:0 + data:null`，
 * 旧解析器会误判为「格式已变化」。这里把 data:null 当作空书架，由上层先读 list 再回退 info。
 * 每项里真正的剧集信息放在 `video_data` 里，外层另带收藏时间、简介与标签。
 * 字段名在不同版本间有出入，这里按「外层优先、内层兜底」的顺序逐个尝试。
 */
function parseFavorites(payload) {
  const data = responseDataAllowingEmpty(payload);
  if (data === null) return []; // 空书架 / 旧接口已无该快照
  // 空书架时官方给的是 null；有条目时是数组。两者含义不同，不能混为一谈。
  if (!Object.prototype.hasOwnProperty.call(data, 'video_shelf_info')) {
    throw new Error('官方收藏数据格式已变化');
  }
  const rows = data.video_shelf_info == null ? [] : data.video_shelf_info;
  if (!Array.isArray(rows)) throw new Error('官方收藏数据格式已变化');
  const parsed = rows.map(row => {
    const video = row?.video_data && typeof row.video_data === 'object' ? row.video_data : row;
    const seriesId = pickField(video, ['series_id']) || pickField(row, ['series_id', 'book_id']);
    const title = pickField(row, ['series_title']) || pickField(video, ['title']) || pickField(row, ['book_name']);
    if (!/^\d{1,30}$/.test(seriesId) || !title) return null;
    const cover = cleanCover(pickField(row, ['series_cover_url']) || pickField(video, ['cover', 'cover_url', 'thumb_url']) || pickField(row, ['thumb_url']));
    const rawCount = Number(video?.episode_cnt ?? video?.episode_count ?? row?.episode_cnt ?? 0);
    const intro = cleanText(pickField(row, ['series_intro']) || pickField(video, ['video_desc']) || pickField(row, ['abstract']));
    const stamp = Number(row?.collect_time ?? row?.modify_time ?? 0);
    return {
      series_id: seriesId,
      itemId: pickField(row, ['book_id_str', 'book_id', 'series_id_str', 'series_id']) || seriesId,
      series_title: title,
      cover,
      intro,
      total: Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0,
      // collect_time 有秒和毫秒两种口径：10 位以内是秒，更长的是毫秒，统一成毫秒。
      collectedAt: stamp > 0 && stamp < 10_000_000_000 ? stamp * 1000 : stamp,
      account: true,
      onShelf: true,
      bookType: Math.max(1, Math.floor(Number(row?.book_type ?? video?.book_type) || 2)),
      contentType: Math.max(1, Math.floor(Number(row?.content_type ?? video?.content_type) || 1)),
      folderMemberships: [],
      folderIds: [],
      folderNames: [],
      folderId: '',
      folderName: '',
    };
  }).filter(Boolean)
    .sort((a, b) => b.collectedAt - a.collectedAt)
    .filter((row, index, list) => list.findIndex(item => item.series_id === row.series_id) === index);
  // 有条目却一条都解析不出来，多半是官方改了字段，需要如实报错而不是显示空列表。
  if (rows.length > 0 && parsed.length === 0) throw new Error('官方收藏条目格式已变化');
  return parsed;
}

/**
 * 官方收藏夹列表（`POST /reading/distribution/bookshelf_folder/list/v1/`）里的一个收藏夹。
 * 响应 `data.folders[]`：folder_id / folder_name / item_count / is_publish，另带预览 items。
 */
function parseBookshelfFolders(payload) {
  const data = responseDataAllowingEmpty(payload);
  if (data === null) return [];
  const rows = Array.isArray(data.folders) ? data.folders : [];
  return rows.map(row => {
    const id = pickField(row, ['folder_id_str', 'folder_id']);
    const name = pickField(row, ['folder_name', 'name']);
    if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id) || !name) return null;
    const covers = [];
    const preview = Array.isArray(row?.items) ? row.items : [];
    for (const item of preview.slice(0, 4)) {
      const cover = cleanCover(
        pickField(item, ['series_cover_url', 'thumb_url', 'cover_url', 'cover']) ||
        pickField(item?.video_detail, ['series_cover_url', 'thumb_url', 'cover_url', 'cover']) ||
        pickField(item?.video_detail?.video_data, ['cover', 'cover_url', 'thumb_url']),
      );
      if (cover) covers.push(cover);
    }
    const own = cleanCover(pickField(row, ['folder_cover', 'cover', 'cover_url']));
    if (!covers.length && own) covers.push(own);
    return {
      folder_id: id,
      folder_name: name,
      item_count: Math.floor(pickNumber(row, ['item_count', 'count'])),
      covers,
    };
  }).filter(Boolean);
}

function folderDetailPayload(folderId, offset, limit) {
  const id = String(folderId || '');
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) throw new Error('收藏夹编号无效');
  const numeric = Number(id);
  if (Number.isSafeInteger(numeric) && numeric > 0 && String(numeric) === id) {
    return { folder_id: numeric, offset, limit, has_detail: true };
  }
  return `{"folder_id":${id},"offset":${Math.max(0, Math.floor(Number(offset) || 0))},"limit":${Math.max(1, Math.floor(Number(limit) || 20))},"has_detail":true}`;
}

/**
 * 收藏夹内一条短剧（`POST /reading/distribution/bookshelf_folder/detail/v1/` 响应 `data.items[]`）。
 * 剧号优先取 `video_detail.video_data.series_id`，逐层兜底；`item_id` 与剧集号常相同。
 */
function parseBookshelfFolderItem(row, folder) {
  const video = row?.video_detail && typeof row.video_detail === 'object' ? row.video_detail : null;
  const videoData = video?.video_data && typeof video.video_data === 'object' ? video.video_data : null;
  const seriesId = pickField(videoData, ['series_id_str', 'series_id', 'book_id_str', 'book_id'])
    || pickField(video, ['series_id_str', 'series_id', 'book_id_str', 'book_id'])
    || pickField(row, ['series_id_str', 'series_id', 'book_id_str', 'book_id']);
  if (!/^\d{1,30}$/.test(seriesId)) return null;
  const title = pickField(row, ['series_title', 'book_name', 'title'])
    || pickField(video, ['series_title', 'book_name', 'title'])
    || pickField(videoData, ['title', 'book_name', 'series_title']);
  const cover = cleanCover(
    pickField(row, ['series_cover_url', 'thumb_url', 'cover_url', 'cover']) ||
    pickField(video, ['series_cover_url', 'thumb_url', 'cover_url', 'cover']) ||
    pickField(videoData, ['cover', 'cover_url', 'thumb_url']),
  );
  const rawCount = Math.max(
    pickNumber(row, ['episode_cnt', 'episode_count']),
    pickNumber(video, ['episode_cnt', 'episode_count']),
    pickNumber(videoData, ['episode_cnt', 'episode_count']),
  );
  return {
    series_id: seriesId,
    itemId: pickField(row, ['item_id_str', 'item_id', 'book_id_str', 'book_id']) || seriesId,
    series_title: title || `剧集 ${seriesId}`,
    cover,
    intro: '',
    total: rawCount > 0 ? Math.floor(rawCount) : 0,
    collectedAt: 0,
    account: true,
    onShelf: false,
    bookType: Math.max(1, Math.floor(Number(row?.book_type ?? video?.book_type) || 2)),
    contentType: Math.max(1, Math.floor(Number(row?.content_type ?? video?.content_type) || 1)),
    folderMemberships: folder?.folder_id ? [{
      folderId: folder.folder_id,
      folderName: folder.folder_name,
      itemId: pickField(row, ['item_id_str', 'item_id', 'book_id_str', 'book_id']) || seriesId,
      contentType: Math.max(1, Math.floor(Number(row?.content_type ?? video?.content_type) || 1)),
      bookType: Math.max(1, Math.floor(Number(row?.book_type ?? video?.book_type) || 2)),
    }] : [],
    folderIds: folder?.folder_id ? [folder.folder_id] : [],
    folderNames: folder?.folder_name ? [folder.folder_name] : [],
    folderId: folder?.folder_id || '',
    folderName: folder?.folder_name || '',
  };
}

/** 收藏夹条目可能来自多个夹，按剧号去重；同剧优先保留有收藏时间（书架侧）的那条，并记下所属收藏夹。 */
function mergeFavorites(shelfRows, folderRows) {
  const merged = [];
  const byId = new Map();
  const put = row => {
    const existing = byId.get(row.series_id);
    if (!existing) {
      const copy = {
        ...row,
        folderMemberships: [...(row.folderMemberships || [])],
        folderIds: [...(row.folderIds || [])],
        folderNames: [...(row.folderNames || [])],
      };
      byId.set(row.series_id, copy);
      merged.push(copy);
      return;
    }
    if (!existing.folderName && row.folderName) { existing.folderName = row.folderName; existing.folderId = row.folderId; }
    for (const id of row.folderIds || []) if (!existing.folderIds.includes(id)) existing.folderIds.push(id);
    for (const name of row.folderNames || []) if (!existing.folderNames.includes(name)) existing.folderNames.push(name);
    for (const membership of row.folderMemberships || []) {
      if (!existing.folderMemberships.some(item => (
        String(item.folderId) === String(membership.folderId) && String(item.itemId) === String(membership.itemId)
      ))) existing.folderMemberships.push({ ...membership });
    }
    if (!existing.itemId && row.itemId) existing.itemId = row.itemId;
    if (row.onShelf) existing.onShelf = true;
    if (!existing.bookType && row.bookType) existing.bookType = row.bookType;
    if (!existing.contentType && row.contentType) existing.contentType = row.contentType;
    if (!existing.cover && row.cover) existing.cover = row.cover;
    if (!existing.total && row.total) existing.total = row.total;
    if (!existing.intro && row.intro) existing.intro = row.intro;
    // 收藏时间取两者中较新的一个（书架侧通常才有）。
    existing.collectedAt = Math.max(existing.collectedAt || 0, row.collectedAt || 0);
  };
  for (const row of shelfRows) put(row);
  for (const row of folderRows) put(row);
  return merged.sort((a, b) => b.collectedAt - a.collectedAt);
}

function favoriteUpdatePayload(seriesId, favorite, modifyTime = Date.now()) {
  const id = String(seriesId || '');
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) throw new Error('红果收藏剧集编号无效');
  const entry = {
    book_id: id,
    book_type: 2,
    modify_time: Number(modifyTime) || Date.now(),
    video_shelf_operate_type: favorite ? 0 : 1,
  };
  if (!favorite) entry.group_name = '';
  return {
    is_cancelled: false,
    ...(favorite ? {
      shark_extra: {
        enter_from: 'MainFragmentActivity',
        previous_page: '',
        page_list: 'MainFragmentActivity',
        is_active_behavior: 'true',
        inactive_type: '0',
      },
    } : {}),
    update_bookshelf_video_list: [entry],
  };
}

function folderMovePayload({
  itemId, sourceFolderId, targetFolderId, content_type, book_type = 2, modifyTime = Date.now(),
} = {}) {
  const item = String(itemId || '');
  const source = Number(sourceFolderId);
  const target = Number(targetFolderId);
  if (!/^\d{1,30}$/.test(item) || !/[1-9]/.test(item)) throw new Error('收藏条目编号无效');
  if (!Number.isSafeInteger(source) || source <= 0 || !Number.isSafeInteger(target) || target <= 0 || source === target) {
    throw new Error('请选择不同的来源和目标收藏夹');
  }
  return {
    operators: [{
      operate_type: 3,
      item_id: item,
      folder_id: target,
      book_type: Math.max(1, Math.floor(Number(book_type) || 2)),
      content_type: Math.max(1, Math.floor(Number(content_type) || 1)),
      origin_folder_id: source,
      modify_time: Number(modifyTime) || Date.now(),
    }],
  };
}

function folderRemovePayload(itemId, folderIds, { content_type, book_type = 2 } = {}) {
  const item = String(itemId || '');
  if (!/^\d{1,30}$/.test(item) || !/[1-9]/.test(item)) throw new Error('收藏条目编号无效');
  const ids = [...new Set((folderIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) throw new Error('未找到收藏夹成员关系');
  return {
    operators: ids.map(folder_id => ({
      operate_type: 2,
      item_id: item,
      folder_id,
      book_type: Math.max(1, Math.floor(Number(book_type) || 2)),
      content_type: Math.max(1, Math.floor(Number(content_type) || 1)),
    })),
  };
}

function parseQr(payload) {  const data = responseData(payload);
  const token = String(data.token || '').trim();
  const source = String(data.qrcode || '').trim();
  if (!token || !source) throw new Error('红果登录二维码格式已变化');
  const image = /^data:image\//i.test(source) ? source : `data:image/png;base64,${source.split('base64,').pop()}`;
  const rawExpiry = Number(data.expire_time);
  const expiresIn = rawExpiry > 1_000_000_000
    ? Math.max(0, Math.min(600, rawExpiry - Math.floor(Date.now() / 1000)))
    : Math.max(0, Math.min(600, rawExpiry || 180));
  return { token, image, expiresIn: Math.round(expiresIn) };
}

function parsePassportProfile(payload) {
  const data = responseData(payload);
  const id = String(data.user_id_str || data.user_id || '').trim();
  if (!id) throw new Error('登录态未通过红果账号验证，请重新扫码');
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) throw new Error('红果账号编号无效，请重新扫码');
  return { id, nickname: cleanText(data.name || data.screen_name || data.username) || '红果用户' };
}

function parseStoredProfile(value) {
  const id = String(value?.id || '').trim();
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) return null;
  return { id, nickname: cleanText(value?.nickname) || '红果用户' };
}

function parseHistory(payload) {
  const data = responseData(payload);
  const rows = data.data_list;
  if (!Array.isArray(rows)) throw new Error('APP 观看记录格式已变化');
  return rows.map(row => {
    if (row?.is_delete) return null;
    const seriesId = String(row?.book_id_str || row?.book_id || row?.series_id || '').trim();
    const episodeId = String(row?.vid || row?.item_id || '').trim();
    if (!/^\d{1,30}$/.test(seriesId) || !/^\d{1,30}$/.test(episodeId)) return null;
    const index = Number(row?.vid_index);
    const seconds = value => Math.max(0, (Number(value) || 0) / 1000);
    const rawTime = Number(row?.read_timestamp_ms || row?.last_watch_time) || 0;
    return {
      series_id: seriesId,
      series_title: cleanText(row?.series_title || row?.book_name),
      cover: cleanCover(row?.series_cover_url || row?.thumb_url || row?.cover),
      episode_id: episodeId,
      vid_index: Number.isSafeInteger(index) && index > 0 ? index : 0,
      currentTime: seconds(row?.current_play_position ?? row?.current_play_time),
      duration: seconds(row?.duration ?? row?.current_total_time),
      updatedAt: rawTime > 0 && rawTime < 10_000_000_000 ? rawTime * 1000 : rawTime,
      total: Math.max(0, Number(row?.episode_cnt || row?.episode_count) || 0),
      account: true,
    };
  }).filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((row, index, list) => list.findIndex(item => item.series_id === row.series_id) === index)
    .slice(0, 50);
}

class CookieJar {
  constructor(header = '') {
    this.values = new Map();
    for (const pair of String(header).split(';')) {
      const at = pair.indexOf('=');
      if (at > 0) this.values.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }
  absorb(headers) {
    const raw = headers?.['set-cookie'];
    const lines = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const line of lines) {
      const pair = String(line).split(';', 1)[0];
      const at = pair.indexOf('=');
      if (at <= 0) continue;
      this.values.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  }
  header() {
    return [...this.values].filter(([name, value]) => name && value).map(([name, value]) => `${name}=${value}`).join('; ');
  }
  hasSession() {
    return this.values.has('sessionid') || this.values.has('sessionid_ss');
  }
}

async function defaultWebRequest(url, options) {
  const axios = require('axios');
  const response = await axios({
    url, method: options.method || 'GET', headers: options.headers || {}, timeout: 12000,
    maxRedirects: 0, responseType: 'text', transformResponse: [data => data],
    maxContentLength: 2 * 1024 * 1024, maxBodyLength: 1024 * 1024, validateStatus: () => true,
  });
  return { status: response.status, headers: response.headers || {}, data: response.data || '' };
}

function checkedWebResponse(response) {
  if (!response || response.status !== 200) throw new Error(`红果网页登录请求失败（HTTP ${response?.status || '未知'}）`);
  const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data || {});
  if (!raw.trim() || raw.length > 2 * 1024 * 1024) throw new Error('红果网页登录响应异常');
  let payload;
  try { payload = JSON.parse(raw); } catch { throw new Error('红果网页登录响应格式异常'); }
  return payload;
}

function secureSessionStore({ filePath, safeStorage }) {
  const encryptionAvailable = () => {
    try {
      return safeStorage?.isEncryptionAvailable?.() === true
        && safeStorage?.getSelectedStorageBackend?.() !== 'basic_text';
    } catch { return false; }
  };
  return {
    save(credentials) {
      if (!encryptionAvailable()) throw new Error('系统安全存储不可用，本次登录只保留到应用退出');
      const encrypted = safeStorage.encryptString(JSON.stringify(credentials));
      const temporary = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const fd = fs.openSync(temporary, 'w', 0o600);
      try { fs.writeFileSync(fd, encrypted); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      try {
        fs.renameSync(temporary, filePath);
      } catch (error) {
        try { fs.unlinkSync(temporary); } catch {}
        throw error;
      }
      try { fs.chmodSync(filePath, 0o600); } catch {}
    },
    load() {
      if (!fs.existsSync(filePath)) return null;
      if (!encryptionAvailable()) throw new Error('系统安全存储不可用，无法读取上次登录');
      const text = safeStorage.decryptString(fs.readFileSync(filePath));
      const value = JSON.parse(text);
      if (!value || typeof value.cookie !== 'string' || !value.cookie.trim()) throw new Error('登录态文件无效，请重新扫码');
      return value;
    },
    clear() {
      try { fs.unlinkSync(filePath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}

function createAccountService({
  filePath, safeStorage, webRequest = defaultWebRequest, identityRequest = getPlaybackDevice,
  accountRequest = requestJson, now = Date.now, onAccountExpired = () => {}, onProgress = () => {},
}) {
  const sessionStore = secureSessionStore({ filePath, safeStorage });
  let credentials = null;
  let profile = null;
  let history = [];
  let historyLoaded = false;
  let restorePromise = null;
  let generation = 0;
  let login = null;
  let loginGeneration = 0;
  let deviceIdentityPromise = null;

  // A playback can outlive logout or a change of consent. Bind it to this opt-in only.
  let syncId = '';
  const queued = new Set();
  let uploading = false;
  let uploadAbort = null;
  let lastUpload = null;
  function resetProgress() {
    uploadAbort?.abort();
    uploadAbort = null;
    syncId = credentials?.syncEnabled ? randomUUID() : '';
    queued.clear();
    uploading = false;
    lastUpload = null;
  }

  function progressStatus() {
    return {
      syncId,
      pending: Object.keys(credentials?.pending || {}).length,
      uploading,
      lastUpload,
    };
  }

  function persistProgress() {
    sessionStore.save({ ...credentials, profile });
    onProgress(progressStatus());
  }

  async function uploadProgress() {
    if (uploading || !queued.size) return;
    const session = syncId;
    const controller = new AbortController();
    uploadAbort = controller;
    uploading = true;
    onProgress(progressStatus());
    try {
      // Serialize writes and keep only the newest checkpoint for each series.
      for (const id of queued) {
        queued.delete(id);
        const entry = credentials.pending[id];
        const { seriesTitle, ...book } = entry;
        const result = await accountJson(credentials, '/reading/bookapi/read_progress/upload/v1/', {}, {
          payload: { books: [book], write_mode: 1 }, session, signal: controller.signal,
        });
        if (session !== syncId) return;
        responseDataAllowingEmpty(result);
        if (credentials.pending[id] === entry) delete credentials.pending[id];
        historyLoaded = false;
        lastUpload = {
          title: seriesTitle || history.find(row => row.series_id === id)?.series_title || `剧集 ${id}`,
          index: entry.vid_index,
          seconds: Math.floor(entry.current_play_time / 1000),
        };
        persistProgress();
      }
    } catch {
      // Leave unconfirmed checkpoints on disk, without starting a retry loop.
      if (session === syncId) queued.clear();
    } finally {
      if (uploadAbort === controller) uploadAbort = null;
      if (session === syncId) {
        uploading = false;
        onProgress(progressStatus());
      }
    }
  }

  const publicAccount = extra => ({
    success: true, signedIn: !!profile, account: profile ? { ...profile } : null, ...extra,
  });

  function accountIdentity(targetCredentials) {
    if (targetCredentials.deviceId && targetCredentials.installId && targetCredentials.cdid) {
      return Promise.resolve({ device_id: targetCredentials.deviceId, iid: targetCredentials.installId, cdid: targetCredentials.cdid });
    }
    if (!deviceIdentityPromise) {
      deviceIdentityPromise = withTimeout(identityRequest(accountRequest), 10000, '账号设备初始化超时，请重试')
        .catch(error => { deviceIdentityPromise = null; throw error; });
    }
    return deviceIdentityPromise;
  }

  function isRetryableAccountError(error) {
    const status = Number(error?.status);
    if (RETRYABLE_ACCOUNT_STATUSES.has(status)) return true;
    const code = String(error?.code || '');
    if (RETRYABLE_ACCOUNT_CODES.has(code)) return true;
    return /HTTP\s*(?:429|502|503|504)\b/i.test(String(error?.message || ''));
  }

  async function accountJson(targetCredentials, apiPath, params = {}, requestOptions = {}) {
    // Website authentication does not depend on anonymous App device availability.
    const identity = await accountIdentity(targetCredentials);
    if (targetCredentials !== credentials) throw new Error('账号已退出，请重新登录');
    if (requestOptions.session && requestOptions.session !== syncId) throw new Error('已关闭观看进度同步');
    const hasPayload = requestOptions.payload !== undefined;
    const retryable = requestOptions.retryable === true || !hasPayload;
    const hosts = retryable ? ACCOUNT_READ_HOSTS : [ACCOUNT_READ_HOSTS[0]];
    const preserveLargeIntegerFields = apiPath.includes('/bookshelf_folder/')
      ? ['vid', 'video_id', 'item_id', 'series_id', 'book_id', 'series_id_str', 'book_id_str', 'folder_id', 'folder_id_str', 'origin_folder_id']
      : ['vid', 'video_id', 'item_id', 'series_id', 'book_id', 'series_id_str', 'book_id_str'];
    let lastError;
    for (let index = 0; index < hosts.length; index += 1) {
      if (targetCredentials !== credentials) throw new Error('账号已退出，请重新登录');
      if (requestOptions.session && requestOptions.session !== syncId) throw new Error('已关闭观看进度同步');
      if (requestOptions.signal?.aborted) throw new Error('请求已取消');
      if (Number.isFinite(requestOptions.deadline) && now() >= requestOptions.deadline) {
        throw lastError || Object.assign(new Error('红果账号请求超时，请稍后重试'), { code: 'ETIMEDOUT' });
      }
      const signed = signedAccountRequest(apiPath, params, identity, {
        ...(hasPayload ? { payload: requestOptions.payload } : {}),
        host: hosts[index],
      });
      const remaining = Number.isFinite(requestOptions.deadline)
        ? Math.max(1000, Math.min(12000, requestOptions.deadline - now()))
        : 12000;
      const deadline = Date.now() + remaining;
      const budget = boundedSignal(requestOptions.signal, remaining);
      try {
        return await withAbort(accountRequest(signed.url, {
          method: hasPayload ? 'POST' : 'GET',
          headers: { ...signed.headers, Cookie: targetCredentials.cookie },
          ...(hasPayload ? { data: signed.body } : {}),
          // series_id / book_id / folder_id 在红果可能是 19 位大整数，超过 Number 安全范围，必须按字符串保留。
          preserveLargeIntegerFields,
        }, deadline, budget.signal), budget.signal);
      } catch (error) {
        lastError = error;
        if (targetCredentials !== credentials || requestOptions.signal?.aborted) throw error;
        if (!retryable || index + 1 >= hosts.length || !isRetryableAccountError(error)) throw error;
      } finally {
        budget.dispose();
      }
    }
    throw lastError;
  }

  async function verify(targetCredentials) {
    return parsePassportProfile(await webJson('/passport/account/info/v2/', {}, new CookieJar(targetCredentials.cookie)));
  }

  async function restore() {
    try {
      const saved = sessionStore.load();
      if (!saved) return publicAccount();
      const token = generation;
      const cachedProfile = parseStoredProfile(saved.profile);
      if (cachedProfile) {
        credentials = saved;
        profile = cachedProfile;
        resetProgress();
        withTimeout(verify(saved), 12000, '登录态验证超时').then(nextProfile => {
          if (token !== generation) return;
          if (nextProfile.id !== profile.id) {
            saved.syncEnabled = false;
            saved.pending = {};
            resetProgress();
          }
          profile = nextProfile;
          try { sessionStore.save({ ...saved, profile: nextProfile }); } catch {}
        }).catch(error => {
          if (token !== generation) return;
          const message = safeMessage(error);
          if (!/会话过期|登录态未通过|账号编号无效|HTTP\s*(?:401|403)/i.test(message)) return;
          credentials = null;
          resetProgress();
          profile = null;
          history = [];
          historyLoaded = false;
          restorePromise = Promise.resolve(publicAccount());
          try { sessionStore.clear(); } catch {}
          onAccountExpired();
        });
        return publicAccount();
      }
      const nextProfile = await withTimeout(verify(saved), 12000, '登录态验证超时，请稍后重试');
      if (token !== generation) return publicAccount();
      credentials = saved;
      profile = nextProfile;
      try { sessionStore.save({ ...saved, profile: nextProfile }); } catch {}
      return publicAccount();
    } catch (error) {
      return { success: true, signedIn: false, account: null, error: safeMessage(error, '上次登录暂时无法恢复') };
    }
  }

  async function ensureRestored() {
    if (!restorePromise) restorePromise = restore();
    return restorePromise;
  }

  async function webJson(pathname, params = {}, jar = new CookieJar(), referer = `${WEB_BASE}/`) {
    const url = new URL(pathname, WEB_BASE);
    for (const [name, value] of Object.entries({ ...WEB_QUERY, ...params })) url.searchParams.set(name, value);
    const cookie = jar.header();
    const headers = {
      'User-Agent': WEB_UA, Referer: referer, Origin: WEB_BASE,
      Accept: 'application/json, text/javascript',
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const response = await webRequest(url.href, { method: 'GET', headers });
    jar.absorb(response.headers);
    return checkedWebResponse(response);
  }

  async function finishRedirect(value, jar) {
    let url = new URL(value, WEB_BASE);
    for (let count = 0; count < 5; count++) {
      if (url.protocol !== 'https:' || !(url.hostname === 'hongguoduanju.com' || url.hostname.endsWith('.hongguoduanju.com'))) {
        throw new Error('登录确认跳转到了不支持的站点');
      }
      const response = await webRequest(url.href, {
        method: 'GET', headers: { 'User-Agent': WEB_UA, Referer: `${WEB_BASE}/`, Cookie: jar.header() },
      });
      jar.absorb(response.headers);
      if ([301, 302, 303, 307, 308].includes(response.status) && response.headers?.location) {
        url = new URL(response.headers.location, url);
        continue;
      }
      if (response.status !== 200) throw new Error(`登录确认失败（HTTP ${response.status}）`);
      return;
    }
    throw new Error('登录确认跳转次数过多');
  }

  return {
    async status() {
      const restored = await ensureRestored();
      return restored.signedIn ? publicAccount({ progress: progressStatus() }) : restored;
    },

    async completeWebLogin(cookie) {
      if (typeof cookie !== 'string' || !cookie.trim() || cookie.length > 32768 || /[\r\n\0]/.test(cookie)) {
        throw new Error('登录态无效，请重新登录');
      }
      const attempt = ++loginGeneration;
      login = null;
      const token = generation;
      const nextProfile = await withTimeout(verify({ cookie }), 15000, '账号资料验证超时，请重试');
      if (attempt !== loginGeneration || token !== generation) return { success: true, status: 'cancelled' };
      const nextCredentials = { cookie };
      let storageWarning = '';
      try { sessionStore.save({ ...nextCredentials, profile: nextProfile }); } catch (error) { storageWarning = safeMessage(error); }
      credentials = nextCredentials; resetProgress(); profile = nextProfile; history = []; historyLoaded = false;
      generation++; restorePromise = Promise.resolve(publicAccount());
      return publicAccount({ status: 'signed-in', storageWarning });
    },

    async startLogin() {
      const attempt = ++loginGeneration;
      login = null;
      const jar = new CookieJar();
      const payload = await webJson('/passport/web/get_qrcode/', { next: `${WEB_BASE}/` }, jar);
      if (attempt !== loginGeneration) throw new Error('扫码已取消，请重新获取二维码');
      const qr = parseQr(payload);
      login = { id: randomUUID(), token: qr.token, jar, expiresAt: now() + qr.expiresIn * 1000 };
      return { success: true, loginId: login.id, image: qr.image, expiresIn: qr.expiresIn };
    },

    async pollLogin(loginId) {
      if (!login || login.id !== loginId) throw new Error('扫码会话已失效，请重新获取二维码');
      if (login.polling) return login.polling;
      if (now() >= login.expiresAt) {
        login = null;
        return { success: true, status: 'expired' };
      }
      const currentLogin = login;
      const attempt = loginGeneration;
      const stillCurrent = () => login === currentLogin && attempt === loginGeneration;
      const run = (async () => {
        const data = responseData(await webJson('/passport/web/check_qrconnect/', {
          next: `${WEB_BASE}/`, token: currentLogin.token,
        }, currentLogin.jar));
        if (!stillCurrent()) return { success: true, status: 'cancelled' };
        console.log('[Account] QR status:', String(data.status || ''), data.redirect_url ? 'redirect' : 'no-redirect');
        if (['5', 'expired'].includes(String(data.status))) {
          login = null;
          return { success: true, status: 'expired' };
        }
        if (!['3', 'confirmed'].includes(String(data.status))) return { success: true, status: 'pending' };
        if (data.redirect_url) await finishRedirect(String(data.redirect_url), currentLogin.jar);
        if (!stillCurrent()) return { success: true, status: 'cancelled' };
        console.log('[Account] Login session cookie:', currentLogin.jar.hasSession() ? 'present' : 'missing');
        if (!currentLogin.jar.hasSession()) return { success: true, status: 'pending' };

        const cookie = currentLogin.jar.header();
        console.log('[Account] Profile verify: start');
        const nextProfile = await withTimeout(verify({ cookie }), 15000, '账号资料验证超时，请重试');
        if (!stillCurrent()) return { success: true, status: 'cancelled' };
        console.log('[Account] Profile verify: done');
        const nextCredentials = { cookie };
        let storageWarning = '';
        try { sessionStore.save({ ...nextCredentials, profile: nextProfile }); }
        catch (error) { storageWarning = safeMessage(error); }
        credentials = nextCredentials;
        resetProgress();
        profile = nextProfile;
        history = [];
        historyLoaded = false;
        generation++;
        login = null;
        restorePromise = Promise.resolve(publicAccount());
        return publicAccount({ storageWarning, status: 'signed-in' });
      })();
      currentLogin.polling = run;
      try { return await run; }
      finally { if (currentLogin.polling === run) currentLogin.polling = null; }
    },

    cancelLogin(loginId) {
      if (loginId && login && login.id !== loginId) return { success: true };
      loginGeneration++;
      login = null;
      return { success: true };
    },

    async logout() {
      try {
        sessionStore.clear();
      } catch {
        return { ...publicAccount(), success: false, error: '退出账号失败，无法清除本机登录凭据；请关闭占用后重试。' };
      }
      loginGeneration++;
      generation++;
      credentials = null;
      resetProgress();
      profile = null;
      history = [];
      historyLoaded = false;
      login = null;
      restorePromise = Promise.resolve(publicAccount());
      return publicAccount();
    },

    setProgressSync(accountId, enabled) {
      if (!profile || accountId !== profile.id || typeof enabled !== 'boolean') throw new Error('请重新确认红果账号');
      if (!!syncId !== enabled) {
        sessionStore.save({ ...credentials, profile, syncEnabled: enabled, pending: {} });
        credentials.syncEnabled = enabled;
        credentials.pending = {};
        resetProgress();
        historyLoaded = false;
        onProgress(progressStatus());
      }
      return publicAccount({ progress: progressStatus() });
    },

    async reportProgress(session, series, index, seconds, duration) {
      if (!syncId || session !== syncId || !Number.isFinite(duration) || duration <= 0
          || !Number.isFinite(seconds) || seconds <= 0 || seconds > duration + 1) return;
      const id = String(series.series_id);
      const episode = series.episodes?.find(row => Number(row.vid_index) === index);
      if (!/^\d{6,30}$/.test(id) || !/^\d{1,30}$/.test(episode?.vid) || index < 1) return;
      const time = Math.round(Math.min(seconds, duration) * 1000);
      const total = Math.round(duration * 1000);
      const entry = {
        seriesTitle: series.series_title,
        book_id: id, item_id: String(episode.vid), vid_index: index,
        current_play_time: time, current_total_time: total, episode_count: series.episodes.length,
        read_timestamp_ms: now(), book_type: 2, progress_rate: String(time / total),
        player_cumulative_total_duration: time,
      };
      credentials.pending[id] = entry;
      persistProgress();
      queued.add(id);
      return uploadProgress();
    },

    async refreshHistory(retry = false) {
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      const token = generation;
      const records = accountJson(current, '/reading/bookapi/read_history/list/v1/', {
        book_type: '2', limit: '0', offset: '0', last_min_read_timestamp_ms: '0',
        full_field: 'true', is_first_load: 'true', query_soft_deleted: 'false',
      }).then(parseHistory);
      const progress = accountJson(current, '/reading/bookapi/read_progress/list/v1/', {
        book_types: '2', limit: '50',
      }).then(raw => parseHistory({ ...raw, data: { data_list: raw.data?.video_data ?? raw.video_data } }));
      const [historyResult, progressResult] = await Promise.allSettled([records, progress]);
      if (historyResult.status === 'rejected' && progressResult.status === 'rejected') throw historyResult.reason;
      if (token !== generation || credentials !== current) return { success: true, signedIn: false, account: null, results: [] };
      const complete = historyResult.status === 'fulfilled' && progressResult.status === 'fulfilled';
      const bySeries = new Map((historyResult.value || []).map(row => [row.series_id, row]));
      for (const row of progressResult.value || []) {
        const old = bySeries.get(row.series_id);
        if (!old || row.updatedAt >= old.updatedAt) {
          bySeries.set(row.series_id, { ...row, series_title: old?.series_title || row.series_title,
            cover: old?.cover || row.cover, total: row.total || old?.total || 0 });
        }
      }
      if (retry && complete && syncId && !uploading && Object.keys(current.pending).length) {
        for (const [id, entry] of Object.entries(current.pending)) {
          if (bySeries.get(id)?.updatedAt >= entry.read_timestamp_ms) delete current.pending[id];
          else queued.add(id);
        }
        persistProgress();
        void uploadProgress();
      }
      const rows = [...bySeries.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50);
      history = rows.map(row => ({
        ...row,
        series_title: row.series_title || `剧集 ${row.series_id}`,
      }));
      historyLoaded = complete;
      const warning = progressResult.status === 'rejected' ? '播放进度暂时无法读取' :
        historyResult.status === 'rejected' ? '观看历史暂时无法读取' : '';
      return publicAccount({ results: history.map(row => ({ ...row })), warning });
    },

    async history({ refresh = false } = {}) {
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      if (!historyLoaded || refresh) return this.refreshHistory(refresh);
      return publicAccount({ results: history.map(row => ({ ...row })) });
    },

    /**
     * 官方「我的 → 收藏」：云端书架（追剧）+ 官方收藏夹（收藏夹是另一套接口），合并后返回。
     * 书架接口新版本改用 `bookshelf/video/list/v1/`；旧的 `info/v1` 对空书架/部分账号返回
     * `data:null`，旧解析器会误报「读取收藏失败」。收藏夹走 `distribution/bookshelf_folder`。
     */
    async favorites() {
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      const token = generation;
      const targetUserId = String(profile.id || '');

      const readShelf = async () => {
        try {
          const params = /^\d{1,30}$/.test(targetUserId) ? { target_user_id: targetUserId } : {};
          return parseFavorites(await accountJson(current, '/reading/bookapi/bookshelf/video/list/v1/', params));
        } catch (listError) {
          if (token !== generation) throw listError;
        }
        try {
          return parseFavorites(await accountJson(current, '/reading/bookapi/bookshelf/video/info/v1/'));
        } catch (error) { throw error; }
      };

      const readFolders = async () => {
        const deadline = now() + 20000;
        const folders = [];
        let offset = 0;
        let foldersComplete = false;
        let folderListError = '';
        for (let page = 0; page < 50; page += 1) {
          if (now() >= deadline) {
            folderListError = '收藏夹列表读取超时';
            break;
          }
          let raw;
          try {
            raw = await accountJson(current, '/reading/distribution/bookshelf_folder/list/v1/', {}, {
              payload: { offset, count: 20, preview_items_limit: 0, has_detail: false },
              retryable: true,
              deadline,
            });
          } catch (error) {
            if (token !== generation) throw error;
            return { items: [], folders, complete: false, error: safeMessage(error), status: Number(error?.status) || 0 };
          }
          folders.push(...parseBookshelfFolders(raw));
          const data = responseDataAllowingEmpty(raw) || {};
          if (data.has_more !== true) {
            foldersComplete = true;
            break;
          }
          const next = Number(data.next_offset);
          if (!Number.isFinite(next) || next <= offset) {
            folderListError = '收藏夹列表分页数据无效，无法确认完整收藏';
            break;
          }
          offset = next;
        }
        if (!foldersComplete) {
          return { items: [], folders, complete: false, error: folderListError || '收藏夹列表分页数据无效，无法确认完整收藏' };
        }
        const items = [];
        let complete = true;
        let partialError = '';
        let partialStatus = 0;
        for (const folder of folders) {
          if (now() >= deadline) {
            complete = false;
            partialError = '收藏夹读取超时，已显示已读取部分';
            break;
          }
          let itemOffset = 0;
          let pageLimit = 20;
          let itemsComplete = false;
          let itemError = '';
          for (let page = 0; page < 50; page += 1) {
            if (now() >= deadline) {
              itemError = `收藏夹 ${folder.folder_name || folder.folder_id} 读取超时`;
              break;
            }
            let raw;
            let pageLoaded = false;
            while (!pageLoaded) {
              try {
                raw = await accountJson(current, '/reading/distribution/bookshelf_folder/detail/v1/', {}, {
                  payload: folderDetailPayload(folder.folder_id, itemOffset, pageLimit),
                  retryable: true,
                  deadline,
                });
                pageLoaded = true;
              } catch (error) {
                if (token !== generation) throw error;
                // 网关 504/超时常见于单页聚合剧集过多，自动减半批大小再试。
                if (isRetryableAccountError(error) && pageLimit > 5 && now() < deadline) {
                  pageLimit = Math.max(5, Math.floor(pageLimit / 2));
                  continue;
                }
                complete = false;
                partialError ||= safeMessage(error);
                partialStatus ||= Number(error?.status) || 0;
                break;
              }
            }
            if (!pageLoaded) break;
            const data = responseDataAllowingEmpty(raw) || {};
            const list = Array.isArray(data.items) ? data.items : [];
            for (const item of list) {
              const parsed = parseBookshelfFolderItem(item, folder);
              if (parsed) items.push(parsed);
            }
            if (data.has_more !== true) {
              itemsComplete = true;
              break;
            }
            const next = Number(data.next_offset);
            if (!Number.isFinite(next) || next <= itemOffset) {
              itemError = `收藏夹 ${folder.folder_name || folder.folder_id} 分页数据无效，无法确认完整收藏`;
              break;
            }
            itemOffset = next;
          }
          if (!itemsComplete) {
            complete = false;
            partialError ||= itemError || `收藏夹 ${folder.folder_name || folder.folder_id} 分页数据无效，无法确认完整收藏`;
          }
        }
        return { items, folders, complete, error: partialError, status: partialStatus };
      };

      let shelfRows = [];
      let shelfError = null;
      try {
        shelfRows = await readShelf();
      } catch (error) {
        if (token !== generation) return { success: true, signedIn: false, account: null, results: [], complete: false };
        shelfError = error;
        console.warn('[Account] 读取云端书架失败:', safeMessage(error));
      }
      if (token !== generation) return { success: true, signedIn: false, account: null, results: [], complete: false };
      let folderRows = [];
      let folders = [];
      let folderError = null;
      let folderComplete = true;
      try {
        const folderResult = await readFolders();
        folderRows = folderResult.items;
        folders = folderResult.folders;
        folderComplete = folderResult.complete !== false;
        if (!folderComplete) folderError = Object.assign(new Error(folderResult.error || '收藏夹读取未完成'), folderResult.status ? { status: folderResult.status } : {});
      }
      catch (error) { folderError = error; console.warn('[Account] 读取官方收藏夹失败:', safeMessage(error)); }
      if (token !== generation) return { success: true, signedIn: false, account: null, results: [] };
      const merged = mergeFavorites(shelfRows, folderRows);
      // 书架与收藏夹都未读到且发生错误：如实报错，避免把「读取失败」显示成「收藏为空」。
      // 但 404/405 表示该服务器没有收藏夹接口，属正常降级，不应把空书架报成错误。
      const folderDegraded = Boolean(folderError && ![404, 405].includes(Number(folderError?.status)));
      if (!merged.length && shelfError && (!folderError || folderDegraded)) throw shelfError;
      if (!merged.length && folderDegraded && folderComplete) throw folderError;
      const warnings = [
        shelfError ? safeMessage(shelfError) : '',
        folderDegraded ? safeMessage(folderError) : '',
      ].filter(Boolean);
      return publicAccount({
        results: merged.map(row => ({ ...row })),
        folders,
        complete: !shelfError && !folderDegraded && folderComplete,
        warning: [...new Set(warnings)].join('；'),
      });
    },

    async setFavorite(seriesId, favorite = true) {
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const token = generation;
      let before;
      try { before = await this.favorites(); }
      catch (error) { return { success: false, signedIn: false, confirmed: false, error: safeMessage(error) }; }
      if (token !== generation) return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新收藏' };
      if (!before.success) return before;
      if (before.complete === false) {
        return { ...before, success: false, confirmed: false, error: before.warning || '官方收藏读取不完整，未执行修改' };
      }
      const row = before.results.find(item => item.series_id === String(seriesId));
      if (favorite && row?.onShelf) return { ...before, confirmed: true, favorite: true };
      if (!favorite && !row) return { ...before, confirmed: true, favorite: false };
      let writeError = null;
      if (favorite) {
        try {
          responseDataAllowingEmpty(await accountJson(current, '/reading/bookapi/bookshelf/video/update/v1/', {}, {
            payload: favoriteUpdatePayload(seriesId, true),
          }));
        } catch (error) { writeError = error; }
      } else {
        if (row.onShelf) {
          try {
            responseDataAllowingEmpty(await accountJson(current, '/reading/bookapi/bookshelf/video/update/v1/', {}, {
              payload: favoriteUpdatePayload(seriesId, false),
            }));
          } catch (error) { writeError = error; }
        }
        const folderItems = new Map();
        for (const membership of row.folderMemberships || []) {
          const itemId = String(membership.itemId || row.itemId || seriesId);
          const ids = folderItems.get(itemId) || [];
          ids.push(membership.folderId);
          folderItems.set(itemId, ids);
        }
        for (const [itemId, folderIds] of folderItems) {
          const membership = row.folderMemberships.find(item => String(item.itemId) === itemId);
          try {
            responseDataAllowingEmpty(await accountJson(current, '/reading/distribution/bookshelf_folder/item/update/v1/', {}, {
              payload: folderRemovePayload(itemId, folderIds, {
                content_type: membership?.contentType ?? row.contentType,
                book_type: membership?.bookType ?? row.bookType,
              }),
            }));
          } catch (error) { writeError ||= error; }
        }
      }
      if (token !== generation) return { success: false, signedIn: false, error: '账号已切换，请刷新收藏' };
      let after;
      try { after = await this.favorites(); }
      catch (error) { return { success: false, signedIn: false, confirmed: false, error: safeMessage(error) }; }
      if (token !== generation) return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新收藏' };
      const matchingRows = after.results.filter(item => item.series_id === String(seriesId));
      const present = matchingRows.length > 0;
      const onShelf = matchingRows.some(item => item.onShelf === true);
      const confirmed = after.complete !== false && (favorite ? onShelf : !present);
      return {
        ...after,
        success: confirmed,
        confirmed,
        favorite: favorite === true,
        ...(confirmed ? {} : {
          success: false,
          error: safeMessage(writeError, favorite ? '加入收藏结果未确认，请刷新后重试' : '取消收藏结果未确认，请刷新后重试'),
        }),
      };
    },

    async moveFavorite({ itemId, sourceFolderId, targetFolderId, content_type, book_type } = {}) {
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const token = generation;
      let before;
      try { before = await this.favorites(); }
      catch (error) { return { success: false, signedIn: false, confirmed: false, error: safeMessage(error) }; }
      if (token !== generation) return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新收藏' };
      if (!before.success) return before;
      if (before.complete === false) {
        return { ...before, success: false, confirmed: false, error: before.warning || '官方收藏读取不完整，未执行修改' };
      }
      const payload = folderMovePayload({ itemId, sourceFolderId, targetFolderId, content_type, book_type });
      let writeError = null;
      try {
        responseDataAllowingEmpty(await accountJson(current, '/reading/distribution/bookshelf_folder/item/update/v1/', {}, { payload }));
      } catch (error) { writeError = error; }
      if (token !== generation) return { success: false, signedIn: false, error: '账号已切换，请刷新收藏' };
      let after;
      try { after = await this.favorites(); }
      catch (error) { return { success: false, signedIn: false, confirmed: false, error: safeMessage(error) }; }
      if (token !== generation) return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新收藏' };
      const row = after.results.find(item => (
        item.itemId === String(itemId)
        || (item.folderMemberships || []).some(membership => String(membership.itemId) === String(itemId))
      ));
      const source = String(sourceFolderId);
      const target = String(targetFolderId);
      const confirmed = after.complete !== false && row?.folderIds?.includes(target) && !row.folderIds.includes(source);
      return {
        ...after,
        success: confirmed,
        confirmed,
        ...(confirmed ? {} : { success: false, error: safeMessage(writeError, '移动收藏夹结果未确认，请刷新后重试') }),
      };
    },

    row(seriesId) {
      return history.find(row => row.series_id === String(seriesId)) || null;
    },
  };
}

module.exports = {
  createAccountService, secureSessionStore, parseQr, parsePassportProfile, parseHistory, parseFavorites,
  parseBookshelfFolders, parseBookshelfFolderItem, mergeFavorites,
  favoriteUpdatePayload, folderMovePayload, folderRemovePayload, safeMessage,
};
