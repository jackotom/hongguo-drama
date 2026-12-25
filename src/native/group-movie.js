// Short-lived MP4 for a run of compatible episodes. The caller resolves all
// paths from trusted media grants. Never accept a path or ffconcat file over IPC.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

async function inspect(file, tools, signal) {
  const { stdout } = await run(tools.probe, [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-show_entries',
    'stream=codec_type,codec_name,width,height,time_base,start_time,duration,extradata_hash',
    '-show_data_hash', 'sha256', '-of', 'json', file,
  ], { signal, windowsHide: true, timeout: 12000 });
  const streams = JSON.parse(stdout).streams;
  const video = streams.find(s => s.codec_type === 'video');
  const audio = streams.find(s => s.codec_type === 'audio');
  if (video?.codec_name !== 'h264' || !video.extradata_hash || !audio
      || !(Number(video.duration) > .1 && Number(video.duration) < 3600)
      || !(Math.abs(Number(video.start_time)) < .05 && Math.abs(Number(audio.start_time)) < .05)
      || !(Math.abs(Number(video.duration) - Number(audio.duration)) < .25)) {
    throw new Error('incompatible group streams');
  }
  const scale = Number(/^1\/(\d+)$/.exec(video.time_base)?.[1]);
  if (!Number.isSafeInteger(scale) || scale < 1000 || scale > 1e9) throw new Error('unsupported video timescale');
  return { duration: Number(video.duration), scale, signature: [video.width, video.height, video.extradata_hash].join('/') };
}

async function buildMovie(files, dir, tools, signal) {
  if (files.length < 2 || files.length > 24) throw new Error('invalid run');
  const clips = [], video = ['ffconcat version 1.0'], inputs = [], filters = [], aliases = [];
  const output = path.join(dir, 'group.mp4');
  const space = await fs.statfs(dir);
  let total = 0, bytes = 0, signature, scale;
  for (const [i, original] of files.entries()) {
    signal.throwIfAborted();
    const stat = await fs.lstat(original);
    if (!stat.isFile()) throw new Error('not a regular file');
    bytes += stat.size;
    if (bytes > 2 * 1024 ** 3 || bytes * 2.25 + 768 * 1024 ** 2 > space.bavail * space.bsize) throw new Error('group disk budget');
    // Private aliases keep the input alive during LRU eviction. Only fixed,
    // generated names are present in the concat manifest.
    const name = 'part-' + i + '.mp4';
    const file = path.join(dir, name);
    await fs.copyFile(original, file, fs.constants.COPYFILE_FICLONE);
    const info = await inspect(file, tools, signal);
    if (signature && info.signature !== signature) throw new Error('video configuration changed');
    signature = info.signature;
    const duration = info.duration;
    clips.push({ start: total, duration });
    total += duration;
    // concat interprets all video packet timestamps in the first track's
    // timebase. A 30 -> 24 fps switch can change 1/15360 to 1/12288 with the
    // same SPS/PPS. Rescale those timestamps without dropping/creating frames.
    scale ||= info.scale;
    let source = name;
    if (info.scale !== scale) {
      source = 'clock-' + i + '.mp4';
      await run(tools.ffmpeg, ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
        '-f', 'mov', '-i', name, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy',
        '-video_track_timescale', String(scale), '-map_metadata', '-1', '-map_chapters', '-1', source],
      { cwd: dir, signal, timeout: 30000, windowsHide: true });
      const normalized = await inspect(path.join(dir, source), tools, signal);
      if (normalized.scale !== scale || normalized.signature !== signature || Math.abs(normalized.duration - duration) > .002) {
        throw new Error('rescale failed');
      }
      await fs.unlink(file);
    }
    aliases.push(source);
    video.push('file ' + source, 'duration ' + duration.toFixed(6));
    inputs.push('-protocol_whitelist', 'file', '-f', 'mov', '-i', source);
    // Decode each track separately to honor its own AAC priming. Align to the
    // video clock, keeping both sides of a cut at zero without overlapping speech.
    const samples = Math.round(total * 44100) - Math.round(clips[i].start * 44100);
    // A 10 ms raised-cosine ramp and 2 ms at zero on each side avoid
    // truncating speech at full scale and leave room for AAC pre-echo.
    filters.push('[' + (i + 1) + ':a:0]aresample=44100,aformat=channel_layouts=stereo,' +
      'apad=whole_len=' + samples + ',atrim=end_sample=' + samples + ',asetpts=N/SR/TB,' +
      'afade=t=in:ss=88:ns=441:curve=hsin,afade=t=out:ss=' + (samples - 529) + ':ns=441:curve=hsin[a' + i + ']');
  }
  filters.push(clips.map((_, i) => '[a' + i + ']').join('') + 'concat=n=' + clips.length + ':v=0:a=1[sound]');
  await fs.writeFile(path.join(dir, 'input.ffconcat'), video.join('\n') + '\n', { mode: 0o600 });
  await run(tools.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file',
    '-copyts', '-f', 'concat', '-safe', '1', '-i', 'input.ffconcat', ...inputs, '-filter_complex_threads', '1',
    '-filter_complex', filters.join(';'), '-map', '0:v:0', '-map', '[sound]', '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '160k', '-threads:a', '1', '-map_metadata', '-1', '-map_chapters', '-1', 'group.mp4'],
  { cwd: dir, signal, timeout: 150000, windowsHide: true });
  const result = await inspect(output, tools, signal);
  if (Math.abs(result.duration - total) > .01) throw new Error('unexpected group duration');
  for (const name of [...aliases, 'input.ffconcat']) await fs.unlink(path.join(dir, name));
  return { output, clips };
}

module.exports = { buildMovie };
