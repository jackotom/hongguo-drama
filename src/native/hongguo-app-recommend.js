// 官方 App 单列推荐（VideoFeed）：首屏读取 bookmall/tab/v1（tab_type=16、bottom_tab_type=7、
// client_template=7），官方开启无限流时后续改走 bookmall/cell/change/v1 单元续刷，而非继续
// 递增 tab 的 offset。协议参考 cgj555/hongguoTV RecommendationFeed（GPL-3.0）独立实现。
// 只读取推荐元数据卡片，不上报曝光/点赞/完播，因此不训练账号偏好；也不宣称等同于手机兴趣流。
'use strict';

const { signedRecommendRequest, parseSearchInteger, requestJson } = require('./app-source');
const { cleanTitle } = require('./hongguo-app-search');
const { catalogCover } = require('./hongguo-app-catalog');

const TAB_API = '/reading/bookapi/bookmall/tab/v1/';
const CELL_API = '/reading/bookapi/bookmall/cell/change/v1/';
const TIMEOUT_MS = 8000;
const MAX_SEEN = 540;
const MAX_ATTEMPTS = 3;
// 这些字段是 19 位数字，JSON.parse 会丢精度；先转成字符串再解析。
const BIG_INT_FIELDS = ['series_id', 'book_id', 'vid', 'video_id', 'item_id', 'first_vid', 'episode_cnt', 'bookstore_id', 'cell_id', 'next_offset'];
const HOST_ATTEMPTS = 3;

const appError = (message, code = 'APP_SCHEMA') => Object.assign(new Error(message), { code });

// 仅进程内续刷游标；冷启动重新建立会话（保最近去重），不落盘服务端会话或凭据。
let state = null; // { session, offset, cellFlow:{cellId,planId,versionTag}, seen:Set, page }
let inflight = null;

function newState() {
    return { session: '', offset: 0, cellFlow: null, seen: new Set(), page: 0, accountBlocked: false };
}

function resetRecommendFeed() {
    state = null;
}

function tabValues() {
    return {
        tab_type: '16',
        bottom_tab_type: '7',
        landing_bottom_tab_type: '7',
    };
}

function cellFlowOf(tab) {
    if (!tab || tab.bottom_unlimited !== true || Number(tab.client_template) !== 7) return null;
    const firstCell = Array.isArray(tab.cell_data) ? tab.cell_data[0] : null;
    const cellId = String(firstCell?.cell_id_str || firstCell?.cell_id || '');
    const planId = String(tab.bookstore_id || '');
    const versionTag = String(tab.version_tag || '');
    if (!/^[1-9]\d{0,29}$/.test(cellId) || !/^[1-9]\d{0,29}$/.test(planId)) return null;
    if (versionTag.length > 4096 || /[\r\n\u0000]/.test(versionTag)) return null;
    return { cellId, planId, versionTag };
}

function rowsFromTab(tab) {
    const rows = [];
    for (const cell of Array.isArray(tab?.cell_data) ? tab.cell_data : []) {
        for (const card of Array.isArray(cell?.cell_data) ? cell.cell_data : []) {
            for (const video of Array.isArray(card?.video_data) ? card.video_data : []) {
                rows.push(video && video.video_detail ? video.video_detail : video);
            }
        }
    }
    return rows;
}

function rawVideoCount(tab) {
    let count = 0;
    for (const cell of Array.isArray(tab?.cell_data) ? tab.cell_data : []) {
        for (const card of Array.isArray(cell?.cell_data) ? cell.cell_data : []) {
            if (Array.isArray(card?.video_data)) count += card.video_data.length;
        }
    }
    return count;
}

function tagsOf(row) {
    const tags = [];
    const push = value => { const text = cleanTitle(value); if (text && !tags.includes(text)) tags.push(text); };
    push(row.tag_info?.text);
    for (const item of Array.isArray(row.sub_title_list) ? row.sub_title_list : []) push(item?.content);
    return tags.slice(0, 4);
}

function itemOf(row) {
    if (!row || typeof row !== 'object') return null;
    const id = String(row.series_id || row.series_id_str || row.book_id || row.book_id_str || '');
    if (!/^\d{6,30}$/.test(id)) return null;
    const title = cleanTitle(row.series_title || row.book_name || row.title || row.series_name);
    if (!title) return null;
    const cover = catalogCover(row.series_cover || row.cover || row.series_cover_uri);
    const contentType = Number(row.content_type);
    return {
        series_id: id,
        series_title: title,
        cover,
        episode_count: parseSearchInteger(row.episode_cnt) || 0,
        description: cleanTitle(row.series_intro || row.video_desc),
        tags: tagsOf(row),
        ...(Number.isFinite(contentType) && contentType > 0 ? { content_type: contentType } : {}),
        source: 'hongguo',
        url: `https://hongguoduanju.com/detail?series_id=${id}`,
    };
}

function itemsOf(rows) {
    const seen = new Set();
    const items = [];
    for (const row of rows) {
        const item = itemOf(row);
        if (!item || seen.has(item.series_id)) continue;
        seen.add(item.series_id);
        items.push(item);
    }
    return items;
}

async function requestOnce(path, values, signal, cookie = '') {
    let lastError = null;
    for (let host = 0; host < HOST_ATTEMPTS; host += 1) {
        const signed = signedRecommendRequest(path, values, { hostIndex: host, cookie });
        try {
            return await requestJson(signed.url, {
                method: signed.method, headers: signed.headers,
                maxContentLength: 16 * 1024 * 1024, preserveLargeIntegerFields: BIG_INT_FIELDS,
            }, Date.now() + TIMEOUT_MS, signal);
        } catch (error) {
            lastError = error;
            // 空响应/网络失败可换同族域名重试；业务错误码与取消不换路。
            if (error?.code === 'EMPTY_RESPONSE' || error?.code === 'ERR_NETWORK' || error?.code === 'ETIMEDOUT') continue;
            throw error;
        }
    }
    throw lastError || appError('推荐路由暂不可用', 'APP_NETWORK');
}

