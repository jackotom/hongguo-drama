const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { removeOwnedFile, reserveOwnedFile } = require('./download-temporary');
const { localMediaEnv } = require('./child-env');
const { pickHardwareEncoder, hardwareEncoderArgs } = require('./hardware-encoder');

const DOWNLOAD_CODEC_OPTIONS = ['h264', 'hevc', 'auto'];
const MAX_CONCURRENT_TRANSCODES_MIN = 1;
const MAX_CONCURRENT_TRANSCODES_MAX = 8;
const DEFAULT_MAX_CONCURRENT_TRANSCODES = 1;
const waiting = [];
let activeTranscodes = 0;
let maxConcurrentTranscodes = DEFAULT_MAX_CONCURRENT_TRANSCODES;

function normalizeMaxConcurrentTranscodes(value = DEFAULT_MAX_CONCURRENT_TRANSCODES) {
  const parsed = Number.parseInt(value, 10);
  if (Number.isInteger(parsed) && parsed >= MAX_CONCURRENT_TRANSCODES_MIN && parsed <= MAX_CONCURRENT_TRANSCODES_MAX) {
    return parsed;
  }
  return DEFAULT_MAX_CONCURRENT_TRANSCODES;
}

function getMaxConcurrentTranscodes() {
  return maxConcurrentTranscodes;
}

function getActiveTranscodeCount() {
  return activeTranscodes;
}

function setMaxConcurrentTranscodes(value) {
  maxConcurrentTranscodes = normalizeMaxConcurrentTranscodes(value);
  drain();
  return maxConcurrentTranscodes;
}

const abortError = () => Object.assign(new Error('已取消下载编码统一转码'), { code: 'ERR_CANCELED' });

function normalizeDownloadCodec(value = 'h264') {
  if (value == null || value === '') return 'h264';
  const normalized = String(value).trim().toLowerCase();
  if (!DOWNLOAD_CODEC_OPTIONS.includes(normalized)) {
    throw new Error('下载编码设置无效，请选择统一 H.264、统一 HEVC 或自动');
  }
  return normalized;
}

function normalizeVideoCodecName(codec) {
  const value = String(codec || '').trim().toLowerCase();
  if (['h264', 'avc', 'avc1'].includes(value)) return 'h264';
  if (['hevc', 'h265', 'hvc1', 'hev1', 'bytevc1'].includes(value)) return 'hevc';
  return value;
}

function downloadCodecMatches(actualCodec, targetCodec = 'h264') {
  const target = normalizeDownloadCodec(targetCodec);
  if (target === 'auto') return true;
  return normalizeVideoCodecName(actualCodec) === target;
}

function downloadCodecLabel(targetCodec) {
  return normalizeDownloadCodec(targetCodec) === 'hevc' ? 'HEVC' : 'H.264';
}

function drain() {
  while (activeTranscodes < maxConcurrentTranscodes && waiting.length) {
    const next = waiting.shift();
    activeTranscodes += 1;
    next.cleanup();
    let released = false;
    next.resolve(() => {
      if (released) return;
      released = true;
      activeTranscodes = Math.max(0, activeTranscodes - 1);
      drain();
    });
  }
}

function acquire(signal, cancelToken) {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      const index = waiting.indexOf(entry);
      if (index === -1) return;
      waiting.splice(index, 1);
      entry.cleanup();
      reject(abortError());
    };
    const entry = {
      resolve,
      cleanup: () => {
        signal?.removeEventListener('abort', cancel);
        cancelToken?.unsubscribe?.(cancel);
      },
    };
    waiting.push(entry);
    signal?.addEventListener('abort', cancel, { once: true });
    cancelToken?.subscribe?.(cancel);
    if (signal?.aborted || cancelToken?.reason) cancel();
    drain();
  });
}

