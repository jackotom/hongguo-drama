const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const axios = require('axios');
const { loadNative, info } = require('../src/native/hongguo-cancellation-fixture.cjs');

const task = { seriesId: '1', vid: '11', episodeIndex: 1, quality: '1080p' };
const detail = { series_id: '1', total: 1, episodes: [{ vid: '11', vid_index: 1 }] };

function loadMediaWithRealFs(native) {
  const file = path.resolve(__dirname, 'media.cjs'), req = createRequire(file), module = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(name => {
    if (name === '../src/native/hongguo') return native;
    return req(name);
  }, module, module.exports);
  return module.exports;
}

test('Docker non-2xx source response destroys the leaked stream and rethrows the original error', async t => {
  const native = loadNative({ appFetch: () => assert.fail('no app lookup') });
  native.fetchEpisodeList = async () => detail;
  native.fetchPlayUrlSingle = async () => info('ok');
  const media = loadMediaWithRealFs(native);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-media-stream-'));
  const store = { output: () => path.join(directory, 'missing.mp4'), directory: () => directory };
  const stream = { destroyed: false, destroy() { this.destroyed = true; } };
  t.mock.method(axios, 'get', async () => { throw Object.assign(new Error('Request failed with status code 404'), { response: { data: stream } }); });
  await assert.rejects(media.download(task, store, new AbortController().signal, () => {}), /status code 404/);
  assert.equal(stream.destroyed, true);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('media.defaultMergeCompatible reads env flag and media.merge forwards compatible mode and progress details', async () => {
  const prevCompat = process.env.HONGGUO_MERGE_COMPATIBLE;
  const prevHw = process.env.HONGGUO_MERGE_HWACCEL;
  process.env.HONGGUO_MERGE_HWACCEL = '0';
  const mergeCalls = [];
  const probePayload = (duration) => JSON.stringify({
    format: { duration: String(duration), size: '100000' },
    streams: [
      { codec_type: 'video', codec_name: 'hevc', width: 1080, height: 1920, r_frame_rate: '30/1', time_base: '1/90000', pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, channel_layout: 'stereo', time_base: '1/48000', extradata_hash: 'aa' },
    ],
  });
  const file = path.resolve(__dirname, 'media.cjs');
  const req = createRequire(file);
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(name => {
    if (name === 'node:child_process') {
      return {
        execFile: (_exe, args, _opts, cb) => {
          const out = args.includes('-show_streams')
            ? probePayload(String(args.at(-1)).endsWith('merged.mp4') ? 20 : 10)
            : '';
          cb(null, out, '');
        },
      };
    }
    if (name === '../src/native/merge-runner') {
      const actual = req(name);
      return {
        ...actual,
        runMerge: async ({ task: job, compatible, update }) => {
          mergeCalls.push(compatible);
          job.method = compatible ? '统一视频编码' : '无损快速合并';
          job.encoder = compatible ? 'libx264' : 'copy';
          job.decoder = 'software';
          job.stageText = compatible ? '统一视频编码' : '写入合并文件';
          job.speed = 12.5;
          job.etaSeconds = 4;
          job.progress = 50;
          update();
          fs.writeFileSync(job.output, 'merged-mp4');
        },
      };
    }
    return req(name);
  }, mod, mod.exports);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-media-merge-'));
  try {
    delete process.env.HONGGUO_MERGE_COMPATIBLE;
    assert.equal(mod.exports.defaultMergeCompatible(), false);
    process.env.HONGGUO_MERGE_COMPATIBLE = '1';
    assert.equal(mod.exports.defaultMergeCompatible(), true);

    const ep1 = { id: '11111111-1111-1111-1111-111111111111', type: 'download', status: 'completed', seriesId: '1', episodeIndex: 1, quality: 'auto' };
    const ep2 = { id: '22222222-2222-2222-2222-222222222222', type: 'download', status: 'completed', seriesId: '1', episodeIndex: 2, quality: 'auto' };
    const f1 = path.join(dir, 'ep1.mp4');
    const f2 = path.join(dir, 'ep2.mp4');
    fs.writeFileSync(f1, 'ep1');
    fs.writeFileSync(f2, 'ep2');
    const byId = new Map([[ep1.id, ep1], [ep2.id, ep2]]);
    const store = {
      get: id => byId.get(id),
      directory: () => dir,
      output: item => item.id === ep1.id ? f1 : item.id === ep2.id ? f2 : path.join(dir, `merged-${item.compatible ? 'compat' : 'fast'}.mp4`),
    };

    for (const compatible of [false, true]) {
      const mergeTask = { id: `33333333-3333-3333-3333-33333333333${compatible ? '1' : '0'}`, type: 'merge', seriesId: '1', status: 'running', taskIds: [ep1.id, ep2.id], compatible };
      const updates = [];
      await mod.exports.merge(mergeTask, store, new AbortController().signal, (progress, details) => updates.push({ progress, details }));
      assert.equal(updates.length, 1);
      assert.equal(updates[0].progress, 50);
      assert.equal(updates[0].details.mergeMethod, compatible ? '统一视频编码' : '无损快速合并');
      assert.equal(updates[0].details.mergeEncoder, compatible ? 'libx264' : 'copy');
      assert.equal(updates[0].details.mergeSpeed, 12.5);
      assert.equal(updates[0].details.mergeEtaSeconds, 4);
      assert.equal(mergeTask.mergeMethod, compatible ? '统一视频编码' : '无损快速合并');
      assert.equal(mergeTask.mergeEncoder, compatible ? 'libx264' : 'copy');
      assert.equal(mergeTask.mergeStage, '合并完成');
    }
    assert.deepEqual(mergeCalls, [false, true]);
  } finally {
    if (prevCompat === undefined) delete process.env.HONGGUO_MERGE_COMPATIBLE;
    else process.env.HONGGUO_MERGE_COMPATIBLE = prevCompat;
    if (prevHw === undefined) delete process.env.HONGGUO_MERGE_HWACCEL;
    else process.env.HONGGUO_MERGE_HWACCEL = prevHw;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('media.merge does not poison hardware encoder cache on bad single input and skips final overwrite when cancelled', async () => {
  const prevHw = process.env.HONGGUO_MERGE_HWACCEL;
  delete process.env.HONGGUO_MERGE_HWACCEL;
  let probeAttempt = 0;
  const pickedEncoders = [];
  const probePayload = (duration) => JSON.stringify({
    format: { duration: String(duration), size: '100000' },
    streams: [
      { codec_type: 'video', codec_name: 'hevc', width: 1080, height: 1920, r_frame_rate: '30/1', time_base: '1/90000', pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, channel_layout: 'stereo', time_base: '1/48000', extradata_hash: 'aa' },
    ],
  });
  const file = path.resolve(__dirname, 'media.cjs');
  const req = createRequire(file);
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(name => {
    if (name === 'node:child_process') {
      return {
        execFile: (_exe, args, _opts, cb) => {
          const out = args.includes('-show_streams')
            ? probePayload(String(args.at(-1)).endsWith('merged.mp4') ? 20 : 10)
            : '';
          cb(null, out, '');
        },
      };
    }
    if (name === '../src/native/hardware-encoder') {
      return {
        pickHardwareEncoder: async () => {
          probeAttempt++;
          if (probeAttempt === 1) throw Object.assign(new Error('bad input'), { code: 'HARDWARE_PROBE_INPUT_FAILED' });
          return { encoder: 'h264_vaapi' };
        },
      };
    }
    if (name === '../src/native/merge-runner') {
      const actual = req(name);
      return {
        ...actual,
        runMerge: async ({ task: job, pickEncoder }) => {
          pickedEncoders.push(await pickEncoder('/usr/local/bin/ffmpeg', job));
          job.method = '统一视频编码';
          job.encoder = pickedEncoders.at(-1);
          fs.writeFileSync(job.output, 'merged-mp4');
        },
      };
    }
    return req(name);
  }, mod, mod.exports);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-media-hw-'));
  try {
    const ep1 = { id: '11111111-1111-1111-1111-111111111111', type: 'download', status: 'completed', seriesId: '1', episodeIndex: 1, quality: 'auto' };
    const ep2 = { id: '22222222-2222-2222-2222-222222222222', type: 'download', status: 'completed', seriesId: '1', episodeIndex: 2, quality: 'auto' };
    const f1 = path.join(dir, 'ep1.mp4'), f2 = path.join(dir, 'ep2.mp4');
    fs.writeFileSync(f1, 'ep1'); fs.writeFileSync(f2, 'ep2');
    const byId = new Map([[ep1.id, ep1], [ep2.id, ep2]]);
    let outSeq = 0;
    const store = {
      get: id => byId.get(id),
      directory: () => dir,
      output: item => item.id === ep1.id ? f1 : item.id === ep2.id ? f2 : path.join(dir, `merged-${item.id}.mp4`),
    };
    const task1 = { id: '44444444-4444-4444-4444-444444444441', type: 'merge', seriesId: '1', status: 'running', taskIds: [ep1.id, ep2.id], compatible: true };
    const task2 = { id: '44444444-4444-4444-4444-444444444442', type: 'merge', seriesId: '1', status: 'cancelled', taskIds: [ep1.id, ep2.id], compatible: true };
    await mod.exports.merge(task1, store, new AbortController().signal, () => {});
    await mod.exports.merge(task2, store, new AbortController().signal, () => {});
    assert.deepEqual(pickedEncoders, ['libx264', 'h264_vaapi']);
    assert.equal(task1.mergeStage, '合并完成');
    assert.equal(task2.mergeStage, undefined);
  } finally {
    if (prevHw === undefined) delete process.env.HONGGUO_MERGE_HWACCEL;
    else process.env.HONGGUO_MERGE_HWACCEL = prevHw;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
