const { spawn } = require('node:child_process');
const path = require('node:path');
const { localMediaEnv } = require('./child-env');

const abortError = () => Object.assign(new Error('硬件编码检测已取消'), { code: 'ERR_CANCELED' });
const inputError = () => Object.assign(new Error('硬件编码检测无法读取当前视频，请重新获取片源后重试'), { code: 'HARDWARE_PROBE_INPUT_FAILED' });

const PLATFORM_H264_CANDIDATES = {
  darwin: ['h264_videotoolbox'],
  win32: ['h264_nvenc', 'h264_amf', 'h264_qsv', 'h264_mf'],
  linux: ['h264_nvenc', 'h264_vaapi', 'h264_qsv'],
};

const PLATFORM_HEVC_CANDIDATES = {
  darwin: ['hevc_videotoolbox'],
  win32: ['hevc_nvenc', 'hevc_amf', 'hevc_qsv', 'hevc_mf'],
  linux: ['hevc_nvenc', 'hevc_vaapi', 'hevc_qsv'],
};

const ENCODER_FAMILY_LABELS = {
  videotoolbox: 'Apple VideoToolbox',
  nvenc: 'NVIDIA NVENC',
  amf: 'AMD AMF',
  qsv: 'Intel QSV',
  mf: 'Windows MediaFoundation',
  vaapi: 'Linux VAAPI',
  cpu: 'CPU',
};

function hardwareEncoderInputArgs(encoder) {
  if (encoder === 'h264_vaapi' || encoder === 'hevc_vaapi') {
    return ['-vaapi_device', process.env?.HONGGUO_VAAPI_DEVICE || '/dev/dri/renderD128'];
  }
  return [];
}

function hardwareEncoderArgs(encoder) {
  if (encoder === 'h264_videotoolbox') return ['-c:v', encoder, '-allow_sw', '0', '-realtime', '0', '-q:v', '68', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'h264_nvenc') return ['-c:v', encoder, '-preset', 'p4', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'h264_amf') return ['-c:v', encoder, '-quality', 'speed', '-rc', 'cqp', '-qp_i', '26', '-qp_p', '26', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'h264_qsv') return ['-c:v', encoder, '-preset', 'veryfast', '-global_quality', '23', '-pix_fmt', 'nv12', '-threads:v', '2'];
  if (encoder === 'h264_mf') return ['-c:v', encoder, '-rate_control', 'quality', '-quality', '75', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'h264_vaapi') return ['-vf', 'format=nv12,hwupload', '-c:v', encoder, '-qp', '23', '-threads:v', '2'];
  throw new Error('不支持的硬件编码器');
}

