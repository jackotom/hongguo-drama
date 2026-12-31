const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const vid = '7701643128951802904';
const fallbackUrl = 'https://api5-normal-sinfonlineb.fqnovel.com/fallback';

function loadAppSourceFixture(inline, fallbackResolver) {
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./app-source'), 'utf8'), {
    module, Buffer, URL, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === './playback-device') return {
        registerPlaybackDevice: async () => ({ device_id: '1000000000000001', iid: '1000000000000002', cdid: 'fixture' }),
      };
      if (name === 'axios') return async config => {
        if (new URL(config.url).pathname === '/reading/bookapi/video_tab/multi_video_model/v1/') {
          return { status: 200, headers: {}, data: '' };
        }
        calls.push(config.url);
        if (config.url.startsWith(fallbackUrl)) {
          const data = fallbackResolver(new URL(config.url));
          return { status: 200, headers: {}, data: JSON.stringify({ code: 0, video_info: { data } }) };
        }
        return { status: 200, headers: {}, data: JSON.stringify({ code: 0, data: { [vid]: { video_model: inline } } }) };
      };
      return require(name);
    },
  }, { filename: require.resolve('./app-source') });
  return { calls, fetch: options => module.exports.fetchAppPlayUrl(vid, { allowSdk: false, ...options }) };
}

test('app-source auto prefers 1080p HEVC over 720p H.264 unless preferH264 is set', async () => {
  const inline = {
    video_id: 'v-1080-hevc',
    video_duration: 60,
    video_list: [
      { codec_type: 'h264', quality_desc: '720p', vwidth: 720, vheight: 1280, main_url: 'https://qznovelvod.com/720.mp4', encrypt_info: { encrypt: false } },
      { codec_type: 'hevc', quality_desc: '1080p', vwidth: 1080, vheight: 1920, main_url: 'https://qznovelvod.com/1080.mp4', encrypt_info: { encrypt: false } },
    ],
  };
  const f = loadAppSourceFixture(inline, () => null);
  const autoResult = await f.fetch({ quality: 'auto' });
  assert.equal(autoResult.url, 'https://qznovelvod.com/1080.mp4');
  assert.equal(autoResult.width, 1080);

  const compatResult = await f.fetch({ quality: 'auto', preferH264: true });
  assert.equal(compatResult.url, 'https://qznovelvod.com/720.mp4');
  assert.equal(compatResult.width, 720);
});

test('app-source upgrades inline 720p via fallback_api under allowLowerQuality and auto, falling back to 720p if unavailable', async () => {
  const inline720 = {
    video_id: 'same-video',
    video_duration: 60,
    fallback_api: fallbackUrl,
    video_list: [
      { codec_type: 'h264', quality_desc: '720p', vwidth: 720, vheight: 1280, main_url: 'https://qznovelvod.com/inline-720.mp4', encrypt_info: { encrypt: false } },
    ],
  };
  const upgraded = loadAppSourceFixture(inline720, url => ({
    video_id: 'same-video',
    video_duration: 60,
    video_list: url.searchParams.get('codec_type') === '1'
      ? [{ codec_type: 'hevc', quality_desc: '1080p', vwidth: 1080, vheight: 1920, main_url: 'https://qznovelvod.com/fallback-1080.mp4', encrypt_info: { encrypt: false } }]
      : [],
  }));
  const res1 = await upgraded.fetch({ quality: '1080p', allowLowerQuality: true });
  assert.equal(res1.url, 'https://qznovelvod.com/fallback-1080.mp4');
  assert.equal(res1.width, 1080);

  const res2 = await upgraded.fetch({ quality: 'auto' });
  assert.equal(res2.url, 'https://qznovelvod.com/fallback-1080.mp4');
  assert.equal(res2.width, 1080);

  const noUpgrade = loadAppSourceFixture(inline720, () => ({
    video_id: 'same-video',
    video_duration: 60,
    video_list: [
      { codec_type: 'h264', quality_desc: '720p', vwidth: 720, vheight: 1280, main_url: 'https://qznovelvod.com/fallback-720.mp4', encrypt_info: { encrypt: false } },
    ],
  }));
  const res3 = await noUpgrade.fetch({ quality: '1080p', allowLowerQuality: true });
  assert.equal(res3.url, 'https://qznovelvod.com/inline-720.mp4');
  assert.equal(res3.width, 720);
});

