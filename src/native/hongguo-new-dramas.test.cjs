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
