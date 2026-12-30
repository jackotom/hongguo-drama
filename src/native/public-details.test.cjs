const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { fetchPublicDetails, parsePublicDetails } = require('./public-details');

const SID = '7503745441910017049';
const VID = '7503780574541122622';
const html = (seriesId = SID, vid = '') => {
  const reviews = { total_count: '15536', reviews: Array.from({ length: 1200 }, (_, i) =>
    ({ content: `评${i}`, user_name: `u${i}`, create_time: '123', digg_count: '2', rating: 5 })) };
  return `window._ROUTER_DATA=${JSON.stringify({ loaderData: { detail: {
    seriesDetail: { series_id: seriesId }, vid, seriesSocialInfo: { reviews }, episodeSocialInfo: { reviews },
  } } })};`;
};

test('公开详情默认仍为50条，导出可取1000条，不改字段协议和身份校验', () => {
  const small = parsePublicDetails(html(SID, VID), SID, VID);
  assert.equal(small.reviews.items.length, 50);
  assert.equal(small.episode_reviews.items.length, 50);
  const big = parsePublicDetails(html(SID, VID), SID, VID, { reviewsLimit: 1000 });
  assert.equal(big.reviews.items.length, 1000);
  assert.equal(big.episode_reviews.items.length, 1000);
  assert.equal(big.reviews.total, 15536);
  assert.deepEqual(big.reviews.items[0], { author: 'u0', avatar: '', content: '评0', created_at: 123000, likes: 2, rating: 5 });
  assert.throws(() => parsePublicDetails(html(), '1234567'), /剧集不匹配/);
  assert.throws(() => parsePublicDetails(html(SID, VID), SID, '1234567'), /分集不匹配/);
});

test('50与1000条缓存独立，同上限并发去重，失败后可重新请求', async t => {
  let calls = 0;
  let fail = false;
  t.mock.method(axios, 'get', async url => {
    calls++;
    if (fail) throw new Error('offline');
    return { data: html(new URL(url).searchParams.get('series_id')) };
  });
  const small = await fetchPublicDetails(SID);
  assert.equal(small.reviews.items.length, 50);
  const [a, b] = await Promise.all([
    fetchPublicDetails(SID, '', { reviewsLimit: 1000 }), fetchPublicDetails(SID, '', { reviewsLimit: 1000 }),
  ]);
  assert.equal(a.reviews.items.length, 1000);
  assert.deepEqual(b, a);
  assert.equal(calls, 2);
  assert.equal((await fetchPublicDetails(SID)).reviews.items.length, 50);
  assert.equal(calls, 2);
  const other = '7503745441910017050';
  fail = true;
  assert.equal((await fetchPublicDetails(other, '', { reviewsLimit: 1000 })).success, false);
  fail = false;
  assert.equal((await fetchPublicDetails(other, '', { reviewsLimit: 1000 })).reviews.items.length, 1000);
  assert.equal(calls, 4);
});

test('同源同剧锁集跳转明确不可获取，不跟随或返回其他分集评论', async t => {
  t.mock.method(axios, 'get', async (url, options) => {
    assert.equal(options.maxRedirects, 0);
    throw { response: { status: 302, headers: { location: `/player/${SID}/1234567?pc_locked_episode=${VID}` } } };
  });
  const result = await fetchPublicDetails(SID, VID);
  assert.equal(result.success, false);
  assert.equal(result.code, 'EPISODE_COMMENTS_UNAVAILABLE');
  assert.equal(result.source_limited, true);
  assert.equal(result.items, undefined);
  assert.match(result.error, /未开放/);
});

