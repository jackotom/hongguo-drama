// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const { once } = require('node:events');
const { R2_MIRROR_HOST } = require('./app-update');

const DEFAULT_UPDATE_CONCURRENCY = 4;
const MIN_UPDATE_CONCURRENCY = 1;
const MAX_UPDATE_CONCURRENCY = 8;
const DEFAULT_UPDATE_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB
const DEFAULT_UPDATE_MIN_PARALLEL_BYTES = 8 * 1024 * 1024; // 8 MiB
const DEFAULT_UPDATE_PROBE_SIZE = 1024 * 1024; // 1 MiB
const DEFAULT_UPDATE_MAX_RETRIES = 3;
const DEFAULT_UPDATE_IDLE_TIMEOUT_MS = 60000;
const DEFAULT_UPDATE_REQUEST_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 10;

const ATTACHED_PARALLEL_EXECUTOR = Symbol('hongguoParallelUpdateExecutor');

const NON_RETRYABLE_CODES = new Set([
  'ERR_CANCELED',
  'ENOSPC',
  'EACCES',
  'EPERM',
  'EROFS',
  'ENOTDIR',
  'EMFILE',
  'ERR_CHECKSUM_MISMATCH',
  'ERR_ETAG_MISMATCH',
  'ERR_UNTRUSTED_REDIRECT',
]);

const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
]);

function normalizeUpdateConcurrency(value) {
  const parsed = parseInt(value, 10);
  if (Number.isInteger(parsed) && parsed >= MIN_UPDATE_CONCURRENCY && parsed <= MAX_UPDATE_CONCURRENCY) {
    return parsed;
  }
  return DEFAULT_UPDATE_CONCURRENCY;
}

function normalizeBytesPerSecond(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

/**
 * Sliding-window + EMA transfer speed tracker.
 * Avoids early 1ms burst spikes, NaN/Infinity, and overly jittery instant readings.
 */
function createSpeedTracker({
  windowMs = 2500,
  minElapsedMs = 150,
  stallDecayMs = 2000,
  emaAlpha = 0.65,
  now = () => Date.now(),
} = {}) {
  const safeWindowMs = Math.max(250, Number(windowMs) || 2500);
  const safeMinElapsedMs = Math.max(50, Number(minElapsedMs) || 150);
  const safeStallDecayMs = Math.max(500, Number(stallDecayMs) || 2000);
  const alpha = Math.min(1, Math.max(0.1, Number(emaAlpha) || 0.65));
  const startedAt = now();
  const samples = [{ t: startedAt, bytes: 0 }];
  let smoothed = 0;
  let lastBytes = 0;
  let lastByteAt = startedAt;

  return {
    sample(currentBytes, { force = false, timestamp = now() } = {}) {
      const t = Number.isFinite(timestamp) ? timestamp : now();
      const bytes = Math.max(lastBytes, Number.isFinite(currentBytes) && currentBytes > 0 ? currentBytes : 0);
      if (bytes > lastBytes) {
        lastBytes = bytes;
        lastByteAt = t;
      }
      const lastSample = samples[samples.length - 1];
      if (t > lastSample.t) {
        samples.push({ t, bytes });
      } else {
        lastSample.bytes = Math.max(lastSample.bytes, bytes);
      }

      const cutoff = t - safeWindowMs;
      while (samples.length > 2 && samples[1].t <= cutoff) {
        samples.shift();
      }
      if (samples.length > 64) {
        samples.splice(1, samples.length - 64);
      }

      const oldest = samples[0];
      const windowDtMs = t - oldest.t;
      const windowDb = bytes - oldest.bytes;

      if (bytes <= 0) {
        smoothed = 0;
        return 0;
      }

      if (!force && t - lastByteAt >= safeStallDecayMs && windowDb <= 0) {
        smoothed = 0;
        return 0;
      }

      if (windowDtMs >= safeMinElapsedMs) {
        if (windowDb <= 0) {
          smoothed = smoothed > 0 ? smoothed * (1 - alpha) : 0;
          return normalizeBytesPerSecond(smoothed);
        }
        const instant = (windowDb * 1000) / windowDtMs;
        smoothed = smoothed > 0 ? smoothed * (1 - alpha) + instant * alpha : instant;
        return normalizeBytesPerSecond(smoothed);
      }

      if (force) {
        const totalDtMs = Math.max(50, t - startedAt);
        const avg = (bytes * 1000) / totalDtMs;
        smoothed = smoothed > 0 ? smoothed * (1 - alpha) + avg * alpha : avg;
        return normalizeBytesPerSecond(smoothed);
      }

      return normalizeBytesPerSecond(smoothed);
    },
  };
}

function createCancelledError() {
  return Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw createCancelledError();
}

function getHeader(headers, name) {
  if (!headers) return '';
  const lower = String(name || '').toLowerCase();
  if (typeof headers.get === 'function') {
    const value = headers.get(name) ?? headers.get(lower);
    return value == null ? '' : String(value);
  }
  let raw = headers[lower];
  if (raw == null) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) {
        raw = headers[key];
        break;
      }
    }
  }
  if (raw == null) return '';
  if (Array.isArray(raw)) {
    return raw.length ? String(raw[raw.length - 1]) : '';
  }
  return String(raw);
}

