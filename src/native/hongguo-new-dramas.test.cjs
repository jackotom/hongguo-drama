const assert = require('node:assert/strict');
const test = require('node:test');
const {
  parseSecondaryMetrics,
  parseAppTimestampMap,
  extractRankCellView,
  fetchMultiDetailMap,
  fetchNewDramaRecommendations,
  fetchNewDramaCalendar,
  fetchNewDramaReservations,
  searchUpcomingReservations,
  clearNewDramasCache,
} = require('./hongguo-new-dramas');

test('parseSecondaryMetrics extracts rating, favorite, like, heat, play count, reservation, schedule and season badge', () => {
  const released = parseSecondaryMetrics({
    play_cnt: 2916311,
    score: '8.4',
    rec_text_item: { RecommendText: '8040万热度' },
    sub_title_list: [{ content: '第2季' }, { content: '玄幻' }],
    secondary_info_list: [
      { content: '评分8.8' },
      { content: '69.9万收藏' },
      { content: '297.6万次点赞' },
    ],
  });
  assert.equal(released.rating, 8.8);
  assert.equal(released.heat, '8040万热度');
  assert.equal(released.favorite_count, 699000);
  assert.equal(released.like_count, 2976000);
  assert.equal(released.play_count, 2916311);
  assert.equal(released.season_badge, '第2季');

  const upcoming = parseSecondaryMetrics({
    rec_text_item: { RecommendText: '2699万期待' },
    secondary_info_list: [
      { content: '预告' },
      { content: '532.1万人预约' },
      { content: '预计1月15日上线' },
    ],
  });
  assert.equal(upcoming.heat, '2699万期待');
  assert.equal(upcoming.expect_text, '2699万期待');
  assert.equal(upcoming.reservation_text, '532.1万人预约');
  assert.equal(upcoming.schedule_text, '预计1月15日上线');

  // 内部 score / final_score_v2（常为 8.0–8.6）不是观众公开评分，不能当作 rating 展示
  const internalOnly = parseSecondaryMetrics({
    score: '8.1',
    final_score_v2: '8.1',
    play_cnt: 7346876,
  });
  assert.equal(internalOnly.rating, undefined);
  assert.equal(internalOnly.play_count, 7346876);
});

test('parseAppTimestampMap handles JSON maps and raw numbers', () => {
  assert.equal(parseAppTimestampMap('{"8662":1799942400,"0":1799940000}'), 1799942400000);
  assert.equal(parseAppTimestampMap('{"0":1798301160}'), 1798301160000);
  assert.equal(parseAppTimestampMap('1798301160'), 1798301160000);
  assert.equal(parseAppTimestampMap(''), 0);
  assert.equal(parseAppTimestampMap('{}'), 0);
});

test('fetchMultiDetailMap batches valid IDs and maps fields', async () => {
  const calls = [];
  const map = await fetchMultiDetailMap(['7722582933554334744', 'invalid', '7722582933554334744'], {
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    accountRequest: async (url) => {
      calls.push(url);
      return {
        data: [
          {
            book_id: '7722582933554334744',
            score: '8.6',
            read_count: '2916311',
            shelf_cnt_history: '439625',
            drama_chapter_number: '100',
            schedule_publish_time: '{"0":1798301160}',
            first_online_time: '{"8662":1798301045}',
            book_abstract_v2: '简介文本',
          },
        ],
      };
    },
  });
  assert.equal(calls.length, 1);
  const item = map.get('7722582933554334744');
  // multi-detail 的 score 是内部基准分而非观众公开评分，不应映射为 rating
  assert.equal(item.rating, undefined);
  assert.equal(item.play_count, 2916311);
  assert.equal(item.favorite_count, 439625);
  assert.equal(item.episode_count, 100);
  assert.equal(item.first_online_time, 1798301045000);
  assert.equal(item.description, '简介文本');
});

test('fetchNewDramaRecommendations and fetchNewDramaReservations paginate and preserve metrics', async () => {
  clearNewDramasCache();
  const rec = await fetchNewDramaRecommendations({
    gender: '1',
    genre: 'short_play',
    request: async () => ({
      code: 0,
      data: {
        has_more: true,
        next_offset: 15,
        session_id: 'sess-1',
        video_data: [{
          series_id: '7723634367473404952',
          title: '新剧测试',
          episode_cnt: 80,
          score: '8.1',
          secondary_info_list: [{ content: '评分9.1' }],
          play_cnt: 12000,
          content_type: 1,
          sub_title_list: [{ content: '今日上新' }, { content: '都市' }],
        }],
      },
    }),
  });
  assert.equal(rec.success, true);
  assert.equal(rec.hasMore, true);
  assert.equal(rec.items[0].rating, 9.1);
  assert.equal(rec.items[0].play_count, 12000);
  assert.equal(rec.items[0].released_today, true);

  const res1 = await fetchNewDramaReservations({
    category: 'all',
    page: 1,
    request: async () => ({
      code: 0,
      data: {
        cell_view: {
          has_more: true,
          next_offset: 1,
          session_id: 'sub-sess-1',
          cell_data: [{
            video_data: [{
              series_id: '7720663010133412888',
              title: '持械入宋：第十三季',
              episode_cnt: 0,
              content_type: 1007,
              rec_text_item: { RecommendText: '2699万期待' },
              secondary_info_list: [{ content: '532.1万人预约' }, { content: '预计1月15日上线' }],
            }],
          }],
        },
      },
    }),
  });
  assert.equal(res1.success, true);
  assert.equal(res1.items[0].rank, 1);
  assert.equal(res1.items[0].upcoming, true);
  assert.equal(res1.items[0].reservation_text, '532.1万人预约');

  const res2 = await fetchNewDramaReservations({
    category: 'all',
    page: 2,
    request: async () => ({
      code: 0,
      data: {
        cell_view: {
          has_more: false,
          next_offset: 2,
          session_id: 'sub-sess-2',
          cell_data: [{
            video_data: [{
              series_id: '7720663010221493272',
              title: '万妖图录传第十七季',
              episode_cnt: 0,
              content_type: 1007,
            }],
          }],
        },
      },
    }),
  });
  assert.equal(res2.items[0].rank, 2);
});

test('fetchNewDramaCalendar buckets released and upcoming items by Beijing date', async () => {
  clearNewDramasCache();
  // 2026-12-29 12:00:00+08:00
  const now = Date.parse('2026-12-29T04:00:00Z');
  const todayTs = Date.parse('2026-12-29T02:00:00Z'); // 10:00 BJT
  const futureTs = Date.parse('2027-01-15T16:00:00Z'); // 2027-01-16 00:00 BJT

  const cal = await fetchNewDramaCalendar({
    now,
    request: async (signed) => {
      if (signed.url.includes('landpage')) {
        return {
          code: 0,
          data: {
            video_data: [{ series_id: '7723634367473404952', title: '今日剧', episode_cnt: 40, score: '8.5', play_cnt: 5000 }],
          },
        };
      }
      return {
        code: 0,
        data: {
          cell_view: {
            cell_data: [{
              video_data: [{
                series_id: '7720663010221493272',
                title: '待播剧',
                episode_cnt: 0,
                content_type: 1007,
                secondary_info_list: [{ content: '100万人预约' }],
              }],
            }],
          },
        },
      };
    },
    multiDetailLoader: async () => new Map([
      ['7723634367473404952', { first_online_time: todayTs, schedule_publish_time: 0, rating: 8.5, play_count: 5000 }],
      ['7720663010221493272', { first_online_time: 0, schedule_publish_time: futureTs }],
    ]),
  });

  assert.equal(cal.success, true);
  assert.equal(cal.todayKey, '2026-12-29');
  assert.equal(cal.days.length, 2);
  assert.equal(cal.days[0].dateKey, '2026-12-29');
  assert.equal(cal.days[0].isToday, true);
  assert.equal(cal.days[0].items[0].upcoming, false);
  assert.equal(cal.days[1].dateKey, '2027-01-16');
  assert.equal(cal.days[1].isFuture, true);
  assert.equal(cal.days[1].items[0].upcoming, true);
  assert.equal(cal.partial, false);
  assert.equal(cal.hasMore, false);
});

test('fetchNewDramaCalendar paginates multiple pages initially and supports loadMore cursors', async () => {
  clearNewDramasCache();
  const now = Date.parse('2026-12-29T04:00:00Z');
  const todayTs = Date.parse('2026-12-29T02:00:00Z');
  const yesterdayTs = Date.parse('2026-12-28T02:00:00Z');
  const tomorrowTs = Date.parse('2026-12-30T02:00:00Z');
  const nextWeekTs = Date.parse('2027-01-05T02:00:00Z');
  const tabTypes = [];
  const detailCalls = [];

  const mockRequest = async (signed) => {
    if (signed.url.includes('landpage')) {
      const body = JSON.parse(signed.body.toString());
      const genre = body.select_items.genre[0];
      const sort = body.select_items.sort[0];
      if (genre !== 'short_play' || sort !== 'online_time') {
        return { code: 0, data: { has_more: false, video_data: [] } };
      }
      if (body.offset === 0) {
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: 50,
            session_id: 'land-s1',
            video_data: [{ series_id: '7700000000000000001', title: '已上线1', episode_cnt: 30 }],
          },
        };
      }
      if (body.offset === 50) {
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: 100,
            session_id: 'land-s1',
            video_data: [{ series_id: '7700000000000000002', title: '已上线2', episode_cnt: 30 }],
          },
        };
      }
      if (body.offset === 100) {
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: 150,
            session_id: 'land-s1',
            video_data: [{ series_id: '7700000000000000003', title: '已上线3', episode_cnt: 30 }],
          },
        };
      }
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 200,
          session_id: 'land-s1',
          video_data: [{ series_id: '7700000000000000004', title: '已上线4', episode_cnt: 30 }],
        },
      };
    }

    const url = new URL(signed.url);
    const sub = url.searchParams.get('sub_selected_items');
    const offset = Number(url.searchParams.get('offset'));
    const tabType = url.searchParams.get('tab_type');
    if (sub !== 'ranklist_subscribe') {
      return { code: 0, data: { cell_view: { has_more: false, cell_data: [] } } };
    }
    tabTypes.push({ offset, tabType });
    if (offset === 0) {
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: true,
            next_offset: 1,
            session_id: 'sub-s1',
            cell_data: [{ video_data: [{ series_id: '7800000000000000001', title: '待上线1', episode_cnt: 0 }] }],
          },
        },
      };
    }
    if (offset === 1) {
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: true,
            next_offset: 2,
            session_id: 'sub-s1',
            cell_data: [{ video_data: [{ series_id: '7800000000000000002', title: '待上线2', episode_cnt: 0 }] }],
          },
        },
      };
    }
    if (offset === 2) {
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: true,
            next_offset: 3,
            session_id: 'sub-s1',
            cell_data: [{ video_data: [{ series_id: '7800000000000000003', title: '待上线3', episode_cnt: 0 }] }],
          },
        },
      };
    }
    return {
      code: 0,
      data: {
        cell_view: {
          has_more: false,
          next_offset: 4,
          session_id: 'sub-s1',
          cell_data: [{ video_data: [{ series_id: '7800000000000000004', title: '待上线4', episode_cnt: 0 }] }],
        },
      },
    };
  };

  const tsById = new Map([
    ['7700000000000000001', { first_online_time: todayTs, schedule_publish_time: 0 }],
    ['7700000000000000002', { first_online_time: todayTs, schedule_publish_time: 0 }],
    ['7700000000000000003', { first_online_time: todayTs, schedule_publish_time: 0 }],
    ['7700000000000000004', { first_online_time: yesterdayTs, schedule_publish_time: 0 }],
    ['7800000000000000001', { first_online_time: 0, schedule_publish_time: tomorrowTs }],
    ['7800000000000000002', { first_online_time: 0, schedule_publish_time: tomorrowTs }],
    ['7800000000000000003', { first_online_time: 0, schedule_publish_time: tomorrowTs }],
    ['7800000000000000004', { first_online_time: 0, schedule_publish_time: nextWeekTs }],
  ]);

  const multiDetailLoader = async (ids) => {
    detailCalls.push([...ids].sort());
    const out = new Map();
    for (const id of ids) out.set(id, tsById.get(id));
    return out;
  };

  const first = await fetchNewDramaCalendar({ now, request: mockRequest, multiDetailLoader });
  assert.equal(first.success, true);
  assert.equal(first.partial, false);
  assert.equal(first.hasMore, true);
  assert.equal(first.totalLoaded, 6);
  assert.deepEqual(tabTypes, [
    { offset: 0, tabType: '26' },
    { offset: 1, tabType: '18' },
  ]);
  assert.equal(detailCalls.length, 1);
  assert.equal(detailCalls[0].length, 6);

  const second = await fetchNewDramaCalendar({ now, loadMore: true, request: mockRequest, multiDetailLoader });
  assert.equal(second.success, true);
  assert.equal(second.hasMore, false);
  assert.equal(second.totalLoaded, 8);
  assert.deepEqual(tabTypes[2], { offset: 2, tabType: '18' });
  assert.deepEqual(tabTypes[3], { offset: 3, tabType: '18' });
  assert.equal(detailCalls.length, 2);
  assert.deepEqual(detailCalls[1], ['7800000000000000003', '7800000000000000004']);
  assert.deepEqual(second.days.map(d => d.dateKey), ['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-05']);
});

