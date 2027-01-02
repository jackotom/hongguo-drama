const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire, wrap } = require('node:module');
const { signedSearchRequest: signSearch } = require('./app-source');
const identity = Object.freeze({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' });
const signedSearchRequest = options => signSearch({ ...options, identity });
function loadSearch(getPlaybackDevice = async () => identity) {
  const file = path.join(__dirname, 'hongguo-app-search.js'), req = createRequire(file), module = { exports: {} };
  const run = vm.runInThisContext(wrap(fs.readFileSync(file, 'utf8')), { filename: file });
  run(module.exports, name => name === './playback-device' ? { getPlaybackDevice } : req(name), module, file, __dirname);
  return module.exports;
}
const { searchApp, parseSearchPayload } = loadSearch();

const payload = {
  code: 0,
  search_tabs: [{
    tab_type: 11, has_more: true, next_offset: 20, search_id: 'sid-1', passback: 'pb-1',
    data: [
      { book_id: '123', search_high_light: { title: { text: '测试短剧' } },
        video_data: [{ series_id: '123', title: 'ignored', cover: 'https://img.example/a.jpg', episode_cnt: 88 }] },
      { video_data: [] },
    ],
  }],
};

test('search and pagination sign with the registered identity instead of new random IDs', async () => {
  let deviceLookups = 0;
  const search = loadSearch(async requestJson => { assert.equal(typeof requestJson, 'function'); deviceLookups++; return identity; }).searchApp;
  for (const page of [1, 2]) await search('测试短剧', { page, cursor: { search_id: 'sid-1', next_offset: (page - 1) * 20 }, request: async signed => {
    const query = new URL(signed.url).searchParams;
    assert.equal(query.get('device_id'), identity.device_id);
    assert.equal(query.get('iid'), identity.iid);
    assert.equal(query.get('cdid'), identity.cdid);
    assert.ok(signed.headers['x-gorgon']); assert.ok(signed.headers['x-medusa']);
    return payload;
  } });
  assert.equal(deviceLookups, 2, 'each search must obtain the process-shared registration');
});

test('registration failure never sends a search with an unregistered fallback identity', async () => {
  const search = loadSearch(async () => { throw Object.assign(new Error('registration unavailable'), { code: 'DEVICE_REGISTRATION_FAILED' }); }).searchApp;
  await assert.rejects(search('测试短剧', { request: async () => { assert.fail('search must not run after registration failure'); } }), error => error.code === 'DEVICE_REGISTRATION_FAILED');
});

test('search signing requires a valid registered identity', () => {
  for (const value of [undefined, {}, { device_id: '0', iid: '0' }, { device_id: 9007199254740992, iid: '1' }]) {
    assert.throws(() => signSearch({ keyword: '测试短剧', identity: value }), error => error.code === 'APP_INPUT');
  }
});

test('App search parses titles, ids, covers and cursors', () => {
  const result = parseSearchPayload(payload);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].series_id, '123');
  assert.equal(result.results[0].series_title, '测试短剧');
  assert.equal(result.results[0].cover, 'https://img.example/a.jpg');
  assert.equal(result.results[0].episode_count, 88);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.cursor, { search_id: 'sid-1', passback: 'pb-1', next_offset: 20 });
});

test('HEIC covers become a placeholder instead of a broken image', () => {
  const result = parseSearchPayload({ ...payload, search_tabs: [{ ...payload.search_tabs[0], data: [
    { search_high_light: { title: { text: 'HEIC 剧' } }, video_data: [{ series_id: '456', cover: 'https://img.example/a.heic?x=1' }] },
  ] }] });
  assert.equal(result.results[0].cover, '');
});

test('creator collections map their album identity and episode count', () => {
  const result = parseSearchPayload({ ...payload, search_tabs: [{ ...payload.search_tabs[0], data: [
    { search_high_light: { title: { text: '创作者合集' } },
      video_data: [{ series_id: '7676321126145854488', title: '创作者合集', content_type: 1003, episode_cnt: 0, duration: 0,
        album_info: { album_id_str: '7676321126145854488', title: '创作者合集', episode_cnt: 20 } }] },
    { search_high_light: { title: { text: '正常短剧' } },
      video_data: [{ series_id: '7670427740574600216', title: '正常短剧', content_type: 1004, episode_cnt: 71 }] },
  ] }] });
  assert.deepEqual(result.results.map(item => [item.series_title, item.series_id, item.content_type, item.episode_count]), [
    ['创作者合集', '7676321126145854488', '1003', 20],
    ['正常短剧', '7670427740574600216', '1004', 71],
  ]);
});