function parseContentRange(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start < 0 || end < start || total <= end) return null;
  return { start, end, total };
}

function normalizeEtag(value) {
  return String(value || '').trim();
}

function cancelResponseBody(response) {
  if (!response) return;
  try {
    if (typeof response.cancel === 'function') {
      const res = response.cancel();
      if (res && typeof res.catch === 'function') res.catch(() => {});
      return;
    }
  } catch {}
  const body = response.body;
  if (!body) return;
  try {
    if (typeof body.cancel === 'function') {
      const res = body.cancel();
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } else if (typeof body.destroy === 'function') {
      body.destroy();
    }
  } catch {}
}

function isNonRetryableError(error, signal) {
  if (signal?.aborted) return true;
  if (!error) return false;
  if (NON_RETRYABLE_CODES.has(error.code)) return true;
  if (typeof error.userMessage === 'string' && error.userMessage && error.noRetry !== false) {
    return true;
  }
  return false;
}

function delayAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createCancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readWebStreamToBuffer(body, expectedBytes, { signal, idleTimeoutMs, onDelta }) {
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  let idleTimer = null;
  let timedOut = false;

  const cancelReader = () => {
    try {
      const res = reader.cancel();
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {}
  };
  const onAbort = () => cancelReader();
  const resetIdle = () => {
    clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        timedOut = true;
        cancelReader();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    }
  };

  if (signal) {
    if (signal.aborted) {
      cancelReader();
      throw createCancelledError();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    resetIdle();
    while (true) {
      if (signal?.aborted) throw createCancelledError();
      const { done, value } = await reader.read();
      if (timedOut) throw Object.assign(new Error('Download chunk timed out'), { code: 'ETIMEDOUT' });
      if (done) break;
      resetIdle();
      const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += buf.length;
      if (expectedBytes > 0 && size > expectedBytes) {
        throw new Error(`分块返回字节数超出预期（预期 ${expectedBytes}，已收到 ${size}）`);
      }
      chunks.push(buf);
      if (onDelta) onDelta(buf.length);
    }
    if (expectedBytes > 0 && size !== expectedBytes) {
      throw new Error(`分块下载不完整（预期 ${expectedBytes}，实际 ${size}）`);
    }
    return Buffer.concat(chunks, size);
  } catch (err) {
    cancelReader();
    if (signal?.aborted) throw createCancelledError();
    if (timedOut) throw Object.assign(new Error('Download chunk timed out'), { code: 'ETIMEDOUT' });
    throw err;
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function readNodeStreamToBuffer(body, expectedBytes, { signal, idleTimeoutMs, onDelta, onCancel }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    let idleTimer = null;

    const cleanup = () => {
      clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onAbort);
      body.removeListener?.('data', onData);
      body.removeListener?.('end', onEnd);
      body.removeListener?.('error', onError);
      body.removeListener?.('aborted', onStreamAborted);
    };

    const destroyBody = () => {
      try { onCancel?.(); } catch {}
      try { body.destroy?.(); } catch {}
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyBody();
      reject(err);
    };

    const resetIdle = () => {
      clearTimeout(idleTimer);
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          fail(Object.assign(new Error('Download chunk timed out'), { code: 'ETIMEDOUT' }));
        }, idleTimeoutMs);
        idleTimer.unref?.();
      }
    };

    const onAbort = () => fail(createCancelledError());
    const onError = (err) => fail(signal?.aborted ? createCancelledError() : err);
    const onStreamAborted = () => fail(signal?.aborted ? createCancelledError() : new Error('响应流异常中断'));
    const onData = (chunk) => {
      if (settled) return;
      if (signal?.aborted) {
        fail(createCancelledError());
        return;
      }
      resetIdle();
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (expectedBytes > 0 && size > expectedBytes) {
        fail(new Error(`分块返回字节数超出预期（预期 ${expectedBytes}，已收到 ${size}）`));
        return;
      }
      chunks.push(buf);
      if (onDelta) onDelta(buf.length);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal?.aborted) {
        reject(createCancelledError());
        return;
      }
      if (expectedBytes > 0 && size !== expectedBytes) {
        reject(new Error(`分块下载不完整（预期 ${expectedBytes}，实际 ${size}）`));
        return;
      }
      resolve(Buffer.concat(chunks, size));
    };

    if (signal?.aborted) {
      fail(createCancelledError());
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    resetIdle();
    body.on('data', onData);
    body.once('end', onEnd);
    body.once('error', onError);
    body.once('aborted', onStreamAborted);
    body.resume?.();
  });
}