test('fetchNewDramaCalendar reports partial failure and does not cache partial results', async () => {
  clearNewDramasCache();
  const now = Date.parse('2026-12-29T04:00:00Z');
  const todayTs = Date.parse('2026-12-29T02:00:00Z');
  let landCalls = 0;

  const request = async (signed) => {
    if (signed.url.includes('landpage')) {
      landCalls += 1;
      return {
        code: 0,
        data: {
          has_more: false,
          video_data: [{ series_id: '7710000000000000001', title: '今日剧', episode_cnt: 40 }],
        },
      };
    }
    throw new Error('subscribe api down');
  };

  const first = await fetchNewDramaCalendar({
    now,
    request,
    multiDetailLoader: async () => new Map([
      ['7710000000000000001', { first_online_time: todayTs, schedule_publish_time: 0 }],
    ]),
  });
  assert.equal(first.success, true);
  assert.equal(first.partial, true);
  assert.ok(first.failedScopes.includes('upcoming'));
  assert.match(first.partialError, /待上线排期/);
  const callsAfterFirst = landCalls;

  const second = await fetchNewDramaCalendar({
    now,
    request,
    multiDetailLoader: async () => new Map([
      ['7710000000000000001', { first_online_time: todayTs, schedule_publish_time: 0 }],
    ]),
  });
  assert.equal(second.partial, true);
  assert.ok(landCalls > callsAfterFirst, 'partial results must not be served from cache');
});

test('fetchNewDramaCalendar falls back on missing multi-detail without dropping items', async () => {
  clearNewDramasCache();
  const now = Date.parse('2026-12-29T04:00:00Z');

  const cal = await fetchNewDramaCalendar({
    now,
    request: async (signed) => {
      if (signed.url.includes('landpage')) {
        return {
          code: 0,
          data: {
            has_more: false,
            video_data: [
              { series_id: '7720000000000000001', title: '今日标记剧', episode_cnt: 20, sub_title_list: [{ content: '今日上新' }] },
              { series_id: '7720000000000000002', title: '无时间戳已上线', episode_cnt: 20 },
            ],
          },
        };
      }
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: false,
            cell_data: [{
              video_data: [
                {
                  series_id: '7820000000000000001',
                  title: '文本定档剧',
                  episode_cnt: 0,
                  secondary_info_list: [{ content: '预计1月15日上线' }],
                },
                {
                  series_id: '7820000000000000002',
                  title: '敬请期待剧',
                  episode_cnt: 0,
                  secondary_info_list: [{ content: '敬请期待' }],
                },
              ],
            }],
          },
        },
      };
    },
    multiDetailLoader: async (_ids, opts) => {
      opts.stats.totalChunks = 1;
      opts.stats.failedChunks = 1;
      opts.stats.error = new Error('detail timeout');
      return new Map();
    },
  });

  assert.equal(cal.success, true);
  assert.equal(cal.partial, true);
  assert.deepEqual(cal.failedScopes, ['details']);
  assert.match(cal.partialError, /上线时间/);
  assert.deepEqual(cal.days.map(d => d.dateKey), ['2026-12-29', '2027-01-15']);
  assert.equal(cal.days[0].items[0].series_title, '今日标记剧');
  assert.equal(cal.days[1].items[0].series_title, '文本定档剧');
  assert.equal(cal.unscheduled.length, 1);
  assert.equal(cal.unscheduled[0].series_title, '敬请期待剧');
  assert.equal(cal.undatedReleased.length, 1);
  assert.equal(cal.undatedReleased[0].series_title, '无时间戳已上线');
});

test('fetchNewDramaCalendar loadMore failure preserves prior data and targetDateKey advances upcoming', async () => {
  clearNewDramasCache();
  const now = Date.parse('2026-12-29T04:00:00Z');
  const todayTs = Date.parse('2026-12-29T02:00:00Z');
  const futureTs = Date.parse('2027-01-10T02:00:00Z');
  let failAll = false;
  let landMoreCalls = 0;
  let subMoreCalls = 0;

  const request = async (signed) => {
    if (failAll) throw new Error('network down');
    if (signed.url.includes('landpage')) {
      const body = JSON.parse(signed.body.toString());
      if (body.select_items.genre[0] === 'short_play' && body.select_items.sort[0] === 'online_time') {
        if (body.offset >= 300) landMoreCalls += 1;
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: body.offset + 50,
            session_id: 'l-s',
            video_data: [{ series_id: '7730000000000000001', title: '今日剧', episode_cnt: 30 }],
          },
        };
      }
      return { code: 0, data: { has_more: false, video_data: [] } };
    }
    const url = new URL(signed.url);
    if (url.searchParams.get('sub_selected_items') === 'ranklist_subscribe') {
      const offset = Number(url.searchParams.get('offset'));
      if (offset >= 3) subMoreCalls += 1;
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: offset < 4,
            next_offset: offset + 1,
            session_id: 's-s',
            cell_data: [{ video_data: [{ series_id: `783000000000000000${offset}`, title: `待播${offset}`, episode_cnt: 0 }] }],
          },
        },
      };
    }
    return { code: 0, data: { cell_view: { has_more: false, cell_data: [] } } };
  };

  const multiDetailLoader = async (ids) => {
    const map = new Map();
    for (const id of ids) {
      map.set(id, id.startsWith('77')
        ? { first_online_time: todayTs, schedule_publish_time: 0 }
        : { first_online_time: 0, schedule_publish_time: futureTs });
    }
    return map;
  };

  const initial = await fetchNewDramaCalendar({ now, request, multiDetailLoader });
  assert.equal(initial.success, true);
  assert.equal(initial.hasMore, true);
  assert.equal(initial.days.length, 2);

  failAll = true;
  const failedMore = await fetchNewDramaCalendar({ now, loadMore: true, request, multiDetailLoader });
  assert.equal(failedMore.success, true);
  assert.equal(failedMore.partial, true);
  assert.match(failedMore.partialError, /未能加载更多排期/);
  assert.equal(failedMore.days.length, 2);

  failAll = false;
  const targeted = await fetchNewDramaCalendar({
    now,
    loadMore: true,
    targetDateKey: '2027-01-10',
    request,
    multiDetailLoader,
  });
  assert.equal(targeted.success, true);
  assert.equal(landMoreCalls, 0, 'future targetDateKey should prioritize upcoming sources');
  assert.ok(subMoreCalls > 0, 'future targetDateKey should advance upcoming sources');
});

test('extractRankCellView accepts schema variants and reservations fall back to registered device on api5-normal-lq', async () => {
  assert.deepEqual(extractRankCellView({ data: { cell_list: [{ cell_data: [{ video_data: [] }] }] } }), { cell_data: [{ video_data: [] }] });
  assert.deepEqual(extractRankCellView({ data: { cell_views: [{ cell_data: [{ video_data: [] }] }] } }), { cell_data: [{ video_data: [] }] });
  assert.deepEqual(extractRankCellView({ data: { cell_data: [{ video_data: [] }] } }), { cell_data: [{ video_data: [] }] });
  assert.equal(extractRankCellView({ data: { cell_view: { cell_data: null } } }), null);

  clearNewDramasCache();
  const seen = [];
  const res = await fetchNewDramaReservations({
    category: 'all',
    page: 1,
    forceRefresh: true,
    fallbackEnabled: true,
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    request: async (signed) => {
      const u = new URL(signed.url);
      seen.push({ host: u.host, tabType: u.searchParams.get('tab_type'), deviceId: u.searchParams.get('device_id') });
      if (u.host === 'api5-normal-sinfonlineb.fqnovel.com') {
        return { code: 0, data: { cell_view: { cell_data: null } } };
      }
      assert.equal(u.host, 'api5-normal-lq.fqnovel.com');
      assert.equal(u.searchParams.get('tab_type'), '18');
      assert.equal(u.searchParams.get('device_id'), '1234567890123456789');
      return {
        code: 0,
        data: {
          cell_list: [{
            has_more: false,
            cell_data: [{
              video_data: [{ series_id: '7890000000000000001', title: '回退成功剧', episode_cnt: 0 }],
            }],
          }],
        },
      };
    },
  });
  assert.equal(res.success, true);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].series_title, '回退成功剧');
  assert.equal(seen.length, 2);
  assert.equal(seen[0].host, 'api5-normal-sinfonlineb.fqnovel.com');
  assert.equal(seen[1].host, 'api5-normal-lq.fqnovel.com');
});

test('extractRankCellView accepts direct video_data/tab_list and reservations retry V5 on empty primary', async () => {
  const directView = extractRankCellView({ data: { video_data: [{ series_id: '7890000000000000002', title: '直挂预告剧', episode_cnt: 0 }] } });
  assert.equal(directView.cell_data[0].video_data.length, 1);
  const tabView = extractRankCellView({ data: { tab_list: [{ cell_view: { cell_data: [{ video_data: [{ series_id: '7890000000000000003', title: '分页预告剧', episode_cnt: 0 }] }] } }] } });
  assert.equal(tabView.cell_data[0].video_data.length, 1);

  clearNewDramasCache();
  const seen = [];
  const res = await fetchNewDramaReservations({
    category: 'all',
    page: 1,
    forceRefresh: true,
    fallbackEnabled: true,
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    request: async (signed) => {
      const u = new URL(signed.url);
      seen.push({ host: u.host, vc: u.searchParams.get('version_code'), region: signed.headers['x-tt-store-region'] });
      if (seen.length === 1) {
        return { code: 0, data: { cell_view: { has_more: false, cell_data: [] } } };
      }
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: false,
            cell_data: [{ video_data: [{ series_id: '7718788359488818238', title: '公路求生榜一第五季', episode_cnt: 0 }] }],
          },
        },
      };
    },
  });
  assert.equal(res.success, true);
  assert.equal(res.items[0].series_title, '公路求生榜一第五季');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].host, 'api5-normal-lq.fqnovel.com');
  assert.equal(seen[1].vc, '74532');
  assert.equal(seen[1].region, 'cn');
});

test('searchUpcomingReservations matches exact season and base title from reservation pool', async () => {
  clearNewDramasCache();
  const items = await searchUpcomingReservations('公路求生榜一第五季', {
    useCache: false,
    fallbackEnabled: false,
    request: async (signed) => {
      const sub = new URL(signed.url).searchParams.get('sub_selected_items');
      if (sub !== 'ranklist_subscribe') return { code: 0, data: { cell_view: { has_more: false, cell_data: [] } } };
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: false,
            cell_data: [{
              video_data: [
                { series_id: '7718788359488818238', title: '公路求生榜一第五季', episode_cnt: 0, secondary_info_list: [{ content: '预计1月9日上线' }] },
                { series_id: '7718788359488818239', title: '其他无关剧', episode_cnt: 0 },
              ],
            }],
          },
        },
      };
    },
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].series_id, '7718788359488818238');
  assert.equal(items[0].upcoming, true);
  assert.equal(items[0].preview_badge, '预告');
});

