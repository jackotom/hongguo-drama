// Resolve one playable real episode through the packaged Windows SDK helper.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.argv[2] || path.join(root,
  'build/sdk-playback/win32-x64/hongguo-sdk-playback.exe'));

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert(fs.statSync(executable).isFile());
  const native = require('../src/native/hongguo');
  const seriesId = process.env.HONGGUO_SDK_ACCEPTANCE_SERIES_ID || '7690112243203050521';
  const series = await native.fetchEpisodeList(seriesId);
  const episodes = series.episodes.filter(item => !item.locked).slice(0, 3);
  assert(episodes.length, 'No unlocked real episode for Windows SDK verification');
  const failures = [];
  for (const episode of episodes) {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-sdk-verify-'));
    try {
      const contentType = ['1001', '1004'].includes(String(episode.content_type || series.content_type))
        ? String(episode.content_type || series.content_type) : '1004';
      const args = ['--video', String(episode.vid), '--cache', cache];
      if (contentType !== '1004') args.push('--content-type', contentType);
      const result = spawnSync(executable, args, {
        encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      });
      let payload;
      try { payload = JSON.parse(result.stdout); } catch {}
      if (result.status === 0 && payload?.ok === true && payload.model && typeof payload.userAgent === 'string') {
        console.log(JSON.stringify({
          passed: true, seriesId: String(series.series_id), episode: episode.vid_index,
          vid: String(episode.vid), contentType, hasVideoList: !!payload.model.video_list,
        }));
        return;
      }
      failures.push({
        seriesId: String(series.series_id), episode: episode.vid_index, contentType,
        status: result.status, signal: result.signal || null, stage: payload?.stage || '',
        error: payload?.error || String(result.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
      });
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  }
  throw new Error(JSON.stringify(failures));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