async function readResponseToBuffer(response, expectedBytes, opts) {
  const body = response?.body;
  if (!body) throw new Error('Empty response body');
  if (typeof body.getReader === 'function') {
    return readWebStreamToBuffer(body, expectedBytes, opts);
  }
  if (typeof body.on === 'function') {
    return readNodeStreamToBuffer(body, expectedBytes, { ...opts, onCancel: response.cancel });
  }
  throw new Error('Unsupported response stream');
}

async function pipeWebStreamToFile(body, destPath, { signal, idleTimeoutMs, hashAlgorithm, hashEncoding, onDelta }) {
  const reader = body.getReader();
  const writer = fs.createWriteStream(destPath);
  const hash = hashAlgorithm ? crypto.createHash(hashAlgorithm) : null;
  let received = 0;
  let idleTimer = null;
  let timedOut = false;

  const writerDone = new Promise((resolve, reject) => {
    writer.once('error', reject);
    writer.once('finish', resolve);
  });

  const cancelReader = () => {
    try {
      const res = reader.cancel();
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {}
  };
  const onAbort = () => cancelReader();
  const resetIdle = () => {
    clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        timedOut = true;
        cancelReader();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    }
  };

  if (signal) {
    if (signal.aborted) {
      writer.destroy();
      cancelReader();
      writerDone.catch(() => {});
      throw createCancelledError();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    resetIdle();
    while (true) {
      if (signal?.aborted) throw createCancelledError();
      const { done, value } = await reader.read();
      if (timedOut) throw Object.assign(new Error('Download timed out'), { code: 'ETIMEDOUT' });
      if (done) break;
      resetIdle();
      const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
      if (hash) hash.update(buf);
      received += buf.length;
      if (!writer.write(buf)) await once(writer, 'drain');
      if (onDelta) onDelta(buf.length);
    }
    writer.end();
    await writerDone;
    return {
      receivedBytes: received,
      hash: hash ? hash.digest(hashEncoding || 'hex') : '',
    };
  } catch (err) {
    writer.destroy();
    cancelReader();
    writerDone.catch(() => {});
    if (signal?.aborted) throw createCancelledError();
    if (timedOut) throw Object.assign(new Error('Download timed out'), { code: 'ETIMEDOUT' });
    throw err;
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function pipeNodeStreamToFile(body, destPath, { signal, idleTimeoutMs, hashAlgorithm, hashEncoding, onDelta, onCancel }) {
  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(destPath);
    const hash = hashAlgorithm ? crypto.createHash(hashAlgorithm) : null;
    let received = 0;
    let settled = false;
    let idleTimer = null;

    const cleanup = () => {
      clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onAbort);
      body.removeListener?.('data', onData);
      body.removeListener?.('end', onEnd);
      body.removeListener?.('error', onError);
      body.removeListener?.('aborted', onStreamAborted);
      writer.removeListener?.('drain', onDrain);
      writer.removeListener?.('error', onError);
      writer.removeListener?.('finish', onFinish);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { onCancel?.(); } catch {}
      try { body.destroy?.(); } catch {}
      try { writer.destroy(); } catch {}
      reject(err);
    };

    const resetIdle = () => {
      clearTimeout(idleTimer);
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          fail(Object.assign(new Error('Download timed out'), { code: 'ETIMEDOUT' }));
        }, idleTimeoutMs);
        idleTimer.unref?.();
      }
    };

    const onAbort = () => fail(createCancelledError());
    const onError = (err) => fail(signal?.aborted ? createCancelledError() : err);
    const onStreamAborted = () => fail(signal?.aborted ? createCancelledError() : new Error('响应流异常中断'));
    const onDrain = () => {
      if (!settled) body.resume?.();
    };
    const onData = (chunk) => {
      if (settled) return;
      if (signal?.aborted) {
        fail(createCancelledError());
        return;
      }
      resetIdle();
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (hash) hash.update(buf);
      received += buf.length;
      if (onDelta) onDelta(buf.length);
      if (!writer.write(buf)) {
        body.pause?.();
      }
    };
    const onEnd = () => {
      if (settled) return;
      if (signal?.aborted) {
        fail(createCancelledError());
        return;
      }
      writer.end();
    };
    const onFinish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal?.aborted) {
        reject(createCancelledError());
        return;
      }
      resolve({
        receivedBytes: received,
        hash: hash ? hash.digest(hashEncoding || 'hex') : '',
      });
    };

    if (signal?.aborted) {
      fail(createCancelledError());
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    resetIdle();
    writer.on('drain', onDrain);
    writer.once('error', onError);
    writer.once('finish', onFinish);
    body.on('data', onData);
    body.once('end', onEnd);
    body.once('error', onError);
    body.once('aborted', onStreamAborted);
    body.resume?.();
  });
}