function loadHongguoFixture({ appRace, appSource, webFallback }) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./hongguo'), 'utf8'), {
    module, Buffer, URL, AbortSignal, AbortController, setTimeout, clearTimeout, console, process,
    require(name) {
      if (name === './app-race-source') return appRace;
      if (name === './app-source') return appSource;
      if (name === 'axios') return async config => {
        if (webFallback) return webFallback(config);
        throw new Error(`unexpected axios call: ${config.url}`);
      };
      return require(name);
    },
  }, { filename: require.resolve('./hongguo') });
  return module.exports;
}

test('fetchPlayUrlSingle searches later providers for 1080p instead of settling for 720p from app_race', async () => {
  const calls = [];
  const hongguo = loadHongguoFixture({
    appRace: {
      async fetchAppRacePlayUrl() {
        calls.push('app_race');
        return { url: 'https://cdn.example/race-720.mp4', source: 'app', sourceProvider: 'app_race', width: 720, height: 1280, quality: '720p' };
      },
    },
    appSource: {
      async fetchAppPlayUrl() {
        calls.push('app');
        return { url: 'https://cdn.example/app-1080.mp4', source: 'app', sourceProvider: 'official', width: 1080, height: 1920, quality: '1080p' };
      },
    },
  });

  const explicit = await hongguo.fetchPlayUrlSingle('101', '200', { quality: '1080p', allowLowerQuality: true, sourceOrder: ['app_race', 'app', 'web'] });
  assert.equal(explicit.url, 'https://cdn.example/app-1080.mp4');
  assert.deepEqual(calls, ['app_race', 'app']);

  calls.length = 0;
  const auto = await hongguo.fetchPlayUrlSingle('102', '200', { quality: 'auto', sourceOrder: ['app_race', 'app', 'web'] });
  assert.equal(auto.url, 'https://cdn.example/app-1080.mp4');
  assert.deepEqual(calls, ['app_race', 'app']);
});

test('fetchPlayUrlSingle returns best lower quality without hitting web when no provider has 1080p', async () => {
  const calls = [];
  const hongguo = loadHongguoFixture({
    appRace: {
      async fetchAppRacePlayUrl() {
        calls.push('app_race');
        return { url: 'https://cdn.example/race-720.mp4', source: 'app', sourceProvider: 'app_race', width: 720, height: 1280, quality: '720p' };
      },
    },
    appSource: {
      async fetchAppPlayUrl() {
        calls.push('app');
        return { url: 'https://cdn.example/other-540.mp4', source: 'app', sourceProvider: 'official', width: 540, height: 960, quality: '540p' };
      },
    },
    webFallback: () => {
      calls.push('web');
      throw new Error('web should be skipped when 720p is already available');
    },
  });

  const result = await hongguo.fetchPlayUrlSingle('103', '200', { quality: '1080p', allowLowerQuality: true, sourceOrder: ['app_race', 'app', 'web'] });
  assert.equal(result.url, 'https://cdn.example/race-720.mp4');
  assert.deepEqual(calls, ['app_race', 'app']);
});