const encoderListCache = new Map();
const HEVC_ENCODER_ORDER_BY_PLATFORM = {
  darwin: ['hevc_videotoolbox', 'libx265'],
  win32: ['hevc_nvenc', 'hevc_amf', 'hevc_qsv', 'hevc_mf', 'libx265'],
  linux: ['hevc_nvenc', 'hevc_vaapi', 'libx265'],
};

function listAvailableEncoders(executable, { signal, cancelToken, timeoutMs = 4000 } = {}) {
  if (!executable) return Promise.resolve(new Set());
  const cached = encoderListCache.get(executable);
  if (cached) return Promise.resolve(cached);
  if (signal?.aborted || cancelToken?.reason) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let child, timer, killTimer, finished = false, stdout = '';
    const done = (ok) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      cancelToken?.unsubscribe?.(onAbort);
      if (signal?.aborted || cancelToken?.reason) return reject(abortError());
      if (!ok) return resolve(null);
      const set = new Set(
        stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/)[1]).filter(Boolean),
      );
      encoderListCache.set(executable, set);
      resolve(set);
    };
    const onAbort = () => {
      if (finished) return;
      try { child?.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => { try { child?.kill('SIGKILL'); } catch {} done(false); }, 1000);
      killTimer.unref?.();
    };
    try {
      child = spawn(executable, ['-hide_banner', '-encoders'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: localMediaEnv(process.env, executable),
      });
    } catch {
      done(false);
      return;
    }
    child.stdout.on('data', chunk => { stdout = (stdout + chunk.toString()).slice(-131072); });
    child.once('error', () => done(false));
    child.once('close', code => done(code === 0));
    timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      done(false);
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    cancelToken?.subscribe?.(onAbort);
    if (signal?.aborted || cancelToken?.reason) onAbort();
  });
}