test('short-drama results remain visible while episode count is not filled yet', () => {
  const result = parseSearchPayload({ ...payload, search_tabs: [{ ...payload.search_tabs[0], data: [
    { search_high_light: { title: { text: '刚上线的新剧' } },
      video_data: [{ series_id: '7670427740574600217', title: '刚上线的新剧', content_type: 1004, episode_cnt: 0 }] },
  ] }] });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].series_id, '7670427740574600217');
  assert.equal(result.results[0].content_type, '1004');
  assert.equal(result.results[0].episode_count, 0);
});

test('the signed request uses branch-0 search headers and carries the keyword', async () => {
  let captured;
  const result = await searchApp('测试短剧', { request: async (signed, deadline) => {
    captured = { signed, deadline };
    return payload;
  } });
  assert.equal(result.page, 1);
  assert.ok(captured.deadline > Date.now());
  assert.match(captured.signed.url, /reading\/bookapi\/search\/tab\/v\?/);
  assert.match(decodeURIComponent(captured.signed.url), /query=测试短剧/);
  assert.ok(captured.signed.headers['x-gorgon']);
  assert.ok(captured.signed.headers['x-medusa']);
  assert.equal(captured.signed.headers['content-type'], undefined);
  const direct = signedSearchRequest({ keyword: '测试短剧', page: 1 });
  assert.ok(direct.headers['x-ss-req-ticket']);
});

test('pagination requires a cursor and business/schema errors are classified', async () => {
  await assert.rejects(searchApp('测试短剧', { page: 2 }), error => error.code === 'APP_CURSOR');
  await assert.rejects(searchApp('测试短剧', { request: async () => ({ code: 7 }) }), error => error.code === 'APP_BUSINESS');
  await assert.rejects(searchApp('测试短剧', { request: async () => ({ search_tabs: [] }) }), error => error.code === 'APP_TAB_MISSING');
  await assert.rejects(searchApp('测试短剧', { request: async () => null }), error => error.code === 'APP_EMPTY');
});

test('invalid next offsets stay absent and signed requests fall back to the page offset', () => {
  for (const next_offset of [null, undefined, '', '  ', false, true, [], {}, -1, 1.5, '1.5', Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const result = parseSearchPayload({ ...payload, search_tabs: [{ ...payload.search_tabs[0], next_offset }] });
    assert.equal(result.cursor.next_offset, null, `invalid offset: ${String(next_offset)}`);
    const signed = signedSearchRequest({ keyword: '测试短剧', page: 3, cursor: { search_id: 'sid-1', next_offset } });
    assert.equal(new URL(signed.url).searchParams.get('offset'), '40');
  }
  for (const next_offset of [0, '0', 40, '40']) {
    const result = parseSearchPayload({ ...payload, search_tabs: [{ ...payload.search_tabs[0], next_offset }] });
    assert.equal(result.cursor.next_offset, Number(next_offset));
    const signed = signedSearchRequest({ keyword: '测试短剧', page: 2, cursor: result.cursor });
    assert.equal(new URL(signed.url).searchParams.get('offset'), String(next_offset));
  }
});

test('a search id without an offset still advances to later pages', async () => {
  for (const page of [2, '3']) {
    const result = await searchApp('测试短剧', { page, cursor: { search_id: 'sid-1', next_offset: null }, request: async signed => {
      assert.equal(new URL(signed.url).searchParams.get('offset'), String((Number(page) - 1) * 20));
      return payload;
    } });
    assert.equal(result.page, Number(page));
  }
  await assert.rejects(searchApp('测试短剧', { page: 2, cursor: { next_offset: -1 } }), error => error.code === 'APP_CURSOR');
});

test('invalid pages are rejected before signing or requesting', async () => {
  for (const page of [null, '', ' ', false, true, [], {}, 0, -1, 1.5, '2.5', 51, 100, Infinity, NaN, 'bad']) {
    await assert.rejects(searchApp('测试短剧', { page, cursor: { search_id: 'sid-1' }, request: async () => {
      assert.fail('invalid page must not reach the request');
    } }), error => error.code === 'APP_INPUT', `invalid page: ${String(page)}`);
    assert.throws(() => signedSearchRequest({ keyword: '测试短剧', page }), error => error.code === 'APP_INPUT');
    assert.throws(() => parseSearchPayload(payload, { page }), error => error.code === 'APP_INPUT');
  }
});

test('the final supported page does not advertise another page', async () => {
  const result = await searchApp('测试短剧', { page: 50, cursor: { search_id: 'sid-1' }, request: async signed => {
    assert.equal(new URL(signed.url).searchParams.get('offset'), '980');
    return payload;
  } });
  assert.equal(result.page, 50);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextPage, null);
});

