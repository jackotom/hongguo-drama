const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { signedAccountRequest, extractCookieStoreRegion, requestJson } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');
const { isPublicMediaUrl } = require('./web-media-guard');
const { boundedSignal, withAbort } = require('./request-signal');
const {
  SEND_CODE_PATH,
  SMS_LOGIN_PATH,
  UPSMS_VERIFY_PATH,
  ACCOUNT_INFO_PATH,
  REGIONS_SETTINGS_URL,
  DEFAULT_LOGIN_REGIONS,
  PASSPORT_HOSTS,
  xorEncode,
  normalizePassportMobile,
  parseLoginRegions,
  parseUpsmsChallenge,
  checkedPassportResponse,
  normalizePassportUserId,
  buildPassportRequestEnvelope,
  defaultPassportHttpRequest,
  parseJsonResponse,
} = require('./phone-login');
const {
  validNumericId,
  assertOkCode,
  buildCreateFolderPayload,
  buildRenameFolderPayload,
  buildDeleteFoldersPayload,
  buildSeriesLikePayload,
  buildReservationPayload,
  buildPublishPayload,
  buildCommentLikePayload,
  buildDeleteCommentPayload,
  buildFollowUserPayload,
  parseLikesPage,
  parseReservationsPage,
  parseMessageUnread,
  parseMessagesPage,
  parseCreatorProfile,
  parseCreatorWorks,
} = require('./account-extras');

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
    .replace(/(sessionid_ss|sessionid|sid_tt|sid_guard|uid_tt_ss|uid_tt|odin_tt|passport_csrf_token)=[^;\s]+/gi, '$1=[已隐藏]')
    .replace(/(?:cookie|authorization|x-tt-token)\s*:\s*[^\r\n]+/gi, '[已隐藏]')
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
    if (!/^\d{1,30}$/.test(seriesId) || !/[1-9]/.test(seriesId) || !title) return null;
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
  if (!/^\d{1,30}$/.test(seriesId) || !/[1-9]/.test(seriesId)) return null;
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

function validFolderId(value) {
  const text = String(value ?? '').trim();
  return /^\d{1,30}$/.test(text) && /[1-9]/.test(text) ? text : '';
}

function folderMovePayload({
  itemId, sourceFolderId, targetFolderId, content_type, book_type = 2, modifyTime = Date.now(),
} = {}) {
  const item = String(itemId || '');
  const sourceStr = validFolderId(sourceFolderId);
  const targetStr = validFolderId(targetFolderId);
  if (!/^\d{1,30}$/.test(item) || !/[1-9]/.test(item)) throw new Error('收藏条目编号无效');
  if (!sourceStr || !targetStr || sourceStr === targetStr) {
    throw new Error('请选择不同的来源和目标收藏夹');
  }
  const safeBookType = Math.max(1, Math.floor(Number(book_type) || 2));
  const safeContentType = Math.max(1, Math.floor(Number(content_type) || 1));
  const safeModifyTime = Number(modifyTime) || Date.now();
  const sourceNum = Number(sourceStr);
  const targetNum = Number(targetStr);
  if (Number.isSafeInteger(sourceNum) && Number.isSafeInteger(targetNum)) {
    return {
      operators: [{
        operate_type: 3,
        item_id: item,
        folder_id: targetNum,
        book_type: safeBookType,
        content_type: safeContentType,
        origin_folder_id: sourceNum,
        modify_time: safeModifyTime,
      }],
    };
  }
  return `{"operators":[{"operate_type":3,"item_id":${JSON.stringify(item)},"folder_id":${targetStr},"book_type":${safeBookType},"content_type":${safeContentType},"origin_folder_id":${sourceStr},"modify_time":${safeModifyTime}}]}`;
}

function folderRemovePayload(itemId, folderIds, { content_type, book_type = 2 } = {}) {
  const item = String(itemId || '');
  if (!/^\d{1,30}$/.test(item) || !/[1-9]/.test(item)) throw new Error('收藏条目编号无效');
  const ids = [...new Set((folderIds || []).map(validFolderId).filter(Boolean))];
  if (!ids.length) throw new Error('未找到收藏夹成员关系');
  const safeBookType = Math.max(1, Math.floor(Number(book_type) || 2));
  const safeContentType = Math.max(1, Math.floor(Number(content_type) || 1));
  if (ids.every(id => Number.isSafeInteger(Number(id)))) {
    return {
      operators: ids.map(id => ({
        operate_type: 2,
        item_id: item,
        folder_id: Number(id),
        book_type: safeBookType,
        content_type: safeContentType,
      })),
    };
  }
  const ops = ids.map(id => `{"operate_type":2,"item_id":${JSON.stringify(item)},"folder_id":${id},"book_type":${safeBookType},"content_type":${safeContentType}}`);
  return `{"operators":[${ops.join(',')}]}`;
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
  return { id, nickname: cleanText(data.screen_name || data.name || data.username) || '红果用户' };
}

function isPlaceholderNickname(value) {
  const text = cleanText(value);
  return !text || text === '红果用户' || /^用户\d{5,}$/.test(text);
}

function parseStoredProfile(value) {
  const id = String(value?.id || '').trim();
  if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) return null;
  const avatar = cleanCover(value?.avatar);
  return { id, nickname: cleanText(value?.nickname) || '红果用户', ...(avatar ? { avatar } : {}) };
}

function extractAppProfile(raw) {
  const data = raw?.data;
  if (!data || typeof data !== 'object') return { nickname: '', avatar: '' };
  const candidates = [
    data.ugc_user?.base_info,
    data.user_info?.base_info,
    data.user_info,
    data.profile,
    data.author_info,
    data,
  ].filter(item => item && typeof item === 'object');
  let nickname = '';
  let avatar = '';
  for (const obj of candidates) {
    if (!nickname) {
      nickname = cleanText(obj.user_name || obj.screen_name || obj.name || obj.nickname);
    }
    if (!avatar) {
      avatar = cleanCover(obj.user_avatar || obj.expand_user_avatar || obj.avatar_url || obj.expand_avatar_url || obj.avatar);
    }
    if (nickname && avatar) break;
  }
  return { nickname, avatar };
}

const CLOUD_PROGRESS_LIMIT = 50;

function isDeletedHistoryRow(row) {
  if (!row || typeof row !== 'object') return false;
  return row.is_delete === true
    || row.is_delete === 1
    || row.is_delete === '1'
    || row.is_deleted === true
    || row.is_deleted === 1
    || row.is_deleted === '1'
    || Number(row.delete_status) === 1;
}

function historyDeletePayload(entries, updateTimeMs = Date.now()) {
  const list = Array.isArray(entries) ? entries : [entries];
  const nowMs = Math.max(0, Math.floor(Number(updateTimeMs) || Date.now()));
  const serialized = [];
  const seen = new Set();
  for (const item of list) {
    const sid = String(
      item && typeof item === 'object' ? (item.series_id ?? item.book_id ?? '') : (item ?? ''),
    ).trim();
    if (!/^\d{1,30}$/.test(sid) || !/[1-9]/.test(sid) || seen.has(sid)) continue;
    seen.add(sid);
    const vidRaw = String(item && typeof item === 'object' ? (item.episode_id ?? item.vid ?? '') : '').trim();
    const vid = /^\d{1,30}$/.test(vidRaw) && /[1-9]/.test(vidRaw) ? vidRaw : '0';
    const vidIndex = Math.max(0, Math.floor(Number(item?.vid_index) || 0));
    const playMs = Math.max(0, Math.round((Number(item?.currentTime) || 0) * 1000));
    const readMs = Math.max(0, Math.floor(Number(item?.updatedAt) || nowMs));
    serialized.push(
      `{"book_id":${sid},"book_type":2,"vid":${vid},"vid_index":${vidIndex},"current_play_position":${playMs},"player_accumulate_total_time":${playMs},"read_timestamp_ms":${readMs},"update_timestamp_ms":${nowMs},"is_delete":true,"use_soft_delete":true}`,
    );
  }
  if (!serialized.length) throw new Error('请选择要删除的云端观看记录');
  return `{"update_datas":[${serialized.join(',')}]}`;
}