function batchValues(current) {
    const values = tabValues();
    if (current.cellFlow) {
        values.offset = String(current.offset);
        values.client_req_type = '2';
        if (current.session) values.session_id = current.session;
        values.cell_id = current.cellFlow.cellId;
        values.plan_id = current.cellFlow.planId;
        values.version_tag = current.cellFlow.versionTag;
        values.client_template = '7';
        values.change_type = '0';
        values.filter_ids = [...current.seen].slice(-200).join(',');
        return { path: CELL_API, values };
    }
    values.offset = String(current.offset);
    values.client_req_type = current.offset === 0 ? '1' : '2';
    if (current.session) values.session_id = current.session;
    return { path: TAB_API, values };
}

async function fetchBatch(current, signal, fetchImpl, cookie = '') {
    const { path, values } = batchValues(current);
    const payload = await fetchImpl(path, values, signal, cookie);
    if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'code')) throw appError('推荐返回异常数据');
    if (Number(payload.code) === 110 && cookie) throw appError('账号推荐被拒绝（110），回退只读匿名推荐', 'APP_ACCOUNT_REJECTED');
    if (Number(payload.code) !== 0) throw appError('推荐服务暂不可用（错误码 ' + payload.code + '）', 'APP_BUSINESS');
    const data = payload.data;
    if (!data || typeof data !== 'object') throw appError('推荐缺少列表数据');

    let tab, rows, nextSession, nextOffset;
    if (path === CELL_API) {
        const view = data.cell_view;
        if (!view || typeof view !== 'object') throw appError('推荐续刷单元缺失');
        // 兼容两种形状：cell_view 直接含 cell_data（卡片数组），或 cell_view 本身是一张卡片。
        const cards = Array.isArray(view.cell_data) ? view.cell_data : [view];
        tab = { cell_data: [{ cell_data: cards }] };
        rows = rowsFromTab(tab);
        nextSession = String(data.session_id || current.session || '');
        nextOffset = parseSearchInteger(data.next_offset);
        if (nextOffset === null || nextOffset <= current.offset) throw appError('推荐续页游标未前进，请重新获取', 'APP_CURSOR');
    } else {
        const tabs = Array.isArray(data.tab_item) ? data.tab_item : [];
        tab = tabs.find(item => String(item?.tab_type) === '16');
        if (!tab) throw appError('推荐数据格式已变化');
        rows = rowsFromTab(tab);
        nextSession = String(tab.session_id || '');
        nextOffset = null;
    }
    if (nextSession.length > 4096 || /[\r\n\u0000]/.test(nextSession)) throw appError('推荐分页标记无效', 'APP_CURSOR');

    const flow = path === TAB_API ? cellFlowOf(tab) : null;
    const count = path === TAB_API ? rawVideoCount(tab) : 0;
    return { rows, nextSession, nextOffset, count, discoveredFlow: flow };
}

/**
 * 读取下一批官方推荐。返回已按已见去重后的新卡片。
 * @param {{ forceRefresh?: boolean, signal?: AbortSignal }} options
 */
async function recommendFeed(options = {}) {
    const { forceRefresh = false, signal, fetch, cookie = '' } = options || {};
    const fetchImpl = typeof fetch === 'function' ? fetch : (path, values, sig, ck) => requestOnce(path, values, sig, ck);
    if (forceRefresh) resetRecommendFeed();
    if (!state) state = newState();
    if (inflight) {
        if (!forceRefresh) return inflight;
        resetRecommendFeed();
        state = newState();
    }
    const requestCookie = typeof cookie === 'string' ? cookie : '';
    const run = (async () => {
        const current = state;
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
            // 账号 Cookie 只在未被告知 110 时附带；一旦被拒，本会话退回匿名只读。
            const activeCookie = current.accountBlocked ? '' : requestCookie;
            let batch;
            try {
                batch = await fetchBatch(current, signal, fetchImpl, activeCookie);
            } catch (error) {
                if (error?.code === 'APP_ACCOUNT_REJECTED') { current.accountBlocked = true; continue; }
                throw error;
            }
            const items = itemsOf(batch.rows);
            const fresh = items.filter(item => !current.seen.has(item.series_id));
            for (const item of items) current.seen.add(item.series_id);
            while (current.seen.size > MAX_SEEN) current.seen.delete(current.seen.values().next().value);

            // 推进游标：单元续刷用服务端 next_offset；首屏开无限流则切到单元续刷并把 offset 归零。
            if (current.cellFlow) {
                current.offset = batch.nextOffset;
            } else if (batch.discoveredFlow) {
                current.cellFlow = batch.discoveredFlow;
                current.offset = 0;
            } else {
                current.offset += Math.max(1, batch.count);
            }
            current.session = batch.nextSession || current.session;
            current.page += 1;

            if (fresh.length) {
                return { success: true, results: fresh, page: current.page, hasMore: true };
            }
        }
        return { success: false, error: '暂时没有新的推荐，可稍后刷新重试', code: 'APP_NO_NEW', results: [], page: current.page, hasMore: true };
    })();
    inflight = run;
    try {
        return await run;
    } finally {
        if (inflight === run) inflight = null;
    }
}

module.exports = {
    recommendFeed,
    resetRecommendFeed,
    // 便于单测
    itemOf,
    itemsOf,
    cellFlowOf,
    rowsFromTab,
    parseSearchInteger,
};