test('App search extracts audience rating from secondary_info_list/sub_title_list and ignores internal score', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [
        {
          search_high_light: { title: { text: '热门版短剧' } },
          video_data: [{
            series_id: '7670427740574600999',
            title: '热门版短剧',
            score: '8.1',
            secondary_info_list: [{ content: '评分9.4' }],
            sub_title_list: [{ content: '甜宠' }, { content: '2340万热度' }],
          }],
        },
        {
          video_data: [{
            series_id: '7720108385269468184',
            title: '全球终考第四季',
            score: '8.1',
          }],
        },
      ],
    }],
  });
  assert.equal(result.results[0].rating, 9.4);
  assert.equal(result.results[0].heat, '2340万热度');
  assert.equal(result.results[1].rating, undefined);
});

test('App search includes live-action content_type=1 and lynx 系列剧 / 其他版本 cards', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [
        {
          search_high_light: { title: { text: '少夫人来自东北' } },
          video_data: [{
            series_id: '7608051391952604185',
            title: '少夫人来自东北',
            content_type: 1,
            episode_cnt: 80,
            score: '8.3',
            rec_text: '4420万热度',
          }],
        },
        {
          cell_name: '系列剧',
          lynx_data: JSON.stringify({
            cell_name: '系列剧',
            cell_data: [
              {
                video_data: [{
                  series_id: '7647123569717021720',
                  title: '少夫人来自东北2',
                  content_type: 1,
                  episode_cnt: 97,
                  score: '8.1',
                  secondary_info_list: [{ content: '评分9.1' }],
                  rec_text: '4489万热度',
                }],
              },
              {
                video_data: [{
                  series_id: '7706512650816982040',
                  title: '少夫人来自东北3',
                  content_type: 1,
                  episode_cnt: 96,
                }],
              },
            ],
          }),
        },
        {
          cell_name: '其他版本',
          lynx_data: {
            cell_name: '其他版本',
            cell_data: [
              {
                video_data: [{
                  series_id: '7666404568275635224',
                  title: '少夫人来自东北（重制版）',
                  content_type: 1004,
                  episode_cnt: 60,
                }],
              },
            ],
          },
        },
      ],
    }],
  });
  assert.deepEqual(
    result.results.map(item => [item.series_id, item.series_title, item.content_type, Boolean(item.same_series)]),
    [
      ['7608051391952604185', '少夫人来自东北', '1', false],
      ['7647123569717021720', '少夫人来自东北2', '1', true],
      ['7706512650816982040', '少夫人来自东北3', '1', true],
      ['7666404568275635224', '少夫人来自东北（重制版）', '1004', false],
    ]
  );
  assert.equal(result.results[0].heat, '4420万热度');
  assert.equal(result.results[1].rating, 9.1);
});

