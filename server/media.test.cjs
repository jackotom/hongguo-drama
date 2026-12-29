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

test('VA-API 8-bit direct hwdecode skips scale_vaapi with CQP default, 10-bit uses scale_vaapi, and 3-tier fallback works cleanly', async t => {
  const { runMerge, buildMergeVideoEncoderArgs } = require('../src/native/merge-runner');
  const { canUseHardwareFrames } = require('../src/native/merge-plan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-vaapi-merge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const executable = path.join(dir, 'fake-ffmpeg');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(executable, `#!/usr/bin/env node\nconst fs=require('fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); if(a.includes('h264_vaapi')) process.exit(1); const p=a.indexOf('-progress'); fs.writeFileSync(a[p-1], 'ok');\n`, { mode: 0o755 });
  const video8 = { codec_name: 'hevc', width: 320, height: 240, r_frame_rate: '25/1', time_base: '1/90000', pix_fmt: 'yuv420p' };
  const info8 = { codec: 'hevc', w: 320, h: 240, duration: 2, audio: false, video: video8, videoSignature: 'one', videoBitrate: 500000 };
  const task8 = { id: 'vaapi-8bit', output: path.join(dir, 'result8.mp4'), startTime: Date.now(), totalBytes: 100 };
  await runMerge({ task: task8, ordered: [{ path: '/input-a', vid_index: 1 }, { path: '/input-b', vid_index: 2 }], outDir: dir, ffmpegPath: executable, precheckedInfos: [info8, info8], compatible: true, pickEncoder: async () => 'h264_vaapi', update() {} });

  const calls8 = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const hwFull = calls8.find(args => args.includes('-hwaccel') && args.includes('vaapi'));
  assert.ok(hwFull, 'should attempt VA-API hwdecode + hwencode first');
  assert.equal(hwFull.some(arg => arg.includes('scale_vaapi')), false, '8-bit yuv420p must skip scale_vaapi for free iHD compatibility');
  assert.equal(hwFull[hwFull.indexOf('-quality') + 1], '4');
  assert.equal(hwFull[hwFull.indexOf('-rc_mode') + 1], 'CQP');
  assert.equal(hwFull[hwFull.indexOf('-qp') + 1], '22');
  assert.equal(hwFull.includes('-b:v'), false, 'CQP mode must not pass conflicting -b:v');
  const hwSwDecode = calls8.find(args => args.includes('-vaapi_device'));
  assert.ok(hwSwDecode && hwSwDecode.some(arg => arg.includes('format=nv12,hwupload')));
  assert.equal(task8.encoder, 'libx264');
  assert.match(task8.codecWarning, /硬件编码不可用/);

  const hw10Args = buildMergeVideoEncoderArgs('h264_vaapi', { fps: 30, videoBitrate: 4000000 }, true, { needsVaapiScale: true });
  assert.match(hw10Args[hw10Args.indexOf('-vf') + 1], /scale_vaapi=format=nv12:mode=hq$/);
  const video10 = { ...video8, pix_fmt: 'yuv420p10le' };
  assert.equal(canUseHardwareFrames([{ ...info8, video: video10 }], 'h264_vaapi'), true);

  const prevMode = process.env.HONGGUO_VAAPI_RC_MODE;
  try {
    process.env.HONGGUO_VAAPI_RC_MODE = 'VBR';
    const vbrArgs = buildMergeVideoEncoderArgs('h264_vaapi', { fps: 30, videoBitrate: 4000000 }, true);
    assert.equal(vbrArgs[vbrArgs.indexOf('-rc_mode') + 1], 'VBR');
    assert.equal(vbrArgs[vbrArgs.indexOf('-b:v') + 1], '4000000');
  } finally {
    if (prevMode === undefined) delete process.env.HONGGUO_VAAPI_RC_MODE;
    else process.env.HONGGUO_VAAPI_RC_MODE = prevMode;
  }
});

test('media.merge skips per-episode ffmpeg decode precheck and runs final decode verify once', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-precheck-fast-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ffmpegDecodes = [], ffprobeFiles = [];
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
          if (args.includes('-show_streams')) {
            const target = String(args.at(-1));
            ffprobeFiles.push(path.basename(target));
            cb(null, probePayload(target.endsWith('merged.mp4') ? 30 : 10), '');
          } else {
            ffmpegDecodes.push(path.basename(args[args.indexOf('-i') + 1]));
            cb(null, '', '');
          }
        },
      };
    }
    if (name === '../src/native/merge-runner') {
      const actual = req(name);
      return {
        ...actual,
        runMerge: async ({ task: job }) => {
          job.method = '无损快速合并';
          job.encoder = 'copy';
          fs.writeFileSync(job.output, 'merged-mp4');
        },
      };
    }
    return req(name);
  }, mod, mod.exports);

  const eps = [1, 2, 3].map(idx => {
    const epPath = path.join(dir, `ep${idx}.mp4`);
    fs.writeFileSync(epPath, `ep${idx}`);
    return { id: `${idx}${idx}${idx}${idx}${idx}${idx}${idx}${idx}-1111-1111-1111-111111111111`, type: 'download', status: 'completed', seriesId: '1', episodeIndex: idx, quality: '1080p', epPath };
  });
  const byId = new Map(eps.map(e => [e.id, e]));
  const store = {
    get: id => byId.get(id),
    directory: () => dir,
    output: item => byId.get(item.id)?.epPath || path.join(dir, 'merged.mp4'),
  };
  const mergeTask = { id: '99999999-9999-9999-9999-999999999999', type: 'merge', seriesId: '1', status: 'running', taskIds: eps.map(e => e.id), compatible: false };
  await mod.exports.merge(mergeTask, store, new AbortController().signal, () => {});
  assert.deepEqual(ffmpegDecodes, ['merged.mp4'], 'only final merged output should run ffmpeg decode verify');
  assert.equal(ffprobeFiles.length, 4, '3 episodes + 1 final output probed via ffprobe');
});

test('media.merge respects FFMPEG_PATH over /usr/bin/ffmpeg, cools down VA-API probe failures, and stops concurrent precheck early', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-merge-fixes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.resolve(__dirname, 'media.cjs');
  const req = createRequire(file);

  const probePayload = (w = 1080, h = 1920, duration = 10) => JSON.stringify({
    format: { duration: String(duration), size: '100000' },
    streams: [
      { codec_type: 'video', codec_name: 'hevc', width: w, height: h, r_frame_rate: '30/1', time_base: '1/90000', pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, channel_layout: 'stereo', time_base: '1/48000', extradata_hash: 'aa' },
    ],
  });

  // 1) FFMPEG_PATH takes precedence over /usr/bin/ffmpeg when MERGE_FFMPEG_PATH is unset.
  const prevMergeFfmpeg = process.env.MERGE_FFMPEG_PATH;
  const prevFfmpeg = process.env.FFMPEG_PATH;
  const prevVaapiDevice = process.env.HONGGUO_VAAPI_DEVICE;
  const fakeFfmpeg = path.join(dir, 'custom-ffmpeg');
  const fakeVaapi = path.join(dir, 'renderD128');
  fs.writeFileSync(fakeFfmpeg, '');
  fs.writeFileSync(fakeVaapi, '');
  let usedFfmpeg = '';
  let probeCalls = 0;

  try {
    delete process.env.MERGE_FFMPEG_PATH;
    process.env.FFMPEG_PATH = fakeFfmpeg;
    process.env.HONGGUO_VAAPI_DEVICE = fakeVaapi;

    const mod = { exports: {} };
    new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(name => {
      if (name === 'node:child_process') {
        return {
          execFile: (_exe, args, _opts, cb) => {
            if (args.includes('-show_streams')) {
              const target = String(args.at(-1));
              cb(null, probePayload(1080, 1920, target.includes('merged') ? 20 : 10), '');
            } else {
              cb(null, '', '');
            }
          },
        };
      }
      if (name === '../src/native/hardware-encoder') {
        return {
          pickHardwareEncoder: async () => {
            probeCalls += 1;
            return null;
          },
        };
      }
      if (name === '../src/native/merge-runner') {
        const actual = req(name);
        return {
          ...actual,
          runMerge: async ({ task: job, ffmpegPath, pickEncoder }) => {
            usedFfmpeg = ffmpegPath;
            await pickEncoder(ffmpegPath);
            job.method = '统一视频编码';
            job.encoder = 'libx264';
            fs.writeFileSync(job.output, 'merged-mp4');
          },
        };
      }
      return req(name);
    }, mod, mod.exports);

    const eps = [1, 2].map(idx => {
      const epPath = path.join(dir, `p${idx}.mp4`);
      fs.writeFileSync(epPath, `p${idx}`);
      return { id: `1000000${idx}-1111-1111-1111-111111111111`, type: 'download', status: 'completed', seriesId: '1', episodeIndex: idx, quality: '1080p', epPath };
    });
    const byId = new Map(eps.map(e => [e.id, e]));
    let outIndex = 0;
    const store = {
      get: id => byId.get(id),
      directory: () => dir,
      output: item => byId.get(item.id)?.epPath || path.join(dir, `merged-${outIndex}.mp4`),
    };
    await mod.exports.merge({ id: 'aaaaaaaa-1111-1111-1111-111111111111', type: 'merge', seriesId: '1', status: 'running', taskIds: eps.map(e => e.id), compatible: true }, store, new AbortController().signal, () => {});
    assert.equal(usedFfmpeg, fakeFfmpeg, 'FFMPEG_PATH must win over /usr/bin/ffmpeg');
    assert.equal(probeCalls, 1);

    // 2) Second merge within cooldown window must reuse cached libx264 without re-probing VA-API.
    outIndex += 1;
    await mod.exports.merge({ id: 'bbbbbbbb-1111-1111-1111-111111111111', type: 'merge', seriesId: '1', status: 'running', taskIds: eps.map(e => e.id), compatible: true }, store, new AbortController().signal, () => {});
    assert.equal(probeCalls, 1, 'VA-API probe failure should be cooled down to avoid repeating 15s waits');

    // 3) Early-stop concurrent precheck when an episode fails quality check.
    const probed = [];
    const failMod = { exports: {} };
    new Function('require', 'module', 'exports', fs.readFileSync(file, 'utf8'))(name => {
      if (name === 'node:child_process') {
        return {
          execFile: (_exe, args, opts, cb) => {
            const target = path.basename(String(args.at(-1)));
            probed.push(target);
            if (target === 'q1.mp4') {
              setImmediate(() => cb(null, probePayload(480, 854, 10), ''));
              return;
            }
            const timer = setTimeout(() => cb(null, probePayload(1080, 1920, 10), ''), 200);
            opts?.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              cb(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }), '', '');
            }, { once: true });
          },
        };
      }
      return req(name);
    }, failMod, failMod.exports);

    const many = Array.from({ length: 12 }, (_, i) => {
      const idx = i + 1;
      const epPath = path.join(dir, `q${idx}.mp4`);
      fs.writeFileSync(epPath, `q${idx}`);
      return { id: `${String(idx).padStart(8, '0')}-2222-2222-2222-222222222222`, type: 'download', status: 'completed', seriesId: '1', episodeIndex: idx, quality: '1080p', epPath };
    });
    const manyById = new Map(many.map(e => [e.id, e]));
    const manyStore = {
      get: id => manyById.get(id),
      directory: () => dir,
      output: item => manyById.get(item.id)?.epPath || path.join(dir, 'should-not-exist.mp4'),
    };
    await assert.rejects(
      failMod.exports.merge({ id: 'cccccccc-2222-2222-2222-222222222222', type: 'merge', seriesId: '1', status: 'running', taskIds: many.map(e => e.id), compatible: false }, manyStore, new AbortController().signal, () => {}),
      /不满足 1080p/
    );
    assert.ok(probed.length <= 4, `expected early stop within initial batch of 4, got ${probed.length}: ${probed.join(',')}`);
  } finally {
    if (prevMergeFfmpeg === undefined) delete process.env.MERGE_FFMPEG_PATH;
    else process.env.MERGE_FFMPEG_PATH = prevMergeFfmpeg;
    if (prevFfmpeg === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prevFfmpeg;
    if (prevVaapiDevice === undefined) delete process.env.HONGGUO_VAAPI_DEVICE;
    else process.env.HONGGUO_VAAPI_DEVICE = prevVaapiDevice;
  }
});
