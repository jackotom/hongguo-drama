const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DOWNLOAD_CODEC_OPTIONS,
  normalizeDownloadCodec,
  normalizeVideoCodecName,
  downloadCodecMatches,
  downloadCodecLabel,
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
