const assert = require('node:assert/strict');
const test = require('node:test');
const {
  recommendFeed, resetRecommendFeed, itemOf, itemsOf, cellFlowOf, rowsFromTab,
} = require('./hongguo-app-recommend');

const TAB_API = '/reading/bookapi/bookmall/tab/v1/';
const CELL_API = '/reading/bookapi/bookmall/cell/change/v1/';

const row = (id, title, extra = {}) => ({
  series_id: id,
  series_title: title,
  content_type: 1,
  episode_cnt: '40',
  series_cover: 'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc~tplv-81nmtwyey9-superreso-aifit:400:0.heic?lk3s=1',
  series_intro: '短剧简介',
  sub_title_list: [{ content: '都市' }],
  ...extra,
});

function tabPayload(rows, options = {}) {
  const {
    session = 'session-1', bottomUnlimited = true, template = 7,
    cellId = '7294257141911650341', bookstoreId = '7294257258253254693', version = '', tabType = '16',
  } = options;
  return {
    code: 0,
    data: {
      tab_item: [{
        tab_type: tabType,
        bottom_unlimited: bottomUnlimited,
        client_template: template,
        session_id: session,
        bookstore_id: bookstoreId,
        version_tag: version,
        cell_data: [{ cell_id_str: cellId, cell_data: [{ video_data: rows.map(video_detail => ({ video_detail })) }] }],
      }],
    },
  };
}

function cellPayload(rows, options = {}) {
  const { session = 'session-2', next = 6 } = options;
  return {
    code: 0,
    data: {
      session_id: session,
      next_offset: next,
      cell_view: { cell_data: [{ video_data: rows.map(video_detail => ({ video_detail })) }] },
    },
  };
}

test('itemOf keeps 19-digit id, title, tags and episode count', () => {
  const item = itemOf(row('7701328280862854168', '<b>踏实</b>提亲', { episode_cnt: '113' }));
  assert.equal(item.series_id, '7701328280862854168');
  assert.equal(item.series_title, '踏实提亲');
  assert.equal(item.episode_count, 113);
  assert.deepEqual(item.tags, ['都市']);
  assert.equal(item.source, 'hongguo');
  assert.match(item.cover, /p3-novel\.byteimg\.com/);
  assert.equal(itemOf({ series_title: '缺编号' }), null);
  assert.equal(itemOf(row('123', '太短编号')), null);
});

test('rowsFromTab and itemsOf read nested video_detail and drop duplicates', () => {
  const tab = {
    cell_data: [{
      cell_data: [
        { video_data: [{ video_detail: row('7700000000000000001', '甲') }] },
        { video_data: [row('7700000000000000002', '乙'), row('7700000000000000002', '乙重复')] },
      ],
    }],
  };
  assert.equal(rowsFromTab(tab).length, 3);
  const items = itemsOf(rowsFromTab(tab));
  assert.deepEqual(items.map(item => item.series_id), ['7700000000000000001', '7700000000000000002']);
});

test('cellFlowOf only accepts enabled template 7 with complete ids', () => {
  const base = { bottom_unlimited: true, client_template: 7, bookstore_id: '7294257258253254693', version_tag: '', cell_data: [{ cell_id_str: '7294257141911650341' }] };
  assert.deepEqual(cellFlowOf(base), { cellId: '7294257141911650341', planId: '7294257258253254693', versionTag: '' });
  assert.equal(cellFlowOf({ ...base, bottom_unlimited: false }), null);
  assert.equal(cellFlowOf({ ...base, client_template: 3 }), null);
  assert.equal(cellFlowOf({ ...base, bookstore_id: '0' }), null);
  assert.equal(cellFlowOf({ ...base, cell_data: [{ cell_id_str: '' }] }), null);
});