test('fetchSeriesSeasons paginates /reading/bookapi/plan/v, skips reserve cards, and caches results', async () => {
  const { fetchSeriesSeasons } = loadSearch();
  const invalid = await fetchSeriesSeasons('bad-id');
  assert.equal(invalid.success, false);
  assert.deepEqual(invalid.results, []);

  const requests = [];
  const mockRequest = async signed => {
    const url = new URL(signed.url);
    requests.push({
      path: url.pathname,
      scene: url.searchParams.get('scene'),
      from: url.searchParams.get('from'),
      stick_ids: url.searchParams.get('stick_ids'),
      offset: url.searchParams.get('offset'),
      session_id: url.searchParams.get('session_id'),
      hasGorgon: Boolean(signed.headers['x-gorgon']),
    });
    if (url.searchParams.get('offset') === '0') {
      return {
        code: 0,
        data: [{
          has_more: true,
          next_offset: 2,
          session_id: 'sess-1',
          cell_data: [
            { video_data: [{ series_id: '7671966197985856536', title: '持械入宋：第一季', content_type: 1004, episode_cnt: 100, score: '8.2', rec_text: '5003万热度' }] },
            { video_data: [{ series_id: '7676706788724460568', title: '持械入宋：第二季', content_type: 1004, episode_cnt: 100 }] },
            { subscribe_items: [{ item_id: '999999999999' }] },
            {
              subscribe_items: [{
                item_id_str: '7718788359488818238',
                name: '持械入宋：第四季',
                sub_info: '预计1月9日上线',
                schedule_publish_time: 1799424000,
                sub_title_list: [{ content: '580.8万人预约' }, { content: '历史' }],
              }],
            },
          ],
        }],
      };
    }
    return {
      code: 0,
      data: [{
        has_more: false,
        next_offset: 3,
        session_id: 'sess-1',
        cell_data: [
          { video_data: [{ series_id: '7678620970638134334', title: '持械入宋：第三季', content_type: 1004, episode_cnt: 100 }] },
        ],
      }],
    };
  };

  const firstCall = await fetchSeriesSeasons('7704532495357725721', { request: mockRequest, useCache: true });
  assert.equal(firstCall.success, true);
  assert.deepEqual(firstCall.results.map(item => item.series_title), [
    '持械入宋：第一季',
    '持械入宋：第二季',
    '持械入宋：第四季',
    '持械入宋：第三季',
  ]);
  assert.equal(firstCall.results[0].same_series, true);
  assert.equal(firstCall.results[2].upcoming, true);
  assert.equal(firstCall.results[2].same_series, true);
  assert.equal(firstCall.results[2].schedule_text, '预计1月9日上线');
  assert.equal(firstCall.results[2].heat, '580.8万人预约');
  assert.equal(firstCall.results[0].heat, '5003万热度');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].path, '/reading/bookapi/plan/v');
  assert.equal(requests[0].scene, '10');
  assert.equal(requests[0].from, 'same_ip_same_series_land_page');
  assert.equal(requests[0].hasGorgon, true);
  assert.equal(requests[1].offset, '2');
  assert.equal(requests[1].session_id, 'sess-1');

  const cachedCall = await fetchSeriesSeasons('7704532495357725721', { request: mockRequest, useCache: true });
  assert.equal(cachedCall.success, true);
  assert.equal(cachedCall.results.length, 4);
  assert.equal(requests.length, 2, 'cached seasons must avoid duplicate upstream requests');
});

test('multi-video cells do not bleed highlight titles or cell metrics and unsafe numeric IDs are dropped', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [{
        search_high_light: { title: { text: '高亮剧名一' } },
        rating: '9.5',
        rec_text: '999万热度',
        video_data: [
          { series_id: '7608051391952604185', title: '剧名一', content_type: 1004, episode_cnt: 50, secondary_info_list: [{ content: '评分9.1' }] },
          { series_id: '7647123569717021720', title: '剧名二', content_type: 1004, episode_cnt: 60 },
          { series_id: 7671966197985856536, title: '精度丢失剧', content_type: 1004, episode_cnt: 70 },
        ],
      }],
    }],
  });
  assert.deepEqual(result.results.map(item => [item.series_id, item.series_title, item.rating ?? null, item.heat || '']), [
    ['7608051391952604185', '剧名一', 9.1, ''],
    ['7647123569717021720', '剧名二', null, ''],
  ]);
});