async function pipeResponseToFile(response, destPath, opts) {
  const body = response?.body;
  if (!body) throw new Error('Empty response body');
  if (typeof body.getReader === 'function') {
    return pipeWebStreamToFile(body, destPath, opts);
  }
  if (typeof body.on === 'function') {
    return pipeNodeStreamToFile(body, destPath, { ...opts, onCancel: response.cancel });
  }
  throw new Error('Unsupported response stream');
}

function computeFileHash(filePath, algorithm, encoding = 'hex', signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createCancelledError());
      return;
    }
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      stream.destroy();
      reject(createCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    stream.once('end', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(hash.digest(encoding));
    });
  });
}

function verifyExpectedHash(actualHash, expectedHash, algorithm, encoding) {
  if (!expectedHash) return;
  const matched = encoding === 'hex'
    ? String(actualHash || '').toLowerCase() === String(expectedHash).toLowerCase()
    : String(actualHash || '') === String(expectedHash);
  if (!matched) {
    throw Object.assign(
      new Error(`${algorithm} checksum mismatch, expected ${expectedHash}, got ${actualHash}`),
      { code: 'ERR_CHECKSUM_MISMATCH' },
    );
  }
}

function unlinkBestEffort(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch {}
}

async function writeBufferAll(fh, buf, position) {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesWritten } = await fh.write(buf, offset, buf.length - offset, position + offset);
    if (!bytesWritten) {
      throw new Error('写入更新分块失败（写入 0 字节）');
    }
    offset += bytesWritten;
  }
}

/**
 * Download an update package to `destination` using concurrent HTTP Range chunks when supported,
 * automatically falling back to single-stream download when concurrency <= 1, the file is small,
 * or the server ignores Range requests.
 */