test('searchUpcomingViaSuggest resolves unreleased sequel via base title suggest + multi-detail', async () => {
  const { searchUpcomingViaSuggest } = require('./hongguo-new-dramas');
  const queried = [];
  const items = await searchUpcomingViaSuggest('公路求生榜一第五季', {
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    accountRequest: async (url) => {
      const q = new URL(url).searchParams.get('query');
      queried.push(q);
      if (q === '公路求生榜一') {
        return {
          code: 0,
          data: {
            query_result_v2: [
              { name: '公路求生榜一第一季', keyword: '7691938290202577944', video_data: { vid: '111' } },
              { name: '公路求生榜一第五季', keyword: '7718788359488818238' },
            ],
          },
        };
      }
      return { code: 0, data: { query_result_v2: [] } };
    },
    multiDetailLoader: async (ids) => {
      assert.deepEqual(ids, ['7718788359488818238']);
      return new Map([
        ['7718788359488818238', {
          series_title: '公路求生榜一第五季',
          cover: 'https://example.com/c.jpg',
          description: '预告简介',
          tags: ['奇幻'],
          episode_count: 0,
          schedule_publish_time: Date.UTC(2027, 0, 8, 16, 0, 0), // 2027-01-09 00:00 CST
        }],
      ]);
    },
  });
  assert.ok(queried.includes('公路求生榜一第五季'));
  assert.ok(queried.includes('公路求生榜一'));
  assert.equal(items.length, 1);
  assert.equal(items[0].series_id, '7718788359488818238');
  assert.equal(items[0].upcoming, true);
  assert.equal(items[0].schedule_text, '预计1月9日上线');
});

test('fetchNewDramaReservations falls back to accountReadJson when anonymous endpoints return APP_SCHEMA', async () => {
  clearNewDramasCache();
  let accountCalled = 0;
  const res = await fetchNewDramaReservations({
    category: 'all',
    page: 1,
    forceRefresh: true,
    fallbackEnabled: true,
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    request: async () => ({ code: 0, data: { cell_view: { cell_data: null } } }),
    accountReadJson: async (apiPath) => {
      accountCalled += 1;
      assert.equal(apiPath, '/reading/bookapi/bookmall/cell/change/v');
      return {
        code: 0,
        data: {
          cell_view: {
            has_more: false,
            cell_data: [{ video_data: [{ series_id: '7890000000000000099', title: '账号会话预约剧', episode_cnt: 0 }] }],
          },
        },
      };
    },
  });
  assert.equal(res.success, true);
  assert.equal(accountCalled, 1);
  assert.equal(res.items[0].series_title, '账号会话预约剧');
});

test('searchUpcomingViaSuggest falls back from empty accountReadJson shell and passes accountReadJson to fetchMultiDetailMap', async () => {
  const { searchUpcomingViaSuggest } = require('./hongguo-new-dramas');
  let suggestAccountCalls = 0;
  let detailAccountCalls = 0;
  const items = await searchUpcomingViaSuggest('公路求生榜一第五季', {
    identityRequest: async () => ({
      device_id: '1234567890123456789',
      iid: '9876543210987654321',
      cdid: '12345678-1234-4234-8234-123456789012',
    }),
    accountReadJson: async (apiPath) => {
      if (apiPath === '/reading/bookapi/search/suggest/v') {
        suggestAccountCalls += 1;
        return { code: 0, data: {} };
      }
      if (apiPath === '/reading/bookapi/multi-detail/v1/') {
        detailAccountCalls += 1;
        return {
          code: 0,
          data: [{
            book_id: '7718788359488818238',
            book_name: '公路求生榜一第五季',
            chapter_number: 0,
            schedule_publish_time: { '8662': String(Math.floor(Date.UTC(2027, 0, 8, 16, 0, 0) / 1000)) },
          }],
        };
      }
      return null;
    },
    accountRequest: async (url) => {
      if (url.includes('/search/suggest/v')) {
        return {
          code: 0,
          data: {
            query_result_v2: [{ name: '公路求生榜一第五季', keyword: '7718788359488818238' }],
          },
        };
      }
      throw new Error('anonymous multi-detail blocked');
    },
  });
  assert.ok(suggestAccountCalls >= 1);
  assert.equal(detailAccountCalls, 1);
  assert.equal(items.length, 1);
  assert.equal(items[0].series_id, '7718788359488818238');
  assert.equal(items[0].schedule_text, '预计1月9日上线');
});

test('fetchNewDramaCalendar uses /reading/user/subscribe/list/v1/ schema, omits initial subscribe_offset, and paginates down_has_more', async () => {
  clearNewDramasCache();
  const { fetchSubscribeCalendarPage } = require('./hongguo-new-dramas');
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const calls = [];
  const calendarRequest = async (signed) => {
    const u = new URL(signed.url);
    assert.equal(u.host, 'api5-normal-lq.fqnovel.com');
    assert.equal(u.pathname, '/reading/user/subscribe/list/v1/');
    assert.equal(signed.headers['x-tt-store-region'], 'cn');
    assert.equal(signed.headers['x-tt-store-region-src'], 'did');
    assert.equal(signed.headers['passport-sdk-version'], '6031190');
    const q = Object.fromEntries(u.searchParams.entries());
    calls.push({
      tab_type: q.tab_type,
      tab_style: q.tab_style,
      active_panel: q.active_panel,
      gender_type: q.gender_type,
      need_calendar_schema: q.need_calendar_schema,
      offset: q.offset,
      subscribe_offset: q.subscribe_offset,
      target_date: q.target_date,
    });

    if (!q.target_date || q.target_date === '20261231') {
      if (q.offset === '0') {
        return {
          code: 0,
          data: {
            calendar_schema: {
              date_list: ['20261230', '20261231', '20270101'],
              default_date: '20261231',
              current_date: '20261231',
            },
            has_more: false,
            next_offset: 15,
            session_id: 'cal-sess-1',
            calendar_loc_info: { subscribe_offset: 10, down_has_more: true },
            subscribe_items: [{
              is_online: true,
              item_id: '0',
              categories: ['爱情', '都市'],
              rec_tags: [{ content: '379万热度' }],
              subscribe_data: {
                series_id: '7723939994166889496',
                title: '偏要心动',
                cover: 'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc~tplv-test:600:0.heic?x=1',
                episode_cnt: 77,
                play_cnt: 981,
                video_desc: '今日已上线简介',
                content_type: 1,
              },
            }],
          },
        };
      }
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 15,
          session_id: 'cal-sess-1',
          calendar_loc_info: { subscribe_offset: 20, down_has_more: false },
          subscribe_items: [{
            is_online: false,
            item_id: '7723939994166889500',
            name: '今日晚间待上线剧',
            cover: 'https://example.com/up.jpg',
            sub_info: '预计12月31日上线',
            expected_rec_text: '25.5万人预约',
            schedule_publish_time: Math.floor(Date.UTC(2026, 11, 31, 12, 0, 0) / 1000),
            has_subscribed: true,
            categories: ['悬疑'],
          }],
        },
      };
    }
    if (q.target_date === '20261230') {
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 1,
          subscribe_items: [{
            is_online: true,
            item_id: '0',
            subscribe_data: { series_id: '7723939994166889400', title: '昨日已上线剧', episode_cnt: 60 },
          }],
        },
      };
    }
    return {
      code: 0,
      data: {
        has_more: false,
        next_offset: 1,
        subscribe_items: [{
          is_online: false,
          item_id: '7697948393020083262',
          name: '皇牌特工',
          sub_info: '预计1月1日上线',
          expected_rec_text: '15.3万人预约',
          schedule_publish_time: Math.floor(Date.UTC(2026, 11, 31, 16, 10, 0) / 1000),
          categories: ['都市'],
        }],
      },
    };
  };

  // Direct helper test: initial page omits subscribe_offset
  const page1 = await fetchSubscribeCalendarPage({ identityRequest: mockIdentity, calendarRequest });
  assert.equal(calls[0].tab_type, '5');
  assert.equal(calls[0].tab_style, '2');
  assert.equal(calls[0].active_panel, '6');
  assert.equal(calls[0].gender_type, '2');
  assert.equal(calls[0].need_calendar_schema, 'true');
  assert.equal(calls[0].subscribe_offset, undefined, 'initial request must omit subscribe_offset');
  assert.equal(page1.hasMore, true, 'down_has_more=true with subscribe_offset=10 must keep hasMore true');
  assert.equal(page1.subscribeOffset, 10);
  assert.equal(page1.items[0].cover, 'https://p3-novel.byteimg.com/novel-pic/abc~tplv-shrink:640:0.image');

  // Full fetchNewDramaCalendar + loadMore
  calls.length = 0;
  const cal = await fetchNewDramaCalendar({
    now: Date.parse('2026-12-31T04:00:00Z'),
    identityRequest: mockIdentity,
    calendarRequest,
  });
  assert.equal(cal.success, true);
  assert.equal(cal.calendarSource, 'subscribe-list');
  assert.equal(cal.todayKey, '2026-12-31');
  assert.deepEqual(cal.days.map(d => [d.dateKey, d.count]), [
    ['2026-12-30', 1],
    ['2026-12-31', 1],
    ['2027-01-01', 1],
  ]);
  assert.equal(cal.days[1].items[0].series_title, '偏要心动');
  assert.equal(cal.days[1].items[0].upcoming, false);
  assert.equal(cal.days[2].items[0].series_title, '皇牌特工');
  assert.equal(cal.days[2].items[0].upcoming, true);
  assert.equal(cal.days[2].items[0].reservation_text, '15.3万人预约');
  assert.equal(cal.hasMore, true);

  const more = await fetchNewDramaCalendar({
    now: Date.parse('2026-12-31T04:00:00Z'),
    loadMore: true,
    targetDateKey: '2026-12-31',
    identityRequest: mockIdentity,
    calendarRequest,
  });
  assert.equal(more.success, true);
  assert.equal(more.days[1].count, 2);
  assert.ok(more.days[1].items.some(i => i.series_id === '7723939994166889500' && i.upcoming && i.reserved));
  assert.equal(more.hasMore, false);
  const lastCall = calls[calls.length - 1];
  assert.equal(lastCall.target_date, '20261231');
  assert.equal(lastCall.subscribe_offset, '10');
});