test('parseAppPlayModel prefers higher definition/bitrate at equal pixel height and keeps variants at best tier only', async () => {
  const inline = {
    video_id: 'same-720-tier',
    video_duration: 60,
    video_list: [
      { codec_type: 'bytevc1', quality_desc: '360p', vwidth: 640, vheight: 360, bitrate: 260000, main_url: 'https://qznovelvod.com/360.mp4', encrypt_info: { encrypt: false } },
      { codec_type: 'bytevc1', quality_desc: '720p', vwidth: 1280, vheight: 720, bitrate: 542105, main_url: 'https://qznovelvod.com/720-low.mp4', encrypt_info: { encrypt: false } },
      { codec_type: 'bytevc1', quality_desc: '1080p', vwidth: 1280, vheight: 720, bitrate: 683925, main_url: 'https://qznovelvod.com/1080-high.mp4', encrypt_info: { encrypt: false } },
    ],
  };
  const f = loadAppSourceFixture(inline, () => null);
  const autoRes = await f.fetch({ quality: 'auto' });
  assert.equal(autoRes.url, 'https://qznovelvod.com/1080-high.mp4');
  assert.ok(autoRes.variants.every(v => Math.min(v.width, v.height) === 720));

  const lowerRes = await f.fetch({ quality: '1080p', allowLowerQuality: true });
  assert.equal(lowerRes.url, 'https://qznovelvod.com/1080-high.mp4');
  assert.ok(lowerRes.variants.every(v => Math.min(v.width, v.height) === 720), 'must not include 360p in variants');
});

test('app-source progressively upgrades inline 360p to fallback 720p even when 1080p is unavailable', async () => {
  const inline360 = {
    video_id: 'upgrade-360-to-720',
    video_duration: 60,
    fallback_api: fallbackUrl,
    video_list: [
      { codec_type: 'h264', quality_desc: '360p', vwidth: 640, vheight: 360, main_url: 'https://qznovelvod.com/inline-360.mp4', encrypt_info: { encrypt: false } },
      { codec_type: 'bytevc2', quality_desc: '720p', vwidth: 1280, vheight: 720, main_url: 'https://qznovelvod.com/inline-720-vc2.mp4', encrypt_info: { encrypt: false } },
    ],
  };
  const f = loadAppSourceFixture(inline360, url => ({
    video_id: 'upgrade-360-to-720',
    video_duration: 60,
    video_list: url.searchParams.get('codec_type') === '1'
      ? [
          { codec_type: 'h265', quality_desc: '360p', vwidth: 640, vheight: 360, main_url: 'https://qznovelvod.com/fb-360.mp4', encrypt_info: { encrypt: false } },
          { codec_type: 'h265', quality_desc: '720p', vwidth: 1280, vheight: 720, main_url: 'https://qznovelvod.com/fb-720.mp4', encrypt_info: { encrypt: false } },
        ]
      : [],
  }));
  const res = await f.fetch({ quality: '1080p', allowLowerQuality: true });
  assert.equal(res.url, 'https://qznovelvod.com/fb-720.mp4');
  assert.equal(res.height, 720);
  assert.equal(res.codec, 'h265');

  const autoRes = await f.fetch({ quality: 'auto' });
  assert.equal(autoRes.url, 'https://qznovelvod.com/fb-720.mp4');
  assert.equal(autoRes.height, 720);
});

test('app-source swaps inline 1080p ByteVC2 to native 1080p H.265/H.264 via fallback_api across quality modes', async () => {
  const inline1080Vc2 = {
    video_id: 'same-1080-vc2',
    video_duration: 136.998,
    fallback_api: fallbackUrl,
    video_list: [
      { codec_type: 'bytevc2', quality_desc: '1080p', vwidth: 1920, vheight: 1080, main_url: 'https://qznovelvod.com/inline-1080-vc2.mp4', encrypt_info: { encrypt: false } },
    ],
  };
  const f = loadAppSourceFixture(inline1080Vc2, url => ({
    video_id: 'same-1080-vc2',
    video_duration: 136.998,
    video_list: url.searchParams.get('codec_type') === '1'
      ? [{ codec_type: 'h265', quality_desc: '1080p', vwidth: 1920, vheight: 1080, main_url: 'https://qznovelvod.com/fb-1080-h265.mp4', encrypt_info: { encrypt: false } }]
      : url.searchParams.get('codec_type') === '0'
      ? [{ codec_type: 'h264', quality_desc: '1080p', vwidth: 1920, vheight: 1080, main_url: 'https://qznovelvod.com/fb-1080-h264.mp4', encrypt_info: { encrypt: false } }]
      : [{ codec_type: 'bytevc2', quality_desc: '1080p', vwidth: 1920, vheight: 1080, main_url: 'https://qznovelvod.com/fb-1080-vc2.mp4', encrypt_info: { encrypt: false } }],
  }));

  const onlineAuto = await f.fetch({ quality: '1080p', allowLowerQuality: true });
  assert.equal(onlineAuto.codec, 'h265');
  assert.equal(onlineAuto.url, 'https://qznovelvod.com/fb-1080-h265.mp4');

  const fixed1080 = await f.fetch({ quality: '1080p', allowLowerQuality: false });
  assert.equal(fixed1080.codec, 'h265');
  assert.equal(fixed1080.url, 'https://qznovelvod.com/fb-1080-h265.mp4');

  const preferH264 = await f.fetch({ quality: 'auto', preferH264: true });
  assert.equal(preferH264.codec, 'h264');
  assert.equal(preferH264.url, 'https://qznovelvod.com/fb-1080-h264.mp4');
});

