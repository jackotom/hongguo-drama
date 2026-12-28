const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const vid = '7704577082471014042';
const identity = { device_id: '9007199254740993', iid: '9007199254741993', cdid: '00000000-0000-4000-8000-000000000001' };
const media = 'https://qznovelvod.com/current-recovery.mp4';
const model = {
  video_id: 'current-recovery', video_duration: 95,
  video_list: [{ codec_type: 'hevc', vwidth: 1080, vheight: 1920, quality_desc: '1080p',
    main_url: media, encrypt_info: { encrypt: false } }],
};
const answer = data => ({ status: 200, headers: {}, data: JSON.stringify(data) });

function fixture(tabAnswer, v5Answer = '') {
  const calls = [], registrations = [];
  let resets = 0, cached = false;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./app-source'), 'utf8'), {
    module, Buffer, URL, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === './playback-device') return {
        async registerPlaybackDevice() { if (!cached) registrations.push(identity); cached = true; return identity; },
        async getPlaybackDevice() { if (!cached) registrations.push(identity); cached = true; return identity; },
        resetPlaybackDevice() { resets++; cached = false; },
      };
      if (name === './sdk-playback') return { resolveSdkPlayback: async () => null };
      if (name === 'axios') return async config => {
        calls.push(config);
        const url = new URL(config.url);
        if (url.pathname === '/novel/player/multi_video_model/preload/v1'
            || url.pathname === '/novel/player/multi_video_model/player/v1') {
          const answer = typeof v5Answer === 'function' ? v5Answer(config, calls.length) : v5Answer;
          return typeof answer === 'string' ? { status: 200, headers: {}, data: answer } : answer;
        }
        if (url.pathname === '/reading/bookapi/video_tab/video_model/v1/') return { status: 200, headers: {}, data: '' };
        if (url.pathname === '/reading/bookapi/video_tab/multi_video_model/v1/') {
          const answer = typeof tabAnswer === 'function' ? tabAnswer(config, calls.length) : tabAnswer;
          return typeof answer === 'string' ? { status: 200, headers: {}, data: answer } : answer;
        }
        if (url.pathname === '/novel/player/video_model/v1/') return { status: 200, headers: {}, data: '' };
        if (url.pathname === '/novel/player/multi_video_model/v1/') return { status: 200, headers: {}, data: '' };
        throw new Error(`unexpected request ${url.pathname}`);
      };
      return require(name.startsWith('.') ? path.join(__dirname, name) : name);
    },
  }, { filename: require.resolve('./app-source') });
  return { calls, fetch: options => module.exports.fetchAppPlayUrl(vid, { quality: '1080p', ...options }),
    registrations: () => registrations.length, resets: () => resets };
}

function episodeFixture(payload, sid = '7700000000000000100') {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./app-source'), 'utf8'), {
    module, Buffer, URL, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === './playback-device') return {
        async getPlaybackDevice() { return identity; },
        async registerPlaybackDevice() { return identity; },
      };
      if (name === 'axios') return async config => {
        if (new URL(config.url).pathname === '/novel/player/video_detail/v1/') {
          return { status: 200, headers: {}, data: payload };
        }
        throw new Error(`unexpected request ${new URL(config.url).pathname}`);
      };
      return require(name.startsWith('.') ? path.join(__dirname, name) : name);
    },
  }, { filename: require.resolve('./app-source') });
  return options => module.exports.fetchAppEpisodeList(sid, options);
}

test('App episode list preserves large IDs and keeps index+1 fallback when unique', async () => {
  const sid = '7700000000000000100';
  const list = episodeFixture(`{"code":0,"data":{"video_data":{"series_id":"${sid}","series_title":"大整数剧","episode_cnt":2,"video_list":[
    {"vid":7701643128951802904,"vid_index":0,"title":"第一集"},
    {"vid":7701643128951802905,"vid_index":2,"title":"第二集"}
  ]}}}`, sid);
  const result = await list({ content_type: '1004' });
  assert.deepEqual(Array.from(result.episodes, item => [item.vid, item.vid_index]), [
    ['7701643128951802904', 1],
    ['7701643128951802905', 2],
  ]);
});