test('parseWebReservationRankHtml and fetchNewDramaReservations parse _ROUTER_DATA, filter reservationOnly, paginate and support categories', async () => {
  clearNewDramasCache();
  const { parseWebReservationRankHtml } = require('./hongguo-new-dramas');
  const makeHtml = (pageNum, totalPages, rankList) => `
    <!doctype html><html><head></head><body><script>
      window._ROUTER_DATA = ${JSON.stringify({
        loaderData: {
          rankPage: {
            content: {
              isSuccess: true,
              pagination: { pageNum, totalPages },
              rankList,
            },
          },
        },
      })};
    </script></body></html>`;

  const page1Html = makeHtml(1, 2, [
    {
      id: '7720663010133412888',
      seriesId: '7720663010133412888',
      rank: 1,
      title: '持械入宋：第十三季',
      cover: 'https://p3-reading-sign.fqnovelpic.com/novel-pic/xyz~tplv-a:400:0.heic?sig=1',
      reservationOnly: true,
      primaryMetricText: '2449万期待',
      favoriteText: '427收藏',
      subscribeText: '554.3万人预约',
      expectedPublishText: '预计1月15日上线',
      tags: ['AI剧', '古代'],
      description: '简介A',
    },
    {
      id: '7718788359488818238',
      seriesId: '7718788359488818238',
      rank: 2,
      title: '公路求生榜一第五季',
      cover: 'https://example.com/s5.jpg',
      reservationOnly: true,
      primaryMetricText: '1366.7万期待',
      subscribeText: '631.9万人预约',
      expectedPublishText: '预计1月9日上线',
      tags: ['漫剧', '奇幻'],
      description: '简介B',
    },
    {
      id: '7799999999999999999',
      seriesId: '7799999999999999999',
      rank: 3,
      title: '非预约已上线剧应被过滤',
      reservationOnly: false,
      tags: ['真人剧'],
    },
  ]);
  const page2Html = makeHtml(2, 2, [
    {
      id: '7720000000000000003',
      seriesId: '7720000000000000003',
      rank: 21,
      title: '真人预约新剧',
      cover: 'https://example.com/human.jpg',
      reservationOnly: true,
      subscribeText: '88万人预约',
      expectedPublishText: '预计1月20日上线',
      tags: ['真人剧', '都市'],
      description: '简介C',
    },
  ]);

  const parsed1 = parseWebReservationRankHtml(page1Html, { page: 1 });
  assert.equal(parsed1.items.length, 2, 'must filter out reservationOnly !== true');
  assert.equal(parsed1.hasMore, true);
  assert.equal(parsed1.totalPages, 2);
  assert.equal(parsed1.items[0].series_id, '7720663010133412888');
  assert.equal(parsed1.items[0].reservation_id, '7720663010133412888');
  assert.equal(parsed1.items[0].schedule_text, '预计1月15日上线');
  assert.equal(parsed1.items[0].reservation_text, '554.3万人预约');
  assert.equal(parsed1.items[0].favorite_count, 427);
  assert.equal(parsed1.items[0].cover, 'https://p3-novel.byteimg.com/novel-pic/xyz~tplv-shrink:640:0.image');

  const requestedUrls = [];
  const ssrRequest = async (url) => {
    requestedUrls.push(url);
    if (url.includes('page=2')) return { status: 200, data: page2Html };
    return { status: 200, data: page1Html };
  };

  const allP1 = await fetchNewDramaReservations({ category: 'all', page: 1, ssrRequest, fallbackEnabled: false });
  assert.equal(allP1.success, true);
  assert.equal(allP1.channel, 'web-ssr');
  assert.equal(allP1.items.length, 2);
  assert.equal(allP1.hasMore, true);
  assert.equal(requestedUrls[0], 'https://hongguoduanju.com/rank/subscribe-drama');

  const allP2 = await fetchNewDramaReservations({ category: 'all', page: 2, ssrRequest, fallbackEnabled: false });
  assert.equal(allP2.success, true);
  assert.equal(allP2.items.length, 1);
  assert.equal(allP2.hasMore, false);
  assert.equal(requestedUrls[1], 'https://hongguoduanju.com/rank/subscribe-drama?page=2');

  const comicP1 = await fetchNewDramaReservations({ category: 'comic', page: 1, ssrRequest, fallbackEnabled: false });
  assert.equal(comicP1.success, true);
  assert.equal(comicP1.items.length, 1);
  assert.equal(comicP1.items[0].series_title, '公路求生榜一第五季');
  assert.equal(comicP1.items[0].rank, 1);

  const humanP1 = await fetchNewDramaReservations({ category: 'human', page: 1, ssrRequest, fallbackEnabled: false });
  assert.equal(humanP1.success, true);
  assert.equal(humanP1.items.length, 1);
  assert.equal(humanP1.items[0].series_title, '真人预约新剧');

  // Verify SSR search pool finds upcoming season cleanly
  const foundUpcoming = await searchUpcomingReservations('公路求生榜一第五季', {
    useCache: false,
    suggestFallback: false,
    ssrRequest,
  });
  assert.equal(foundUpcoming.length, 1);
  assert.equal(foundUpcoming[0].series_id, '7718788359488818238');

  // Verify graceful fallback to App channel when SSR fails
  clearNewDramasCache();
  const fallbackRes = await fetchNewDramaReservations({
    category: 'all',
    page: 1,
    fallbackEnabled: true,
    ssrRequest: async () => ({ status: 404, data: 'not found' }),
    request: async () => ({
      code: 0,
      data: {
        cell_view: {
          has_more: false,
          cell_data: [{ video_data: [{ series_id: '7890000000000000777', title: 'App兜底预约剧', episode_cnt: 0 }] }],
        },
      },
    }),
  });
  assert.equal(fallbackRes.success, true);
  assert.equal(fallbackRes.items[0].series_title, 'App兜底预约剧');
});

test('fetchNewDramaCalendar fused mode combines full landpage latest uploads, official subscribe calendar, and web-ssr upcoming with dedup and CN headers', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2026-12-31T10:15:00Z'); // 2026-12-31 18:15 CST
  const landHeadersSeen = [];
  const subHeadersSeen = [];
  const releasedItems = Array.from({ length: 20 }, (_, i) => ({
    series_id: `77500000000000000${String(i + 1).padStart(2, '0')}`,
    title: `最新上线剧${i + 1}`,
    episode_cnt: 50 + i,
    play_cnt: 1000 + i * 10,
    rec_text_item: { RecommendText: `${300 + i}万热度` },
    sub_title_list: [{ content: '都市' }],
  }));

  const request = async (signed) => {
    landHeadersSeen.push(signed.headers);
    const body = JSON.parse(signed.body.toString());
    if (body.select_items.genre[0] === 'short_play' && body.select_items.sort[0] === 'online_time') {
      if (body.offset === 0) {
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: 100,
            session_id: 'land-fused-1',
            video_data: releasedItems,
          },
        };
      }
      if (body.offset === 100) {
        return {
          code: 0,
          data: {
            has_more: false,
            next_offset: 200,
            session_id: 'land-fused-1',
            video_data: [{
              series_id: '7750000000000000099',
              title: '翻页补齐剧',
              episode_cnt: 60,
            }],
          },
        };
      }
    }
    return { code: 0, data: { has_more: false, video_data: [] } };
  };

  const calendarRequest = async (signed) => {
    subHeadersSeen.push(signed.headers);
    const q = Object.fromEntries(new URL(signed.url).searchParams.entries());
    if (!q.target_date || q.target_date === '20261231') {
      return {
        code: 0,
        data: {
          calendar_schema: {
            date_list: ['20261230', '20261231', '20270101'],
            default_date: '20261231',
            current_date: '20261231',
          },
          has_more: false,
          next_offset: 15,
          session_id: 'sub-fused-1',
          calendar_loc_info: { subscribe_offset: 10, down_has_more: false },
          subscribe_items: [
            // 与 landpage 重复的已上线剧：应按 series_id 去重并融合字段
            {
              is_online: true,
              item_id: '0',
              subscribe_data: {
                series_id: '7750000000000000001',
                title: '最新上线剧1',
                episode_cnt: 51,
                play_cnt: 5000,
                video_desc: '来自官方日历的详细简介',
              },
              schedule_publish_time: Math.floor(Date.parse('2026-12-31T01:00:00Z') / 1000),
            },
            // 今日待上线剧
            {
              is_online: false,
              item_id: '7760000000000000001',
              name: '今日待上线大剧',
              expected_rec_text: '180万人预约',
              sub_info: '预计12月31日上线',
              has_subscribed: true,
              schedule_publish_time: Math.floor(Date.parse('2026-12-31T12:00:00Z') / 1000),
            },
          ],
        },
      };
    }
    if (q.target_date === '20261230') {
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 1,
          subscribe_items: [{
            is_online: true,
            item_id: '0',
            subscribe_data: { series_id: '7760000000000000002', title: '昨日精选剧', episode_cnt: 45 },
          }],
        },
      };
    }
    // 2027-01-01 未来预约剧（支持翻页）
    if (q.offset === '0') {
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 10,
          session_id: 'sub-future-1',
          calendar_loc_info: { subscribe_offset: 10, down_has_more: true },
          subscribe_items: [{
            is_online: false,
            item_id: '7760000000000000003',
            name: '明日预约剧1',
            expected_rec_text: '50万人预约',
            schedule_publish_time: Math.floor(Date.parse('2027-01-01T02:00:00Z') / 1000),
          }],
        },
      };
    }
    return {
      code: 0,
      data: {
        has_more: false,
        next_offset: 20,
        session_id: 'sub-future-1',
        calendar_loc_info: { subscribe_offset: 20, down_has_more: false },
        subscribe_items: [{
          is_online: false,
          item_id: '7760000000000000004',
          name: '明日预约剧2',
          expected_rec_text: '30万人预约',
          schedule_publish_time: Math.floor(Date.parse('2027-01-01T04:00:00Z') / 1000),
        }],
      },
    };
  };

  const ssrHtml = `<script>window._ROUTER_DATA=${JSON.stringify({
    loaderData: {
      rankPage: {
        content: {
          isSuccess: true,
          pagination: { pageNum: 1, totalPages: 1 },
          rankList: [
            // 远期预约（超出 15 天官方日历窗口）
            {
              id: '7770000000000000001',
              seriesId: '7770000000000000001',
              rank: 1,
              title: '远期大剧',
              reservationOnly: true,
              subscribeText: '300万人预约',
              expectedPublishText: '预计1月15日上线',
              tags: ['漫剧'],
            },
            // 已上线但 SSR 仍挂着预约标签：融合后应保留已上线状态
            {
              id: '7750000000000000002',
              seriesId: '7750000000000000002',
              rank: 2,
              title: '最新上线剧2',
              reservationOnly: true,
              subscribeText: '12万人预约',
              expectedPublishText: '预计12月31日上线',
              tags: ['都市'],
            },
          ],
        },
      },
    },
  })};</script>`;

  const multiDetailLoader = async (ids) => {
    const map = new Map();
    for (const id of ids) {
      if (id.startsWith('775')) {
        const idx = Number(id.slice(-2));
        // 精确到当分钟的上线时间：18:01 .. 18:20 CST
        const ts = Date.parse('2026-12-31T10:00:00Z') + idx * 60 * 1000;
        map.set(id, { first_online_time: ts, schedule_publish_time: 0, favorite_count: 200 + idx });
      }
    }
    return map;
  };

  const cal = await fetchNewDramaCalendar({
    now,
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader,
    ssrRequest: async () => ({ status: 200, data: ssrHtml }),
  });

  assert.equal(cal.success, true);
  assert.equal(cal.calendarSource, 'hybrid');
  assert.equal(cal.partial, false);
  assert.equal(cal.todayKey, '2026-12-31');

  // 验证国内区海外直连请求头覆盖全量上新源与官方日历通道
  assert.ok(landHeadersSeen.length > 0);
  for (const headers of [...landHeadersSeen, ...subHeadersSeen]) {
    assert.equal(headers['x-tt-store-region'], 'cn');
    assert.equal(headers['x-tt-store-region-src'], 'did');
    assert.equal(headers['passport-sdk-version'], '6031190');
    assert.equal(headers['sdk-version'], '2');
    assert.equal(headers['x-ss-dp'], '8662');
  }

  const todayBucket = cal.days.find(d => d.dateKey === '2026-12-31');
  assert.ok(todayBucket);
  // 20 部全量最新上线剧 + 1 部翻页剧 + 1 部今日待上线剧 = 22 部（彻底突破 15 部上限，且重复 ID 已去重）
  assert.equal(todayBucket.count, 22);
  // 全天统一按上线/预计上线时间从早到晚升序排列：18:01..18:20 -> 19:39（已上线）-> 20:00（今日待上线）
  assert.equal(todayBucket.items[0].series_id, '7750000000000000001');
  assert.equal(todayBucket.items[0].upcoming, false);
  assert.equal(todayBucket.items[1].series_id, '7750000000000000002');
  assert.equal(todayBucket.items[1].upcoming, false);
  assert.equal(todayBucket.items[todayBucket.items.length - 2].series_id, '7750000000000000099');
  assert.equal(todayBucket.items[todayBucket.items.length - 2].upcoming, false);
  const lastTodayItem = todayBucket.items[todayBucket.items.length - 1];
  assert.equal(lastTodayItem.series_id, '7760000000000000001');
  assert.equal(lastTodayItem.upcoming, true);
  assert.equal(lastTodayItem.reserved, true);
  for (let i = 1; i < todayBucket.items.length; i += 1) {
    assert.ok(todayBucket.items[i].publish_at >= todayBucket.items[i - 1].publish_at, 'today items must be chronologically ascending');
  }
  // 验证重复 ID 7750000000000000001 去重合并字段（保留 multi-detail 精确时间、取较大 play_count、补全 description）
  const mergedDup = todayBucket.items.filter(i => i.series_id === '7750000000000000001');
  assert.equal(mergedDup.length, 1);
  assert.equal(mergedDup[0].play_count, 5000);
  assert.equal(mergedDup[0].description, '来自官方日历的详细简介');
  assert.equal(mergedDup[0].publish_time_text, '12/31 18:01');
  // 验证 SSR 中仍标记预约的 7750000000000000002 被 landpage 融合为已上线且保留预约文案
  const mergedSsrDup = todayBucket.items.filter(i => i.series_id === '7750000000000000002');
  assert.equal(mergedSsrDup.length, 1);
  assert.equal(mergedSsrDup[0].upcoming, false);
  assert.equal(mergedSsrDup[0].reservation_text, '12万人预约');

  // 验证官方未来日历与 SSR 远期日期均存在
  const tomorrowBucket = cal.days.find(d => d.dateKey === '2027-01-01');
  assert.equal(tomorrowBucket.count, 1);
  assert.equal(tomorrowBucket.hasMore, true);
  const farFutureBucket = cal.days.find(d => d.dateKey === '2027-01-15');
  assert.equal(farFutureBucket.count, 1);
  assert.equal(farFutureBucket.items[0].series_title, '远期大剧');

  // 验证未来日期 loadMore 仅推进对应日期的官方预约日历，不重复刷 landpage
  const landCountBefore = landHeadersSeen.length;
  const moreFuture = await fetchNewDramaCalendar({
    now,
    loadMore: true,
    targetDateKey: '2027-01-01',
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader,
  });
  assert.equal(moreFuture.success, true);
  assert.equal(landHeadersSeen.length, landCountBefore);
  assert.equal(moreFuture.days.find(d => d.dateKey === '2027-01-01').count, 2);
});