test('app-source non-inline fallback swaps default ByteVC2 to native H.265 without transcoding', async () => {
  const noInline = {
    video_id: 'no-inline-vc2',
    video_duration: 90,
    fallback_api: fallbackUrl,
  };
  const f = loadAppSourceFixture(noInline, url => ({
    video_id: 'no-inline-vc2',
    video_duration: 90,
    video_list: url.searchParams.get('codec_type') === '1'
      ? [{ codec_type: 'h265', quality_desc: '1080p', vwidth: 1920, vheight: 1080, main_url: 'https://qznovelvod.com/no-inline-h265.mp4', encrypt_info: { encrypt: false } }]
      : [{ codec_type: 'bytevc2', quality_desc: '1080p', vwidth: 1920, vheight: 1080, main_url: 'https://qznovelvod.com/no-inline-vc2.mp4', encrypt_info: { encrypt: false } }],
  }));
  const res = await f.fetch({ quality: '1080p', allowLowerQuality: true });
  assert.equal(res.codec, 'h265');
  assert.equal(res.url, 'https://qznovelvod.com/no-inline-h265.mp4');
});

test('fetchPlayUrlSingle prefers native 1080p from later provider over ByteVC2 from app_race without falling back to web', async () => {
  const calls = [];
  const hongguo = loadHongguoFixture({
    appRace: {
      async fetchAppRacePlayUrl() {
        calls.push('app_race');
        return { url: 'https://cdn.example/race-1080-vc2.mp4', codec: 'bytevc2', source: 'app', sourceProvider: 'app_race', width: 1080, height: 1920, quality: '1080p' };
      },
    },
    appSource: {
      async fetchAppPlayUrl() {
        calls.push('app');
        return { url: 'https://cdn.example/app-1080-hevc.mp4', codec: 'hevc', source: 'app', sourceProvider: 'official', width: 1080, height: 1920, quality: '1080p' };
      },
    },
  });
  const res = await hongguo.fetchPlayUrlSingle('201', '300', { quality: '1080p', allowLowerQuality: true, sourceOrder: ['app_race', 'app', 'web'] });
  assert.equal(res.url, 'https://cdn.example/app-1080-hevc.mp4');
  assert.deepEqual(calls, ['app_race', 'app']);
});

test('avoidBytevc2 skips 1080p ByteVC2 and selects native lower-tier H.264 under allowLowerQuality', async () => {
  const inline = {
    video_id: 'vc2-with-720-h264',
    video_duration: 60,
    video_list: [
      { codec_type: 'bytevc2', quality_desc: '1080p', vwidth: 1080, vheight: 1920, main_url: 'https://qznovelvod.com/1080-vc2.mp4', encrypt_info: { encrypt: false } },
      { codec_type: 'h264', quality_desc: '720p', vwidth: 720, vheight: 1280, main_url: 'https://qznovelvod.com/720-h264.mp4', encrypt_info: { encrypt: false } },
    ],
  };
  const f = loadAppSourceFixture(inline, () => null);
  const res = await f.fetch({ quality: '1080p', allowLowerQuality: true, avoidBytevc2: true });
  assert.equal(res.codec, 'h264');
  assert.equal(res.url, 'https://qznovelvod.com/720-h264.mp4');
});