async function downloadUpdateParallel({
  url,
  destination,
  requestRange,
  concurrency = DEFAULT_UPDATE_CONCURRENCY,
  chunkSize = DEFAULT_UPDATE_CHUNK_SIZE,
  minParallelBytes = DEFAULT_UPDATE_MIN_PARALLEL_BYTES,
  probeSize = DEFAULT_UPDATE_PROBE_SIZE,
  maxRetries = DEFAULT_UPDATE_MAX_RETRIES,
  idleTimeoutMs = DEFAULT_UPDATE_IDLE_TIMEOUT_MS,
  requestTimeoutMs = DEFAULT_UPDATE_REQUEST_TIMEOUT_MS,
  signal: externalSignal = null,
  expectedSize = 0,
  onProgress = null,
  hashAlgorithm = '',
  hashEncoding = 'hex',
  expectedHash = '',
  assertFinalUrl = null,
}) {
  const originalUrl = String(url instanceof URL ? url.toString() : url || '');
  const effectiveConcurrency = normalizeUpdateConcurrency(concurrency);
  const safeChunkSize = Math.max(64 * 1024, Number(chunkSize) || DEFAULT_UPDATE_CHUNK_SIZE);
  const safeMinParallel = Math.max(safeChunkSize, Number(minParallelBytes) || DEFAULT_UPDATE_MIN_PARALLEL_BYTES);
  const safeProbeSize = Math.max(64 * 1024, Math.min(safeChunkSize, Number(probeSize) || DEFAULT_UPDATE_PROBE_SIZE));
  const safeMaxRetries = Math.max(0, Number.isFinite(Number(maxRetries)) ? Number(maxRetries) : DEFAULT_UPDATE_MAX_RETRIES);

  const controller = new AbortController();
  const { signal } = controller;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const speedTracker = createSpeedTracker();
  let totalBytes = Number(expectedSize) || 0;
  let lastEmitAt = 0;
  let lastEmitPercent = -1;
  let lastReportedBytes = 0;

  const emitProgress = (currentBytes, force = false) => {
    if (typeof onProgress !== 'function') return;
    const clampedTotal = totalBytes > 0 ? totalBytes : 0;
    const monotonicBytes = clampedTotal > 0
      ? Math.min(clampedTotal, Math.max(lastReportedBytes, currentBytes))
      : Math.max(lastReportedBytes, currentBytes);
    const percent = clampedTotal > 0
      ? Math.max(0, Math.min(100, (monotonicBytes / clampedTotal) * 100))
      : 0;
    const now = Date.now();
    const flooredPercent = Math.floor(percent);
    const elapsedSinceEmit = now - lastEmitAt;
    if (!force && elapsedSinceEmit < 120 && flooredPercent === lastEmitPercent) {
      return;
    }
    if (!force && flooredPercent === lastEmitPercent && elapsedSinceEmit < 400) {
      return;
    }
    const delta = Math.max(0, monotonicBytes - lastReportedBytes);
    lastReportedBytes = monotonicBytes;
    lastEmitAt = now;
    lastEmitPercent = flooredPercent;
    const bytesPerSecond = speedTracker.sample(monotonicBytes, { force, timestamp: now });
    onProgress({
      total: clampedTotal,
      delta,
      transferred: monotonicBytes,
      percent,
      bytesPerSecond,
    });
  };

  const finishSingleStreamResponse = async (res) => {
    const contentLength = Number(getHeader(res.headers, 'content-length')) || 0;
    if (contentLength > 0) totalBytes = contentLength;
    let received = 0;
    const result = await pipeResponseToFile(res, destination, {
      signal,
      idleTimeoutMs,
      hashAlgorithm,
      hashEncoding,
      onDelta: (delta) => {
        received += delta;
        emitProgress(received, false);
      },
    });
    throwIfAborted(signal);
    if (totalBytes <= 0) totalBytes = result.receivedBytes;
    verifyExpectedHash(result.hash, expectedHash, hashAlgorithm, hashEncoding);
    emitProgress(totalBytes, true);
    return {
      totalBytes,
      transferred: result.receivedBytes,
      hash: result.hash,
      parallel: false,
      concurrency: 1,
    };
  };

  const runPlainSingleStream = async () => {
    throwIfAborted(signal);
    const res = await requestRange(originalUrl, {
      rangeHeader: '',
      signal,
      timeoutMs: requestTimeoutMs,
    });
    if (res.finalUrl) assertFinalUrl?.(res.finalUrl);
    if (res.status < 200 || res.status >= 300) {
      cancelResponseBody(res);
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return finishSingleStreamResponse(res);
  };

  try {
    throwIfAborted(signal);

    // Concurrency 1: plain single-stream download without Range overhead.
    if (effectiveConcurrency <= 1) {
      return await runPlainSingleStream();
    }

    // Probe first range block to detect Range support, total length, ETag, and resolved redirect URL.
    const probeRes = await requestRange(originalUrl, {
      rangeHeader: `bytes=0-${safeProbeSize - 1}`,
      signal,
      timeoutMs: requestTimeoutMs,
    });
    if (probeRes.finalUrl) assertFinalUrl?.(probeRes.finalUrl);

    if (probeRes.status === 200) {
      return await finishSingleStreamResponse(probeRes);
    }
    if (probeRes.status === 416) {
      cancelResponseBody(probeRes);
      return await runPlainSingleStream();
    }
    if (probeRes.status !== 206) {
      cancelResponseBody(probeRes);
      const err = new Error(`HTTP ${probeRes.status}`);
      err.status = probeRes.status;
      throw err;
    }

    const rangeInfo = parseContentRange(getHeader(probeRes.headers, 'content-range'));
    if (!rangeInfo || rangeInfo.start !== 0) {
      cancelResponseBody(probeRes);
      return await runPlainSingleStream();
    }

    totalBytes = rangeInfo.total;
    const probeEtag = normalizeEtag(getHeader(probeRes.headers, 'etag'));
    let resolvedUrl = probeRes.finalUrl || originalUrl;
    const firstChunkLen = rangeInfo.end - rangeInfo.start + 1;
    let confirmedBytes = 0;

    const firstBuf = await readResponseToBuffer(probeRes, firstChunkLen, {
      signal,
      idleTimeoutMs,
      onDelta: (delta) => {
        confirmedBytes += delta;
        emitProgress(confirmedBytes, false);
      },
    });
    throwIfAborted(signal);

    // Entire file fit inside the first probe chunk.
    if (firstBuf.length >= totalBytes) {
      await fsp.writeFile(destination, firstBuf);
      const hash = hashAlgorithm
        ? crypto.createHash(hashAlgorithm).update(firstBuf).digest(hashEncoding)
        : '';
      verifyExpectedHash(hash, expectedHash, hashAlgorithm, hashEncoding);
      emitProgress(totalBytes, true);
      return {
        totalBytes,
        transferred: totalBytes,
        hash,
        parallel: false,
        concurrency: 1,
      };
    }

    const isParallel = totalBytes >= safeMinParallel && effectiveConcurrency > 1;
    const jobs = [];
    if (!isParallel) {
      jobs.push({ id: 0, start: firstBuf.length, end: totalBytes - 1, length: totalBytes - firstBuf.length });
    } else {
      let id = 0;
      for (let offset = firstBuf.length; offset < totalBytes; offset += safeChunkSize) {
        const end = Math.min(totalBytes - 1, offset + safeChunkSize - 1);
        jobs.push({ id: id++, start: offset, end, length: end - offset + 1 });
      }
    }

    const inFlightBytes = new Map();
    const sumCurrentBytes = () => {
      let sum = confirmedBytes;
      for (const value of inFlightBytes.values()) sum += value;
      return sum;
    };

    const workerCount = isParallel ? Math.max(1, Math.min(effectiveConcurrency, jobs.length)) : 1;
    const fh = await fsp.open(destination, 'w');
    let firstError = null;
    try {
      await writeBufferAll(fh, firstBuf, 0);
      let cursor = 0;

      const fetchAndWriteChunk = async (job) => {
        let lastErr = null;
        let useOriginalOnRetry = false;
        for (let attempt = 0; attempt <= safeMaxRetries; attempt += 1) {
          throwIfAborted(signal);
          const targetUrl = useOriginalOnRetry ? originalUrl : resolvedUrl;
          inFlightBytes.set(job.id, 0);
          try {
            const res = await requestRange(targetUrl, {
              rangeHeader: `bytes=${job.start}-${job.end}`,
              signal,
              timeoutMs: requestTimeoutMs,
            });
            if (res.finalUrl) {
              assertFinalUrl?.(res.finalUrl);
              if (useOriginalOnRetry) {
                resolvedUrl = res.finalUrl;
                useOriginalOnRetry = false;
              }
            }
            if (res.status !== 206) {
              cancelResponseBody(res);
              const err = new Error(`分块请求未返回 206（HTTP ${res.status}）`);
              err.status = res.status;
              if ([401, 403, 410].includes(res.status) && targetUrl !== originalUrl) {
                useOriginalOnRetry = true;
              }
              throw err;
            }
            const chunkRange = parseContentRange(getHeader(res.headers, 'content-range'));
            if (!chunkRange || chunkRange.start !== job.start || chunkRange.end !== job.end || chunkRange.total !== totalBytes) {
              cancelResponseBody(res);
              throw new Error('分块 Content-Range 与请求范围不匹配');
            }
            const chunkEtag = normalizeEtag(getHeader(res.headers, 'etag'));
            if (probeEtag && chunkEtag && chunkEtag !== probeEtag) {
              cancelResponseBody(res);
              throw Object.assign(new Error('更新包在下载过程中发生变化（ETag 不一致）'), { code: 'ERR_ETAG_MISMATCH' });
            }
            const buf = await readResponseToBuffer(res, job.length, {
              signal,
              idleTimeoutMs,
              onDelta: (delta) => {
                inFlightBytes.set(job.id, (inFlightBytes.get(job.id) || 0) + delta);
                emitProgress(sumCurrentBytes(), false);
              },
            });
            throwIfAborted(signal);
            await writeBufferAll(fh, buf, job.start);
            inFlightBytes.delete(job.id);
            confirmedBytes += buf.length;
            emitProgress(sumCurrentBytes(), false);
            return;
          } catch (error) {
            inFlightBytes.delete(job.id);
            if (isNonRetryableError(error, signal)) throw error;
            if (targetUrl !== originalUrl) useOriginalOnRetry = true;
            lastErr = error;
            if (attempt < safeMaxRetries) {
              await delayAbortable(200 * (attempt + 1), signal);
            }
          }
        }
        throw lastErr;
      };

      const workers = Array.from({ length: workerCount }, async () => {
        try {
          while (!firstError) {
            throwIfAborted(signal);
            const idx = cursor;
            if (idx >= jobs.length) break;
            cursor += 1;
            await fetchAndWriteChunk(jobs[idx]);
          }
        } catch (error) {
          if (!firstError) {
            firstError = error;
            controller.abort();
          }
          throw error;
        }
      });

      // Wait for every worker to settle before closing the file handle (prevents EBADF).
      await Promise.allSettled(workers);
      if (firstError) throw firstError;
    } finally {
      await fh.close();
    }

    throwIfAborted(signal);
    const actualHash = hashAlgorithm
      ? await computeFileHash(destination, hashAlgorithm, hashEncoding, signal)
      : '';
    verifyExpectedHash(actualHash, expectedHash, hashAlgorithm, hashEncoding);
    emitProgress(totalBytes, true);
    return {
      totalBytes,
      transferred: totalBytes,
      hash: actualHash,
      parallel: isParallel,
      concurrency: workerCount,
    };
  } catch (err) {
    unlinkBestEffort(destination);
    throw err;
  } finally {
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    controller.abort();
  }
}

function buildExecutorRequestOptions(rawUrl, baseHeaders, rangeHeader) {
  const parsed = new URL(String(rawUrl));
  const headers = {};
  if (baseHeaders && typeof baseHeaders === 'object') {
    for (const [key, value] of Object.entries(baseHeaders)) {
      if (value != null) headers[key] = value;
    }
  }
  if (!getHeader(headers, 'user-agent')) headers['User-Agent'] = 'electron-builder';
  if (!getHeader(headers, 'cache-control') && parsed.hostname.toLowerCase() !== R2_MIRROR_HOST) {
    headers['Cache-Control'] = 'no-cache';
  }
  if (rangeHeader) headers.Range = rangeHeader;
  else {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'range') delete headers[key];
    }
  }
  return {
    method: 'GET',
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : undefined,
    path: `${parsed.pathname}${parsed.search}`,
    headers,
    redirect: 'manual',
  };
}