test('fetchNewDramaCalendar fused mode degrades gracefully when either landpage or subscribe-list fails', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2026-12-31T10:15:00Z');

  // 场景 1：全量 landpage 失败，平滑降级到官方 subscribe/list/v1
  const subOnly = await fetchNewDramaCalendar({
    now,
    identityRequest: mockIdentity,
    request: async () => { throw new Error('landpage blocked'); },
    calendarRequest: async () => ({
      code: 0,
      data: {
        calendar_schema: { date_list: ['20261231'], default_date: '20261231', current_date: '20261231' },
        has_more: false,
        next_offset: 1,
        subscribe_items: [{
          is_online: true,
          item_id: '0',
          subscribe_data: { series_id: '7780000000000000001', title: '官方日历兜底剧', episode_cnt: 30 },
        }],
      },
    }),
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 500, data: '' }),
  });
  assert.equal(subOnly.success, true);
  assert.equal(subOnly.partial, true);
  assert.ok(subOnly.failedScopes.includes('released'));
  assert.equal(subOnly.days[0].items[0].series_title, '官方日历兜底剧');

  // 场景 2：官方 subscribe/list/v1 失败，保留全量 landpage + multi-detail
  clearNewDramasCache();
  const landOnly = await fetchNewDramaCalendar({
    now,
    identityRequest: mockIdentity,
    request: async (signed) => {
      const body = JSON.parse(signed.body.toString());
      if (body.select_items.genre[0] === 'short_play' && body.select_items.sort[0] === 'online_time') {
        return {
          code: 0,
          data: {
            has_more: false,
            video_data: [{ series_id: '7780000000000000002', title: '全量源兜底新剧', episode_cnt: 40 }],
          },
        };
      }
      return { code: 0, data: { has_more: false, video_data: [] } };
    },
    calendarRequest: async () => { throw new Error('subscribe list unavailable'); },
    multiDetailLoader: async () => new Map([
      ['7780000000000000002', { first_online_time: Date.parse('2026-12-31T10:10:00Z'), schedule_publish_time: 0 }],
    ]),
    ssrRequest: async () => ({ status: 500, data: '' }),
  });
  assert.equal(landOnly.success, true);
  assert.equal(landOnly.partial, true);
  assert.ok(landOnly.failedScopes.includes('upcoming'));
  assert.equal(landOnly.days[0].items[0].series_title, '全量源兜底新剧');
  assert.equal(landOnly.days[0].items[0].publish_time_text, '12/31 18:10');
});

test('fetchNewDramaCalendar progressive mode returns Phase 1 fast, merges Phase 2 + non-blocking SSR, and isolates stale generations', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2026-12-31T10:15:00Z');
  let releaseComic;
  const comicGate = new Promise(r => { releaseComic = r; });
  let releaseSsr;
  const ssrGate = new Promise(r => { releaseSsr = r; });

  const request = async (signed) => {
    const body = JSON.parse(signed.body.toString());
    const genre = body.select_items.genre[0];
    const sort = body.select_items.sort[0];
    if (genre === 'short_play' && sort === 'online_time' && body.offset === 0) {
      return {
        code: 0,
        data: {
          has_more: false,
          video_data: [
            {
              series_id: '7791000000000000001',
              title: '今日秒开真人剧',
              episode_cnt: 60,
              sub_title_list: [{ content: '今日上新' }, { content: '都市' }],
            },
            {
              series_id: '7791000000000000002',
              title: '昨日真人剧待查时间',
              episode_cnt: 50,
              sub_title_list: [{ content: '都市' }],
            },
          ],
        },
      };
    }
    if (genre === 'comic_series' && sort === 'online_time' && body.offset === 0) {
      await comicGate;
      return {
        code: 0,
        data: {
          has_more: false,
          video_data: [{
            series_id: '7792000000000000001',
            title: 'Phase2 补全漫剧',
            episode_cnt: 30,
          }],
        },
      };
    }
    return { code: 0, data: { has_more: false, video_data: [] } };
  };

  const calendarRequest = async (signed) => {
    const q = Object.fromEntries(new URL(signed.url).searchParams.entries());
    if (!q.target_date || q.target_date === '20261231') {
      return {
        code: 0,
        data: {
          calendar_schema: {
            date_list: ['20261230', '20261231', '20270101'],
            default_date: '20261231',
            current_date: '20261231',
          },
          has_more: false,
          next_offset: 1,
          subscribe_items: [{
            is_online: false,
            item_id: '7793000000000000001',
            name: '今日官方预约剧',
            expected_rec_text: '99万人预约',
            schedule_publish_time: Math.floor(Date.parse('2026-12-31T12:00:00Z') / 1000),
          }],
        },
      };
    }
    if (q.target_date === '20270101') {
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 1,
          subscribe_items: [{
            is_online: false,
            item_id: '7793000000000000002',
            name: '明日预约剧',
            schedule_publish_time: Math.floor(Date.parse('2027-01-01T02:00:00Z') / 1000),
          }],
        },
      };
    }
    return { code: 0, data: { has_more: false, next_offset: 0, subscribe_items: [] } };
  };

  const multiDetailLoader = async (ids) => {
    const map = new Map();
    for (const id of ids) {
      if (id === '7791000000000000001') map.set(id, { first_online_time: Date.parse('2026-12-31T08:00:00Z'), schedule_publish_time: 0 });
      if (id === '7791000000000000002') map.set(id, { first_online_time: Date.parse('2026-12-30T08:00:00Z'), schedule_publish_time: 0 });
      if (id === '7792000000000000001') map.set(id, { first_online_time: Date.parse('2026-12-31T09:00:00Z'), schedule_publish_time: 0 });
    }
    return map;
  };

  const ssrHtml = `<script>window._ROUTER_DATA=${JSON.stringify({
    loaderData: {
      rankPage: {
        content: {
          isSuccess: true,
          pagination: { pageNum: 1, totalPages: 1 },
          rankList: [{
            id: '7794000000000000001',
            seriesId: '7794000000000000001',
            rank: 1,
            title: '延迟到达的SSR远期剧',
            reservationOnly: true,
            subscribeText: '50万人预约',
            expectedPublishText: '预计1月20日上线',
            tags: ['AI剧'],
          }],
        },
      },
    },
  })};</script>`;

  const updates = [];
  let onPhase2;
  const phase2Done = new Promise(r => { onPhase2 = r; });
  let onSsrPatch;
  const ssrPatchDone = new Promise(r => { onSsrPatch = r; });

  // Phase 1 必须在 comicGate 和 ssrGate 都未放行前就立即返回
  const phase1 = await fetchNewDramaCalendar({
    now,
    progressive: true,
    onUpdate: (u) => {
      updates.push(u);
      if (u.ssrPatched) onSsrPatch(u);
      else if (!u.syncing) onPhase2(u);
    },
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader,
    ssrRequest: async () => {
      await ssrGate;
      return { status: 200, data: ssrHtml };
    },
  });

  assert.equal(phase1.success, true);
  assert.equal(phase1.stage, 'initial');
  assert.equal(phase1.syncing, true);
  assert.equal(phase1.days.length, 3, 'Phase 1 must immediately render 15-day/calendar skeleton');
  assert.equal(phase1.undatedReleased.length, 0, 'Phase 1 must suppress undatedReleased before multi-detail');
  const p1Today = phase1.days.find(d => d.dateKey === '2026-12-31');
  const p1Tomorrow = phase1.days.find(d => d.dateKey === '2027-01-01');
  assert.equal(p1Today.count, 2, 'Phase 1 today includes official upcoming + released_today short_play');
  assert.equal(p1Today.loaded, true, 'Phase 1 today bucket is loaded');
  assert.equal(p1Today.synced, false, 'Phase 1 days are not yet fully synced');
  assert.equal(p1Tomorrow.loaded, false, 'unfetched Phase 1 future date must report loaded=false so UI avoids fake 0 count');
  assert.equal(p1Tomorrow.synced, false);

  // 放行 comicGate，不放行 ssrGate：Phase 2 必须在 SSR 仍挂起时正常完成（证明 SSR 不阻断）
  releaseComic();
  const phase2 = await phase2Done;
  assert.equal(phase2.stage, 'complete');
  assert.equal(phase2.syncing, false);
  assert.equal(phase2.days.find(d => d.dateKey === '2026-12-31').count, 3, 'Phase 2 merges comic today item');
  assert.equal(phase2.days.find(d => d.dateKey === '2026-12-30').count, 1, 'Phase 2 places dated yesterday item');
  assert.equal(phase2.days.find(d => d.dateKey === '2027-01-01').count, 1, 'Phase 2 loads remaining subscribe dates');
  assert.ok(phase2.days.every(d => d.loaded === true && d.synced === true), 'Phase 2 complete days must report loaded=true and synced=true');
  assert.ok(!phase2.days.some(d => d.dateKey === '2027-01-20'), 'SSR has not resolved yet');

  // 放行 ssrGate：SSR 独立在后台补丁合入远期日期
  releaseSsr();
  const patched = await ssrPatchDone;
  assert.equal(patched.ssrPatched, true);
  assert.equal(patched.syncing, false);
  assert.equal(patched.days.find(d => d.dateKey === '2027-01-20')?.items[0]?.series_title, '延迟到达的SSR远期剧');

  // 代次隔离防串台测试：启动第 1 代请求挂起在 Phase 2，紧接着 forceRefresh 第 2 代，放行第 1 代后不得触发第 1 代 onUpdate
  clearNewDramasCache();
  let releaseGen1;
  const gen1Gate = new Promise(r => { releaseGen1 = r; });
  let gen1UpdateCount = 0;
  let gen2Update;
  const gen2Done = new Promise(r => { gen2Update = r; });
  let callBatch = 0;

  const raceRequest = async (signed) => {
    const body = JSON.parse(signed.body.toString());
    const genre = body.select_items.genre[0];
    const sort = body.select_items.sort[0];
    if (genre === 'short_play' && sort === 'online_time' && body.offset === 0) {
      return {
        code: 0,
        data: { has_more: false, video_data: [{ series_id: `779500000000000000${callBatch}`, title: `代次${callBatch}`, episode_cnt: 20, sub_title_list: [{ content: '今日上新' }] }] },
      };
    }
    if (genre === 'comic_series' && sort === 'online_time' && body.offset === 0 && callBatch === 1) {
      await gen1Gate;
    }
    return { code: 0, data: { has_more: false, video_data: [] } };
  };

  callBatch = 1;
  const g1 = await fetchNewDramaCalendar({
    now,
    forceRefresh: true,
    progressive: true,
    onUpdate: () => { gen1UpdateCount += 1; },
    identityRequest: mockIdentity,
    request: raceRequest,
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 500, data: '' }),
  });

  callBatch = 2;
  const g2 = await fetchNewDramaCalendar({
    now,
    forceRefresh: true,
    progressive: true,
    onUpdate: (u) => { if (!u.syncing) gen2Update(u); },
    identityRequest: mockIdentity,
    request: raceRequest,
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 500, data: '' }),
  });
  assert.ok(g2.calendarGeneration > g1.calendarGeneration, 'forceRefresh must bump calendarGeneration');
  await gen2Done;
  releaseGen1();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(gen1UpdateCount, 0, 'superseded generation must never emit stale onUpdate');
});

