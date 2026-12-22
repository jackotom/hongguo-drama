const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { removeOwnedFile, reserveOwnedFile } = require('./download-temporary');
const { localMediaEnv } = require('./child-env');
const {
  pickHardwareEncoder,
  hardwareEncoderInputArgs,
  hardwareEncoderArgs,
  hardwareHevcEncoderArgs,
  hardwareEncoderLabel,
} = require('./hardware-encoder');

const DOWNLOAD_CODEC_OPTIONS = ['h264', 'hevc', 'auto'];
const DOWNLOAD_ENCODER_OPTIONS = ['auto', 'nvenc', 'amf', 'qsv', 'mf', 'videotoolbox', 'vaapi', 'cpu'];
const MAX_CONCURRENT_TRANSCODES_MIN = 1;
const MAX_CONCURRENT_TRANSCODES_MAX = 8;
const DEFAULT_MAX_CONCURRENT_TRANSCODES = 1;
const waiting = [];
const activeByKey = new Map();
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

function normalizeDownloadEncoder(value = 'auto') {
  if (value == null || value === '') return 'auto';
  const normalized = String(value).trim().toLowerCase();
  if (!DOWNLOAD_ENCODER_OPTIONS.includes(normalized)) {
    throw new Error('下载编码器设置无效，请选择自动、显卡加速或仅 CPU');
  }
  return normalized;
}