function hardwareHevcEncoderArgs(encoder) {
  if (encoder === 'hevc_videotoolbox') return ['-c:v', encoder, '-allow_sw', '0', '-realtime', '0', '-q:v', '65', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'hevc_nvenc') return ['-c:v', encoder, '-preset', 'p4', '-rc', 'vbr', '-cq', '24', '-b:v', '0', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'hevc_amf') return ['-c:v', encoder, '-quality', 'speed', '-rc', 'cqp', '-qp_i', '26', '-qp_p', '26', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'hevc_qsv') return ['-c:v', encoder, '-preset', 'veryfast', '-global_quality', '25', '-tag:v', 'hvc1', '-pix_fmt', 'nv12', '-threads:v', '2'];
  if (encoder === 'hevc_mf') return ['-c:v', encoder, '-rate_control', 'quality', '-quality', '70', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  if (encoder === 'hevc_vaapi') return ['-vf', 'format=nv12,hwupload', '-c:v', encoder, '-qp', '25', '-tag:v', 'hvc1', '-threads:v', '2'];
  throw new Error('不支持的硬件编码器');
}

function hardwareEncoderFamily(encoder) {
  const name = String(encoder || '').trim().toLowerCase();
  const match = /^(?:h264|hevc)_(videotoolbox|nvenc|amf|qsv|mf|vaapi)$/.exec(name);
  if (match) return match[1];
  if (name === 'libx264' || name === 'libx265' || name === 'libopenh264') return 'cpu';
  return '';
}

function hardwareEncoderLabel(encoder) {
  const family = hardwareEncoderFamily(encoder) || String(encoder || '').trim().toLowerCase();
  return ENCODER_FAMILY_LABELS[family] || String(encoder || '');
}

function runProbe(executable, args, { signal, cancelToken }, timeoutMs) {
  if (signal?.aborted || cancelToken?.reason) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let child, timer, killTimer, stopped, finished = false, stdout = '', stderr = '';
    const done = code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); clearTimeout(killTimer);
      signal?.removeEventListener('abort', cancel);
      cancelToken?.unsubscribe?.(cancel);
      if (stopped === 'cancelled') reject(abortError());
      else resolve({ ok: code === 0 && !stopped, stdout, stderr });
    };
    const stop = reason => {
      if (finished || stopped) return;
      stopped = reason;
      try { child.kill('SIGTERM'); } catch (_) {}
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} done(null); }, 2000);
      killTimer.unref?.();
    };
    const cancel = () => stop('cancelled');
    try { child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: localMediaEnv(process.env, executable) }); }
    catch (_) { done(null); return; }
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-65536); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-65536); });
    child.once('error', () => done(null));
    child.once('close', done);
    timer = setTimeout(() => stop('timeout'), timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });
    cancelToken?.subscribe?.(cancel);
    if (signal?.aborted || cancelToken?.reason) cancel();
  });
}

async function pickHardwareEncoder({ executable, inputArgs, input, contentKey, preferredEncoders, signal, cancelToken, timeoutMs = 12000, platform = process.platform }) {
  if (signal?.aborted || cancelToken?.reason) throw abortError();
  const allowed = PLATFORM_H264_CANDIDATES[platform] || [];
  const candidates = Array.isArray(preferredEncoders) && preferredEncoders.length
    ? preferredEncoders.filter(name => allowed.includes(name))
    : allowed;
  if (!candidates.length) return null;
  inputArgs ||= [...(contentKey ? ['-decryption_key', contentKey] : []), '-i', input];
  const encrypted = inputArgs.length === 4 && inputArgs[0] === '-decryption_key' && /^[0-9a-f]{32}$/i.test(inputArgs[1]);
  const offset = encrypted ? 2 : 0;
  if (!(encrypted || inputArgs.length === 2) || inputArgs[offset] !== '-i'
    || typeof inputArgs[offset + 1] !== 'string' || !path.isAbsolute(inputArgs[offset + 1])) throw inputError();
  const options = { signal, cancelToken };
  const bound = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(20000, timeoutMs)) : 12000;
  const listed = await runProbe(executable, ['-hide_banner', '-encoders'], options, Math.min(bound, 8000));
  if (!listed.ok) return null;
  const available = new Set(listed.stdout.split(/\r?\n/)
    .map(line => line.trim().split(/\s+/)[1]).filter(Boolean));
  for (const encoder of candidates) {
    if (!available.has(encoder)) continue;
    const prefixArgs = hardwareEncoderInputArgs(encoder);
    const result = await runProbe(executable, ['-hide_banner', '-nostdin', '-v', 'error', '-progress', 'pipe:1', '-nostats', '-protocol_whitelist', 'file,pipe',
      '-threads', '2', ...prefixArgs, ...inputArgs, '-t', '1', '-frames:v', '12', '-map', '0:v:0', '-an', ...hardwareEncoderArgs(encoder), '-f', 'null', '-'], options, bound);
    // Input/storage failures cannot be repaired by selecting a software encoder.
    if (/Error opening input|Error reading input|Invalid data found|moov atom not found|No such file|Permission denied|No space left|Read-only file system|Disk quota|Input\/output error|File too large|Cannot allocate memory|Out of memory|Error while decoding|Error submitting packet|corrupt|decryption/i.test(result.stderr)) throw inputError();
    if (result.ok && /^frame=\s*[1-9]\d*\s*$/m.test(result.stdout)) return { encoder };
  }
  return null;
}