test('fetchCalendarSourcePages supports parallel stateless landpage offsets and falls back to serial session_id on duplicate or error', async () => {
  const { fetchCalendarSourcePages } = require('./hongguo-new-dramas');
  const source = { key: 'land:short_play:online_time', kind: 'released', genre: 'short_play', sort: 'online_time', limit: 100, initialPages: 3 };
  const deadline = Date.now() + 10000;

  // 场景 A：并发无 session_id offset 正常返回（即使第 2/3 页返回空 session_id，也应保留全部 3 页且续上第 1 页 session_id）
  const seenOffsetsA = [];
  const resA = await fetchCalendarSourcePages(source, { offset: 0, sessionId: '', page: 1 }, {
    maxPages: 3,
    deadline,
    parallelOffsets: true,
    request: async (signed) => {
      const body = JSON.parse(signed.body.toString());
      seenOffsetsA.push({ offset: body.offset, session: body.session_id });
      const base = body.offset / 100;
      return {
        code: 0,
        data: {
          has_more: true,
          next_offset: body.offset + 100,
          session_id: body.offset === 0 ? 'sess-p0' : '',
          video_data: [
            { series_id: `779600000000000${base}01`, title: `P${base}-1`, episode_cnt: 40 },
            { series_id: `779600000000000${base}02`, title: `P${base}-2`, episode_cnt: 40 },
          ],
        },
      };
    },
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.parallelFallbackUsed, false);
  assert.equal(resA.rows.length, 6);
  assert.deepEqual(resA.nextCursor, { offset: 300, sessionId: 'sess-p0', page: 4 });
  assert.deepEqual(seenOffsetsA.map(x => x.offset), [0, 100, 200]);

  // 场景 B：无 session_id 的并发 offset 重复返回第 1 页数据（重复率 >= 50%）-> 自动回退到带 session_id 的串行翻页
  const serialCallsB = [];
  const resB = await fetchCalendarSourcePages(source, { offset: 0, sessionId: '', page: 1 }, {
    maxPages: 3,
    deadline,
    parallelOffsets: true,
    request: async (signed) => {
      const body = JSON.parse(signed.body.toString());
      if (body.session_id) serialCallsB.push({ offset: body.offset, session: body.session_id });
      if (body.offset === 0 || !body.session_id) {
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: 100,
            session_id: 'sess-serial-b',
            video_data: [
              { series_id: '7797000000000000001', title: '首页剧1', episode_cnt: 40 },
              { series_id: '7797000000000000002', title: '首页剧2', episode_cnt: 40 },
            ],
          },
        };
      }
      const idx = body.offset / 100;
      return {
        code: 0,
        data: {
          has_more: idx < 2,
          next_offset: body.offset + 100,
          session_id: 'sess-serial-b',
          video_data: [{ series_id: `7797000000000000${idx}01`, title: `串行页${idx}`, episode_cnt: 40 }],
        },
      };
    },
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.parallelFallbackUsed, true);
  assert.equal(resB.rows.length, 4);
  assert.equal(resB.nextCursor, null);
  assert.deepEqual(serialCallsB, [
    { offset: 100, session: 'sess-serial-b' },
    { offset: 200, session: 'sess-serial-b' },
  ]);

  // 场景 C：无 session_id 的并发 offset 报错 -> 自动回退到带 session_id 的串行翻页
  const resC = await fetchCalendarSourcePages(source, { offset: 0, sessionId: '', page: 1 }, {
    maxPages: 2,
    deadline,
    parallelOffsets: true,
    request: async (signed) => {
      const body = JSON.parse(signed.body.toString());
      if (body.offset > 0 && !body.session_id) throw new Error('session_id required');
      if (body.offset === 0) {
        return {
          code: 0,
          data: {
            has_more: true,
            next_offset: 100,
            session_id: 'sess-serial-c',
            video_data: [{ series_id: '7798000000000000001', title: 'C1', episode_cnt: 40 }],
          },
        };
      }
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 200,
          session_id: 'sess-serial-c',
          video_data: [{ series_id: '7798000000000000002', title: 'C2', episode_cnt: 40 }],
        },
      };
    },
  });
  assert.equal(resC.ok, true);
  assert.equal(resC.parallelFallbackUsed, true);
  assert.deepEqual(resC.rows.map(r => r.row.series_id), ['7798000000000000001', '7798000000000000002']);
});

test('shanghaiParts reuses module-level Intl.DateTimeFormat and prewarmNewDramasDevice handles success/failure', async () => {
  const { shanghaiParts, prewarmNewDramasDevice } = require('./hongguo-new-dramas');
  const OrigDTF = Intl.DateTimeFormat;
  let constructed = 0;
  Intl.DateTimeFormat = function SpyDTF(...args) {
    constructed += 1;
    return new OrigDTF(...args);
  };
  try {
    const p1 = shanghaiParts(Date.parse('2026-12-31T10:15:00Z'));
    const p2 = shanghaiParts(Date.parse('2026-12-31T16:05:00Z'));
    assert.deepEqual(p1, { dateKey: '2026-12-31', md: '12/31', hm: '18:15', weekday: '周四' });
    assert.deepEqual(p2, { dateKey: '2027-01-01', md: '01/01', hm: '00:05', weekday: '周五' });
    assert.equal(constructed, 0, 'shanghaiParts must not instantiate Intl.DateTimeFormat per call');
  } finally {
    Intl.DateTimeFormat = OrigDTF;
  }

  assert.equal(await prewarmNewDramasDevice({
    identityRequest: async () => ({ device_id: '123', iid: '456', cdid: 'abc' }),
  }), true);
  assert.equal(await prewarmNewDramasDevice({
    identityRequest: async () => { throw new Error('offline'); },
  }), false);
});

test('fetchNewDramaCalendar uses V5 74532 with CN headers and parallel multi-page bursts for future/past dates beyond MAX_CALENDAR_ROUNDS (#317)', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2027-01-01T02:00:00Z');
  const seenVersions = new Set();
  const seenRegions = new Set();
  const tomorrowOffsets = [];

  const makeItems = (prefix, start, count, isOnline, ts) => Array.from({ length: count }, (_, idx) => {
    const num = start + idx + 1;
    const id = `${prefix}${String(num).padStart(12, '0')}`;
    return isOnline
      ? {
          is_online: true,
          item_id: '0',
          schedule_publish_time: Math.floor(ts / 1000),
          subscribe_data: { series_id: id, title: `历史剧${num}`, episode_cnt: 40 },
        }
      : {
          is_online: false,
          item_id: id,
          name: `明日新剧${num}`,
          expected_rec_text: `${100 - (num % 50)}万人预约`,
          schedule_publish_time: Math.floor(ts / 1000),
        };
  });

  const calendarRequest = async (signed) => {
    const url = new URL(signed.url);
    seenVersions.add(url.searchParams.get('version_code'));
    seenRegions.add(signed.headers['x-tt-store-region']);
    const targetDate = url.searchParams.get('target_date') || '';
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!targetDate || targetDate === '20270101') {
      return {
        code: 0,
        data: {
          calendar_schema: { date_list: ['20261231', '20270101', '20270102'], default_date: '20270101', current_date: '20270101' },
          has_more: false,
          next_offset: 1,
          subscribe_items: makeItems('7900001', 0, 1, false, Date.parse('2027-01-01T04:00:00Z')),
        },
      };
    }
    if (targetDate === '20270102') {
      tomorrowOffsets.push(offset);
      const total = 180;
      const chunk = Math.max(0, Math.min(24, total - offset));
      const nextOffset = offset + chunk;
      return {
        code: 0,
        data: {
          has_more: nextOffset < total,
          next_offset: nextOffset,
          session_id: 'sess-tom-v5',
          calendar_loc_info: { start_pos: offset, end_pos: nextOffset, down_has_more: nextOffset < total, up_has_more: offset > 0 },
          subscribe_items: makeItems('7900002', offset, chunk, false, Date.parse('2027-01-02T04:00:00Z')),
        },
      };
    }
    if (targetDate === '20261231') {
      const total = 60;
      const chunk = Math.max(0, Math.min(15, total - offset));
      const nextOffset = offset + chunk;
      return {
        code: 0,
        data: {
          has_more: nextOffset < total,
          next_offset: nextOffset,
          session_id: 'sess-past-v5',
          subscribe_items: makeItems('7900003', offset, chunk, true, Date.parse('2026-12-31T04:00:00Z')),
        },
      };
    }
    return { code: 0, data: { has_more: false, next_offset: 0, subscribe_items: [] } };
  };

  const cal = await fetchNewDramaCalendar({
    now,
    subscribeInitialPages: 3,
    subscribeBurstPages: 3,
    identityRequest: mockIdentity,
    request: async () => ({ code: 0, data: { has_more: false, video_data: [] } }),
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 500, data: '' }),
  });

  assert.equal(cal.success, true);
  assert.ok(seenVersions.has('74532'), 'subscribe/list must use V5 version_code 74532');
  assert.ok(seenRegions.has('cn'), 'subscribe/list must preserve CN store region header');
  assert.equal(cal.days.find(d => d.dateKey === '2027-01-02')?.count, 72, 'initial future burst loads 3 pages (72 items)');
  assert.equal(cal.days.find(d => d.dateKey === '2027-01-02')?.hasMore, true);
  assert.equal(cal.days.find(d => d.dateKey === '2026-12-31')?.count, 45, 'initial past burst loads 3 pages (45 items)');

  // 触发单日突发翻页：明日应再拉 3 页至 144 部，且保持 hasMore=true
  const burst1 = await fetchNewDramaCalendar({
    now,
    loadMore: true,
    targetDateKey: '2027-01-02',
    subscribeBurstPages: 3,
    identityRequest: mockIdentity,
    request: async () => ({ code: 0, data: { has_more: false, video_data: [] } }),
    calendarRequest,
    multiDetailLoader: async () => new Map(),
  });
  assert.equal(burst1.days.find(d => d.dateKey === '2027-01-02')?.count, 144);
  assert.equal(burst1.days.find(d => d.dateKey === '2027-01-02')?.hasMore, true);

  // 再拉一轮到达全部 180 部并自然结束
  const burst2 = await fetchNewDramaCalendar({
    now,
    loadMore: true,
    targetDateKey: '2027-01-02',
    subscribeBurstPages: 3,
    identityRequest: mockIdentity,
    request: async () => ({ code: 0, data: { has_more: false, video_data: [] } }),
    calendarRequest,
    multiDetailLoader: async () => new Map(),
  });
  assert.equal(burst2.days.find(d => d.dateKey === '2027-01-02')?.count, 180);
  assert.equal(burst2.days.find(d => d.dateKey === '2027-01-02')?.hasMore, false);
  assert.ok(tomorrowOffsets.includes(24) && tomorrowOffsets.includes(48), 'future pages advance in 24-item offsets');
});