test('fetchSeriesSeasons never caches expired-budget or truncated partial pagination results', async () => {
  const { fetchSeriesSeasons, resetSeriesSeasonsState } = loadSearch();
  resetSeriesSeasonsState();
  let calls = 0;
  const expired = await fetchSeriesSeasons('7704532495357725722', {
    deadline: Date.now() - 1,
    useCache: true,
    request: async () => { calls += 1; return { code: 0, data: [] }; },
  });
  assert.equal(expired.success, false);
  assert.equal(calls, 0);

  let page2Attempts = 0;
  const partialReq = async signed => {
    const offset = new URL(signed.url).searchParams.get('offset');
    calls += 1;
    if (offset === '0') {
      return {
        code: 0,
        data: [{
          has_more: true,
          next_offset: 1,
          session_id: 's-partial',
          cell_data: [{ video_data: [{ series_id: '7671966197985856536', title: '持械入宋：第一季', content_type: 1004 }] }],
        }],
      };
    }
    page2Attempts += 1;
    if (page2Attempts === 1) return { code: 500 };
    return {
      code: 0,
      data: [{
        has_more: false,
        next_offset: 2,
        session_id: 's-partial',
        cell_data: [{ video_data: [{ series_id: '7676706788724460568', title: '持械入宋：第二季', content_type: 1004 }] }],
      }],
    };
  };
  const first = await fetchSeriesSeasons('7704532495357725722', { request: partialReq, useCache: true });
  assert.equal(first.success, true);
  assert.equal(first.partial, true);
  assert.equal(first.results.length, 1);

  const second = await fetchSeriesSeasons('7704532495357725722', { request: partialReq, useCache: true });
  assert.equal(second.success, true);
  assert.equal(second.partial, undefined);
  assert.equal(second.results.length, 2, 'truncated results must not poison the cache');
  const callsAfterComplete = calls;
  const third = await fetchSeriesSeasons('7704532495357725722', { request: partialReq, useCache: true });
  assert.equal(third.results.length, 2);
  assert.equal(calls, callsAfterComplete, 'only completed results are served from cache');
});

test('parseSearchPayload includes unreleased subscribe_items as upcoming preview entries', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [{
        subscribe_items: [{
          item_id_str: '7689724560161115160',
          name: '纸烬女王第二季',
          cover: 'https://p3-reading-sign.fqnovelpic.com/novel-pic/test.jpg',
          sub_info: '预计1月1日上线',
          schedule_publish_time: 1798732800,
          title_left_icon: { text: '预告' },
          sub_title_list: [{ content: '1.8万人预约' }, { content: '都市' }],
          item_desc: '未上线预告剧情简介',
        }],
      }],
    }],
  });
  assert.equal(result.success, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].series_id, '7689724560161115160');
  assert.equal(result.results[0].series_title, '纸烬女王第二季');
  assert.equal(result.results[0].upcoming, true);
  assert.equal(result.results[0].preview_badge, '预告');
  assert.equal(result.results[0].schedule_text, '预计1月1日上线');
  assert.equal(result.results[0].episode_count, 0);
  assert.equal(result.results[0].heat, '1.8万人预约');
});

test('signedSearchRequest includes mainland store region headers', () => {
  const { signedSearchRequest } = require('./app-source');
  const signed = signedSearchRequest({
    keyword: '公路求生榜一',
    page: 1,
    identity: {
      device_id: '4025737861162000',
      iid: '4025737861166096',
      cdid: '11111111-2222-4333-8444-555555555555',
    },
  });
  assert.equal(signed.headers['x-ss-dp'], '8662');
  assert.equal(signed.headers['x-tt-store-region'], 'cn');
  assert.equal(signed.headers['x-tt-store-region-src'], 'did');
});

test('parseSearchPayload extracts content_type 1007 and generic lynx_data upcoming entries', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [
        {
          video_data: [{
            content_type: 1007,
            series_id_str: '7718788359488818238',
            series_name: '公路求生榜一第五季',
            sub_info: '预计1月9日上线',
            sub_title_list: [{ content: '582.8万人预约' }],
          }],
        },
        {
          cell_name: '预约模块',
          lynx_data: JSON.stringify({
            subscribe_items: [{
              item_id_str: '7718788359488818239',
              name: '测试预告剧',
              title_left_icon: { text: '预告' },
            }],
            cell_data: [{
              video_data: [{
                content_type: 1007,
                series_id: '7718788359488818240',
                video_detail: { series_title: '嵌套预告剧', sub_info: '即将上线' },
              }],
            }],
          }),
        },
      ],
    }],
  });
  assert.deepEqual(
    result.results.map(item => [item.series_id, item.series_title, item.upcoming]),
    [
      ['7718788359488818238', '公路求生榜一第五季', true],
      ['7718788359488818239', '测试预告剧', true],
      ['7718788359488818240', '嵌套预告剧', true],
    ],
  );
  assert.equal(result.results[2].schedule_text, '即将上线');
});