function historyUpsertPayload(entries, updateTimeMs = Date.now()) {
  const list = Array.isArray(entries) ? entries : [entries];
  const nowMs = Math.max(0, Math.floor(Number(updateTimeMs) || Date.now()));
  const serialized = [];
  const seen = new Set();
  for (const item of list) {
    const sid = String(item?.book_id ?? item?.series_id ?? '').trim();
    if (!/^\d{1,30}$/.test(sid) || !/[1-9]/.test(sid) || seen.has(sid)) continue;
    seen.add(sid);
    const vidRaw = String(item?.item_id ?? item?.vid ?? item?.episode_id ?? '').trim();
    const vid = /^\d{1,30}$/.test(vidRaw) && /[1-9]/.test(vidRaw) ? vidRaw : '0';
    const vidIndex = Math.max(1, Math.floor(Number(item?.vid_index) || 1));
    const playMs = Math.max(1000, Math.round(Number(item?.current_play_time) || ((Number(item?.currentTime) || 0) * 1000)));
    const readMs = Math.max(0, Math.floor(Number(item?.read_timestamp_ms ?? item?.updatedAt) || nowMs));
    serialized.push(
      `{"book_id":${sid},"book_type":2,"vid":${vid},"vid_index":${vidIndex},"current_play_position":${playMs},"player_accumulate_total_time":${playMs},"read_timestamp_ms":${readMs},"update_timestamp_ms":${nowMs},"is_delete":false,"use_soft_delete":false}`,
    );
  }
  if (!serialized.length) return '';
  return `{"update_datas":[${serialized.join(',')}]}`;
}

