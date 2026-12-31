// Opt-in, offline check: node scripts/test-group-movie.cjs part1.mp4 part2.mp4 [...]
// Use authorized, H.264/AAC clips with matching video configuration and
// different MP4 timescales, for example 30 fps (15360) and 24 fps (12288).
// No playback device, network requests, or changes to the source files.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildMovie } = require('../src/native/group-movie');

const tools = { ffmpeg: process.env.FFMPEG || 'ffmpeg', probe: process.env.FFPROBE || 'ffprobe' };
function inspect(file) {
  return JSON.parse(execFileSync(tools.probe, ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
    '-show_entries', 'stream=codec_type,time_base,start_time,duration,nb_frames', '-of', 'json', file])).streams;
}

(async () => {
  const files = process.argv.slice(2).map(file => path.resolve(file));
  assert(files.length >= 2 && files.length <= 24, 'supply 2–24 local MP4 files');
  const tracks = files.map(file => inspect(file).find(s => s.codec_type === 'video'));
  assert(new Set(tracks.map(track => track.time_base)).size > 1, 'supply more than one video timebase');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'test-group-'));
  try {
    const { output, clips } = await buildMovie(files, dir, tools, new AbortController().signal);
    assert.equal(clips.length, files.length);
    const streams = inspect(output);
    const video = streams.find(s => s.codec_type === 'video');
    const audio = streams.find(s => s.codec_type === 'audio');
    assert.equal(Number(video.nb_frames), tracks.reduce((sum, track) => sum + Number(track.nb_frames), 0));
    assert(Math.abs(Number(video.start_time) - Number(audio.start_time)) < .002);
    assert(Math.abs(Number(video.duration) - Number(audio.duration)) < .002);
    for (const clip of clips.slice(1)) {
      // Decode from before the edit to include AAC overlap, then trim at
      // exact sample positions on the joined clock. No clicks at the cut.
      const center = Math.round(clip.start * 44100);
      const audioData = execFileSync(tools.ffmpeg, ['-nostdin', '-loglevel', 'error', '-i', output, '-map', '0:a:0',
        '-af', 'atrim=start_sample=' + (center - 1) + ':end_sample=' + (center + 1), '-f', 'f32le', '-']);
      assert.equal(audioData.length, 16);
      for (let i = 0; i < 16; i += 4) assert(Math.abs(audioData.readFloatLE(i)) < .01, 'loud sample at cut');
    }
    assert.deepEqual(await fs.readdir(dir), ['group.mp4']);
    console.log('PASS mixed clocks, frame count, A/V alignment, quiet cuts, private input cleanup');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