test('跨站跨剧与普通跳转、HTTP错误和超时不误报来源未开放', async t => {
  const locations = [
    `https://example.com/player/${SID}/1234567?pc_locked_episode=${VID}`,
    `/player/1234567/1234567?pc_locked_episode=${VID}`,
    `/player/${SID}/1234567`,
    `/player/${SID}/1234567?pc_locked_episode=1234567`,
    `/detail?series_id=${SID}&pc_locked_episode=${VID}`,
    `https://user:pass@hongguoduanju.com/player/${SID}/1234567?pc_locked_episode=${VID}`,
    'http://[invalid',
  ];
  let failure;
  t.mock.method(axios, 'get', async () => { throw failure; });
  for (const location of locations) {
    failure = { response: { status: 302, headers: { location } } };
    const result = await fetchPublicDetails(SID, VID);
    assert.equal(result.success, false);
    assert.equal(result.code, undefined, location);
  }
  for (const status of [404, 503]) {
    failure = { response: { status, headers: { location: `/player/${SID}/1234567?pc_locked_episode=${VID}` } } };
    assert.equal((await fetchPublicDetails(SID, VID)).code, undefined);
  }
  failure = { code: 'ECONNABORTED' };
  assert.match((await fetchPublicDetails(SID, VID)).error, /超时/);
});

test('首次返回无 _ROUTER_DATA 的空壳页会自动重试一次并成功加载评论', async t => {
  const retrySid = '7503745441910017099';
  let attempt = 0;
  t.mock.method(axios, 'get', async () => {
    attempt += 1;
    if (attempt === 1) return { data: '<html><body>loading...</body></html>' };
    return { data: html(retrySid, VID) };
  });
  const result = await fetchPublicDetails(retrySid, VID);
  assert.equal(attempt, 2);
  assert.equal(result.success, true);
  assert.equal(result.episode_reviews.items.length, 50);
});

test('官网返回 HTTP 404 时开启 allowAppFallback 自动回退 App 评论接口并保留评论与作者 ID', async t => {
  const comicSid = '7503745441910017100';
  const comicVid = '7503780574541122700';
  t.mock.method(axios, 'get', async () => {
    throw { response: { status: 404 } };
  });
  const result = await fetchPublicDetails(comicSid, comicVid, {
    allowAppFallback: true,
    appTransport: async (url, rawBody) => {
      assert.match(url, /\/novel\/commentapi\/comment\/list\/7503780574541122700\/v1\//);
      const body = JSON.parse(rawBody);
      assert.equal(body.comment_type, 4);
      assert.equal(body.business_param.book_id, comicSid);
      return {
        data: JSON.stringify({
          code: 0,
          data: {
            common_list_info: { total: 88 },
            data_list: [{
              comment: {
                comment_id: '7505607546338591550',
                common: {
                  status: 1,
                  create_timestamp: 1747544972,
                  content: { text: '漫剧建模太好看了' },
                  user_info: { user_id: '4466650855245723', base_info: { user_name: '测试观众' } },
                },
                stat: { digg_count: 19, reply_count: 3 },
              },
            }],
          },
        }),
      };
    },
  });
  assert.equal(result.success, true);
  assert.equal(result.via, 'app');
  assert.equal(result.episode_reviews.total, 88);
  assert.equal(result.episode_reviews.items[0].comment_id, '7505607546338591550');
  assert.equal(result.episode_reviews.items[0].user_id, '4466650855245723');
  assert.equal(result.episode_reviews.items[0].likes, 19);
  assert.equal(result.episode_reviews.items[0].reply_count, 3);
});

test('App 回退模式下从 video_detail 分集数据补齐本集点赞数 episode_like_count', async t => {
  const sid = '7503745441910017101';
  const vid = '7503780574541122701';
  t.mock.method(axios, 'get', async () => {
    throw { response: { status: 404 } };
  });
  const result = await fetchPublicDetails(sid, vid, {
    allowAppFallback: true,
    appTransport: async () => ({
      data: JSON.stringify({ code: 0, data: { common_list_info: { total: 261 }, data_list: [] } }),
    }),
    appDetailLoader: async () => ({
      series_id: sid,
      description: '简介',
      cover: 'https://p3-novel.byteimg.com/cover.jpg',
      episodes: [
        { vid: '7503780574541122700', like_count: 5000 },
        { vid, like_count: 177190 },
      ],
    }),
  });
  assert.equal(result.success, true);
  assert.equal(result.via, 'app');
  assert.equal(result.episode_reviews.total, 261);
  assert.equal(result.episode_like_count, 177190);
  assert.equal(result.like_count, 177190);
});
