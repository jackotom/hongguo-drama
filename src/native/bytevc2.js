const fs = require('node:fs/promises');
const { removeOwnedFile, reserveOwnedFile } = require('./download-temporary');
const { localMediaEnv } = require('./child-env');

// Downloads and both prefetched episodes share one CPU budget; never restart an active conversion.
const waiting = [];
let converting = false;
const abortError = () => Object.assign(new Error('已取消 ByteVC2 转码'), { code: 'ERR_CANCELED' });

function drain() {
  if (converting || !waiting.length) return;
  waiting.sort((a, b) => b.getPriority() - a.getPriority());
  const next = waiting.shift();
  converting = true;
  next.cleanup();
  next.resolve(() => { converting = false; drain(); });
}

function acquire(signal, cancelToken, getPriority) {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      const index = waiting.indexOf(entry);
      if (index === -1) return;
      waiting.splice(index, 1);
      entry.cleanup();
      reject(abortError());
    };
    const entry = { resolve, getPriority, cleanup: () => {
      signal?.removeEventListener('abort', cancel);
      cancelToken?.unsubscribe(cancel);
    } };
    waiting.push(entry);
    signal?.addEventListener('abort', cancel, { once: true });
    cancelToken?.subscribe(cancel);
    if (signal?.aborted || cancelToken?.reason) cancel();
    drain();
  });
}