test('App episode list rejects duplicate indexes created by fallback', async () => {
  const sid = '7700000000000000101';
  const list = episodeFixture(`{"code":0,"data":{"video_data":{"series_id":"${sid}","series_title":"重复集号","episode_cnt":2,"video_list":[
    {"vid":7701643128951802914,"vid_index":0,"title":"第一集"},
    {"vid":7701643128951802915,"vid_index":1,"title":"第二集"}
  ]}}}`, sid);
  await assert.rejects(list({ content_type: '1004' }), { code: 'INVALID_RESPONSE' });
});

test('empty V5 responses recover through the current episode video_tab with the same identity', async () => {
  const f = fixture(answer({ code: 0, data: { video_model_data: { [vid]: { video_model: model } } } }));
  assert.equal((await f.fetch()).url, media);
  assert.equal(f.registrations(), 1);
  const tab = f.calls.find(call => new URL(call.url).pathname === '/reading/bookapi/video_tab/multi_video_model/v1/');
  assert.ok(tab, 'video_tab fallback must be requested');
  assert.equal(tab.method, 'GET');
  assert.equal(new URL(tab.url).searchParams.get('video_id'), vid);
  assert.equal(new URL(tab.url).searchParams.get('device_id'), identity.device_id);
  for (const name of ['x-khronos', 'x-argus', 'x-ladon', 'x-ss-req-ticket']) assert.ok(tab.headers[name], name);
  for (const name of ['x-helios', 'x-medusa']) assert.equal(tab.headers[name], undefined, name);
});

test('empty current routes keep the failure bounded and never accept the preview page', async () => {
  const f = fixture({ status: 200, headers: {}, data: '' });
  await assert.rejects(f.fetch(), { code: 'EMPTY_RESPONSE' });
  assert.equal(f.calls.length, 16);
  assert.equal(f.registrations(), 1);
  assert.ok(f.calls.some(call => new URL(call.url).pathname === '/novel/player/video_model/v1/'));
  assert.ok(f.calls.some(call => new URL(call.url).pathname === '/reading/bookapi/video_tab/multi_video_model/v1/'));
  assert.equal(new URL(f.calls.at(-2).url).pathname, '/novel/player/multi_video_model/v1/');
  assert.equal(new URL(f.calls.at(-1).url).pathname, '/reading/bookapi/video_tab/video_model/v1/');
});

test('an empty route is reprobed with the same identity instead of registering again', async () => {
  let tabAttempts = 0;
  const f = fixture(() => {
    tabAttempts++;
    return tabAttempts === 1
      ? { status: 200, headers: {}, data: '' }
      : answer({ code: 0, data: { video_model_data: { [vid]: { video_model: model } } } });
  });
  assert.equal((await f.fetch()).url, media);
  assert.equal(f.registrations(), 1);
  assert.equal(f.resets(), 0);
  assert.equal(f.calls.length, 2);
});

test('business code 110001 rotates the anonymous identity and retries', async () => {
  let tabAttempts = 0;
  const f = fixture(() => {
    tabAttempts++;
    return tabAttempts === 1
      ? answer({ code: 110001 })
      : answer({ code: 0, data: { video_model_data: { [vid]: { video_model: model } } } });
  });
  assert.equal((await f.fetch()).url, media);
  assert.equal(f.registrations(), 2);
  assert.equal(f.calls.length, 2);
  assert.equal(f.resets(), 1);
});

test('a timeout is surfaced without immediately rotating the anonymous identity', async () => {
  const f = fixture(() => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); });
  await assert.rejects(f.fetch(), { code: 'ETIMEDOUT' });
  assert.equal(f.registrations(), 1);
  assert.equal(f.resets(), 0);
  assert.equal(f.calls.length, 1);
});

