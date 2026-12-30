const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { buildMergePlan, canUseHardwareFrames } = require('./merge-plan');
const { localMediaEnv } = require('./child-env');
const { hardwareEncoderInputArgs } = require('./hardware-encoder');

function buildMergeVideoEncoderArgs(encoder, plan, hardwareFrames, { needsVaapiScale = false } = {}) {
  const vf = encoder === 'h264_vaapi' && hardwareFrames
    ? `fps=${plan.fps},settb=1/90000,setpts=PTS-STARTPTS${needsVaapiScale ? ',scale_vaapi=format=nv12:mode=hq' : ''}`
    : `setsar=1,fps=${plan.fps},settb=1/90000,setpts=PTS-STARTPTS${encoder === 'h264_vaapi' ? ',format=nv12,hwupload' : ''}`;
  const args = ['-vf', vf, '-c:v', encoder];
  let usesConstantQuality = false;
  if (encoder === 'libx264') {
    const swThreads = Math.min(8, Math.max(4, Math.floor((os.cpus?.()?.length || 4) / 2)));
    args.push('-preset', 'veryfast', '-threads', String(swThreads));
  } else if (encoder === 'h264_vaapi') {
    const parsedQuality = Number.parseInt(process.env?.HONGGUO_VAAPI_QUALITY || '4', 10);
    const vaapiQuality = Number.isInteger(parsedQuality) && parsedQuality >= 1 && parsedQuality <= 7 ? parsedQuality : 4;
    const rcMode = String(process.env?.HONGGUO_VAAPI_RC_MODE || 'CQP').trim().toUpperCase();
    args.push('-quality', String(vaapiQuality), '-async_depth', '4');
    if (rcMode !== 'VBR') {
      const parsedQp = Number.parseInt(process.env?.HONGGUO_VAAPI_QP || '22', 10);
      const qp = Number.isInteger(parsedQp) && parsedQp >= 14 && parsedQp <= 30 ? parsedQp : 22;
      args.push('-rc_mode', 'CQP', '-qp', String(qp));
      usesConstantQuality = true;
    } else {
      args.push('-rc_mode', 'VBR');
    }
  } else if (encoder === 'h264_nvenc') {
    args.push('-preset', 'p4');
  } else if (encoder === 'h264_amf') {
    args.push('-quality', 'speed');
  } else if (encoder === 'h264_qsv') {
    args.push('-preset', 'veryfast');
  }
  if (!usesConstantQuality) {
    args.push('-b:v', String(plan.videoBitrate), '-maxrate', String(plan.videoBitrate * 1.5), '-bufsize', String(plan.videoBitrate * 3));
  }
  if (encoder !== 'libopenh264') args.push('-profile:v', 'high');
  if (!hardwareFrames && encoder !== 'h264_vaapi') {
    args.push('-pix_fmt', encoder === 'h264_qsv' ? 'nv12' : 'yuv420p');
  }
  if (encoder !== 'h264_mf') args.push('-bf', '0');
  args.push('-g', String(Math.round(plan.fps * 2)));
  return args;
}

const MERGE_OWNER_FILE = '.hongguo-merge-owner';
const MERGE_OWNER_PATTERN = /^hongguo-merge-v1:[A-Za-z0-9_-]{1,128}\n$/;
const mergeOwner = value => `hongguo-merge-v1:${String(value || randomUUID()).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 128) || 'unknown'}\n`;

async function createMergeTemporary(outDir, owner) {
  const temporary = await fs.promises.mkdtemp(path.join(outDir, '.merge-'));
  try {
    await fs.promises.writeFile(path.join(temporary, MERGE_OWNER_FILE), mergeOwner(owner), { flag: 'wx', mode: 0o600 });
    return temporary;
  } catch (error) {
    await fs.promises.rm(temporary, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    throw error;
  }
}

async function hasMergeOwner(temporary) {
  try {
    const marker = path.join(temporary, MERGE_OWNER_FILE);
    const stat = await fs.promises.lstat(marker);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 160) return false;
    return MERGE_OWNER_PATTERN.test(await fs.promises.readFile(marker, 'utf8'));
  } catch { return false; }
}

function publishMergedOutput(source, destination) {
  try { fs.linkSync(source, destination); }
  catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'ENOSYS'].includes(error.code)) throw error;
    // FAT/exFAT cannot hard-link. COPYFILE_EXCL refuses existing files; Node removes an incomplete destination on copy failure.
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  }
}