function isHardwareEncoderName(encoder) {
  return /^(?:h264|hevc)_(?:videotoolbox|nvenc|amf|qsv|mf|vaapi)$/.test(String(encoder || '').trim().toLowerCase());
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

function isTranscodeBusy(exclusiveKey = null) {
  if (activeTranscodes >= maxConcurrentTranscodes || waiting.length > 0) return true;
  if (exclusiveKey && (activeByKey.get(exclusiveKey) || 0) >= 1) return true;
  return false;
}

function drain() {
  while (activeTranscodes < maxConcurrentTranscodes && waiting.length) {
    if (waiting.length > 1) {
      waiting.sort((a, b) => (b.getPriority?.() || 0) - (a.getPriority?.() || 0));
    }
    const index = waiting.findIndex(entry => !entry.exclusiveKey || (activeByKey.get(entry.exclusiveKey) || 0) < 1);
    if (index === -1) break;
    const [next] = waiting.splice(index, 1);
    activeTranscodes += 1;
    if (next.exclusiveKey) activeByKey.set(next.exclusiveKey, (activeByKey.get(next.exclusiveKey) || 0) + 1);
    next.cleanup();
    let released = false;
    next.resolve(() => {
      if (released) return;
      released = true;
      activeTranscodes = Math.max(0, activeTranscodes - 1);
      if (next.exclusiveKey) {
        const remain = Math.max(0, (activeByKey.get(next.exclusiveKey) || 1) - 1);
        if (remain === 0) activeByKey.delete(next.exclusiveKey);
        else activeByKey.set(next.exclusiveKey, remain);
      }
      drain();
    });
  }
}

function acquire(signal, cancelToken, { getPriority = () => 0, exclusiveKey = null } = {}) {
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
      getPriority,
      exclusiveKey,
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
  linux: ['hevc_nvenc', 'hevc_vaapi', 'hevc_qsv', 'libx265'],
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
  if (isHardwareEncoderName(encoder)) return hardwareHevcEncoderArgs(encoder);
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
  if (isHardwareEncoderName(encoder)) return hardwareEncoderArgs(encoder);
  if (fastConversion && encoder !== 'libx264') return hardwareEncoderArgs(encoder);
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads:v', '2', '-x264-params', 'lookahead_threads=1'];
}

async function resolveEncoders({ executable, input, targetCodec, fastConversion, downloadEncoder, signal, cancelToken, platform = process.platform }) {
  const hasExplicitPref = downloadEncoder != null && downloadEncoder !== '';
  const encoderPref = hasExplicitPref ? normalizeDownloadEncoder(downloadEncoder) : null;

  if (targetCodec === 'h264') {
    if (encoderPref === 'cpu') return ['libx264'];
    if (encoderPref && encoderPref !== 'auto') {
      const targetHw = `h264_${encoderPref}`;
      const hardware = await pickHardwareEncoder({
        executable,
        inputArgs: ['-i', input],
        preferredEncoders: [targetHw],
        signal,
        cancelToken,
        platform,
      }).catch(() => null);
      return hardware?.encoder ? [hardware.encoder, 'libx264'] : ['libx264'];
    }
    const wantHardware = encoderPref === 'auto' || fastConversion === true;
    const hardware = wantHardware
      ? await pickHardwareEncoder({ executable, inputArgs: ['-i', input], signal, cancelToken, platform }).catch(() => null)
      : null;
    const hardwareEncoder = wantHardware
      ? hardware?.encoder
      : (platform === 'darwin' && process.arch === 'arm64' ? 'h264_videotoolbox' : null);
    return hardwareEncoder ? [hardwareEncoder, 'libx264'] : ['libx264'];
  }

  const available = await listAvailableEncoders(executable, { signal, cancelToken });
  const platformOrder = HEVC_ENCODER_ORDER_BY_PLATFORM[platform] || ['libx265'];
  if (available) {
    const supported = platformOrder.filter(name => available.has(name));
    if (!supported.length) throw noHevcEncoderError();
    if (encoderPref === 'cpu') {
      if (!supported.includes('libx265')) throw noHevcEncoderError();
      return ['libx265'];
    }
    if (encoderPref && encoderPref !== 'auto') {
      const targetHw = `hevc_${encoderPref}`;
      if (supported.includes(targetHw)) {
        return [targetHw, ...supported.filter(name => name !== targetHw)];
      }
      if (supported.includes('libx265')) {
        return ['libx265'];
      }
      return supported;
    }
    if (!hasExplicitPref && !fastConversion && platform !== 'darwin' && supported.includes('libx265')) {
      return ['libx265', ...supported.filter(name => name !== 'libx265')];
    }
    return supported;
  }
  if (encoderPref === 'cpu') return ['libx265'];
  const candidates = [];
  if (encoderPref && encoderPref !== 'auto') {
    const targetHw = `hevc_${encoderPref}`;
    if (platformOrder.includes(targetHw)) candidates.push(targetHw);
  } else if (platform === 'darwin' && (encoderPref === 'auto' || fastConversion || process.arch === 'arm64')) {
    candidates.push('hevc_videotoolbox');
  } else if ((encoderPref === 'auto' || fastConversion) && platform === 'win32') {
    candidates.push('hevc_nvenc', 'hevc_amf', 'hevc_qsv', 'hevc_mf');
  } else if ((encoderPref === 'auto' || fastConversion) && platform === 'linux') {
    candidates.push('hevc_nvenc', 'hevc_vaapi', 'hevc_qsv');
  }
  candidates.push('libx265');
  return [...new Set(candidates)];
}

async function transcodeDownloadCodec({
  executable,
  input,
  output,
  targetCodec = 'h264',
  duration = 0,
  fastConversion = false,
  downloadEncoder,
  signal,
  cancelToken,
  onProgress,
  onPhase,
  reserveOutput,
}) {
  const target = normalizeDownloadCodec(targetCodec);
  if (target === 'auto') throw new Error('无需对自动编码执行转码');
  const encoderPref = downloadEncoder != null && downloadEncoder !== '' ? normalizeDownloadEncoder(downloadEncoder) : null;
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
      const encoders = await resolveEncoders({ executable, input, targetCodec: target, fastConversion, downloadEncoder: encoderPref, signal, cancelToken });
      if (cancelled()) throw abortError();
      const softwareFallback = encoders[encoders.length - 1];
      const requestedHardware = encoderPref
        ? encoderPref !== 'cpu'
        : fastConversion === true;
      const requestedSpecificGpu = Boolean(encoderPref && encoderPref !== 'auto' && encoderPref !== 'cpu');
      const decoderThreads = requestedHardware ? 4 : 2;
      let hardwareFallbackReason = requestedHardware && !isHardwareEncoderName(encoders[0])
        ? 'unavailable'
        : null;

      for (const encoder of encoders) {
        try {
          if (cancelled()) throw abortError();
          let seconds = 0, diagnostics = '', terminalFailure = false;
          const isHardware = isHardwareEncoderName(encoder);
          const encoderLabel = hardwareEncoderLabel(encoder);
          const effectiveFallbackReason = isHardware ? null : hardwareFallbackReason;
          onPhase?.('transcoding', {
            encoder,
            encoderLabel,
            isHardware,
            targetCodec: target,
            fastConversion,
            downloadEncoder: encoderPref || (fastConversion ? 'auto' : 'cpu'),
            requestedSpecificGpu,
            hardwareFallbackReason: effectiveFallbackReason,
          });
          const prefixArgs = hardwareEncoderInputArgs(encoder);
          const videoArgs = videoArgsForEncoder(encoder, target, fastConversion || isHardware);
          const args = [
            '-y', '-hide_banner', '-loglevel', 'error', '-xerror', '-protocol_whitelist', 'file,pipe',
            '-filter_threads', '1', '-threads:v', String(decoderThreads),
            ...prefixArgs,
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
          return { codec: target, encoder, encoderLabel, isHardware, hardwareFallbackReason: isHardware ? null : hardwareFallbackReason, size };
        } catch (error) {
          if (encoder === softwareFallback || cancelled() || !error.hardwareEncoderFailed) throw error;
          hardwareFallbackReason = 'encoder-failed';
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
  DOWNLOAD_ENCODER_OPTIONS,
  MAX_CONCURRENT_TRANSCODES_MIN,
  MAX_CONCURRENT_TRANSCODES_MAX,
  DEFAULT_MAX_CONCURRENT_TRANSCODES,
  normalizeDownloadCodec,
  normalizeDownloadEncoder,
  normalizeMaxConcurrentTranscodes,
  getMaxConcurrentTranscodes,
  getActiveTranscodeCount,
  setMaxConcurrentTranscodes,
  normalizeVideoCodecName,
  downloadCodecMatches,
  downloadCodecLabel,
  isHardwareEncoderName,
  hardwareEncoderLabel,
  listAvailableEncoders,
  hasHevcEncoder,
  resolveEncoders,
  transcodeDownloadCodec,
  acquireTranscodeSlot: acquire,
  isTranscodeBusy,
  _clearEncoderListCache: () => encoderListCache.clear(),
};