test('fetchSeriesSeasons reads upcoming entries across multiple payload.data blocks', async () => {
  const { fetchSeriesSeasons, resetSeriesSeasonsState } = loadSearch();
  resetSeriesSeasonsState();
  const outcome = await fetchSeriesSeasons('7691938290202577944', {
    useCache: false,
    request: async () => ({
      code: 0,
      data: [
        {
          has_more: false,
          cell_data: [{
            video_data: [{ series_id: '7700477891418524696', title: '公路求生榜一第二季', content_type: 1004, episode_cnt: 172 }],
          }],
        },
        {
          has_more: false,
          subscribe_items: [{ item_id_str: '7718788359488818238', name: '公路求生榜一第五季', sub_info: '预计1月9日上线' }],
          cell_data: [],
        },
      ],
    }),
  });
  assert.equal(outcome.success, true);
  assert.deepEqual(
    outcome.results.map(item => [item.series_id, item.series_title, Boolean(item.upcoming)]),
    [
      ['7700477891418524696', '公路求生榜一第二季', false],
      ['7718788359488818238', '公路求生榜一第五季', true],
    ],
  );
});

test('fetchSeriesSeasons supplements missing upcoming season via single_col_same_ip_series block video_data', async () => {
  const { fetchSeriesSeasons, resetSeriesSeasonsState } = loadSearch();
  resetSeriesSeasonsState();
  const seenFrom = [];
  const outcome = await fetchSeriesSeasons('7691938290202577944', {
    useCache: false,
    request: async signed => {
      const url = new URL(signed.url);
      const from = url.searchParams.get('from');
      seenFrom.push(from);
      if (from === 'same_ip_same_series_land_page') {
        return {
          code: 0,
          data: [{
            has_more: false,
            cell_data: [
              { video_data: [{ series_id: '7700477891418524696', title: '公路求生榜一第二季', content_type: 1004, episode_cnt: 172 }] },
            ],
          }],
        };
      }
      assert.equal(from, 'single_col_same_ip_series');
      assert.equal(url.searchParams.get('book_id'), '7691938290202577944');
      return {
        code: 0,
        data: [{
          cell_name: '系列剧',
          video_data: [
            { series_id: '7691938290202577944', title: '公路求生榜一第一季', content_type: 1004, episode_cnt: 132 },
            { series_id: '7700477891418524696', title: '公路求生榜一第二季', content_type: 1004, episode_cnt: 172 },
            {
              series_id: '7718788359488818238',
              title: '公路求生榜一第五季',
              content_type: 1007,
              episode_cnt: 0,
              score: '8.2',
              video_desc: '第五季剧情简介',
              secondary_info_list: [{ content: '预告', highlight: true }, { content: '第5季' }],
              sub_title_list: [{ content: '预计1月9日上线', highlight: true }, { content: '587.8万人预约', highlight: true }],
              subscribe_item: {
                item_id: '7718788359488818238',
                name: '公路求生榜一第五季',
              },
            },
          ],
        }],
      };
    },
  });
  assert.deepEqual(seenFrom, ['same_ip_same_series_land_page', 'single_col_same_ip_series']);
  assert.equal(outcome.success, true);
  assert.deepEqual(
    outcome.results.map(item => [item.series_id, item.series_title, Boolean(item.upcoming)]),
    [
      ['7700477891418524696', '公路求生榜一第二季', false],
      ['7691938290202577944', '公路求生榜一第一季', false],
      ['7718788359488818238', '公路求生榜一第五季', true],
    ],
  );
  const season5 = outcome.results[2];
  assert.equal(season5.preview_badge, '预告');
  assert.equal(season5.schedule_text, '预计1月9日上线');
  assert.equal(season5.heat, '587.8万人预约');
  assert.equal(season5.rating, undefined);
});