function stripCrossOriginHeaders(headers, fromUrl, toUrl) {
  try {
    const a = new URL(fromUrl);
    const b = new URL(toUrl);
    if (a.origin === b.origin) return headers;
  } catch {
    return headers;
  }
  const cleaned = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

function validateRedirectTarget(fromUrl, rawLocation) {
  const fromParsed = new URL(String(fromUrl));
  const nextParsed = new URL(String(rawLocation), fromParsed);
  if (!['http:', 'https:'].includes(nextParsed.protocol)) {
    throw Object.assign(new Error(`Unsupported redirect protocol: ${nextParsed.protocol}`), { code: 'ERR_UNTRUSTED_REDIRECT' });
  }
  if (fromParsed.protocol === 'https:' && nextParsed.protocol !== 'https:') {
    throw Object.assign(new Error('Refusing HTTPS to HTTP redirect downgrade'), { code: 'ERR_UNTRUSTED_REDIRECT' });
  }
  return nextParsed.toString();
}

function createHttpExecutorRangeRequester(httpExecutor, baseHeaders = {}) {
  return function requestRange(initialUrl, { rangeHeader, signal, timeoutMs = DEFAULT_UPDATE_REQUEST_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let activeRequest = null;
      let timer = null;

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        const current = activeRequest;
        activeRequest = null;
        try { current?.abort?.(); } catch {}
        reject(err);
      };

      const onAbort = () => fail(createCancelledError());

      if (signal?.aborted) {
        reject(createCancelledError());
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      const sendHop = (currentUrl, hopHeaders, redirectCount) => {
        if (settled) return;
        clearTimeout(timer);
        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            fail(Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' }));
          }, timeoutMs);
          timer.unref?.();
        }
        const requestOptions = buildExecutorRequestOptions(currentUrl, hopHeaders, rangeHeader);
        let req;
        try {
          req = httpExecutor.createRequest(requestOptions, (response) => {
            if (settled || req !== activeRequest) {
              try { response.destroy?.(); } catch {}
              return;
            }
            const status = Number(response.statusCode) || 0;
            const location = getHeader(response.headers, 'location');
            if ([301, 302, 303, 307, 308].includes(status) && location) {
              activeRequest = null;
              try { response.destroy?.(); } catch {}
              if (redirectCount >= MAX_REDIRECTS) {
                fail(new Error(`Too many redirects (> ${MAX_REDIRECTS})`));
                return;
              }
              let nextUrl;
              try { nextUrl = validateRedirectTarget(currentUrl, location); }
              catch (err) { fail(err); return; }
              const nextHeaders = stripCrossOriginHeaders(hopHeaders, currentUrl, nextUrl);
              sendHop(nextUrl, nextHeaders, redirectCount + 1);
              return;
            }
            settled = true;
            cleanup();
            // Pause before microtask handoff so Electron/Node response streams never drop early chunks.
            response.pause?.();
            resolve({
              status,
              headers: response.headers || {},
              finalUrl: currentUrl,
              body: response,
              cancel: () => {
                try { req.abort?.(); } catch {}
                try { response.destroy?.(); } catch {}
              },
            });
          });
        } catch (err) {
          fail(err);
          return;
        }
        activeRequest = req;
        req.on('error', (err) => {
          if (req !== activeRequest) return;
          fail(signal?.aborted ? createCancelledError() : err);
        });
        req.on('redirect', (_statusCode, _method, redirectUrl) => {
          if (settled || req !== activeRequest) return;
          // Detach activeRequest before aborting so Electron's ERR_ABORTED on the old hop cannot fail the next hop.
          activeRequest = null;
          try { req.abort?.(); } catch {}
          if (redirectCount >= MAX_REDIRECTS) {
            fail(new Error(`Too many redirects (> ${MAX_REDIRECTS})`));
            return;
          }
          let nextUrl;
          try { nextUrl = validateRedirectTarget(currentUrl, redirectUrl); }
          catch (err) { fail(err); return; }
          const nextHeaders = stripCrossOriginHeaders(hopHeaders, currentUrl, nextUrl);
          sendHop(nextUrl, nextHeaders, redirectCount + 1);
        });
        req.end();
      };

      sendHop(String(initialUrl), baseHeaders, 0);
    });
  };
}