async function convertBytevc2({ executable, input, output, contentKey, duration, signal, cancelToken, onProgress, onPhase, onOutputCreated, reserveOutput, maxBytes = Infinity, getPriority = () => 0, fastConversion = false, downloadEncoder = null }) {
  const cancelled = () => signal?.aborted || cancelToken?.reason;
  if (cancelled()) throw abortError();
  if (!executable) throw Object.assign(new Error('未找到内置 ByteVC2 解码组件，请重新下载完整版本后重试'), { code:'LOCAL_MEDIA_TOOL_ERROR' });
  if (contentKey != null && !/^[a-f\d]{32}$/i.test(contentKey)) throw new Error('片源解密密钥格式无效');
  if (!Number.isFinite(duration) || duration <= 0 || !(maxBytes > 0) || input === output) throw new Error('ByteVC2 视频参数无效');
  if (converting || waiting.length) onPhase?.('queued');
  const release = await acquire(signal, cancelToken, getPriority);
  try {
    if (cancelled()) throw abortError();
    let identity, reservation, ownsReservation = false;
    const checkOutput = async () => {
      await reservation.check();
    };
    try {
      if (reserveOutput) reservation = await reserveOutput();
      else {
        ownsReservation = true;
        reservation = await reserveOwnedFile(output, stat => {
          identity = stat;
          onOutputCreated?.(identity);
        });
      }
      if (cancelled()) throw abortError();
      const inputArgs = [...(contentKey ? ['-decryption_key', contentKey] : []), '-i', input];
      const hwModule = require('./hardware-encoder');
      const normalizedEncoder = typeof downloadEncoder === 'string' && downloadEncoder.trim() ? downloadEncoder.trim().toLowerCase() : null;
      const forceCpu = normalizedEncoder === 'cpu';
      const preferredEncoders = normalizedEncoder && normalizedEncoder !== 'auto' && normalizedEncoder !== 'cpu'
        ? [`h264_${normalizedEncoder}`]
        : undefined;
      const useHardwareProbe = !forceCpu && fastConversion;
      const hardware = useHardwareProbe ? await hwModule.pickHardwareEncoder({ executable, inputArgs, preferredEncoders, signal, cancelToken }) : null;
      if (cancelled()) throw abortError();
      const hardwareEncoder = forceCpu
        ? null
        : useHardwareProbe
        ? hardware?.encoder
        : process.platform === 'darwin' && process.arch === 'arm64' ? 'h264_videotoolbox' : null;
      const encoders = hardwareEncoder ? [hardwareEncoder, 'libx264'] : ['libx264'];
      const decoderThreads = useHardwareProbe ? 4 : 2;
      let hardwareFallbackReason = useHardwareProbe && !hardwareEncoder ? 'unavailable' : null;
      for (const encoder of encoders) {
        try {
          if (cancelled()) throw abortError();
          let seconds = 0, diagnostics = '', terminalFailure = false;
          const metadata = { encoder, fastConversion: useHardwareProbe, decoderThreads, hardwareFallbackReason };
          onPhase?.('transcoding', metadata);
          const prefixArgs = typeof hwModule.hardwareEncoderInputArgs === 'function' ? hwModule.hardwareEncoderInputArgs(encoder) : [];
          const videoArgs = useHardwareProbe && encoder !== 'libx264'
            ? hwModule.hardwareEncoderArgs(encoder)
            : encoder === 'h264_videotoolbox'
            ? ['-c:v', encoder, '-allow_sw', '0', '-realtime', '0', '-q:v', '68', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-threads:v', '2']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
              '-threads:v', '2', '-x264-params', 'lookahead_threads=1'];
          const args = ['-y', '-hide_banner', '-loglevel', 'error', '-xerror', '-protocol_whitelist', 'file,pipe',
            '-filter_threads', '1', '-threads:v', String(decoderThreads), ...prefixArgs, ...inputArgs,
            '-map', '0:v:0', '-map', '0:a?', ...videoArgs,
            '-c:a', 'copy', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats',
            ...(Number.isFinite(maxBytes) ? ['-fs', String(maxBytes)] : []), '-f', 'mp4', output];
          await new Promise((resolve, reject) => {
            const child = require('node:child_process').spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: localMediaEnv(process.env, executable) });
            let killTimer, buffer = '', stopping = false;
            const stop = () => {
              if (stopping) return;
              stopping = true;
              child.kill('SIGTERM');
              killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
              killTimer.unref?.();
            };
            const cleanup = () => {
              clearTimeout(killTimer);
              signal?.removeEventListener('abort', stop);
              cancelToken?.unsubscribe(stop);
            };
            child.stdout.on('data', data => {
              buffer += data.toString();
              const lines = buffer.split('\n'); buffer = lines.pop();
              for (const line of lines) {
                const match = /^out_time_us=(\d+)/.exec(line);
                if (match) { seconds = Number(match[1]) / 1e6; onProgress?.(seconds); }
              }
            });
            // Classify privately; native diagnostics may contain keys and paths.
            child.stderr.on('data', data => {
              diagnostics = (diagnostics + data.toString()).slice(-65536);
              terminalFailure ||= /No space left|Permission denied|Input\/output error|Disk quota|Read-only file system|File too large|Cannot allocate memory|Out of memory|Invalid data found|Error while decoding|Error submitting packet|corrupt|decryption/i.test(diagnostics);
            });
            child.once('error', cause => { cleanup(); reject(Object.assign(new Error('无法启动内置 ByteVC2 解码组件'), { code:'LOCAL_MEDIA_TOOL_ERROR', cause })); });
            child.once('close', code => {
              cleanup();
              if (stopping || cancelled()) reject(abortError());
              else if (code !== 0) reject(Object.assign(new Error('ByteVC2 转码失败，请重新获取片源后重试'), {
                code: 'BYTEVC2_CONVERSION_FAILED',
                hardwareEncoderFailed: encoder !== 'libx264' && !terminalFailure
                  && /Unknown encoder.*h264_(?:videotoolbox|nvenc|amf|qsv|mf|vaapi)|(?:cannot|failed to) create.*compression session|h264_(?:videotoolbox|nvenc|amf|qsv|mf|vaapi)[^\n]*(?:error|failed)|Error while opening encoder|Cannot load (?:nvcuda|libcuda|nvEncodeAPI|libnvidia-encode|amfrt64)|No capable devices found|Driver does not support|minimum required Nvidia driver|AMF[^\n]*(?:not available|not supported|failed|error)|CreateComponent[^\n]*(?:failed|null)|Device creation failed|No VA display|vaapi_device|hwupload|MFXInit|libmfx|MFStartup|MediaFoundation/i.test(diagnostics),
              }));
              else resolve();
            });
            signal?.addEventListener('abort', stop, { once: true });
            cancelToken?.subscribe(stop);
            if (cancelled()) stop();
          });
          if (cancelled()) throw abortError();
          await checkOutput();
          const size = (await fs.stat(output)).size;
          if (size >= maxBytes) throw Object.assign(new Error('本集转码后过大，请下载后播放'), { code: 'MEDIA_TOO_LARGE' });
          if (!size || seconds < duration - 1) throw new Error('ByteVC2 转码结果不完整，请重试本集');
          return { codec: 'h264', size, ...metadata };
        } catch (error) {
          if (encoder === 'libx264' || cancelled()
            || !(error.hardwareEncoderFailed || error.code === 'MEDIA_TOO_LARGE')) throw error;
          hardwareFallbackReason = error.code === 'MEDIA_TOO_LARGE' ? 'output-too-large' : 'encoder-failed';
          await checkOutput();
          await fs.truncate(output, 0);
          onProgress?.(0);
        }
      }
    } catch (error) {
      if (reservation) await reservation.remove().catch(() => {});
      else if (identity) await removeOwnedFile(output, identity).catch(() => {});
      if (error.code === 'EEXIST') throw Object.assign(new Error('视频转换临时文件发生冲突，已有文件已保留，请重试'), { code: 'EEXIST' });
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
  } finally { release(); }
}

module.exports = { convertBytevc2 };