test('legacy revision 1 source policy cannot downgrade video_tab back to offline v5', async () => {
  const sourcePolicy = require('./source-policy');
  sourcePolicy.setPolicy({
    revision: 1,
    routes: [
      { id: 'preload_current', enabled: true, order: 10, auth: 'v5' },
      { id: 'video_tab', enabled: true, order: 20, auth: 'v5' },
    ],
  });
  try {
    const f = fixture(answer({ code: 0, data: { video_model_data: { [vid]: { video_model: model } } } }));
    assert.equal((await f.fetch()).url, media);
    assert.equal(f.calls.length, 1);
    const first = f.calls[0];
    assert.equal(new URL(first.url).pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.ok(first.headers['x-argus'], 'video_tab must keep player x-argus auth under revision 1 policy');
    assert.equal(first.headers['x-medusa'], undefined, 'video_tab must not be overwritten with offline v5 x-medusa');
  } finally {
    sourcePolicy.setPolicy(null);
  }
});

test('App episode list rotates anonymous identity on 110001 and reuses the healthy identity', async () => {
  const sid = '7700000000000000102';
  let seq = 0;
  let cached = null;
  let registrations = 0;
  let resets = 0;
  let detailCalls = 0;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./app-source'), 'utf8'), {
    module, Buffer, URL, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === './playback-device') return {
        async getPlaybackDevice() {
          if (!cached) {
            registrations++;
            cached = { device_id: `100000000000000${++seq}`, iid: `200000000000000${seq}`, cdid: `cdid-${seq}` };
          }
          return cached;
        },
        resetPlaybackDevice() { resets++; cached = null; },
      };
      if (name === 'axios') return async config => {
        if (new URL(config.url).pathname === '/novel/player/video_detail/v1/') {
          detailCalls++;
          if (detailCalls <= 2) {
            return { status: 200, headers: {}, data: JSON.stringify({ Code: 110001, Message: '未知异常', BaseResp: { StatusCode: 110001 } }) };
          }
          return {
            status: 200,
            headers: {},
            data: JSON.stringify({
              code: 0,
              data: {
                video_data: {
                  series_id: sid,
                  series_title: '轮换恢复测试剧',
                  episode_cnt: 1,
                  video_list: [{ vid: '7701643128951802999', vid_index: 1, title: '第一集' }],
                },
              },
            }),
          };
        }
        throw new Error(`unexpected request ${new URL(config.url).pathname}`);
      };
      return require(name.startsWith('.') ? path.join(__dirname, name) : name);
    },
  }, { filename: require.resolve('./app-source') });

  const first = await module.exports.fetchAppEpisodeList(sid);
  assert.equal(first.episodes.length, 1);
  assert.equal(registrations, 3);
  assert.equal(resets, 2);
  assert.equal(detailCalls, 3);

  const second = await module.exports.fetchAppEpisodeList(sid);
  assert.equal(second.episodes.length, 1);
  assert.equal(registrations, 3);
  assert.equal(resets, 2);
  assert.equal(detailCalls, 4);
});

test('App episode list does not rotate identity on non-110001 business rejection', async () => {
  const sid = '7700000000000000103';
  let resets = 0;
  let detailCalls = 0;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./app-source'), 'utf8'), {
    module, Buffer, URL, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      if (name === './playback-device') return {
        async getPlaybackDevice() { return identity; },
        resetPlaybackDevice() { resets++; },
      };
      if (name === 'axios') return async () => {
        detailCalls++;
        return { status: 200, headers: {}, data: JSON.stringify({ code: 40001, message: 'denied' }) };
      };
      return require(name.startsWith('.') ? path.join(__dirname, name) : name);
    },
  }, { filename: require.resolve('./app-source') });

  await assert.rejects(module.exports.fetchAppEpisodeList(sid), { code: 'BUSINESS_REJECTED', businessCode: 40001 });
  assert.equal(resets, 0);
  assert.equal(detailCalls, 1);
});
