const assert = require('node:assert/strict');
const test = require('node:test');
const {
  parseSecondaryMetrics,
  parseAppTimestampMap,
  fetchMultiDetailMap,
  fetchNewDramaRecommendations,
  fetchNewDramaCalendar,
  fetchNewDramaReservations,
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
  assert.equal(item.rating, 8.6);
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
          score: '8.6',
          play_cnt: 12000,
          content_type: 1,
          sub_title_list: [{ content: '今日上新' }, { content: '都市' }],
        }],
      },
    }),
  });
  assert.equal(rec.success, true);
  assert.equal(rec.hasMore, true);
  assert.equal(rec.items[0].rating, 8.6);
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
});