function resolveElectronUpdaterHash(options = {}) {
  const sha512 = options.sha512;
  if (sha512 != null) {
    const isHex = sha512.length === 128 && !sha512.includes('+') && !sha512.includes('Z') && !sha512.includes('=');
    return {
      hashAlgorithm: 'sha512',
      hashEncoding: isHex ? 'hex' : 'base64',
      expectedHash: sha512,
    };
  }
  if (options.sha2 != null) {
    return {
      hashAlgorithm: 'sha256',
      hashEncoding: 'hex',
      expectedHash: options.sha2,
    };
  }
  return { hashAlgorithm: '', hashEncoding: 'hex', expectedHash: '' };
}

/**
 * Wrap electron-updater's httpExecutor.download so macOS and Windows NSIS updates
 * automatically use concurrent Range downloads when concurrency > 1.
 */
function attachParallelUpdateDownload(updater, {
  getConcurrency = () => DEFAULT_UPDATE_CONCURRENCY,
  chunkSize = DEFAULT_UPDATE_CHUNK_SIZE,
  minParallelBytes = DEFAULT_UPDATE_MIN_PARALLEL_BYTES,
  probeSize = DEFAULT_UPDATE_PROBE_SIZE,
  maxRetries = DEFAULT_UPDATE_MAX_RETRIES,
  idleTimeoutMs = DEFAULT_UPDATE_IDLE_TIMEOUT_MS,
  requestTimeoutMs = DEFAULT_UPDATE_REQUEST_TIMEOUT_MS,
} = {}) {
  const httpExecutor = updater?.httpExecutor;
  if (!httpExecutor || typeof httpExecutor.download !== 'function' || typeof httpExecutor.createRequest !== 'function') {
    return false;
  }
  if (httpExecutor[ATTACHED_PARALLEL_EXECUTOR]) return true;

  const originalDownload = httpExecutor.download.bind(httpExecutor);
  httpExecutor[ATTACHED_PARALLEL_EXECUTOR] = true;

  httpExecutor.download = async function parallelExecutorDownload(url, destination, options = {}) {
    const concurrency = normalizeUpdateConcurrency(typeof getConcurrency === 'function' ? getConcurrency() : DEFAULT_UPDATE_CONCURRENCY);
    if (concurrency <= 1) {
      return originalDownload(url, destination, options);
    }

    const hashSpec = resolveElectronUpdaterHash(options);
    const requestRange = createHttpExecutorRangeRequester(httpExecutor, options.headers || {});

    const runWithSignal = (signal) => downloadUpdateParallel({
      url,
      destination,
      requestRange,
      concurrency,
      chunkSize,
      minParallelBytes,
      probeSize,
      maxRetries,
      idleTimeoutMs,
      requestTimeoutMs,
      signal,
      onProgress: typeof options.onProgress === 'function' ? options.onProgress : null,
      ...hashSpec,
    }).then(() => destination);

    const token = options.cancellationToken;
    if (token && typeof token.createPromise === 'function') {
      return token.createPromise((resolve, reject, onCancel) => {
        const controller = new AbortController();
        onCancel(() => controller.abort());
        runWithSignal(controller.signal).then(resolve, reject);
      });
    }

    const controller = new AbortController();
    return runWithSignal(controller.signal);
  };

  return true;
}

module.exports = {
  DEFAULT_UPDATE_CONCURRENCY,
  MIN_UPDATE_CONCURRENCY,
  MAX_UPDATE_CONCURRENCY,
  DEFAULT_UPDATE_CHUNK_SIZE,
  DEFAULT_UPDATE_MIN_PARALLEL_BYTES,
  DEFAULT_UPDATE_PROBE_SIZE,
  DEFAULT_UPDATE_MAX_RETRIES,
  normalizeUpdateConcurrency,
  normalizeBytesPerSecond,
  createSpeedTracker,
  getHeader,
  parseContentRange,
  computeFileHash,
  downloadUpdateParallel,
  createHttpExecutorRangeRequester,
  attachParallelUpdateDownload,
};
