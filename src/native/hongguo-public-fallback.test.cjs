const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadNative } = require('./hongguo-cancellation-fixture.cjs');

const media = 'https://v3-hgweb.qznovelvod.com/path/video.mp4?token=synthetic';

function fixture(payload, status = 200) {
  const calls = [];
  const native = loadNative({ axios: async config => {
    calls.push(config);
    return { status, headers: {}, data: payload };
  } });
  return { calls, native };
}

test('official public fallback supplies a complete 360p MP4 when App playback is empty', async () => {
  const f = fixture({ base_resp: { StatusCode: 0 }, main_url: media, url_expire: Math.floor(Date.now() / 1000) + 60 });
  const result = await f.native.fetchPublicFallbackPlayUrl('7690125606729550872', AbortSignal.timeout(5000));
  assert.equal(result.url, media);
  assert.equal(result.source, 'web');
  assert.equal(result.quality, '360p');
  assert.equal(result.width, 360);
  assert.equal(result.height, 640);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'POST');
  assert.equal(new URL(f.calls[0].url).pathname, '/api/video/protected/fallback-play-info');
  assert.deepEqual(f.calls[0].data, { item_id: '7690125606729550872' });
  assert.equal(f.calls[0].maxRedirects, 0);
});

test('public fallback rejects expired, private, unsupported or failed responses', async () => {
  const expired = fixture({ base_resp: { StatusCode: 0 }, main_url: media, url_expire: 1 });
  assert.equal(await expired.native.fetchPublicFallbackPlayUrl('11', AbortSignal.timeout(5000)), null);

  const privateUrl = fixture({ base_resp: { StatusCode: 0 },
    main_url: 'https://127.0.0.1/private.mp4', url_expire: Math.floor(Date.now() / 1000) + 60 });
  assert.equal(await privateUrl.native.fetchPublicFallbackPlayUrl('11', AbortSignal.timeout(5000)), null);

  const unsupportedHost = fixture({ base_resp: { StatusCode: 0 },
    main_url: 'https://example.com/video.mp4', url_expire: Math.floor(Date.now() / 1000) + 60 });
  assert.equal(await unsupportedHost.native.fetchPublicFallbackPlayUrl('11', AbortSignal.timeout(5000)), null);

  const rejected = fixture({ error: 'public_fallback_unavailable' }, 403);
  await assert.rejects(rejected.native.fetchPublicFallbackPlayUrl('11', AbortSignal.timeout(5000)),
    { code: 'PUBLIC_ACCESS_LIMITED', upstreamCode: 'public_fallback_unavailable' });
});

test('a restricted public episode stops before the player-page fallback hides the reason', async () => {
  const f = fixture({ error: 'public_fallback_unavailable' }, 403);
  let failure;
  const result = await f.native.fetchPlayUrlFromWeb('11', '22', value => { failure = value; },
    AbortSignal.timeout(5000));
  assert.equal(result, null);
  assert.equal(failure.code, 'PUBLIC_ACCESS_LIMITED');
  assert.equal(f.calls.length, 1);
});

test('web episode list accepts v1_ public token vids and rejects invalid or duplicate entries', async () => {
  const routerJson = JSON.stringify({
    loaderData: {
      'player_(series_id)/page': {
        isSuccess: true,
        series_id: '7670427740574600216',
        seriesDetail: {
          series_id: '7670427740574600216',
          series_name: '最强救世小队',
          episode_cnt: 2,
          vid_list: ['v1_AbCdEfGh1234', 'v1_ZyXwVuTs5678'],
        },
      },
    },
  });
  const html = `<html><script>window._ROUTER_DATA = ${routerJson};</script></html>`;
  const native = loadNative({
    axios: Object.assign(async () => ({ status: 200, headers: {}, data: html }), {
      get: async () => ({ status: 200, headers: {}, data: html }),
    }),
  });
  const result = await native.fetchEpisodeListFromWeb('7670427740574600216', Date.now() + 5000);
  assert.equal(result.series_id, '7670427740574600216');
  assert.equal(result.series_title, '最强救世小队');
  assert.deepEqual(result.episodes.map(ep => [ep.vid_index, ep.vid]), [
    [1, 'v1_AbCdEfGh1234'],
    [2, 'v1_ZyXwVuTs5678'],
  ]);
});

test('restricted public episode preserves accessibleEpisodes when web token list has fewer episodes', async () => {
  const routerJson = JSON.stringify({
    loaderData: {
      'player_(series_id)/page': {
        isSuccess: true,
        series_id: '7719094591923686425',
        seriesDetail: {
          series_id: '7719094591923686425',
          series_name: '红果满枝',
          episode_cnt: 31,
          vid_list: ['v1_ep1aaaaa111', 'v1_ep2aaaaa222', 'v1_ep3aaaaa333', 'v1_ep4aaaaa444', 'v1_ep5aaaaa555'],
        },
      },
    },
  });
  const html = `<html><script>window._ROUTER_DATA = ${routerJson};</script></html>`;
  const axiosMock = Object.assign(async config => {
    if (String(config.url).includes('/fallback-play-info')) {
      return { status: 403, headers: {}, data: { error: 'public_fallback_unavailable' } };
    }
    return { status: 200, headers: {}, data: html };
  }, {
    get: async () => ({ status: 200, headers: {}, data: html }),
  });
  const native = loadNative({ axios: axiosMock });
  let failure;
  const result = await native.fetchPlayUrlFromWeb('7719094602581429273', '7719094591923686425', value => { failure = value; }, AbortSignal.timeout(5000));
  assert.equal(result, null);
  assert.equal(failure.code, 'PUBLIC_ACCESS_LIMITED');
  assert.equal(failure.accessibleEpisodes, 5);
  const classified = native.classifySourceFailure('web', failure);
  assert.equal(classified.code, 'PUBLIC_ACCESS_LIMITED');
  assert.equal(classified.accessibleEpisodes, 5);
});