test('recommendFeed bootstraps tab then continues through cell/change with advancing offset', async () => {
  resetRecommendFeed();
  const calls = [];
  const fetch = async (path, values) => {
    calls.push({ path, values });
    if (path === TAB_API) return tabPayload([row('7700000000000000001', '甲'), row('7700000000000000002', '乙')]);
    const off = Number(values.offset);
    return cellPayload([row(`77000000000000001${100 + off}`, `丙${off}`), row(`77000000000000002${100 + off}`, `丁${off}`)], { next: off + 6 });
  };
  const first = await recommendFeed({ fetch, forceRefresh: true });
  assert.equal(first.success, true);
  assert.deepEqual(first.results.map(item => item.series_id), ['7700000000000000001', '7700000000000000002']);
  assert.equal(calls[0].path, TAB_API);
  assert.equal(calls[0].values.tab_type, '16');
  assert.equal(calls[0].values.bottom_tab_type, '7');
  assert.equal(calls[0].values.client_req_type, '1');

  const second = await recommendFeed({ fetch });
  assert.equal(second.success, true);
  assert.equal(second.results.length, 2);
  assert.equal(new Set(second.results.map(item => item.series_id)).size, 2);
  assert.equal(calls[1].path, CELL_API);
  assert.equal(calls[1].values.offset, '0');
  assert.equal(calls[1].values.cell_id, '7294257141911650341');
  assert.equal(calls[1].values.plan_id, '7294257258253254693');
  assert.equal(calls[1].values.client_template, '7');
  assert.equal(calls[1].values.change_type, '0');

  const third = await recommendFeed({ fetch });
  assert.equal(calls[2].values.offset, '6');
  assert.equal(third.success, true);
});

test('recommendFeed falls back to advancing tab offset when infinite flow is off', async () => {
  resetRecommendFeed();
  const calls = [];
  const fetch = async (path, values) => {
    calls.push({ path, values });
    const offset = Number(values.offset);
    return tabPayload([row(`77000000000000000${offset + 1}0`, `第${offset + 1}部`), row(`77000000000000000${offset + 2}0`, `第${offset + 2}部`)], { bottomUnlimited: false });
  };
  const first = await recommendFeed({ fetch, forceRefresh: true });
  assert.equal(first.success, true);
  const second = await recommendFeed({ fetch });
  assert.equal(second.success, true);
  assert.equal(calls[1].path, TAB_API);
  assert.equal(calls[1].values.offset, '2');
});

test('recommendFeed reports no-new when batches only return seen ids', async () => {
  resetRecommendFeed();
  const same = [row('7700000000000000009', '重复')];
  const fetch = async () => tabPayload(same, { bottomUnlimited: false });
  const first = await recommendFeed({ fetch, forceRefresh: true });
  assert.equal(first.success, true);
  const second = await recommendFeed({ fetch });
  assert.equal(second.success, false);
  assert.equal(second.code, 'APP_NO_NEW');
});

test('recommendFeed forwards the account cookie but falls back to anonymous after 110', async () => {
  resetRecommendFeed();
  const cookies = [];
  const fetch = async (path, values, signal, cookie) => {
    cookies.push(cookie || '');
    if (cookie) return { code: 110, message: 'ILLEGAL_ACCESS' };
    return tabPayload([row('7700000000000000011', '匿名推荐')], { bottomUnlimited: false });
  };
  const result = await recommendFeed({ fetch, forceRefresh: true, cookie: 'sessionid=secret; uid_tt=1' });
  assert.equal(result.success, true);
  assert.deepEqual(cookies, ['sessionid=secret; uid_tt=1', '']);
});

test('recommendFeed keeps account cookie when the server accepts it', async () => {
  resetRecommendFeed();
  const cookies = [];
  const fetch = async (path, values, signal, cookie) => {
    cookies.push(cookie || '');
    return tabPayload([row('7700000000000000012', '账号推荐')], { bottomUnlimited: false });
  };
  const result = await recommendFeed({ fetch, forceRefresh: true, cookie: 'sessionid=ok' });
  assert.equal(result.success, true);
  assert.deepEqual(cookies, ['sessionid=ok']);
});