function parseHistoryPayload(payload, { limit = 50 } = {}) {
  const data = responseData(payload);
  const rows = data.data_list;
  if (!Array.isArray(rows)) throw new Error('APP 观看记录格式已变化');
  const parsed = rows.map(row => {
    if (isDeletedHistoryRow(row)) return null;
    const seriesId = String(row?.book_id_str || row?.book_id || row?.series_id || '').trim();
    const episodeId = String(row?.vid || row?.item_id || '').trim();
    if (!/^\d{1,30}$/.test(seriesId) || !/[1-9]/.test(seriesId) || !/^\d{1,30}$/.test(episodeId)) return null;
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
    .filter((row, index, list) => list.findIndex(item => item.series_id === row.series_id) === index);
  return {
    rows: Number.isFinite(limit) ? parsed.slice(0, limit) : parsed,
    rawCount: rows.length,
    hasMore: data.has_more === true || payload?.has_more === true,
  };
}

function parseHistory(payload) {
  return parseHistoryPayload(payload, { limit: 50 }).rows;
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
  filePath, safeStorage, webRequest = defaultWebRequest, passportRequest = defaultPassportHttpRequest,
  identityRequest = getPlaybackDevice, accountRequest = requestJson, now = Date.now,
  onAccountExpired = () => {}, onProgress = () => {}, onProfileUpdated = () => {},
}) {
  const sessionStore = secureSessionStore({ filePath, safeStorage });
  let credentials = null;
  let profile = null;
  let history = [];
  let fullHistory = [];
  let historyLoaded = false;
  let restorePromise = null;
  let generation = 0;
  let login = null;
  let loginGeneration = 0;
  let deviceIdentityPromise = null;
  let smsRegions = DEFAULT_LOGIN_REGIONS.map(item => ({ ...item }));
  let smsRegionsFetchedAt = 0;
  let smsRegionsPromise = null;
  let smsSession = null;
  let smsNextSendAt = 0;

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
        const entry = credentials?.pending?.[id];
        if (!entry) continue;
        const { seriesTitle, ...book } = entry;
        const result = await accountJson(credentials, '/reading/bookapi/read_progress/upload/v1/', {}, {
          payload: { books: [book], write_mode: 1 }, retryable: true, session, signal: controller.signal,
        });
        if (session !== syncId) return;
        responseDataAllowingEmpty(result);
        const historyPayload = historyUpsertPayload([book], now());
        if (historyPayload) {
          const historyResult = await accountJson(credentials, '/reading/bookapi/read_history/update/v1/', {}, {
            payload: historyPayload, retryable: true, session, signal: controller.signal,
          });
          if (session !== syncId) return;
          responseDataAllowingEmpty(historyResult);
        }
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
    const hosts = Array.isArray(requestOptions.hosts) && requestOptions.hosts.length
      ? requestOptions.hosts
      : requestOptions.host
        ? (retryable ? [requestOptions.host, ...ACCOUNT_READ_HOSTS.filter(h => h !== requestOptions.host)] : [requestOptions.host])
        : (retryable ? ACCOUNT_READ_HOSTS : [ACCOUNT_READ_HOSTS[0]]);
    const preserveLargeIntegerFields = Array.isArray(requestOptions.preserveLargeIntegerFields)
      ? requestOptions.preserveLargeIntegerFields
      : apiPath.includes('/bookshelf_folder/')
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
      const storeRegion = extractCookieStoreRegion(targetCredentials.cookie);
      const signed = signedAccountRequest(apiPath, params, identity, {
        ...(hasPayload ? { payload: requestOptions.payload } : {}),
        ...(requestOptions.gzip ? { gzip: true } : {}),
        ...(requestOptions.extraHeaders ? { extraHeaders: requestOptions.extraHeaders } : {}),
        storeRegion,
        host: hosts[index],
      });
      const csrfMatch = /(?:^|;\s*)passport_csrf_token=([^;\s]+)/.exec(String(targetCredentials.cookie || ''));
      const remaining = Number.isFinite(requestOptions.deadline)
        ? Math.max(1000, Math.min(12000, requestOptions.deadline - now()))
        : 12000;
      const deadline = Date.now() + remaining;
      const budget = boundedSignal(requestOptions.signal, remaining);
      try {
        return await withAbort(accountRequest(signed.url, {
          method: hasPayload ? 'POST' : 'GET',
          headers: {
            ...signed.headers,
            Cookie: targetCredentials.cookie,
            ...(targetCredentials.token ? { 'x-tt-token': targetCredentials.token } : {}),
            ...(csrfMatch?.[1] ? { 'x-tt-passport-csrf-token': csrfMatch[1] } : {}),
          },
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

  async function fetchCloudHistorySnapshot(current) {
    const records = accountJson(current, '/reading/bookapi/read_history/list/v1/', {
      book_type: '2', limit: '0', offset: '0', last_min_read_timestamp_ms: '0',
      full_field: 'true', is_first_load: 'true', query_soft_deleted: 'false',
    }).then(raw => parseHistoryPayload(raw, { limit: Infinity }));
    const progress = accountJson(current, '/reading/bookapi/read_progress/list/v1/', {
      book_types: '2', limit: String(CLOUD_PROGRESS_LIMIT),
    }).then(raw => parseHistoryPayload({
      ...raw,
      data: {
        data_list: raw.data?.video_data ?? raw.video_data,
        has_more: raw.data?.has_more ?? raw.has_more,
      },
    }, { limit: Infinity }));
    const [historyResult, progressResult] = await Promise.allSettled([records, progress]);
    return { historyResult, progressResult };
  }

  async function loadHistorySnapshot(current, token, { retry = false } = {}) {
    const { historyResult, progressResult } = await fetchCloudHistorySnapshot(current);
    if (historyResult.status === 'rejected' && progressResult.status === 'rejected') throw historyResult.reason;
    if (token !== generation || credentials !== current) {
      return {
        stale: true,
        response: { success: true, signedIn: false, account: null, results: [] },
        historyReadable: false,
        historyComplete: false,
        cloudHistoryRows: [],
      };
    }
    await enrichProfileFromApp(current, token);
    if (token !== generation || credentials !== current) {
      return {
        stale: true,
        response: { success: true, signedIn: false, account: null, results: [] },
        historyReadable: false,
        historyComplete: false,
        cloudHistoryRows: [],
      };
    }
    const complete = historyResult.status === 'fulfilled' && progressResult.status === 'fulfilled';
    const historyReadable = historyResult.status === 'fulfilled';
    const historyRows = historyReadable ? (historyResult.value?.rows || []) : [];
    const historyComplete = historyReadable && historyResult.value?.hasMore !== true;
    const progressRows = progressResult.status === 'fulfilled' ? (progressResult.value?.rows || []) : [];
    const bySeries = new Map(historyRows.map(row => [row.series_id, row]));
    const cloudHistoryUpdatedAt = new Map(historyRows.map(row => [row.series_id, row.updatedAt || 0]));
    const cloudProgressUpdatedAt = new Map(historyRows.map(row => [row.series_id, row.updatedAt || 0]));
    for (const row of progressRows) {
      const prevUpdated = cloudProgressUpdatedAt.get(row.series_id) || 0;
      if ((row.updatedAt || 0) >= prevUpdated) {
        cloudProgressUpdatedAt.set(row.series_id, row.updatedAt || 0);
      }
      const old = bySeries.get(row.series_id);
      if (historyReadable) {
        // 官方 App 删除观看记录时仅移除 read_history，read_progress 仍可能残留旧进度。
        // 观看历史接口正常返回时，仅用 read_progress 更新仍在历史列表里的剧集进度，不复活已删记录。
        if (old && row.updatedAt >= old.updatedAt) {
          bySeries.set(row.series_id, {
            ...row,
            series_title: old.series_title || row.series_title,
            cover: old.cover || row.cover,
            total: row.total || old.total || 0,
          });
        }
      } else if (!old || row.updatedAt >= old.updatedAt) {
        bySeries.set(row.series_id, {
          ...row,
          series_title: old?.series_title || row.series_title,
          cover: old?.cover || row.cover,
          total: row.total || old?.total || 0,
        });
      }
    }
    if (retry && complete && syncId && !uploading && Object.keys(current.pending).length) {
      for (const [id, entry] of Object.entries(current.pending)) {
        const historyAt = cloudHistoryUpdatedAt.get(id) || 0;
        const progressAt = cloudProgressUpdatedAt.get(id) || 0;
        if (historyAt >= entry.read_timestamp_ms || progressAt > entry.read_timestamp_ms) {
          delete current.pending[id];
        } else {
          queued.add(id);
        }
      }
      persistProgress();
      void uploadProgress();
    }
    const allRows = [...bySeries.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(row => ({
        ...row,
        series_title: row.series_title || `剧集 ${row.series_id}`,
      }));
    fullHistory = allRows;
    history = allRows.slice(0, 50);
    historyLoaded = complete;
    const warning = progressResult.status === 'rejected' ? '播放进度暂时无法读取' :
      !historyReadable ? '观看历史暂时无法读取' : '';
    return {
      stale: false,
      response: publicAccount({ results: history.map(row => ({ ...row })), warning }),
      historyReadable,
      historyComplete,
      cloudHistoryRows: historyRows,
    };
  }

  async function readShelf(current, token, targetUserId) {
    try {
      const params = /^\d{1,30}$/.test(targetUserId) ? { target_user_id: targetUserId } : {};
      return parseFavorites(await accountJson(current, '/reading/bookapi/bookshelf/video/list/v1/', params));
    } catch (listError) {
      if (token !== generation) throw listError;
    }
    return parseFavorites(await accountJson(current, '/reading/bookapi/bookshelf/video/info/v1/'));
  }

  async function readFolderDetail(current, token, folder, { deadline, maxPages = 500 } = {}) {
    const items = [];
    let itemOffset = 0;
    let pageLimit = 20;
    let okStreak = 0;
    let itemsComplete = false;
    let itemError = '';
    let itemStatus = 0;
    let timedOut = false;
    let resolvedName = String(folder?.folder_name || '');
    for (let page = 0; page < maxPages; page += 1) {
      if (token !== generation) {
        return { items, complete: false, error: '', status: 0, timedOut: false, folderName: resolvedName };
      }
      if (now() >= deadline) {
        timedOut = true;
        itemError = `收藏夹 ${resolvedName || folder.folder_id} 读取超时`;
        break;
      }
      let raw;
      let pageLoaded = false;
      while (!pageLoaded) {
        if (token !== generation) {
          return { items, complete: false, error: '', status: 0, timedOut: false, folderName: resolvedName };
        }
        try {
          raw = await accountJson(current, '/reading/distribution/bookshelf_folder/detail/v1/', {}, {
            payload: folderDetailPayload(folder.folder_id, itemOffset, pageLimit),
            retryable: true,
            deadline,
          });
          pageLoaded = true;
        } catch (error) {
          if (token !== generation) {
            return { items, complete: false, error: '', status: 0, timedOut: false, folderName: resolvedName };
          }
          // 网关 504/超时常见于单页聚合剧集过多，自动减半批大小再试。
          if (isRetryableAccountError(error) && pageLimit > 5 && now() < deadline) {
            pageLimit = Math.max(5, Math.floor(pageLimit / 2));
            okStreak = 0;
            continue;
          }
          itemError = safeMessage(error);
          itemStatus = Number(error?.status) || 0;
          if (now() >= deadline || error?.code === 'ETIMEDOUT') timedOut = true;
          break;
        }
      }
      if (!pageLoaded) break;
      okStreak += 1;
      if (okStreak >= 2 && pageLimit < 20) {
        pageLimit = Math.min(20, pageLimit * 2);
        okStreak = 0;
      }
      const data = responseDataAllowingEmpty(raw) || {};
      if (!resolvedName && typeof data.folder_name === 'string' && data.folder_name.trim()) {
        resolvedName = data.folder_name.trim();
      }
      const folderMeta = resolvedName !== folder.folder_name ? { ...folder, folder_name: resolvedName } : folder;
      const list = Array.isArray(data.items) ? data.items : [];
      for (const item of list) {
        const parsed = parseBookshelfFolderItem(item, folderMeta);
        if (parsed) items.push(parsed);
      }
      if (data.has_more !== true) {
        itemsComplete = true;
        break;
      }
      const next = Number(data.next_offset);
      if (!Number.isFinite(next) || next <= itemOffset) {
        itemError = `收藏夹 ${resolvedName || folder.folder_id} 分页数据无效，无法确认完整收藏`;
        break;
      }
      itemOffset = next;
    }
    if (!itemsComplete && !itemError) {
      itemError = `收藏夹 ${resolvedName || folder.folder_id} 分页数据无效，无法确认完整收藏`;
    }
    return {
      items,
      complete: itemsComplete,
      error: itemsComplete ? '' : itemError,
      status: itemStatus,
      timedOut,
      folderName: resolvedName,
    };
  }

  async function verifyAppSession(targetCredentials) {
    const identity = await accountIdentity(targetCredentials);
    const jar = new CookieJar(targetCredentials.cookie);
    const token = typeof targetCredentials.token === 'string' ? targetCredentials.token : '';
    let lastError;
    for (let index = 0; index < PASSPORT_HOSTS.length; index += 1) {
      try {
        const envelope = buildPassportRequestEnvelope({
          apiPath: ACCOUNT_INFO_PATH,
          form: null,
          session: null,
          identity,
          host: PASSPORT_HOSTS[index],
          jar,
          token,
          nowMs: now(),
        });
        const response = await passportRequest(envelope.url, {
          method: envelope.method,
          headers: envelope.headers,
          timeout: 12000,
        });
        const payload = parseJsonResponse(response, '红果账号态核验失败');
        checkedPassportResponse(payload, 'profile');
        return parsePassportProfile(payload);
      } catch (error) {
        lastError = error;
        if (index + 1 >= PASSPORT_HOSTS.length || !isRetryableAccountError(error)) throw error;
      }
    }
    throw lastError;
  }

  let enrichedProfileKey = '';
  async function enrichProfileFromApp(current, token, { force = false } = {}) {
    if (!profile?.id || token !== generation || credentials !== current) return;
    const key = `${token}:${profile.id}`;
    if (!force && enrichedProfileKey === key && !isPlaceholderNickname(profile.nickname)) return;
    let appName = '';
    let appAvatar = '';
    let fetchedAny = false;
    try {
      const infoRaw = await accountJson(current, '/reading/user/info/v1/', {}, {
        host: 'api5-normal-lq.fqnovel.com',
        preserveLargeIntegerFields: ['user_id'],
        deadline: now() + 5000,
      });
      if (token !== generation || credentials !== current || !profile) return;
      const extracted = extractAppProfile(infoRaw);
      if (extracted.nickname) appName = extracted.nickname;
      if (extracted.avatar) appAvatar = extracted.avatar;
      fetchedAny = true;
    } catch {}
    if ((!appName || isPlaceholderNickname(appName) || !appAvatar) && token === generation && credentials === current && profile) {
      try {
        const raw = await accountJson(current, '/reading/user/profile/get/v', {
          target_user_id: profile.id,
          user_id: profile.id,
        }, { host: 'api5-normal-lq.fqnovel.com', preserveLargeIntegerFields: ['user_id'], deadline: now() + 6000 });
        if (token !== generation || credentials !== current || !profile) return;
        const extracted = extractAppProfile(raw);
        if (extracted.nickname && (!appName || (isPlaceholderNickname(appName) && !isPlaceholderNickname(extracted.nickname)))) {
          appName = extracted.nickname;
        }
        if (!appAvatar && extracted.avatar) appAvatar = extracted.avatar;
        fetchedAny = true;
      } catch {}
    }
    if (!fetchedAny || token !== generation || credentials !== current || !profile) return;
    enrichedProfileKey = key;
    const nextNickname = appName && (!isPlaceholderNickname(appName) || isPlaceholderNickname(profile.nickname))
      ? appName
      : profile.nickname;
    const nextAvatar = appAvatar || profile.avatar || '';
    if (nextNickname !== profile.nickname || nextAvatar !== (profile.avatar || '')) {
      profile = { ...profile, nickname: nextNickname, ...(nextAvatar ? { avatar: nextAvatar } : {}) };
      try { sessionStore.save({ ...current, profile }); } catch {}
      try { onProfileUpdated({ ...profile }); } catch {}
    }
  }

  async function verify(targetCredentials) {
    if (targetCredentials?.authSource === 'sms') return verifyAppSession(targetCredentials);
    try {
      return await parsePassportProfile(await webJson('/passport/account/info/v2/', {}, new CookieJar(targetCredentials.cookie)));
    } catch (error) {
      if (targetCredentials?.token) return verifyAppSession(targetCredentials);
      throw error;
    }
  }

  async function ensureSmsSession({ resetCookies = false, reuseForMobile = '' } = {}) {
    if (!resetCookies && smsSession && (!reuseForMobile || smsSession.mobileFormatted === reuseForMobile)) {
      return smsSession;
    }
    const identity = smsSession?.identity
      || await withTimeout(identityRequest(accountRequest), 10000, '账号设备初始化超时，请检查网络后重试');
    smsSession = {
      id: randomUUID(),
      jar: new CookieJar(),
      token: '',
      identity,
      env: { normal_session_id: randomUUID(), cold_start_session_id: randomUUID() },
      host: PASSPORT_HOSTS[0],
      mobileFormatted: '',
      code: '',
      challenge: null,
      verifying: false,
    };
    return smsSession;
  }

  async function sendPassportPost(activeSession, apiPath, form) {
    const envelope = buildPassportRequestEnvelope({
      apiPath,
      form,
      session: activeSession.env,
      identity: activeSession.identity,
      host: activeSession.host,
      jar: activeSession.jar,
      token: activeSession.token,
      nowMs: now(),
    });
    const response = await passportRequest(envelope.url, {
      method: envelope.method,
      headers: envelope.headers,
      body: envelope.body,
      timeout: 15000,
    });
    activeSession.jar.absorb(response?.headers);
    const nextToken = response?.headers?.['x-tt-token'] || response?.headers?.['X-TT-Token'] || '';
    if (typeof nextToken === 'string' && nextToken.trim() && nextToken.length <= 8192) {
      activeSession.token = nextToken.trim();
    }
    return parseJsonResponse(response);
  }

  async function completeSmsLogin(activeSession, mobileFormatted, code, retry = false, attempt = loginGeneration) {
    const form = {
      account_sdk_source: 'app',
      passport_support_flow: 'captcha,verify',
      mix_mode: '1',
      mobile: xorEncode(mobileFormatted),
      code: xorEncode(code),
    };
    if (retry) {
      if (!activeSession.challenge) throw new Error('验证会话已失效，请重新登录');
      form.passport_mfa_retry_tag = '1';
      form.sms_code_key = xorEncode(activeSession.challenge.smsCodeKey);
    }
    const root = await sendPassportPost(activeSession, SMS_LOGIN_PATH, form);
    if (attempt !== loginGeneration || smsSession !== activeSession) {
      return { success: true, status: 'cancelled' };
    }
    const challenge = parseUpsmsChallenge(root, now());
    if (challenge) {
      activeSession.challenge = challenge;
      activeSession.mobileFormatted = mobileFormatted;
      activeSession.code = code;
      return {
        success: true,
        status: 'mfa_required',
        verification: {
          kind: 'upsms',
          destination: challenge.destination,
          content: challenge.content,
          expiresIn: Math.max(0, Math.round((challenge.expiresAt - now()) / 1000)),
        },
      };
    }
    const data = checkedPassportResponse(root, retry ? 'resume' : 'login');
    const uid = normalizePassportUserId(data);
    const cookie = activeSession.jar.header();
    if (!uid || (!activeSession.jar.hasSession() && !activeSession.token)) {
      throw new Error('红果尚未返回完整的登录会话，请重试');
    }
    if (data.user_id_str !== undefined && data.user_id !== undefined) {
      const strId = String(data.user_id_str).trim();
      const numId = String(data.user_id).trim();
      if (/^\d{1,30}$/.test(strId) && /^\d{1,30}$/.test(numId) && strId !== numId) {
        throw new Error('登录响应的账号身份不一致，请重试');
      }
    }
    const nextProfile = {
      id: uid,
      nickname: cleanText(data.screen_name || data.name || data.username) || '红果用户',
    };
    const nextCredentials = {
      cookie: cookie || `sessionid=${activeSession.token}`,
      ...(activeSession.token ? { token: activeSession.token } : {}),
      deviceId: activeSession.identity.device_id,
      installId: activeSession.identity.iid,
      cdid: activeSession.identity.cdid,
      authSource: 'sms',
    };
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
    smsSession = null;
    await withTimeout(enrichProfileFromApp(nextCredentials, generation, { force: true }), 2500, '').catch(() => {});
    restorePromise = Promise.resolve(publicAccount());
    return publicAccount({ status: 'signed-in', storageWarning });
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
            profile = nextProfile;
          } else {
            const keepNickname = isPlaceholderNickname(nextProfile.nickname)
              && profile?.nickname
              && !isPlaceholderNickname(profile.nickname)
              ? profile.nickname
              : nextProfile.nickname;
            const keepAvatar = nextProfile.avatar || profile?.avatar || '';
            profile = {
              ...nextProfile,
              nickname: keepNickname,
              ...(keepAvatar ? { avatar: keepAvatar } : {}),
            };
          }
          try { sessionStore.save({ ...saved, profile }); } catch {}
          enrichProfileFromApp(saved, token).catch(() => {});
        }).catch(error => {
          if (token !== generation) return;
          const message = safeMessage(error);
          if (!/会话已?过期|登录态未通过|账号编号无效|HTTP\s*(?:401|403)/i.test(message)) return;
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

    ensureRestored,

    async completeWebLogin(cookie) {
      if (typeof cookie !== 'string' || !cookie.trim() || cookie.length > 32768 || /[\r\n\0]/.test(cookie)) {
        throw new Error('登录态无效，请重新登录');
      }
      const attempt = ++loginGeneration;
      login = null;
      smsSession = null;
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
      smsSession = null;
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
      smsSession = null;
      return { success: true };
    },

    async getLoginRegions() {
      const currentTime = now();
      if (!smsRegionsPromise && currentTime - smsRegionsFetchedAt > 30 * 60 * 1000) {
        smsRegionsPromise = (async () => {
          try {
            const response = await passportRequest(REGIONS_SETTINGS_URL, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              timeout: 5000,
            });
            const parsed = parseLoginRegions(parseJsonResponse(response, '获取区号列表失败'));
            if (parsed.length) {
              smsRegions = parsed;
              smsRegionsFetchedAt = now();
            }
          } catch {
            // 网络受限时保留内置区号列表，不阻断登录流程。
          } finally {
            smsRegionsPromise = null;
          }
        })();
        await withTimeout(smsRegionsPromise, 2500, '').catch(() => {});
      }
      return { success: true, regions: smsRegions.map(item => ({ ...item })) };
    },

    async sendSmsCode({ regionCode = '86', phone = '' } = {}) {
      const { region, formatted } = normalizePassportMobile(regionCode, phone, smsRegions);
      const currentTime = now();
      if (currentTime < smsNextSendAt) {
        const retryAfter = Math.max(1, Math.ceil((smsNextSendAt - currentTime) / 1000));
        return { success: false, error: `请等待 ${retryAfter} 秒后再获取验证码`, retryAfter };
      }
      const attempt = ++loginGeneration;
      login = null;
      const activeSession = await ensureSmsSession({ resetCookies: true });
      if (attempt !== loginGeneration) return { success: true, status: 'cancelled' };
      smsNextSendAt = now() + 60_000;
      try {
        const root = await sendPassportPost(activeSession, SEND_CODE_PATH, {
          auto_read: '0',
          account_sdk_source: 'app',
          passport_support_flow: 'captcha,verify',
          unbind_exist: '34',
          mix_mode: '1',
          mobile: xorEncode(formatted),
          type: xorEncode('24'),
        });
        if (attempt !== loginGeneration || smsSession !== activeSession) {
          return { success: true, status: 'cancelled' };
        }
        const data = checkedPassportResponse(root, 'send');
        const retryRaw = Number(data.retry_time);
        const retryAfter = Number.isFinite(retryRaw) && retryRaw >= 30 && retryRaw <= 600 ? Math.round(retryRaw) : 60;
        smsNextSendAt = now() + retryAfter * 1000;
        activeSession.mobileFormatted = formatted;
        activeSession.challenge = null;
        return { success: true, retryAfter, regionCode: region.code };
      } catch (error) {
        if (attempt !== loginGeneration || smsSession !== activeSession) {
          return { success: true, status: 'cancelled' };
        }
        if (!error?.businessCode || !['2006', '7'].includes(String(error.businessCode))) {
          smsNextSendAt = now() + 5_000;
        }
        return {
          success: false,
          error: safeMessage(error, '发送验证码失败，可在手机红果 App 获取验证码后直接填回此处登录'),
          suggestAppCode: true,
          captchaRequired: Boolean(error?.captchaRequired),
        };
      }
    },

    async loginWithSms({ regionCode = '86', phone = '', code = '' } = {}) {
      const { formatted } = normalizePassportMobile(regionCode, phone, smsRegions);
      const cleanCode = String(code ?? '').trim();
      if (!/^\d{4,8}$/.test(cleanCode)) throw new Error('请输入 4–8 位短信验证码');
      const attempt = ++loginGeneration;
      login = null;
      const activeSession = await ensureSmsSession({ reuseForMobile: formatted });
      if (attempt !== loginGeneration) return { success: true, status: 'cancelled' };
      activeSession.mobileFormatted = formatted;
      activeSession.code = cleanCode;
      activeSession.challenge = null;
      return completeSmsLogin(activeSession, formatted, cleanCode, false, attempt);
    },

    async verifySmsMfa() {
      const activeSession = smsSession;
      if (!activeSession || !activeSession.challenge) {
        return { success: false, error: '没有待确认的上行短信验证，请重新登录' };
      }
      if (now() >= activeSession.challenge.expiresAt) {
        activeSession.challenge = null;
        return { success: true, status: 'expired' };
      }
      if (activeSession.verifying) return { success: true, status: 'pending' };
      const attempt = loginGeneration;
      activeSession.verifying = true;
      try {
        const challenge = activeSession.challenge;
        const root = await sendPassportPost(activeSession, UPSMS_VERIFY_PATH, {
          encrypt_uid: challenge.encryptUid,
          verify_ticket: '',
          biz_params: JSON.stringify({ passport_mfa_retry_tag: '1', sms_code_key: challenge.smsCodeKey }),
          verify_scene: 'sms_login',
          verify_reason: 'ato',
          copywriting_key: 'sms_login',
          ies_safety_diversion_tag: 'mfa',
          new_verify_flow: '1',
          new_authn_sdk_version: '1.1.31',
          new_authn_sdk_log_id: challenge.logId,
          new_authn_sdk_verify_reason: 'ato',
          new_authn_sdk_verify_scene: 'sms_login',
          request_tag_from: 'h5',
        });
        if (attempt !== loginGeneration || smsSession !== activeSession) {
          return { success: true, status: 'cancelled' };
        }
        const rawCode = root?.data?.error_code ?? root?.error_code ?? root?.code;
        if (String(rawCode) === '1045') return { success: true, status: 'pending' };
        const data = checkedPassportResponse(root, 'verify');
        const ticket = typeof data.ticket === 'string' && data.ticket.trim()
          ? data.ticket.trim()
          : (typeof data.verify_ticket === 'string' ? data.verify_ticket.trim() : '');
        if (!ticket) return { success: true, status: 'pending' };
        return await completeSmsLogin(activeSession, activeSession.mobileFormatted, activeSession.code, true, attempt);
      } finally {
        activeSession.verifying = false;
      }
    },

    cancelSmsLogin() {
      loginGeneration++;
      smsSession = null;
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
      fullHistory = [];
      historyLoaded = false;
      login = null;
      smsSession = null;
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

    async uploadLocalHistory(accountId, items = [], options = {}) {
      await ensureRestored();
      const current = credentials;
      const currentProfile = profile;
      if (!current || !currentProfile || String(accountId || '') !== currentProfile.id) {
        throw new Error('请重新确认红果账号');
      }
      const list = Array.isArray(items) ? items : [];
      const token = generation;
      const { historyResult, progressResult } = await fetchCloudHistorySnapshot(current);
      if (token !== generation || credentials !== current) {
        return { success: true, signedIn: false, account: null, uploaded: 0, skipped: 0, unverified: 0, failed: 0, total: 0 };
      }
      if (historyResult.status !== 'fulfilled' || progressResult.status !== 'fulfilled') {
        throw new Error('暂时无法完整读取红果云端记录，为避免覆盖较新进度已取消本次上传，请稍后重试');
      }

      const historyPayload = historyResult.value;
      const progressPayload = progressResult.value;
      const historyMap = new Map(historyPayload.rows.map(row => [String(row.series_id), Number(row.updatedAt) || 0]));
      const progressMap = new Map(progressPayload.rows.map(row => [String(row.series_id), Number(row.updatedAt) || 0]));
      const historyTruncated = historyPayload.hasMore === true;
      const progressTruncated = progressPayload.hasMore === true || progressPayload.rawCount >= CLOUD_PROGRESS_LIMIT;
      const deduped = new Map();
      for (const raw of list) {
        const id = String(raw?.series_id || '');
        const itemId = String(raw?.item_id || raw?.vid || '');
        const index = Number(raw?.vid_index);
        const updatedAt = Number(raw?.updatedAt);
        if (!/^\d{6,30}$/.test(id) || !/^\d{1,30}$/.test(itemId) || !Number.isInteger(index) || index < 1 || !Number.isFinite(updatedAt) || updatedAt <= 0) {
          continue;
        }
        const prev = deduped.get(id);
        if (!prev || updatedAt > prev.updatedAt) {
          deduped.set(id, {
            series_id: id,
            series_title: String(raw?.series_title || `剧集 ${id}`),
            item_id: itemId,
            vid_index: index,
            currentTime: Math.max(0, Number(raw?.currentTime) || 0),
            duration: Number(raw?.duration) || 0,
            total: Math.max(Number(raw?.total) || 0, index),
            updatedAt: Math.round(updatedAt),
          });
        }
      }

      const candidates = [...deduped.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 50);

      let uploaded = 0;
      let skipped = 0;
      let unverified = 0;
      let failed = 0;
      const toUpload = [];
      for (const item of candidates) {
        const cloudHistoryAt = historyMap.get(item.series_id) || 0;
        const cloudProgressAt = progressMap.get(item.series_id) || 0;
        const missingInHistory = !historyMap.has(item.series_id);
        const progressAlreadyCurrent = cloudProgressAt >= item.updatedAt;
        // 云端 read_history 已有且时间戳 >= 本机，或云端 read_progress 严格更新于本机（如手机端看过/删过），均跳过以免覆盖。
        if (cloudHistoryAt >= item.updatedAt || cloudProgressAt > item.updatedAt) {
          skipped++;
          continue;
        }
        // 当云端列表达到上限或标记 has_more 时，未出现在返回窗口中的剧集无法排除云端存在更新进度，保守跳过。
        if ((progressTruncated && !progressMap.has(item.series_id))
            || (historyTruncated && missingInHistory)) {
          unverified++;
          continue;
        }
        const playMs = Math.max(1000, Math.round(item.currentTime * 1000));
        const totalMs = item.duration > 0 ? Math.max(playMs, Math.round(item.duration * 1000)) : Math.max(playMs, 60000);
        toUpload.push({
          meta: item,
          needsProgress: !progressAlreadyCurrent,
          missingInHistory,
          book: {
            book_id: item.series_id,
            item_id: item.item_id,
            vid_index: item.vid_index,
            current_play_time: playMs,
            current_total_time: totalMs,
            episode_count: item.total,
            read_timestamp_ms: item.updatedAt,
            book_type: 2,
            progress_rate: String(Math.min(1, playMs / totalMs)),
            player_cumulative_total_duration: playMs,
          },
        });
      }

      let newestUploaded = null;
      const recordSuccess = (entry) => {
        uploaded++;
        if (!newestUploaded || entry.meta.updatedAt >= newestUploaded.updatedAt) {
          newestUploaded = entry.meta;
        }
      };

      const CHUNK_SIZE = 10;
      for (let i = 0; i < toUpload.length; i += CHUNK_SIZE) {
        if (token !== generation || credentials !== current) {
          return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
        }
        const chunk = toUpload.slice(i, i + CHUNK_SIZE);
        const needProgressChunk = chunk.filter(entry => entry.needsProgress);
        const progressSynced = chunk.filter(entry => !entry.needsProgress);
        if (needProgressChunk.length) {
          try {
            const result = await accountJson(current, '/reading/bookapi/read_progress/upload/v1/', {}, {
              payload: { books: needProgressChunk.map(entry => entry.book), write_mode: 1 },
              retryable: true,
            });
            if (token !== generation || credentials !== current) {
              return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
            }
            responseDataAllowingEmpty(result);
            progressSynced.push(...needProgressChunk);
          } catch {
            if (needProgressChunk.length === 1) {
              failed++;
            } else {
              for (const entry of needProgressChunk) {
                if (token !== generation || credentials !== current) {
                  return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
                }
                try {
                  const single = await accountJson(current, '/reading/bookapi/read_progress/upload/v1/', {}, {
                    payload: { books: [entry.book], write_mode: 1 },
                    retryable: true,
                  });
                  if (token !== generation || credentials !== current) {
                    return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
                  }
                  responseDataAllowingEmpty(single);
                  progressSynced.push(entry);
                } catch {
                  failed++;
                }
              }
            }
          }
        }
        if (!progressSynced.length) continue;
        const historyEntryFor = (entry, tsNow) => (
          entry.missingInHistory
            ? { ...entry.book, read_timestamp_ms: Math.max(entry.book.read_timestamp_ms, tsNow) }
            : entry.book
        );
        try {
          const tsNow = now();
          const historyPayload = historyUpsertPayload(progressSynced.map(entry => historyEntryFor(entry, tsNow)), tsNow);
          if (historyPayload) {
            const historyResult = await accountJson(current, '/reading/bookapi/read_history/update/v1/', {}, {
              payload: historyPayload,
              retryable: true,
            });
            if (token !== generation || credentials !== current) {
              return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
            }
            responseDataAllowingEmpty(historyResult);
          }
          for (const entry of progressSynced) recordSuccess(entry);
        } catch {
          if (progressSynced.length === 1) {
            failed++;
            continue;
          }
          for (const entry of progressSynced) {
            if (token !== generation || credentials !== current) {
              return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
            }
            try {
              const tsNow = now();
              const singleHistoryPayload = historyUpsertPayload([historyEntryFor(entry, tsNow)], tsNow);
              if (singleHistoryPayload) {
                const singleHistoryResult = await accountJson(current, '/reading/bookapi/read_history/update/v1/', {}, {
                  payload: singleHistoryPayload,
                  retryable: true,
                });
                if (token !== generation || credentials !== current) {
                  return { success: true, signedIn: false, account: null, uploaded, skipped, unverified, failed, total: candidates.length };
                }
                responseDataAllowingEmpty(singleHistoryResult);
              }
              recordSuccess(entry);
            } catch {
              failed++;
            }
          }
        }
      }

      if (uploaded > 0 && newestUploaded) {
        historyLoaded = false;
        lastUpload = {
          title: newestUploaded.series_title,
          index: newestUploaded.vid_index,
          seconds: Math.floor(newestUploaded.currentTime),
        };
        onProgress(progressStatus());
      }

      const rawFavoriteIds = Array.isArray(options?.favoriteIds) ? options.favoriteIds : [];
      const favoriteCandidates = [...new Set(rawFavoriteIds.map(v => String(v || '').trim()).filter(id => /^\d{6,30}$/.test(id)))];
      let favoritesSummary = {};
      if (favoriteCandidates.length > 0) {
        let favoritesUploaded = 0;
        let favoritesSkipped = 0;
        let favoritesFailed = 0;
        let cloudFavSet = null;
        try {
          const cloudFavRes = await this.favorites();
          if (cloudFavRes?.success && Array.isArray(cloudFavRes.results)) {
            cloudFavSet = new Set(cloudFavRes.results.map(row => String(row.series_id || '')));
          }
        } catch {}
        for (const sid of favoriteCandidates) {
          if (token !== generation || credentials !== current) {
            return {
              success: true, signedIn: false, account: null,
              uploaded, skipped, unverified, failed, total: candidates.length,
              favoritesTotal: favoriteCandidates.length, favoritesUploaded, favoritesSkipped, favoritesFailed,
            };
          }
          if (cloudFavSet && cloudFavSet.has(sid)) {
            favoritesSkipped++;
            continue;
          }
          try {
            const favRes = await this.setFavorite(sid, true);
            if (favRes?.success && favRes.signedIn !== false) {
              favoritesUploaded++;
              cloudFavSet?.add(sid);
            } else {
              favoritesFailed++;
            }
          } catch {
            favoritesFailed++;
          }
        }
        favoritesSummary = {
          favoritesTotal: favoriteCandidates.length,
          favoritesUploaded,
          favoritesSkipped,
          favoritesFailed,
        };
      }

      return publicAccount({
        uploaded,
        skipped,
        unverified,
        failed,
        total: candidates.length,
        ...favoritesSummary,
        progress: progressStatus(),
      });
    },

    async refreshHistory(retry = false) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      const snapshot = await loadHistorySnapshot(current, generation, { retry });
      return snapshot.response;
    },

    async history({ refresh = false } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      if (!historyLoaded || refresh) return this.refreshHistory(refresh);
      return publicAccount({ results: history.map(row => ({ ...row })) });
    },

    async deleteHistory(seriesIds) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const rawIds = Array.isArray(seriesIds) ? seriesIds : [seriesIds];
      const ids = [...new Set(rawIds
        .map(item => String(item && typeof item === 'object' ? (item.series_id ?? item.book_id ?? '') : (item ?? '')).trim())
        .filter(id => /^\d{1,30}$/.test(id) && /[1-9]/.test(id)))].slice(0, 50);
      if (!ids.length) throw new Error('请选择要删除的云端观看记录');
      const token = generation;
      if (!historyLoaded) {
        try { await this.refreshHistory(); } catch {}
        if (token !== generation || credentials !== current) {
          return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新记录' };
        }
      }
      const cachedById = new Map(fullHistory.map(row => [row.series_id, row]));
      const entries = ids.map(id => cachedById.get(id) || { series_id: id });
      const payload = historyDeletePayload(entries, now());
      let writeError = null;
      try {
        responseDataAllowingEmpty(await accountJson(current, '/reading/bookapi/read_history/update/v1/', {}, { payload, retryable: true }));
      } catch (error) {
        writeError = error;
      }
      if (token !== generation || credentials !== current) {
        return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新记录' };
      }
      if (!writeError && current.pending) {
        let pendingChanged = false;
        for (const id of ids) {
          if (Object.prototype.hasOwnProperty.call(current.pending, id)) {
            delete current.pending[id];
            queued.delete(id);
            pendingChanged = true;
          }
        }
        if (pendingChanged) {
          try { persistProgress(); } catch {}
        }
      }
      let snapshot;
      try {
        snapshot = await loadHistorySnapshot(current, token);
      } catch (error) {
        return { success: false, signedIn: true, confirmed: false, error: safeMessage(writeError || error, '删除云端观看记录后无法核对结果，请刷新重试') };
      }
      if (snapshot.stale || token !== generation || credentials !== current) {
        return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新记录' };
      }
      const after = snapshot.response;
      // 用未截断的完整云端 read_history 核对删除结果，不依赖界面截断后的前 50 条。
      // 若仅读到部分记录（has_more=true 或 read_history 不可读），未在当前窗口出现的条目不能判为已删除。
      const remainingSet = snapshot.historyReadable
        ? new Set(snapshot.cloudHistoryRows.map(row => row.series_id))
        : new Set();
      const remainingIds = snapshot.historyReadable ? ids.filter(id => remainingSet.has(id)) : [];
      const deletedIds = snapshot.historyComplete ? ids.filter(id => !remainingSet.has(id)) : [];
      const confirmed = !writeError && snapshot.historyComplete && remainingIds.length === 0;
      const fallbackError = remainingIds.length > 0
        ? '部分或全部云端观看记录未确认删除，请刷新后重试'
        : !snapshot.historyComplete
          ? '仅读取到部分云端观看记录，未确认删除，请刷新后重试'
          : '删除云端观看记录结果未确认，请刷新后重试';
      return {
        ...after,
        success: confirmed,
        confirmed,
        deleted: deletedIds.length,
        deletedIds,
        remainingIds,
        ...(confirmed ? {} : {
          success: false,
          error: safeMessage(writeError, fallbackError),
        }),
      };
    },

    /**
     * 官方「我的 → 收藏」：云端书架（追剧）+ 官方收藏夹（收藏夹是另一套接口），合并后返回。
     * 书架接口新版本改用 `bookshelf/video/list/v1/`；旧的 `info/v1` 对空书架/部分账号返回
     * `data:null`，旧解析器会误报「读取收藏失败」。收藏夹走 `distribution/bookshelf_folder`。
     */
    async favorites() {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, account: null, results: [] };
      const token = generation;
      const targetUserId = String(profile.id || '');

      const readFolders = async () => {
        const listStart = now();
        const listDeadline = listStart + 20000;
        const folders = [];
        let offset = 0;
        let foldersComplete = false;
        let folderListError = '';
        for (let page = 0; page < 50; page += 1) {
          if (now() >= listDeadline) {
            folderListError = '收藏夹列表读取超时';
            break;
          }
          let raw;
          try {
            raw = await accountJson(current, '/reading/distribution/bookshelf_folder/list/v1/', {}, {
              payload: { offset, count: 20, preview_items_limit: 0, has_detail: false },
              retryable: true,
              deadline: listDeadline,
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
        // 大收藏量账号可能有十余个收藏夹、上千条内容：按声明条目数/收藏夹数动态放宽总预算，并启用适度并发。
        const totalExpectedItems = folders.reduce((sum, f) => sum + Math.max(0, Number(f.item_count) || 0), 0);
        const detailBudgetMs = Math.min(
          120000,
          Math.max(
            20000,
            totalExpectedItems > 0
              ? totalExpectedItems * 60
              : (folders.length > 5 ? folders.length * 4000 : 20000),
          ),
        );
        const deadline = listStart + detailBudgetMs;
        const concurrency = folders.length > 2 ? 3 : 1;
        const folderResults = new Array(folders.length);
        let cursor = 0;
        let timedOutAny = false;
        const worker = async () => {
          while (true) {
            if (token !== generation) return;
            const index = cursor;
            cursor += 1;
            if (index >= folders.length) return;
            const folder = folders[index];
            if (now() >= deadline) {
              timedOutAny = true;
              folderResults[index] = {
                items: [],
                complete: false,
                error: '收藏夹读取超时，已显示已读取部分',
                status: 0,
                timedOut: true,
                folderName: folder.folder_name,
              };
              continue;
            }
            const res = await readFolderDetail(current, token, folder, { deadline });
            if (token !== generation) return;
            if (res.timedOut) timedOutAny = true;
            folderResults[index] = res;
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, folders.length)) }, worker));
        if (token !== generation) return { items: [], folders: [], complete: false, error: '', status: 0 };
        const items = [];
        const annotatedFolders = [];
        let complete = true;
        const nonTimeoutErrors = [];
        let partialStatus = 0;
        for (let index = 0; index < folders.length; index += 1) {
          const folder = folders[index];
          const res = folderResults[index] || { items: [], complete: false, error: '收藏夹读取未完成', status: 0 };
          items.push(...res.items);
          annotatedFolders.push({
            ...folder,
            loaded: Boolean(res.complete),
            loaded_count: res.items.length,
            error: res.complete ? '' : (res.error || '收藏夹读取未完成'),
          });
          if (!res.complete) {
            complete = false;
            if (!res.timedOut) {
              nonTimeoutErrors.push(res.error || `收藏夹 ${folder.folder_name || folder.folder_id} 读取未完成`);
            }
            partialStatus ||= Number(res.status) || 0;
          }
        }
        const errorParts = [...new Set(nonTimeoutErrors.filter(Boolean))];
        if (timedOutAny && !complete) {
          errorParts.push('收藏夹读取超时，已显示已读取部分');
        }
        const partialError = errorParts.join('；');
        return { items, folders: annotatedFolders, complete, error: partialError, status: partialStatus };
      };

      const [shelfOutcome, folderOutcome] = await Promise.all([
        readShelf(current, token, targetUserId)
          .then(rows => ({ rows, error: null }))
          .catch(error => {
            if (token === generation) console.warn('[Account] 读取云端书架失败:', safeMessage(error));
            return { rows: [], error };
          }),
        readFolders()
          .then(result => ({ result, error: null }))
          .catch(error => {
            if (token === generation) console.warn('[Account] 读取官方收藏夹失败:', safeMessage(error));
            return { result: null, error };
          }),
      ]);
      if (token !== generation) return { success: true, signedIn: false, account: null, results: [], complete: false };
      const shelfRows = shelfOutcome.rows;
      const shelfError = shelfOutcome.error;
      let folderRows = [];
      let folders = [];
      let folderError = folderOutcome.error;
      let folderComplete = !folderError;
      if (folderOutcome.result) {
        folderRows = folderOutcome.result.items;
        folders = folderOutcome.result.folders;
        folderComplete = folderOutcome.result.complete !== false;
        if (!folderComplete) {
          folderError = Object.assign(
            new Error(folderOutcome.result.error || '收藏夹读取未完成'),
            folderOutcome.result.status ? { status: folderOutcome.result.status } : {},
          );
        }
      }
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

    async favoriteFolder(folderId, folderName = '') {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, account: null, results: [], error: '请先登录红果账号' };
      const id = String(folderId || '');
      if (!/^\d{1,30}$/.test(id) || !/[1-9]/.test(id)) {
        return { success: false, signedIn: true, error: '收藏夹编号无效' };
      }
      const token = generation;
      const deadline = now() + 60000;
      let res;
      try {
        res = await readFolderDetail(current, token, {
          folder_id: id,
          folder_name: String(folderName || ''),
        }, { deadline });
      } catch (error) {
        if (token !== generation) return { success: true, signedIn: false, account: null, results: [], complete: false };
        return { success: false, signedIn: true, error: safeMessage(error, '收藏夹读取失败，请稍后重试') };
      }
      if (token !== generation) return { success: true, signedIn: false, account: null, results: [], complete: false };
      const folderMeta = {
        folder_id: id,
        folder_name: res.folderName || String(folderName || ''),
        loaded: Boolean(res.complete),
        loaded_count: res.items.length,
        error: res.complete ? '' : (res.error || '收藏夹读取未完成'),
      };
      if (!res.items.length && !res.complete) {
        return {
          ...publicAccount({ results: [], folder: folderMeta, complete: false }),
          success: false,
          error: res.error || '收藏夹读取失败，请稍后重试',
        };
      }
      return publicAccount({
        results: res.items.map(row => ({ ...row })),
        folder: folderMeta,
        complete: Boolean(res.complete),
        warning: res.complete ? '' : (res.error || '收藏夹读取未完成'),
      });
    },

    async setFavorite(seriesId, favorite = true) {
      await ensureRestored();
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

    /**
     * 官方「我的 → 追更」：仅读取账号云端追剧书架（`/reading/bookapi/bookshelf/video/list/v1/`，
     * 失败时回退 `info/v1`），不混入官方收藏夹（`bookshelf_folder`），保留国内区请求头。
     */
    async follows({ offset = 0, limit = 0 } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) {
        return { success: true, signedIn: false, account: null, items: [], results: [], total: 0, hasMore: false, nextOffset: 0 };
      }
      const token = generation;
      const targetUserId = String(profile.id || '');
      const rows = await readShelf(current, token, targetUserId);
      if (token !== generation || credentials !== current) {
        return { success: true, signedIn: false, account: null, items: [], results: [], total: 0, hasMore: false, nextOffset: 0 };
      }
      const allItems = rows.map(row => ({ ...row }));
      const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
      const safeLimit = Math.max(0, Math.min(200, Math.floor(Number(limit) || 0)));
      const items = safeLimit > 0 ? allItems.slice(safeOffset, safeOffset + safeLimit) : allItems;
      const nextOffset = safeLimit > 0 ? safeOffset + items.length : allItems.length;
      const hasMore = safeLimit > 0 && nextOffset < allItems.length;
      return publicAccount({
        items,
        results: items,
        total: allItems.length,
        hasMore,
        nextOffset,
      });
    },

    /**
     * 加入或取消账号追更：仅操作云端追剧书架（`/reading/bookapi/bookshelf/video/update/v1/`），
     * 不影响用户自定义的官方收藏夹（`bookshelf_folder`），写后回读云端书架确认。
     */
    async setFollow(seriesId, following = true) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const sid = String(seriesId || '').trim();
      if (!/^\d{1,30}$/.test(sid) || !/[1-9]/.test(sid)) throw new Error('红果追更剧集编号无效');
      const token = generation;
      const targetUserId = String(profile.id || '');
      let beforeRows;
      try { beforeRows = await readShelf(current, token, targetUserId); }
      catch (error) { return { success: false, signedIn: false, confirmed: false, error: safeMessage(error) }; }
      if (token !== generation || credentials !== current) {
        return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新追更列表' };
      }
      const exists = beforeRows.some(item => item.series_id === sid);
      if (following && exists) {
        const snapshot = beforeRows.map(row => ({ ...row }));
        return { ...publicAccount({ items: snapshot, results: snapshot, total: snapshot.length }), confirmed: true, following: true };
      }
      if (!following && !exists) {
        const snapshot = beforeRows.map(row => ({ ...row }));
        return { ...publicAccount({ items: snapshot, results: snapshot, total: snapshot.length }), confirmed: true, following: false };
      }
      let writeError = null;
      try {
        responseDataAllowingEmpty(await accountJson(current, '/reading/bookapi/bookshelf/video/update/v1/', {}, {
          payload: favoriteUpdatePayload(sid, following !== false),
        }));
      } catch (error) { writeError = error; }
      if (token !== generation || credentials !== current) {
        return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新追更列表' };
      }
      let afterRows;
      try { afterRows = await readShelf(current, token, targetUserId); }
      catch (error) { return { success: false, signedIn: false, confirmed: false, error: safeMessage(error) }; }
      if (token !== generation || credentials !== current) {
        return { success: false, signedIn: false, confirmed: false, error: '账号已切换，请刷新追更列表' };
      }
      const present = afterRows.some(item => item.series_id === sid);
      const confirmed = following ? present : !present;
      const snapshot = afterRows.map(row => ({ ...row }));
      return {
        ...publicAccount({ items: snapshot, results: snapshot, total: snapshot.length }),
        success: confirmed,
        confirmed,
        following: following === true,
        ...(confirmed ? {} : {
          success: false,
          error: safeMessage(writeError, following ? '加入追更结果未确认，请刷新后重试' : '取消追更结果未确认，请刷新后重试'),
        }),
      };
    },

    async moveFavorite({ itemId, sourceFolderId, targetFolderId, content_type, book_type } = {}) {
      await ensureRestored();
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

    async createFolder(name) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildCreateFolderPayload(name);
      const raw = await accountJson(current, '/reading/distribution/bookshelf_folder/update/v1/', {}, { payload });
      assertOkCode(raw, '新建收藏夹失败');
      return this.favorites();
    },

    async renameFolder(folderId, name) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildRenameFolderPayload(folderId, name);
      const raw = await accountJson(current, '/reading/distribution/bookshelf_folder/update/v1/', {}, { payload });
      assertOkCode(raw, '重命名收藏夹失败');
      return this.favorites();
    },

    async deleteFolders(folderIds) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildDeleteFoldersPayload(folderIds);
      const raw = await accountJson(current, '/reading/distribution/bookshelf_folder/update/v1/', {}, { payload });
      assertOkCode(raw, '删除收藏夹失败');
      return this.favorites();
    },

    async getLikes({ offset = 0 } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, items: [], hasMore: false, nextOffset: 0 };
      const safeOffset = Math.max(0, Math.min(2000, Math.floor(Number(offset) || 0)));
      const raw = await accountJson(current, '/reading/ugc/action/mget/v', {
        object_type_list: '6,15,10',
        action_type: '3',
        offset: String(safeOffset),
        count: '100',
      }, { host: 'api5-normal-lq.fqnovel.com' });
      return publicAccount(parseLikesPage(raw, cleanCover));
    },

    async setSeriesLike({ seriesId, videoId = '', liked = true } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildSeriesLikePayload({ seriesId, videoId, liked: liked !== false });
      const raw = await accountJson(current, '/novel/articleapi/do_action/v1/', {}, { payload });
      assertOkCode(raw, liked !== false ? '点赞失败' : '取消点赞失败');
      return { success: true, liked: liked !== false };
    },

    async getReservations({ online = false, offset = 0 } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, items: [], hasMore: false, nextOffset: 0 };
      const safeOffset = Math.max(0, Math.min(2000, Math.floor(Number(offset) || 0)));
      const raw = await accountJson(current, '/reading/user/subscribe/list/v1/', {
        limit: '20',
        offset: String(safeOffset),
        subscribe_offset: String(safeOffset),
        tab_type: '13',
        subscribe_order_type: '0',
        swipe_type: '0',
        need_calendar_schema: 'false',
        is_online: online ? 'true' : 'false',
      }, { host: 'api5-normal-lq.fqnovel.com' });
      return publicAccount(parseReservationsPage(raw, Boolean(online), cleanCover));
    },

    async setReservation({ itemId, reserved = true } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildReservationPayload({ itemId, reserved: reserved !== false });
      const raw = await accountJson(current, '/reading/bookapi/search/uncover_subscribe/v', {}, {
        payload,
        gzip: true,
        host: 'api5-normal-lq.fqnovel.com',
      });
      assertOkCode(raw, reserved !== false ? '预约失败' : '取消预约失败');
      return { success: true, reserved: reserved !== false };
    },

    async deleteReservations(itemIds) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const ids = [...new Set((Array.isArray(itemIds) ? itemIds : [itemIds]).map(id => validNumericId(id, 6, 30)).filter(Boolean))];
      if (!ids.length) throw new Error('请选择要删除的预约');
      const raw = await accountJson(current, '/reading/user/subscribe/delete/v', {}, {
        payload: { tab_type: 13, item_ids: ids },
        host: 'api5-normal-lq.fqnovel.com',
      });
      assertOkCode(raw, '删除预约失败');
      return { success: true, deleted: ids.length };
    },

    async publishInteraction(options = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const built = buildPublishPayload(options);
      const raw = await accountJson(current, built.path, {}, {
        payload: built.body,
        extraHeaders: { 'comment-source': '4', 'server-channel': '18' },
        preserveLargeIntegerFields: ['comment_id', 'reply_id', 'user_id'],
      });
      const data = assertOkCode(raw, '发送失败') || {};
      const isReply = options.kind === 'replies' || options.kind === 'danmaku-replies';
      const obj = (isReply ? data.reply : data.comment) || data;
      const commentId = String(obj?.reply_id || obj?.comment_id || '');
      return { success: true, commentId, message: '已提交给红果，公开展示可能稍有延迟。' };
    },

    async likeInteraction(options = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildCommentLikePayload(options);
      const raw = await accountJson(current, '/novel/commentapi/comment/do_action/v1/', {}, {
        payload,
        extraHeaders: options.kind === 'danmaku' ? null : { 'comment-source': '4', 'server-channel': '18' },
      });
      assertOkCode(raw, options.liked === false ? '取消点赞失败' : '点赞失败');
      return { success: true, liked: options.liked !== false };
    },

    async deleteInteraction(options = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const payload = buildDeleteCommentPayload(options);
      const raw = await accountJson(current, '/novel/commentapi/comment/del/v1/', {}, { payload });
      assertOkCode(raw, '删除失败');
      return { success: true };
    },

    async getMessageUnread() {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, counts: { total: 0, mention: 0, comment: 0, like: 0, fan: 0, system: 0 } };
      const raw = await accountJson(current, '/reading/msgapi/getnewmsggroupcount/v', {
        skip_cache: 'false',
        im_merchant_msg_count: '0',
        im_conversation_msg_count: '0',
        is_pull_notifications: 'false',
        im_show_count: 'true',
        msg_group_list_type: '2',
      }, { host: 'api5-normal-lq.fqnovel.com' });
      return publicAccount({ counts: parseMessageUnread(raw) });
    },

    async getMessages({ groupType = 10, cursor = '' } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: true, signedIn: false, items: [], hasMore: false, nextCursor: '' };
      const safeGroup = [10, 2, 3, 1].includes(Number(groupType)) ? Number(groupType) : 10;
      const raw = await accountJson(current, '/reading/msgapi/get_ugc_message/v', {
        msg_group_type: String(safeGroup),
        count: '20',
        cursor: String(cursor || '0'),
        before_session_read_max_msg_id: '0',
      }, { host: 'api5-normal-lq.fqnovel.com', preserveLargeIntegerFields: ['msg_id', 'next_max_msg_id', 'user_id', 'from_user_id', 'book_id', 'series_id'] });
      return publicAccount(parseMessagesPage(raw, cleanCover));
    },

    async getUserProfile(userId) {
      await ensureRestored();
      const uid = validNumericId(userId, 5, 30);
      if (!uid) throw new Error('创作者编号无效');
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号后查看创作者主页' };
      const raw = await accountJson(current, '/reading/user/profile/get/v', {
        target_user_id: uid,
        user_id: uid,
      }, { host: 'api5-normal-lq.fqnovel.com', preserveLargeIntegerFields: ['user_id'] });
      return publicAccount({ creator: parseCreatorProfile(raw, cleanCover) });
    },

    async getUserWorks(userId, cursor = '') {
      await ensureRestored();
      const uid = validNumericId(userId, 5, 30);
      if (!uid) throw new Error('创作者编号无效');
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号后查看创作者作品' };
      const raw = await accountJson(current, '/novel/commentapi/user/profile/v1/', {
        target_user_id: uid,
        tab_type: '1',
        sub_tab_type: '0',
        profile_user_type: '1',
        count: '20',
        cursor: String(cursor || '0'),
        sort: '0',
        is_video_tab_comment: '1',
      }, { host: 'api5-normal-lq.fqnovel.com' });
      return publicAccount(parseCreatorWorks(raw, cleanCover));
    },

    async setFollowUser({ userId, following = true } = {}) {
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return { success: false, signedIn: false, error: '请先登录红果账号' };
      const uid = validNumericId(userId, 5, 30);
      if (!uid) throw new Error('创作者编号无效');
      if (String(profile.id) === uid) throw new Error('不能关注自己');
      const payload = buildFollowUserPayload({ userId: uid, following: following !== false });
      const raw = await accountJson(current, '/novel/commentapi/comment/do_action/v1/', {}, {
        payload,
        host: 'api5-normal-lq.fqnovel.com',
      });
      assertOkCode(raw, following !== false ? '关注失败' : '取消关注失败');
      return { success: true, following: following !== false };
    },

    async readSignedJson(apiPath, params = {}, options = {}) {
      const allowed = new Set([
        '/reading/bookapi/bookmall/cell/change/v',
        '/reading/bookapi/search/suggest/v',
        '/reading/bookapi/multi-detail/v1/',
      ]);
      if (!allowed.has(apiPath)) return null;
      await ensureRestored();
      const current = credentials;
      if (!current || !profile) return null;
      return accountJson(current, apiPath, params, {
        host: options?.host || 'api5-normal-lq.fqnovel.com',
        ...(Number.isFinite(options?.deadline) ? { deadline: options.deadline } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(Array.isArray(options?.preserveLargeIntegerFields) ? { preserveLargeIntegerFields: options.preserveLargeIntegerFields } : {}),
      });
    },

    row(seriesId) {
      return fullHistory.find(row => row.series_id === String(seriesId)) || null;
    },
  };
}

module.exports = {
  createAccountService, secureSessionStore, parseQr, parsePassportProfile, parseHistory, parseFavorites,
  parseBookshelfFolders, parseBookshelfFolderItem, mergeFavorites,
  favoriteUpdatePayload, folderMovePayload, folderRemovePayload, historyDeletePayload, historyUpsertPayload, safeMessage,
};
