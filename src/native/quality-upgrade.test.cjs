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

function loadHongguoFixture({ openhongguo, appSource, webFallback }) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./hongguo'), 'utf8'), {
    module, Buffer, URL, AbortSignal, AbortController, setTimeout, clearTimeout, console, process,
    require(name) {
      if (name === './openhongguo-source') return openhongguo;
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

test('fetchPlayUrlSingle searches later providers for 1080p instead of settling for 720p from openhongguo', async () => {
  const calls = [];
  const hongguo = loadHongguoFixture({
    openhongguo: {
      async fetchPlayUrlSingle() {
        calls.push('openhongguo');
        return { url: 'https://cdn.example/ohg-720.mp4', source: 'openhongguo', sourceProvider: 'openhongguo', width: 720, height: 1280, quality: '720p' };
      },
    },
    appSource: {
      async fetchAppPlayUrl(_vid, opts) {
        calls.push(opts.allowSdk ? 'sdk' : 'app');
        if (opts.allowSdk) {
          return { url: 'https://cdn.example/sdk-1080.mp4', source: 'app', sourceProvider: 'sdk', width: 1080, height: 1920, quality: '1080p' };
        }
        throw new Error('should not reach app');
      },
    },
  });

  const explicit = await hongguo.fetchPlayUrlSingle('101', '200', { quality: '1080p', allowLowerQuality: true, sourceOrder: ['openhongguo', 'sdk', 'app', 'web'] });
  assert.equal(explicit.url, 'https://cdn.example/sdk-1080.mp4');
  assert.deepEqual(calls, ['openhongguo', 'sdk']);

  calls.length = 0;
  const auto = await hongguo.fetchPlayUrlSingle('102', '200', { quality: 'auto', sourceOrder: ['openhongguo', 'sdk', 'app', 'web'] });
  assert.equal(auto.url, 'https://cdn.example/sdk-1080.mp4');
  assert.deepEqual(calls, ['openhongguo', 'sdk']);
});

test('fetchPlayUrlSingle returns best lower quality without hitting web when no provider has 1080p', async () => {
  const calls = [];
  const hongguo = loadHongguoFixture({
    openhongguo: {
      async fetchPlayUrlSingle() {
        calls.push('openhongguo');
        return { url: 'https://cdn.example/ohg-720.mp4', source: 'openhongguo', sourceProvider: 'openhongguo', width: 720, height: 1280, quality: '720p' };
      },
    },
    appSource: {
      async fetchAppPlayUrl(_vid, opts) {
        calls.push(opts.allowSdk ? 'sdk' : 'app');
        return { url: 'https://cdn.example/other-540.mp4', source: 'app', sourceProvider: opts.allowSdk ? 'sdk' : 'app', width: 540, height: 960, quality: '540p' };
      },
    },
    webFallback: () => {
      calls.push('web');
      throw new Error('web should be skipped when 720p is already available');
    },
  });

  const result = await hongguo.fetchPlayUrlSingle('103', '200', { quality: '1080p', allowLowerQuality: true, sourceOrder: ['openhongguo', 'sdk', 'app', 'web'] });
  assert.equal(result.url, 'https://cdn.example/ohg-720.mp4');
  assert.deepEqual(calls, ['openhongguo', 'sdk', 'app']);
});