test('fetchSeriesSeasons ignores single-season code 101116 on single_col_same_ip_series supplement', async () => {
  const { fetchSeriesSeasons, resetSeriesSeasonsState } = loadSearch();
  resetSeriesSeasonsState();
  const outcome = await fetchSeriesSeasons('7723191383078472728', {
    useCache: false,
    request: async signed => {
      const from = new URL(signed.url).searchParams.get('from');
      if (from === 'same_ip_same_series_land_page') return { code: 0, data: [] };
      return { code: 101116, message: 'SERVICE_ERROR', data: null };
    },
  });
  assert.equal(outcome.success, true);
  assert.deepEqual(outcome.results, []);
});

test('parseSearchPayload extracts singular subscribe_item and cell.cell_data upcoming entries', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [
        {
          cell_data: [{
            subscribe_item: {
              item_id_str: '7718788359488818238',
              name: '公路求生榜一第五季',
              sub_title_list: [{ content: '预计1月9日上线' }, { content: '587.8万人预约' }],
            },
          }],
        },
        {
          lynx_data: JSON.stringify({
            video_data: [{
              series_id: '7723442771104648216',
              title: '末哥超凡公路之诡异降临第七季',
              content_type: 1007,
              sub_title_list: [{ content: '预计1月12日上线' }],
            }],
          }),
        },
      ],
    }],
  });
  assert.deepEqual(
    result.results.map(item => [item.series_id, item.series_title, item.upcoming, item.schedule_text]),
    [
      ['7718788359488818238', '公路求生榜一第五季', true, '预计1月9日上线'],
      ['7723442771104648216', '末哥超凡公路之诡异降临第七季', true, '预计1月12日上线'],
    ],
  );
});

test('fetchSeriesSeasons falls back to V5 signed lq request when metadata plan omits upcoming seasons', async () => {
  const { fetchSeriesSeasons, resetSeriesSeasonsState } = loadSearch();
  resetSeriesSeasonsState();
  const calls = [];
  const outcome = await fetchSeriesSeasons('7691938290202577944', {
    useCache: false,
    v5Fallback: true,
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    request: async signed => {
      const u = new URL(signed.url);
      calls.push({ host: u.host, from: u.searchParams.get('from'), vc: u.searchParams.get('version_code') });
      if (u.host === 'api5-normal-lq.fqnovel.com' && u.searchParams.get('version_code') === '74532') {
        return {
          code: 0,
          data: [{
            video_data: [{
              series_id: '7718788359488818238',
              title: '公路求生榜一第五季',
              content_type: 1007,
              sub_title_list: [{ content: '预计1月9日上线' }],
            }],
          }],
        };
      }
      return {
        code: 0,
        data: [{
          has_more: false,
          cell_data: [{ video_data: [{ series_id: '7700477891418524696', title: '公路求生榜一第二季', episode_cnt: 172, content_type: 1004 }] }],
        }],
      };
    },
  });
  assert.equal(outcome.success, true);
  assert.ok(calls.some(c => c.host === 'api5-normal-lq.fqnovel.com' && c.vc === '74532'));
  assert.ok(outcome.results.some(item => item.series_id === '7718788359488818238' && item.upcoming === true));
});