async function publishMergedOutputAsync(source, destination) {
  try { await fs.promises.link(source, destination); }
  catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'ENOSYS'].includes(error.code)) throw error;
    await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
  }
}

function stopMergeChildren(task) {
  for (const child of new Set([task.child, ...(task.children || [])].filter(Boolean))) {
    try { child.kill('SIGTERM'); } catch (_) {}
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 2000);
    child.once('close', () => clearTimeout(timer));
  }
}

async function cleanupMergeTemps(directories) {
  for (const directory of directories) {
    let entries;
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\.merge-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
      const temporary = path.join(directory, entry.name);
      if (!await hasMergeOwner(temporary)) continue;
      const children = await fs.promises.readdir(temporary, { withFileTypes: true });
      // Only remove our flat work files, never unrelated folders or symbolic links.
      if (children.some(child => !child.isFile()
        || (child.name !== MERGE_OWNER_FILE && !/^(?:\d+\.(?:mp4|ts)|list\.ffconcat|output\.mp4)$/.test(child.name)))) continue;
      await fs.promises.rm(temporary, { recursive: true, force: true, maxRetries: 2 });
    }
  }
}

async function runMerge({ task, ordered, outDir, ffmpegPath, ffprobePath, probe, precheckedInfos, pickEncoder, onEncoderFallback, compatible, update }) {
  Object.defineProperty(task, 'children', { value: new Set(), configurable: true });
  let temporary, lastUpdate = 0, stageStarted = Date.now();
  task.phaseTimings = {};
  const check = () => { if (task.cancelled) throw new Error('已取消'); };
  const emit = (force = false) => {
    task.elapsedSeconds = (Date.now() - task.startTime) / 1000;
    if (force || Date.now() - lastUpdate > 500) { lastUpdate = Date.now(); update(); }
  };
  const recordStage = () => {
    if (task.stage) task.phaseTimings[task.stage] = (task.phaseTimings[task.stage] || 0) + (Date.now() - stageStarted) / 1000;
    stageStarted = Date.now();
  };
  const stage = (name, text) => { recordStage(); task.stage = name; task.stageText = text; task.speed = 0; task.etaSeconds = null; emit(true); };
  const run = (args, onTime) => new Promise((resolve, reject) => {
    if (task.cancelled) return reject(new Error('已取消'));
    const child = spawn(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args, '-progress', 'pipe:1', '-nostats'], { windowsHide: true, env: localMediaEnv() });
    task.children.add(child);
    let pending = '', errors = '', spawnError;
    child.stdout.on('data', data => {
      pending += data.toString();
      const lines = pending.split('\n'); pending = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) onTime?.(Math.max(0, Number(line.slice(12)) / 1e6 || 0));
      }
    });
    child.stderr.on('data', data => { errors = (errors + data.toString()).slice(-2400); });
    child.once('error', error => { spawnError = error; });
    child.once('close', code => {
      task.children.delete(child);
      if (task.cancelled) reject(new Error('已取消'));
      else if (spawnError) reject(new Error('无法启动 FFmpeg: ' + spawnError.message));
      else if (code !== 0) reject(new Error(`FFmpeg 退出码 ${code}：${errors.trim() || '没有返回错误详情'}`));
      else resolve();
    });
  });
  try {
    stage('checking', '检查分集');
    let infos;
    if (precheckedInfos?.length === ordered.length) {
      infos = precheckedInfos;
      task.checked = ordered.length;
      emit(true);
    } else {
      infos = [];
      for (let i = 0; i < ordered.length; i++) {
        check();
        const info = await probe(ffprobePath, ordered[i].path, task);
        check();
        if (!info || info.duration <= 0) throw new Error(`第 ${ordered[i].vid_index} 集无法读取有效视频信息，请重新下载本集`);
        infos.push(info); task.checked = i + 1; emit();
      }
    }
    const plan = buildMergePlan(infos, { compatible });
    task.totalDuration = plan.totalDuration;
    task.episodeDurations = infos.map(info => Number(info.duration) || 0);
    task.hasAudio = plan.audioMode !== 'none';
    const normalize = plan.videoMode === 'encode' || plan.audioMode === 'encode' || plan.remux || plan.videoContainer === 'mpegts';
    task.method = plan.videoMode === 'encode' ? '统一视频编码' : plan.audioMode === 'encode' ? '保留画质，仅统一音频' : plan.remux || plan.videoContainer === 'mpegts' ? '无损统一封装' : '无损快速合并';
    const sameCodec = ['h264', 'hevc'].includes(infos[0].codec)
      && infos.every(info => info.codec === infos[0].codec && info.video.pix_fmt === infos[0].video.pix_fmt);
    const sameDimensions = infos.every(info => info.w === infos[0].w && info.h === infos[0].h);
    task.codecWarning = plan.videoMode === 'encode'
      ? (compatible && sameCodec && infos[0].codec === 'hevc'
        ? '兼容模式：将 HEVC 分集转为 H.264；原文件保留'
        : compatible && sameCodec && infos[0].codec === 'h264' && !sameDimensions
          ? '兼容模式：分集分辨率不一致，按各自原分辨率统一为 H.264；原文件保留'
          : '分集编码或规格不一致，按各自原分辨率统一为 H.264；原文件保留')
      : '';
    task.targetBitrate = plan.videoMode === 'encode' ? plan.videoBitrate : null;
    const estimate = plan.videoMode === 'encode' ? plan.estimatedBytes : task.totalBytes * 1.1;
    const required = estimate * (normalize ? 3.2 : 2.2);
    try {
      const st = fs.statfsSync(outDir), free = st.bavail * st.bsize;
      if (free < required) throw new Error(`磁盘空间不足：需要约 ${(required / 1073741824).toFixed(1)} GB，可用 ${(free / 1073741824).toFixed(1)} GB`);
    } catch (error) { if (error.message.startsWith('磁盘空间不足')) throw error; }
    check();
    temporary = await createMergeTemporary(outDir, task.id);
    let files = ordered.map(e => e.path);
    if (normalize) {
      let encoder = plan.videoMode === 'encode' ? await pickEncoder(ffmpegPath, task) : null;
      let hardwareFrames = canUseHardwareFrames(infos, encoder);
      check();
      const vaapiDevice = process.env?.HONGGUO_VAAPI_DEVICE || '/dev/dri/renderD128';
      const parsedConcurrency = Number.parseInt(process.env?.HONGGUO_MERGE_CONCURRENCY || '', 10);
      const normalizeAll = async () => {
        stage('preparing', plan.videoMode === 'encode' ? '统一视频编码' : plan.audioMode === 'encode' ? '统一音频' : '无损统一封装');
        const extension = plan.videoContainer === 'mpegts' ? 'ts' : 'mp4';
        const times = ordered.map(() => 0), targets = ordered.map((_, i) => path.join(temporary, `${i}.${extension}`));
        const started = Date.now(); let next = 0, failure;
        task.done = 0; task.progress = 0; task.encoder = encoder || 'copy';
        task.decoder = hardwareFrames ? (encoder === 'h264_vaapi' ? 'vaapi' : 'videotoolbox') : 'software';
        // Two hardware sessions avoid monopolising the device; software uses one bounded four-thread encoder.
        const defaultConcurrency = encoder && encoder !== 'libx264' ? 2 : 1;
        const concurrency = Number.isInteger(parsedConcurrency) && parsedConcurrency >= 1 && parsedConcurrency <= 4 ? parsedConcurrency : defaultConcurrency;
        task.concurrency = concurrency; emit(true);
        const worker = async () => {
          while (!failure && next < ordered.length) {
            const i = next++;
            try {
              check();
              const inputHwArgs = plan.videoMode === 'encode' && encoder === 'h264_vaapi'
                ? (hardwareFrames
                  ? ['-init_hw_device', `vaapi=va:${vaapiDevice}`, '-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi', '-filter_hw_device', 'va']
                  : ['-vaapi_device', vaapiDevice])
                : [
                  ...(!hardwareFrames && plan.videoMode === 'encode' ? hardwareEncoderInputArgs(encoder) : []),
                  ...(hardwareFrames ? ['-hwaccel', 'videotoolbox', '-hwaccel_output_format', 'videotoolbox_vld'] : []),
                ];
              const args = [...inputHwArgs, '-i', ordered[i].path];
              if (plan.audioMode === 'encode' && !infos[i].audio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
              args.push('-map', '0:v:0');
              if (plan.audioMode !== 'none') args.push('-map', infos[i].audio ? '0:a:0' : '1:a:0');
              if (plan.videoMode === 'encode') {
                const needsVaapiScale = encoder === 'h264_vaapi' && hardwareFrames && infos[i].video?.pix_fmt !== 'yuv420p';
                args.push(...buildMergeVideoEncoderArgs(encoder, plan, hardwareFrames, { needsVaapiScale }));
              } else {
                args.push('-c:v', 'copy');
                if (plan.videoContainer === 'mpegts') args.push('-bsf:v', 'hevc_mp4toannexb');
              }
              args.push('-video_track_timescale', '90000');
              if (plan.audioMode === 'encode') args.push('-af', 'aresample=48000:async=1:first_pts=0,apad', '-c:a', 'aac', '-b:a', String(plan.audioBitrate), '-ar', '48000', '-ac', '2');
              else if (plan.audioMode === 'copy') args.push('-c:a', 'copy');
              else args.push('-an');
              args.push('-t', String(infos[i].duration), '-map_metadata', '-1', '-f', plan.videoContainer === 'mpegts' ? 'mpegts' : 'mp4', targets[i]);
              await run(args, seconds => {
                times[i] = Math.min(seconds, infos[i].duration);
                const processed = times.reduce((sum, value) => sum + value, 0);
                task.progress = Math.min(89, Math.floor(processed / plan.totalDuration * 90));
                task.speed = processed / Math.max(0.1, (Date.now() - started) / 1000);
                task.etaSeconds = task.speed > 0 ? Math.max(0, (plan.totalDuration - processed) / task.speed) : null;
                emit();
              });
              times[i] = infos[i].duration; task.done++; emit(true);
            } catch (error) { if (!failure) { failure = error; stopMergeChildren(task); } }
          }
        };
        await Promise.all(Array.from({ length: concurrency }, worker));
        if (failure) throw failure;
        return targets;
      };
      for (;;) {
        try { files = await normalizeAll(); break; }
        catch (error) {
          check();
          if (!encoder || encoder === 'libx264') throw error;
          // Every child has closed. Restart the whole pass; never mix settings or encoders.
          for (let i = 0; i < ordered.length; i++) await fs.promises.rm(path.join(temporary, `${i}.${plan.videoContainer === 'mpegts' ? 'ts' : 'mp4'}`), { force: true });
          if (hardwareFrames) {
            hardwareFrames = false;
            task.codecWarning = '硬件解码不可用，已切换常规解码；仍使用硬件编码';
          } else {
            onEncoderFallback?.(encoder);
            task.codecWarning = '硬件编码不可用，已完整切换软件编码；原文件保留';
            encoder = 'libx264';
          }
        }
      }
    }
    check();
    stage('joining', '写入合并文件');
    const listPath = path.join(temporary, 'list.ffconcat'), tmpOutput = path.join(temporary, 'output.mp4');
    fs.writeFileSync(listPath, files.map(file => `file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    const joinedAt = Date.now();
    await run(['-f', 'concat', '-safe', '0', '-i', listPath, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
      ...(plan.videoTag ? ['-tag:v', plan.videoTag] : []), '-movflags', '+faststart', '-f', 'mp4', tmpOutput], seconds => {
      task.progress = Math.min(97, Math.floor((normalize ? 90 : 0) + Math.min(1, seconds / plan.totalDuration) * (normalize ? 7 : 97)));
      task.speed = seconds / Math.max(0.1, (Date.now() - joinedAt) / 1000);
      task.etaSeconds = task.speed ? Math.max(0, (plan.totalDuration - seconds) / task.speed) : null;
      if (!normalize) { let sum = 0; task.done = infos.filter(info => (sum += info.duration) <= seconds).length; }
      emit();
    });
    check();
    // Publish without replacing a file created while the merge was running.
    await publishMergedOutputAsync(tmpOutput, task.output);
    task.verified = '';
    task.outputBytes = (await fs.promises.stat(task.output)).size;
    recordStage();
    task.status = 'completed'; task.stage = 'completed'; task.stageText = '合并完成'; task.progress = 100; task.done = ordered.length; task.etaSeconds = 0;
  } finally {
    recordStage();
    if (temporary) {
      try { await fs.promises.rm(temporary, { recursive: true, force: true, maxRetries: 2 }); }
      catch (_) { task.cleanupWarning = `临时文件未清理：${temporary}`; }
    }
    delete task.children; delete task.child;
    task.elapsedSeconds = (Date.now() - task.startTime) / 1000;
  }
}
module.exports = { runMerge, stopMergeChildren, publishMergedOutput, cleanupMergeTemps, createMergeTemporary, buildMergeVideoEncoderArgs, MERGE_OWNER_FILE };