test('fetchNewDramaCalendar filters uncurated landpage comic/AI uploads when official subscribe calendar has released items for that date (#317)', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2027-01-01T08:00:00Z');
  const todayTs = Date.parse('2027-01-01T02:00:00Z');

  const request = async (signed) => {
    const body = JSON.parse(signed.body.toString());
    const genre = body.select_items.genre[0];
    const sort = body.select_items.sort[0];
    if (genre === 'comic_series' && sort === 'online_time' && body.offset === 0) {
      return {
        code: 0,
        data: {
          has_more: false,
          video_data: [
            // Uncurated bulk UGC comic (content_type 1004, no released_today badge) -> should NOT flood today when official subscribe/list has released items
            { series_id: '7881000000000000001', title: '海量未入选漫剧1', episode_cnt: 30, content_type: '1004' },
            // Curated comic also present in official subscribe/list -> MUST remain
            { series_id: '7881000000000000002', title: '官方精选漫剧', episode_cnt: 40, content_type: '1004' },
          ],
        },
      };
    }
    return { code: 0, data: { has_more: false, video_data: [] } };
  };

  const calendarRequest = async () => ({
    code: 0,
    data: {
      calendar_schema: { date_list: ['20270101'], default_date: '20270101', current_date: '20270101' },
      has_more: false,
      next_offset: 2,
      subscribe_items: [
        {
          is_online: true,
          item_id: '0',
          subscribe_data: { series_id: '7881000000000000002', title: '官方精选漫剧', episode_cnt: 40, content_type: '1004' },
          schedule_publish_time: Math.floor(todayTs / 1000),
        },
        {
          is_online: false,
          item_id: '7881000000000000003',
          name: '今日待上线新剧',
          expected_rec_text: '80万人预约',
          schedule_publish_time: Math.floor(Date.parse('2027-01-01T10:00:00Z') / 1000),
        },
      ],
    },
  });

  const multiDetailLoader = async (ids) => {
    const map = new Map();
    for (const id of ids) map.set(id, { first_online_time: todayTs, schedule_publish_time: 0 });
    return map;
  };

  const cal = await fetchNewDramaCalendar({
    now,
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader,
    ssrRequest: async () => ({ status: 404, data: '' }),
  });

  const today = cal.days.find(d => d.dateKey === '2027-01-01');
  assert.ok(today);
  const ids = today.items.map(i => i.series_id);
  assert.equal(ids.includes('7881000000000000001'), false, 'uncurated UGC comic must not inflate today bucket');
  assert.equal(ids.includes('7881000000000000002'), true, 'official curated comic stays');
  assert.equal(ids.includes('7881000000000000003'), true, 'today upcoming drama stays');
  assert.equal(today.count, 2);
});

test('compareCalendarDayItems sorts both released and upcoming chronologically ascending with undated last and deterministic tie-breakers (#317)', () => {
  const { compareCalendarDayItems } = require('./hongguo-new-dramas');

  // 1) 昨日/历史日期（全部已上线）：按 publish_at 升序 -> 同时间点播放量降序 -> 收藏数降序 -> series_id 升序；无精确时间排最后
  const pastItems = [
    { series_id: '9100000000000000005', upcoming: false, publish_at: 0, play_count: 100, favorite_count: 90 },
    { series_id: '9100000000000000004', upcoming: false, publish_at: Date.parse('2027-01-01T10:00:00Z'), play_count: 500, favorite_count: 10 },
    { series_id: '9100000000000000003', upcoming: false, publish_at: Date.parse('2027-01-01T02:00:00Z'), play_count: 300, favorite_count: 50 },
    { series_id: '9100000000000000002', upcoming: false, publish_at: Date.parse('2027-01-01T02:00:00Z'), play_count: 300, favorite_count: 50 },
    { series_id: '9100000000000000001', upcoming: false, publish_at: Date.parse('2027-01-01T02:00:00Z'), play_count: 300, favorite_count: 200 },
    { series_id: '9100000000000000000', upcoming: false, publish_at: Date.parse('2027-01-01T02:00:00Z'), play_count: 900, favorite_count: 10 },
    { series_id: '9100000000000000006', upcoming: false, publish_at: 0, play_count: 800, favorite_count: 10 },
    { series_id: '9100000000000000007', upcoming: false, publish_at: Date.parse('2027-01-01T00:00:00Z'), play_count: 10, favorite_count: 5 },
  ];
  assert.deepEqual([...pastItems].sort(compareCalendarDayItems).map(i => i.series_id), [
    '9100000000000000007', // 00:00
    '9100000000000000000', // 02:00 play 900
    '9100000000000000001', // 02:00 play 300, fav 200
    '9100000000000000002', // 02:00 play 300, fav 50, id ...002
    '9100000000000000003', // 02:00 play 300, fav 50, id ...003
    '9100000000000000004', // 10:00
    '9100000000000000006', // undated play 800
    '9100000000000000005', // undated play 100
  ]);

  // 2) 今日混合（已上线 + 待上线）：全天按时间轴从早到晚统一升序顺滑衔接，同时间点已上线在待上线之前，无精确时间统一排后
  const todayMixed = [
    { series_id: '9000000000000000010', upcoming: false, publish_at: Date.parse('2027-01-02T01:00:00Z'), play_count: 500 },
    { series_id: '9000000000000000011', upcoming: false, publish_at: Date.parse('2027-01-02T03:00:00Z'), play_count: 100 },
    { series_id: '9000000000000000012', upcoming: false, publish_at: Date.parse('2027-01-02T03:00:00Z'), play_count: 900 },
    { series_id: '9000000000000000013', upcoming: false, publish_at: 0, play_count: 50 },
    { series_id: '9000000000000000014', upcoming: true, publish_at: Date.parse('2027-01-02T03:00:00Z'), reservation_text: '99万人预约' },
    { series_id: '9000000000000000005', upcoming: true, publish_at: Date.parse('2027-01-02T09:00:00Z'), reservation_text: '' },
    { series_id: '9000000000000000002', upcoming: true, publish_at: Date.parse('2027-01-02T05:00:00Z'), reservation_text: '5万人预约' },
    { series_id: '9000000000000000001', upcoming: true, publish_at: Date.parse('2027-01-02T05:00:00Z'), reservation_text: '30万人预约' },
    { series_id: '9000000000000000004', upcoming: true, publish_at: Date.parse('2027-01-02T07:00:00Z'), reservation_text: '' },
    { series_id: '9000000000000000006', upcoming: true, publish_at: 0, reservation_text: '80万人预约' },
  ];
  assert.deepEqual([...todayMixed].sort(compareCalendarDayItems).map(i => i.series_id), [
    '9000000000000000010', // 01:00 released
    '9000000000000000012', // 03:00 released (play 900)
    '9000000000000000011', // 03:00 released (play 100)
    '9000000000000000014', // 03:00 upcoming (same timestamp -> after released)
    '9000000000000000001', // 05:00 upcoming (30w)
    '9000000000000000002', // 05:00 upcoming (5w)
    '9000000000000000004', // 07:00 upcoming
    '9000000000000000005', // 09:00 upcoming
    '9000000000000000013', // undated released
    '9000000000000000006', // undated upcoming
  ]);

  // 3) 未来日期（全部待上线）：按 publish_at 升序 -> 预约数降序 -> 收藏数降序 -> series_id 升序；无精确时间排最后
  const futureItems = [
    { series_id: '9200000000000000006', upcoming: true, publish_at: 0, reservation_text: '50万人预约', favorite_count: 10 },
    { series_id: '9200000000000000005', upcoming: true, publish_at: 0, reservation_text: '10万人预约', favorite_count: 500 },
    { series_id: '9200000000000000004', upcoming: true, publish_at: Date.parse('2027-01-03T08:00:00Z'), reservation_text: '20万人预约', favorite_count: 100 },
    { series_id: '9200000000000000003', upcoming: true, publish_at: Date.parse('2027-01-03T02:00:00Z'), reservation_text: '20万人预约', favorite_count: 100 },
    { series_id: '9200000000000000002', upcoming: true, publish_at: Date.parse('2027-01-03T02:00:00Z'), reservation_text: '20万人预约', favorite_count: 100 },
    { series_id: '9200000000000000001', upcoming: true, publish_at: Date.parse('2027-01-03T02:00:00Z'), reservation_text: '20万人预约', favorite_count: 300 },
    { series_id: '9200000000000000000', upcoming: true, publish_at: Date.parse('2027-01-03T02:00:00Z'), reservation_text: '1.2亿人预约', favorite_count: 1 },
  ];
  assert.deepEqual([...futureItems].sort(compareCalendarDayItems).map(i => i.series_id), [
    '9200000000000000000', // 02:00 1.2亿
    '9200000000000000001', // 02:00 20w, fav 300
    '9200000000000000002', // 02:00 20w, fav 100, id ...002
    '9200000000000000003', // 02:00 20w, fav 100, id ...003
    '9200000000000000004', // 08:00
    '9200000000000000006', // undated 50w
    '9200000000000000005', // undated 10w
  ]);
});

test('fetchNewDramaCalendar orders yesterday, today (released -> upcoming), and tomorrow all ascending by publish time (#317)', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2027-01-02T04:00:00Z'); // 2027-01-02 12:00 CST

  const calendarRequest = async (_signed, _deadline, params) => {
    const dk = params.target_date || '20270102';
    if (dk === '20270101') {
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 3,
          subscribe_items: [
            { is_online: true, item_id: '0', schedule_publish_time: Math.floor(Date.parse('2027-01-01T12:00:00Z') / 1000), subscribe_data: { series_id: '9300000000000000003', title: '昨日晚间剧', episode_cnt: 40 } },
            { is_online: true, item_id: '0', subscribe_data: { series_id: '9300000000000000004', title: '昨日无时间剧', episode_cnt: 40 } },
            { is_online: true, item_id: '0', schedule_publish_time: Math.floor(Date.parse('2027-01-01T00:00:00Z') / 1000), subscribe_data: { series_id: '9300000000000000001', title: '昨日早间剧', episode_cnt: 40 } },
            { is_online: true, item_id: '0', schedule_publish_time: Math.floor(Date.parse('2027-01-01T04:00:00Z') / 1000), subscribe_data: { series_id: '9300000000000000002', title: '昨日午间剧', episode_cnt: 40 } },
          ],
        },
      };
    }
    if (dk === '20270103') {
      return {
        code: 0,
        data: {
          has_more: false,
          next_offset: 3,
          subscribe_items: [
            { is_online: false, item_id: '9300000000000000023', name: '明日晚间剧', schedule_publish_time: Math.floor(Date.parse('2027-01-03T11:00:00Z') / 1000) },
            { is_online: false, item_id: '9300000000000000024', name: '明日无时间剧' },
            { is_online: false, item_id: '9300000000000000021', name: '明日早间剧', schedule_publish_time: Math.floor(Date.parse('2027-01-03T01:00:00Z') / 1000) },
          ],
        },
      };
    }
    return {
      code: 0,
      data: {
        calendar_schema: { date_list: ['20270101', '20270102', '20270103'], default_date: '20270102', current_date: '20270102' },
        has_more: false,
        next_offset: 4,
        subscribe_items: [
          { is_online: false, item_id: '9300000000000000014', name: '今日晚间待上线', schedule_publish_time: Math.floor(Date.parse('2027-01-02T10:00:00Z') / 1000) },
          { is_online: true, item_id: '0', schedule_publish_time: Math.floor(Date.parse('2027-01-02T03:00:00Z') / 1000), subscribe_data: { series_id: '9300000000000000012', title: '今日午间已上线', episode_cnt: 40 } },
          { is_online: false, item_id: '9300000000000000013', name: '今日下午待上线', schedule_publish_time: Math.floor(Date.parse('2027-01-02T06:00:00Z') / 1000) },
          { is_online: true, item_id: '0', schedule_publish_time: Math.floor(Date.parse('2027-01-02T00:00:00Z') / 1000), subscribe_data: { series_id: '9300000000000000011', title: '今日早间已上线', episode_cnt: 40 } },
          { is_online: true, item_id: '0', subscribe_data: { series_id: '9300000000000000015', title: '今日无时间已上线', episode_cnt: 40 } },
        ],
      },
    };
  };

  const cal = await fetchNewDramaCalendar({
    now,
    identityRequest: mockIdentity,
    request: async () => ({ code: 0, data: { has_more: false, video_data: [] } }),
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 404, data: '' }),
  });

  assert.equal(cal.success, true);
  assert.deepEqual(
    cal.days.find(d => d.dateKey === '2027-01-01')?.items.map(i => i.series_id),
    ['9300000000000000001', '9300000000000000002', '9300000000000000003', '9300000000000000004'],
  );
  assert.deepEqual(
    cal.days.find(d => d.dateKey === '2027-01-02')?.items.map(i => i.series_id),
    ['9300000000000000011', '9300000000000000012', '9300000000000000013', '9300000000000000014', '9300000000000000015'],
  );
  assert.deepEqual(
    cal.days.find(d => d.dateKey === '2027-01-03')?.items.map(i => i.series_id),
    ['9300000000000000021', '9300000000000000023', '9300000000000000024'],
  );
});