async function detectHardwareEncoders({ executable, platform = process.platform, signal, cancelToken, timeoutMs = 8000 } = {}) {
  if (signal?.aborted || cancelToken?.reason) throw abortError();
  const h264Candidates = PLATFORM_H264_CANDIDATES[platform] || [];
  const hevcCandidates = PLATFORM_HEVC_CANDIDATES[platform] || [];
  const empty = {
    platform,
    ffmpegAvailable: Boolean(executable),
    compiled: { h264: [], hevc: [] },
    available: { h264: [], hevc: [] },
    hasLibx264: false,
    hasLibx265: false,
    recommendedH264: 'libx264',
    recommendedHevc: null,
    encoders: [],
  };
  if (!executable) return empty;
  const options = { signal, cancelToken };
  const bound = Number.isFinite(timeoutMs) ? Math.max(1000, Math.min(15000, timeoutMs)) : 8000;
  const listed = await runProbe(executable, ['-hide_banner', '-encoders'], options, Math.min(bound, 3000));
  if (!listed.ok) return empty;
  const listedSet = new Set(listed.stdout.split(/\r?\n/)
    .map(line => line.trim().split(/\s+/)[1]).filter(Boolean));
  const hasLibx264 = listedSet.has('libx264');
  const hasLibx265 = listedSet.has('libx265');
  const compiledH264 = h264Candidates.filter(name => listedSet.has(name));
  const compiledHevc = hevcCandidates.filter(name => listedSet.has(name));

  const probeSynthetic = async (encoder, isHevc) => {
    const prefixArgs = hardwareEncoderInputArgs(encoder);
    const encArgs = isHevc ? hardwareHevcEncoderArgs(encoder) : hardwareEncoderArgs(encoder);
    const result = await runProbe(executable, [
      '-hide_banner', '-nostdin', '-v', 'error', '-progress', 'pipe:1', '-nostats',
      ...prefixArgs,
      '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.1:r=24',
      '-frames:v', '2',
      ...encArgs,
      '-f', 'null', '-',
    ], options, bound);
    return Boolean(result.ok && /^frame=\s*[1-9]\d*\s*$/m.test(result.stdout));
  };

  const availableH264 = [];
  for (const enc of compiledH264) {
    if (await probeSynthetic(enc, false)) availableH264.push(enc);
  }
  const availableHevc = [];
  for (const enc of compiledHevc) {
    if (await probeSynthetic(enc, true)) availableHevc.push(enc);
  }

  const families = [];
  for (const name of [...h264Candidates, ...hevcCandidates]) {
    const family = hardwareEncoderFamily(name);
    if (family && !families.includes(family)) families.push(family);
  }
  const encoders = families.map(id => {
    const h264Name = `h264_${id}`;
    const hevcName = `hevc_${id}`;
    return {
      id,
      label: ENCODER_FAMILY_LABELS[id] || id,
      compiledH264: compiledH264.includes(h264Name),
      compiledHevc: compiledHevc.includes(hevcName),
      h264: availableH264.includes(h264Name),
      hevc: availableHevc.includes(hevcName),
    };
  });

  return {
    platform,
    ffmpegAvailable: true,
    compiled: { h264: compiledH264, hevc: compiledHevc },
    available: { h264: availableH264, hevc: availableHevc },
    hasLibx264,
    hasLibx265,
    recommendedH264: availableH264[0] || (hasLibx264 ? 'libx264' : null),
    recommendedHevc: availableHevc[0] || (hasLibx265 ? 'libx265' : null),
    encoders,
  };
}

module.exports = {
  PLATFORM_H264_CANDIDATES,
  PLATFORM_HEVC_CANDIDATES,
  ENCODER_FAMILY_LABELS,
  pickHardwareEncoder,
  detectHardwareEncoders,
  hardwareEncoderInputArgs,
  hardwareEncoderArgs,
  hardwareHevcEncoderArgs,
  hardwareEncoderFamily,
  hardwareEncoderLabel,
};
