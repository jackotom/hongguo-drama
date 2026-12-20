const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DOWNLOAD_CODEC_OPTIONS,
  normalizeDownloadCodec,
  normalizeMaxConcurrentTranscodes,
  getMaxConcurrentTranscodes,
  getActiveTranscodeCount,
  setMaxConcurrentTranscodes,
  acquireTranscodeSlot,
  normalizeVideoCodecName,
  downloadCodecMatches,
  downloadCodecLabel,
  hasHevcEncoder,
  resolveEncoders,
  _clearEncoderListCache,
} = require('./download-codec');
const { resolveAppPlayModel } = require('./app-source');

test('download codec normalization and matching', () => {
  assert.deepEqual(DOWNLOAD_CODEC_OPTIONS, ['h264', 'hevc', 'auto']);
  assert.equal(normalizeDownloadCodec(undefined), 'h264');
  assert.equal(normalizeDownloadCodec(''), 'h264');
  assert.equal(normalizeDownloadCodec('H264'), 'h264');
  assert.equal(normalizeDownloadCodec('hevc'), 'hevc');
  assert.equal(normalizeDownloadCodec('auto'), 'auto');
  assert.throws(() => normalizeDownloadCodec('vp9'), /下载编码设置无效/);

  assert.equal(normalizeVideoCodecName('avc1'), 'h264');
  assert.equal(normalizeVideoCodecName('bytevc1'), 'hevc');
  assert.equal(normalizeVideoCodecName('h265'), 'hevc');

  assert.equal(downloadCodecMatches('h264', 'h264'), true);
  assert.equal(downloadCodecMatches('hevc', 'h264'), false);
  assert.equal(downloadCodecMatches('hevc', 'hevc'), true);
  assert.equal(downloadCodecMatches('h264', 'hevc'), false);
  assert.equal(downloadCodecMatches('hevc', 'auto'), true);
  assert.equal(downloadCodecMatches('h264', 'auto'), true);
  assert.equal(downloadCodecLabel('h264'), 'H.264');
  assert.equal(downloadCodecLabel('hevc'), 'HEVC');
});

test('resolveAppPlayModel respects preferCodec within same resolution without dropping quality', async () => {
  const model = {
    video_id: 'v1',
    video_duration: 60,
    video_list: {
      video_1: {
        codec_type: 'h264',
        definition: '1080p',
        vwidth: 1080,
        vheight: 1920,
        bitrate: 1800000,
        main_url: 'https://v1.douyinvod.com/ep1-1080-h264.mp4',
        encrypt: false,
      },
      video_2: {
        codec_type: 'hevc',
        definition: '1080p',
        vwidth: 1080,
        vheight: 1920,
        bitrate: 1600000,
        main_url: 'https://v1.douyinvod.com/ep1-1080-hevc.mp4',
        encrypt: false,
      },
      video_3: {
        codec_type: 'hevc',
        definition: '720p',
        vwidth: 720,
        vheight: 1280,
        bitrate: 900000,
        main_url: 'https://v1.douyinvod.com/ep1-720-hevc.mp4',
        encrypt: false,
      },
    },
  };

  const defaultPick = await resolveAppPlayModel(model, '101', { quality: 'auto' }, Date.now() + 5000);
  assert.equal(defaultPick.codec, 'h264');
  assert.match(defaultPick.url, /1080-h264/);

  const hevcPick = await resolveAppPlayModel(model, '101', { quality: 'auto', preferCodec: 'hevc' }, Date.now() + 5000);
  assert.equal(hevcPick.codec, 'hevc');
  assert.match(hevcPick.url, /1080-hevc/);

  // Even when preferCodec is hevc, never downgrade 1080p H.264 to 720p HEVC.
  const only1080H264 = {
    ...model,
    video_list: { video_1: model.video_list.video_1, video_3: model.video_list.video_3 },
  };
  const noDowngrade = await resolveAppPlayModel(only1080H264, '101', { quality: 'auto', preferCodec: 'hevc' }, Date.now() + 5000);
  assert.equal(noDowngrade.codec, 'h264');
  assert.equal(noDowngrade.width, 1080);
});

test('max concurrent transcode slots enforce limit and drain immediately when increased', async () => {
  assert.equal(normalizeMaxConcurrentTranscodes(undefined), 1);
  assert.equal(normalizeMaxConcurrentTranscodes(0), 1);
  assert.equal(normalizeMaxConcurrentTranscodes(99), 1);
  assert.equal(normalizeMaxConcurrentTranscodes(4), 4);
  assert.equal(normalizeMaxConcurrentTranscodes('6'), 6);

  setMaxConcurrentTranscodes(2);
  assert.equal(getMaxConcurrentTranscodes(), 2);

  const release1 = await acquireTranscodeSlot();
  const release2 = await acquireTranscodeSlot();
  assert.equal(getActiveTranscodeCount(), 2);

  let acquired3 = false;
  const slot3Promise = acquireTranscodeSlot().then(rel => {
    acquired3 = true;
    return rel;
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(acquired3, false, 'third transcode waits while limit is 2');

  // Raising concurrency to 3 should wake the waiting slot immediately.
  setMaxConcurrentTranscodes(3);
  const release3 = await slot3Promise;
  assert.equal(acquired3, true);
  assert.equal(getActiveTranscodeCount(), 3);

  release1();
  release1(); // idempotent release
  release2();
  release3();
  assert.equal(getActiveTranscodeCount(), 0);
  setMaxConcurrentTranscodes(1);
});

test('hasHevcEncoder and resolveEncoders report clear error when ffmpeg lacks HEVC encoders', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-ffmpeg-probe-'));
  const fakeFfmpeg = path.join(dir, 'fake-ffmpeg.sh');
  try {
    fs.writeFileSync(fakeFfmpeg, '#!/bin/sh\necho " V..... libx264              libx264 H.264 / AVC"\necho " V..... h264_nvenc           NVIDIA NVENC H.264"\n', { mode: 0o755 });
    _clearEncoderListCache();
    assert.equal(await hasHevcEncoder(fakeFfmpeg, { platform: 'win32' }), false);
    await assert.rejects(
      () => resolveEncoders({ executable: fakeFfmpeg, input: '/tmp/a.mp4', targetCodec: 'hevc', fastConversion: false, platform: 'win32' }),
      (err) => err?.code === 'DOWNLOAD_CODEC_UNSUPPORTED' && /不含 HEVC/.test(err.message),
    );

    const fakeHevcFfmpeg = path.join(dir, 'fake-hevc-ffmpeg.sh');
    fs.writeFileSync(fakeHevcFfmpeg, '#!/bin/sh\necho " V..... libx264              H.264"\necho " V..... hevc_videotoolbox    VideoToolbox H.265"\n', { mode: 0o755 });
    assert.equal(await hasHevcEncoder(fakeHevcFfmpeg, { platform: 'darwin' }), true);
    const encoders = await resolveEncoders({ executable: fakeHevcFfmpeg, input: '/tmp/a.mp4', targetCodec: 'hevc', fastConversion: false, platform: 'darwin' });
    assert.deepEqual(encoders, ['hevc_videotoolbox']);
  } finally {
    _clearEncoderListCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