test('fetchNewDramaCalendar loadMore keeps session alive beyond 2 minutes and no-ops without mutating other dates when target date is exhausted (#317)', async (t) => {
  clearNewDramasCache();
  let fakeNow = Date.parse('2027-01-02T02:00:00Z');
  t.mock.method(Date, 'now', () => fakeNow);

  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  let landpageCalls = 0;
  let calendarCalls = 0;
  const request = async () => {
    landpageCalls += 1;
    return { code: 0, data: { has_more: true, next_offset: 100, session_id: 'land-s', video_data: [] } };
  };
  const calendarRequest = async (_signed, _deadline, params) => {
    calendarCalls += 1;
    const dk = params.target_date || '20270102';
    const isTomorrow = dk === '20270103';
    const off = Number(params.offset) || 0;
    const items = isTomorrow
      ? (off === 0
        ? [{ is_online: false, item_id: '7900000000000000001', name: '明日1', schedule_publish_time: Math.floor(Date.parse('2027-01-03T02:00:00Z') / 1000) }]
        : [{ is_online: false, item_id: '7900000000000000002', name: '明日2', schedule_publish_time: Math.floor(Date.parse('2027-01-03T04:00:00Z') / 1000) }])
      : [{ is_online: false, item_id: '7900000000000000003', name: '今日1', schedule_publish_time: Math.floor(Date.parse('2027-01-02T06:00:00Z') / 1000) }];
    return {
      code: 0,
      data: {
        calendar_schema: { date_list: ['20270102', '20270103'], default_date: '20270102', current_date: '20270102' },
        session_id: `sub-${dk}`,
        has_more: isTomorrow && off === 0,
        next_offset: off + items.length,
        subscribe_items: items,
      },
    };
  };

  const first = await fetchNewDramaCalendar({
    now: fakeNow,
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 404, data: '' }),
  });
  assert.equal(first.days.find(d => d.dateKey === '2027-01-02')?.hasMore, false);
  assert.equal(first.days.find(d => d.dateKey === '2027-01-03')?.hasMore, true);
  assert.equal(first.days.find(d => d.dateKey === '2027-01-03')?.count, 1);

  // Advance 5 minutes (> 2 min cache TTL, < 30 min session TTL)
  fakeNow += 5 * 60 * 1000;
  const landBefore = landpageCalls;
  const moreTomorrow = await fetchNewDramaCalendar({
    loadMore: true,
    targetDateKey: '2027-01-03',
    now: fakeNow,
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 404, data: '' }),
  });
  assert.equal(landpageCalls, landBefore, 'targetDateKey loadMore after 5 min must reuse session without re-fetching landpage');
  assert.equal(moreTomorrow.days.find(d => d.dateKey === '2027-01-03')?.count, 2);
  assert.equal(moreTomorrow.days.find(d => d.dateKey === '2027-01-03')?.hasMore, false);
  assert.equal(moreTomorrow.days.find(d => d.dateKey === '2027-01-02')?.count, 1, 'other date counts stay untouched');

  // Calling loadMore again on an already-exhausted targetDateKey must be a pure no-op
  const calCallsBeforeNoop = calendarCalls;
  const noop = await fetchNewDramaCalendar({
    loadMore: true,
    targetDateKey: '2027-01-03',
    now: fakeNow,
    identityRequest: mockIdentity,
    request,
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 404, data: '' }),
  });
  assert.equal(calendarCalls, calCallsBeforeNoop, 'exhausted targetDateKey must not fire extra network requests');
  assert.equal(landpageCalls, landBefore, 'exhausted targetDateKey must not fall through to global landpage loadMore');
  assert.equal(noop.days.find(d => d.dateKey === '2027-01-03')?.count, 2);
});

test('fetchNewDramaCalendar initial sync exhausts >22-page today (online + parallel subscribe_offset waves) and >20-page future dates so scroll-to-bottom never jumps counts (#317)', async () => {
  clearNewDramasCache();
  const mockIdentity = async () => ({
    device_id: '1234567890123456789',
    iid: '9876543210987654321',
    cdid: '12345678-1234-4234-8234-123456789012',
  });
  const now = Date.parse('2027-01-02T04:00:00Z');
  const todayUpcomingTotal = 600; // 25 pages of 24 after 2 online/transition pages (27 pages total > old 22-page cap)
  const tomorrowTotal = 600; // 25 pages of 24 (> old 20-page cap)
  const todaySubOffsetsSeen = [];
  let maxTodayConcurrency = 0;
  let activeTodayCalls = 0;

  const makeSubItems = (prefix, start, count, isOnline, tsMs) => Array.from({ length: count }, (_, idx) => {
    const id = `${prefix}${String(start + idx).padStart(10, '0')}`;
    return {
      is_online: isOnline,
      item_id: isOnline ? '0' : id,
      subscribe_data: {
        series_id: id,
        title: `剧集${prefix}-${start + idx}`,
        episode_cnt: isOnline ? 40 : 0,
        content_type: isOnline ? '1' : '1007',
      },
      schedule_publish_time: Math.floor(tsMs / 1000),
    };
  });

  const calendarRequest = async (_signed, _deadline, params) => {
    const dk = params.target_date || '20270102';
    const offset = Number(params.offset) || 0;
    const subOff = params.subscribe_offset !== undefined ? Number(params.subscribe_offset) : null;

    if (dk === '20270102') {
      activeTodayCalls += 1;
      maxTodayConcurrency = Math.max(maxTodayConcurrency, activeTodayCalls);
      await new Promise(r => setTimeout(r, 2));
      activeTodayCalls -= 1;

      if (offset === 0 && subOff === null) {
        return {
          code: 0,
          data: {
            calendar_schema: { date_list: ['20270102', '20270103'], default_date: '20270102', current_date: '20270102' },
            session_id: 'sess-today',
            has_more: true,
            next_offset: 15,
            subscribe_items: makeSubItems('8010000', 0, 15, true, Date.parse('2027-01-02T01:00:00Z')),
          },
        };
      }
      if (offset === 15 && subOff === null) {
        // Transition page: finishes online items (5) + first 24 upcoming items, switches to subscribe_offset=23
        return {
          code: 0,
          data: {
            session_id: 'sess-today',
            has_more: true,
            next_offset: 24,
            calendar_loc_info: { subscribe_offset: 23, down_has_more: true },
            subscribe_items: [
              ...makeSubItems('8010000', 15, 5, true, Date.parse('2027-01-02T01:30:00Z')),
              ...makeSubItems('8020000', 0, 24, false, Date.parse('2027-01-02T06:00:00Z')),
            ],
          },
        };
      }
      todaySubOffsetsSeen.push({ offset, subOff });
      const remaining = Math.max(0, todayUpcomingTotal - offset);
      const chunk = Math.min(24, remaining);
      const nextOffset = offset + chunk;
      const nextSub = subOff + chunk;
      const hasMore = nextOffset < todayUpcomingTotal;
      return {
        code: 0,
        data: {
          session_id: 'sess-today',
          has_more: false,
          next_offset: nextOffset,
          calendar_loc_info: { subscribe_offset: nextSub, down_has_more: hasMore },
          subscribe_items: makeSubItems('8020000', offset, chunk, false, Date.parse('2027-01-02T06:00:00Z')),
        },
      };
    }

    if (dk === '20270103') {
      const remaining = Math.max(0, tomorrowTotal - offset);
      const chunk = Math.min(24, remaining);
      const nextOffset = offset + chunk;
      const hasMore = nextOffset < tomorrowTotal;
      return {
        code: 0,
        data: {
          session_id: 'sess-tom',
          has_more: hasMore,
          next_offset: nextOffset,
          calendar_loc_info: { down_has_more: hasMore },
          subscribe_items: makeSubItems('8030000', offset, chunk, false, Date.parse('2027-01-03T06:00:00Z')),
        },
      };
    }

    return { code: 0, data: { has_more: false, next_offset: 0, subscribe_items: [] } };
  };

  // Pass explicit 60-page initial budget (matching live default) to verify full EOF & parallel today waves
  const cal = await fetchNewDramaCalendar({
    now,
    subscribeInitialPages: 60,
    identityRequest: mockIdentity,
    request: async () => ({ code: 0, data: { has_more: false, video_data: [] } }),
    calendarRequest,
    multiDetailLoader: async () => new Map(),
    ssrRequest: async () => ({ status: 404, data: '' }),
  });

  const today = cal.days.find(d => d.dateKey === '2027-01-02');
  const tomorrow = cal.days.find(d => d.dateKey === '2027-01-03');
  assert.equal(today?.count, 20 + todayUpcomingTotal, 'today must load all online + upcoming pages without cutting off at 22 pages');
  assert.equal(today?.hasMore, false, 'today must be fully exhausted on initial sync');
  assert.equal(tomorrow?.count, tomorrowTotal, 'tomorrow must load all 25 pages without cutting off at 20 pages');
  assert.equal(tomorrow?.hasMore, false, 'tomorrow must be fully exhausted on initial sync');
  assert.ok(maxTodayConcurrency >= 2, `today subscribe_offset tail must parallelize waves (maxConcurrency=${maxTodayConcurrency})`);
  assert.ok(todaySubOffsetsSeen.some(p => p.offset === 48 && p.subOff === 47), 'parallel wave must advance both offset and subscribe_offset by 24');

  // Subsequent scroll-to-bottom loadMore must be a pure no-op with stable count
  const afterScrollToday = await fetchNewDramaCalendar({
    now,
    loadMore: true,
    targetDateKey: '2027-01-02',
    identityRequest: mockIdentity,
    request: async () => ({ code: 0, data: { has_more: false, video_data: [] } }),
    calendarRequest: async () => { throw new Error('must not request network after EOF'); },
    multiDetailLoader: async () => new Map(),
  });
  assert.equal(afterScrollToday.days.find(d => d.dateKey === '2027-01-02')?.count, 20 + todayUpcomingTotal);
  assert.equal(afterScrollToday.days.find(d => d.dateKey === '2027-01-02')?.hasMore, false);
});