test('searchApp supplements upcoming season via V5 lq request when primary search misses exact/upcoming hit', async () => {
  const { searchApp } = loadSearch();
  const calls = [];
  const res = await searchApp('公路求生榜一第五季', {
    v5Fallback: true,
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    request: async signed => {
      const u = new URL(signed.url);
      calls.push({ host: u.host, vc: u.searchParams.get('version_code') });
      if (u.host === 'api5-normal-lq.fqnovel.com') {
        return {
          code: 0,
          search_tabs: [{
            tab_type: 11,
            has_more: false,
            data: [{
              subscribe_items: [{
                item_id_str: '7718788359488818238',
                name: '公路求生榜一第五季',
                sub_title_list: [{ content: '预计1月9日上线' }],
              }],
            }],
          }],
        };
      }
      return {
        code: 0,
        search_tabs: [{
          tab_type: 11,
          has_more: false,
          data: [{ video_data: [{ series_id: '7717682679008742424', title: '公路求生榜一第四季', episode_cnt: 191, content_type: 1004 }] }],
        }],
      };
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].host, 'api5-normal-lq.fqnovel.com');
  assert.equal(calls[1].vc, '74532');
  assert.equal(res.results[0].series_id, '7718788359488818238');
  assert.equal(res.results[0].upcoming, true);
});

test('App request signers inject mainland region and passport SDK headers and respect cookie store-region', () => {
  const {
    signedSearchRequest,
    signedAccountRequest,
    signedV5ReadRequest,
    signedMetadataRequest,
    extractCookieStoreRegion,
  } = require('./app-source');
  const id = {
    device_id: '4025737861162000',
    iid: '4025737861166096',
    cdid: '11111111-2222-4333-8444-555555555555',
  };
  assert.equal(extractCookieStoreRegion(''), 'cn');
  assert.equal(extractCookieStoreRegion('sessionid=abc; store-region=cn-zj; foo=bar'), 'cn-zj');
  assert.equal(extractCookieStoreRegion('store-region=bad value!'), 'cn');

  const searchSigned = signedSearchRequest({ keyword: '公路求生榜一', page: 1, identity: id, host: 'api5-normal-lq.fqnovel.com' });
  assert.equal(new URL(searchSigned.url).host, 'api5-normal-lq.fqnovel.com');
  assert.equal(searchSigned.headers['x-tt-store-region'], 'cn');
  assert.equal(searchSigned.headers['x-tt-store-region-src'], 'did');
  assert.equal(searchSigned.headers['x-ss-dp'], '8662');
  assert.equal(searchSigned.headers['sdk-version'], '2');
  assert.equal(searchSigned.headers['passport-sdk-version'], '6031190');
  assert.equal(searchSigned.headers['x-xs-from-web'], '0');

  const acctSigned = signedAccountRequest('/reading/user/subscribe/list/v1/', { tab_type: '5' }, id, {
    host: 'api5-normal-lq.fqnovel.com',
    storeRegion: 'cn-sh',
  });
  assert.equal(acctSigned.headers['x-tt-store-region'], 'cn-sh');
  assert.equal(acctSigned.headers['x-tt-store-region-src'], 'did');
  assert.equal(acctSigned.headers['passport-sdk-version'], '6031190');
  assert.equal(acctSigned.headers['sdk-version'], '2');
  assert.equal(acctSigned.headers['x-ss-dp'], '8662');
  assert.equal(acctSigned.headers['x-xs-from-web'], '0');

  const v5Signed = signedV5ReadRequest('/reading/bookapi/search/tab/v', { query: '测试' }, id, {
    host: 'api5-normal-lq.fqnovel.com',
  });
  assert.equal(v5Signed.headers['x-tt-store-region'], 'cn');
  assert.equal(v5Signed.headers['x-tt-store-region-src'], 'did');
  assert.equal(v5Signed.headers['passport-sdk-version'], '6031190');

  const metaSigned = signedMetadataRequest('/reading/bookapi/plan/v', { scene: '10' }, null, {
    host: 'api5-normal-lq.fqnovel.com',
  });
  assert.equal(metaSigned.headers['x-tt-store-region'], 'cn');
  assert.equal(metaSigned.headers['x-tt-store-region-src'], 'did');
  assert.equal(metaSigned.headers['passport-sdk-version'], '6031190');
});

test('parseSearchPayload recursively expands generic lynx_data and nested cell_data playable items', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [{
        cell_name: '精选卡片',
        lynx_data: JSON.stringify({
          items: [{
            cell_data: [{
              video_data: [{
                series_id: '7723939994166889496',
                title: '偏要心动',
                content_type: 1,
                episode_cnt: 77,
              }],
            }],
          }],
        }),
      }],
    }],
  });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].series_id, '7723939994166889496');
  assert.equal(result.results[0].series_title, '偏要心动');
  assert.equal(result.results[0].episode_count, 77);
});

test('parseSearchPayload does not overwrite full video title with bare season badge in search_high_light', () => {
  const result = parseSearchPayload({
    code: 0,
    search_tabs: [{
      tab_type: 11,
      has_more: false,
      data: [{
        cell_name: '系列剧',
        cell_data: [{
          show_type: 659,
          cell_name: '第1季',
          search_high_light: { title: { text: '第1季' } },
          video_data: [{
            series_id: '7691938290202577944',
            title: '公路求生榜一第一季',
            content_type: 1004,
            episode_cnt: 132,
            video_detail: { series_title: '公路求生榜一第一季' },
          }],
        }],
      }],
    }],
  });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].series_title, '公路求生榜一第一季');
  assert.equal(result.results[0].same_series, true);
});