function hevcEncoderArgs(encoder) {
  if (encoder === 'hevc_videotoolbox') {
    return ['-c:v', encoder, '-allow_sw', '0', '-realtime', '0', '-q:v', '65', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  }
  if (encoder === 'hevc_nvenc') {
    return ['-c:v', encoder, '-preset', 'p4', '-rc', 'vbr', '-cq', '24', '-b:v', '0', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  }
  if (encoder === 'hevc_amf') {
    return ['-c:v', encoder, '-quality', 'speed', '-rc', 'cqp', '-qp_i', '26', '-qp_p', '26', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  }
  if (encoder === 'hevc_qsv') {
    return ['-c:v', encoder, '-preset', 'veryfast', '-global_quality', '25', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  }
  if (encoder === 'hevc_mf') {
    return ['-c:v', encoder, '-rate_control', 'quality', '-quality', '70', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  }
  return ['-c:v', 'libx265', '-preset', 'fast', '-crf', '25', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
}

function noHevcEncoderError() {
  return Object.assign(
    new Error('当前内置转码组件不含 HEVC（H.265）编码器，无法将非 HEVC 片源转为 HEVC；请在设置或下载管理中切换为「统一 H.264」或关闭「编码统一」'),
    { code: 'DOWNLOAD_CODEC_UNSUPPORTED' },
  );
}

async function hasHevcEncoder(executable, { signal, cancelToken, platform = process.platform } = {}) {
  const available = await listAvailableEncoders(executable, { signal, cancelToken });
  if (!available) return true; // probe failed; let transcode attempt decide
  const order = HEVC_ENCODER_ORDER_BY_PLATFORM[platform] || ['libx265'];
  return order.some(name => available.has(name));
}

function videoArgsForEncoder(encoder, targetCodec, fastConversion) {
  if (targetCodec === 'hevc') return hevcEncoderArgs(encoder);
  if (fastConversion && encoder !== 'libx264') return hardwareEncoderArgs(encoder);
  if (encoder === 'h264_videotoolbox') {
    return ['-c:v', encoder, '-allow_sw', '0', '-realtime', '0', '-q:v', '68', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-threads:v', '2'];
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads:v', '2', '-x264-params', 'lookahead_threads=1'];
}

async function resolveEncoders({ executable, input, targetCodec, fastConversion, signal, cancelToken, platform = process.platform }) {
  if (targetCodec === 'h264') {
    const hardware = fastConversion
      ? await pickHardwareEncoder({ executable, inputArgs: ['-i', input], signal, cancelToken }).catch(() => null)
      : null;
    const hardwareEncoder = fastConversion
      ? hardware?.encoder
      : (platform === 'darwin' && process.arch === 'arm64' ? 'h264_videotoolbox' : null);
    return hardwareEncoder ? [hardwareEncoder, 'libx264'] : ['libx264'];
  }
  const available = await listAvailableEncoders(executable, { signal, cancelToken });
  const platformOrder = HEVC_ENCODER_ORDER_BY_PLATFORM[platform] || ['libx265'];
  if (available) {
    const supported = platformOrder.filter(name => available.has(name));
    if (!supported.length) throw noHevcEncoderError();
    if (!fastConversion && platform !== 'darwin' && supported.includes('libx265')) {
      return ['libx265', ...supported.filter(name => name !== 'libx265')];
    }
    return supported;
  }
  const candidates = [];
  if (platform === 'darwin' && (fastConversion || process.arch === 'arm64')) {
    candidates.push('hevc_videotoolbox');
  } else if (fastConversion && platform === 'win32') {
    candidates.push('hevc_nvenc', 'hevc_amf');
  } else if (fastConversion && platform === 'linux') {
    candidates.push('hevc_nvenc');
  }
  candidates.push('libx265');
  return candidates;
}

async function transcodeDownloadCodec({
  executable,
  input,
  output,
  targetCodec = 'h264',
  duration = 0,
  fastConversion = false,
  signal,
  cancelToken,
  onProgress,
  onPhase,
  reserveOutput,
}) {
  const target = normalizeDownloadCodec(targetCodec);
  if (target === 'auto') throw new Error('无需对自动编码执行转码');
  const cancelled = () => Boolean(signal?.aborted || cancelToken?.reason);
  if (cancelled()) throw abortError();
  if (!executable) throw Object.assign(new Error('视频转码工具不可用，请修复安装后重试'), { code: 'LOCAL_MEDIA_TOOL_ERROR' });
  if (!input || !output || input === output) throw new Error('下载编码统一转码参数无效');

  if (activeTranscodes >= maxConcurrentTranscodes || waiting.length) onPhase?.('queued');
  const release = await acquire(signal, cancelToken);
  try {
    if (cancelled()) throw abortError();
    let identity, reservation, ownsReservation = false;
    const checkOutput = async () => { await reservation.check(); };
    try {
      if (reserveOutput) reservation = await reserveOutput();
      else {
        ownsReservation = true;
        reservation = await reserveOwnedFile(output, stat => { identity = stat; });
      }
      if (cancelled()) throw abortError();
      const encoders = await resolveEncoders({ executable, input, targetCodec: target, fastConversion, signal, cancelToken });
      if (cancelled()) throw abortError();
      const softwareFallback = encoders[encoders.length - 1];
      const decoderThreads = fastConversion ? 4 : 2;

      for (const encoder of encoders) {
        try {
          if (cancelled()) throw abortError();
          let seconds = 0, diagnostics = '', terminalFailure = false;
          onPhase?.('transcoding', { encoder, targetCodec: target, fastConversion });
          const videoArgs = videoArgsForEncoder(encoder, target, fastConversion);
          const args = [
            '-y', '-hide_banner', '-loglevel', 'error', '-xerror', '-protocol_whitelist', 'file,pipe',
            '-filter_threads', '1', '-threads:v', String(decoderThreads),
            '-i', input,
            '-map', '0:v:0', '-map', '0:a?',
            ...videoArgs,
            '-c:a', 'copy',
            '-movflags', '+faststart',
            '-progress', 'pipe:1', '-nostats',
            '-f', 'mp4', output,
          ];
          await new Promise((resolve, reject) => {
            const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: localMediaEnv(process.env, executable) });
            let killTimer, buffer = '', stopping = false;
            const stop = () => {
              if (stopping) return;
              stopping = true;
              try { child.kill('SIGTERM'); } catch (_) {}
              killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 2000);
              killTimer.unref?.();
            };
            const cleanup = () => {
              clearTimeout(killTimer);
              signal?.removeEventListener('abort', stop);
              cancelToken?.unsubscribe?.(stop);
            };
            child.stdout.on('data', data => {
              buffer += data.toString();
              const lines = buffer.split('\n');
              buffer = lines.pop();
              for (const line of lines) {
                const match = /^out_time_us=(\d+)/.exec(line);
                if (match) {
                  seconds = Number(match[1]) / 1e6;
                  onProgress?.(seconds);
                }
              }
            });
            child.stderr.on('data', data => {
              diagnostics = (diagnostics + data.toString()).slice(-65536);
              terminalFailure ||= /No space left|Permission denied|Input\/output error|Disk quota|Read-only file system|File too large|Cannot allocate memory|Out of memory|Invalid data found|Error while decoding|Error submitting packet|corrupt/i.test(diagnostics);
            });
            child.once('error', cause => {
              cleanup();
              reject(Object.assign(new Error('无法启动视频转码工具，请检查安装与权限后重试'), { code: 'LOCAL_MEDIA_TOOL_ERROR', cause }));
            });
            child.once('close', code => {
              cleanup();
              if (stopping || cancelled()) return reject(abortError());
              if (code !== 0) {
                return reject(Object.assign(new Error(`统一编码为 ${downloadCodecLabel(target)} 失败，请重试本集`), {
                  code: 'DOWNLOAD_CODEC_TRANSCODE_FAILED',
                  hardwareEncoderFailed: encoder !== softwareFallback && !terminalFailure,
                }));
              }
              resolve();
            });
            signal?.addEventListener('abort', stop, { once: true });
            cancelToken?.subscribe?.(stop);
            if (cancelled()) stop();
          });
          if (cancelled()) throw abortError();
          await checkOutput();
          const size = (await fs.stat(output)).size;
          if (!size || (duration > 1 && seconds > 0 && seconds < duration - Math.max(1, duration * 0.02))) {
            throw new Error(`统一编码为 ${downloadCodecLabel(target)} 结果不完整，请重试本集`);
          }
          return { codec: target, encoder, size };
        } catch (error) {
          if (encoder === softwareFallback || cancelled() || !error.hardwareEncoderFailed) throw error;
          await checkOutput();
          await fs.truncate(output, 0);
          onProgress?.(0);
        }
      }
    } catch (error) {
      if (reservation) await reservation.remove().catch(() => {});
      else if (identity) await removeOwnedFile(output, identity).catch(() => {});
      if (error.code === 'EEXIST') throw Object.assign(new Error('下载临时文件发生冲突，已有文件已保留，请重试'), { code: 'EEXIST' });
      throw error;
    } finally {
      if (ownsReservation) {
        try { await reservation?.close(); }
        catch (error) {
          if (identity) await removeOwnedFile(output, identity).catch(() => {});
          throw error;
        }
      }
    }
  } finally {
    release();
  }
}

module.exports = {
  DOWNLOAD_CODEC_OPTIONS,
  MAX_CONCURRENT_TRANSCODES_MIN,
  MAX_CONCURRENT_TRANSCODES_MAX,
  DEFAULT_MAX_CONCURRENT_TRANSCODES,
  normalizeDownloadCodec,
  normalizeMaxConcurrentTranscodes,
  getMaxConcurrentTranscodes,
  getActiveTranscodeCount,
  setMaxConcurrentTranscodes,
  normalizeVideoCodecName,
  downloadCodecMatches,
  downloadCodecLabel,
  listAvailableEncoders,
  hasHevcEncoder,
  resolveEncoders,
  transcodeDownloadCodec,
  acquireTranscodeSlot: acquire,
  _clearEncoderListCache: () => encoderListCache.clear(),
};
