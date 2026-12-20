// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const { pipeline } = require('node:stream/promises');
const { createAbortController, abortError, throwIfAborted } = require('./request-signal');

const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_MIN_PARALLEL_BYTES = 3 * 1024 * 1024; // 3 MiB
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_GLOBAL_MAX_CHUNKS = 8;
const DEFAULT_MAX_RETRIES = 2;

function createSemaphore(maxPermits = DEFAULT_GLOBAL_MAX_CHUNKS) {
  const limit = Math.max(1, Number(maxPermits) || DEFAULT_GLOBAL_MAX_CHUNKS);
  let active = 0;
  const queue = [];

  const release = () => {
    active = Math.max(0, active - 1);
    while (queue.length > 0 && active < limit) {
      const next = queue.shift();
      if (next.cancelled) continue;
      active += 1;
      next.grant();
      return;
    }
  };

  const acquire = (signal) => {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (active < limit) {
      active += 1;
      let released = false;
      return Promise.resolve(() => {
        if (released) return;
        released = true;
        release();
      });
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        cancelled: false,
        grant: () => {
          if (signal) signal.removeEventListener('abort', onAbort);
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            release();
          });
        },
      };
      const onAbort = () => {
        waiter.cancelled = true;
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        reject(abortError(signal));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
    });
  };

  return {
    acquire,
    getActive: () => active,
    getLimit: () => limit,
  };
}

const sharedDownloadSemaphore = createSemaphore(DEFAULT_GLOBAL_MAX_CHUNKS);

function parseContentRangeTotal(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start < 0 || end < start || total <= end) return null;
  return { start, end, total };
}

const NON_RETRYABLE_CODES = new Set([
  'ENOSPC', 'EACCES', 'ENOTDIR', 'EMFILE', 'EBUSY', 'EPERM',
  'SECURITY_BLOCKED', 'LOCAL_MEDIA_TOOL_ERROR', 'ERR_CANCELED', 'ERR_WEB_MEDIA_ADDRESS',
]);

function isNonRetryableError(error, signal, cancelToken) {
  if (signal?.aborted || cancelToken?.reason) return true;
  if (!error) return false;
  if (NON_RETRYABLE_CODES.has(error.code)) return true;
  return false;
}

function collectCandidatePlayInfos(playInfo) {
  const base = { ...playInfo };
  const list = [base];
  const seen = new Set([base.url]);
  if (Array.isArray(playInfo?.variants)) {
    for (const v of playInfo.variants) {
      if (!v?.url || seen.has(v.url)) continue;
      // Only fail over across CDN mirrors of the exact same rendition (never cross quality tiers).
      if ((v.codec || '') !== (base.codec || '')) continue;
      if ((v.contentKey || null) !== (base.contentKey || null)) continue;
      if ((Number(v.width) || 0) !== (Number(base.width) || 0)) continue;
      if ((Number(v.height) || 0) !== (Number(base.height) || 0)) continue;
      if ((v.quality || '') !== (base.quality || '')) continue;
      seen.add(v.url);
      list.push({ ...base, ...v, variants: undefined });
    }
  }
  return list;
}

function createCdnLinePicker() {
  const rates = new Map(); // hostname -> { ewmaBps, fails, cooldownUntil }

  const hostOf = (url) => {
    try { return new URL(url).hostname; } catch { return ''; }
  };

  const order = (candidates) => {
    if (candidates.length <= 1) return candidates;
    const now = Date.now();
    return [...candidates].sort((a, b) => {
      const sa = rates.get(hostOf(a.url));
      const sb = rates.get(hostOf(b.url));
      const coolA = sa && sa.cooldownUntil > now ? 1 : 0;
      const coolB = sb && sb.cooldownUntil > now ? 1 : 0;
      if (coolA !== coolB) return coolA - coolB;
      const bpsA = sa?.ewmaBps || 0;
      const bpsB = sb?.ewmaBps || 0;
      if (bpsA !== bpsB) return bpsB - bpsA;
      return 0;
    });
  };

  const noteRate = (url, bytes, elapsedMs) => {
    const host = hostOf(url);
    if (!host || bytes <= 0 || elapsedMs <= 0) return;
    const bps = (bytes * 1000) / Math.max(1, elapsedMs);
    const prev = rates.get(host);
    rates.set(host, {
      ewmaBps: prev?.ewmaBps ? prev.ewmaBps * 0.65 + bps * 0.35 : bps,
      fails: 0,
      cooldownUntil: 0,
    });
  };

  const noteFail = (url) => {
    const host = hostOf(url);
    if (!host) return;
    const prev = rates.get(host) || { ewmaBps: 0, fails: 0, cooldownUntil: 0 };
    const fails = prev.fails + 1;
    rates.set(host, {
      ewmaBps: prev.ewmaBps * 0.5,
      fails,
      cooldownUntil: Date.now() + Math.min(60000, 10000 * fails),
    });
  };

  return { order, noteRate, noteFail };
}

const sharedCdnPicker = createCdnLinePicker();

async function streamToBuffer(stream, expectedBytes, signal, onDelta) {
  const chunks = [];
  let size = 0;
  const onAbort = () => { try { stream.destroy(); } catch (_) {} };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throw abortError(signal);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    for await (const chunk of stream) {
      if (signal?.aborted) throw abortError(signal);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (expectedBytes > 0 && size > expectedBytes) {
        throw new Error('分块返回字节数超出预期');
      }
      chunks.push(buf);
      if (onDelta) onDelta(buf.length);
    }
    if (expectedBytes > 0 && size !== expectedBytes) {
      throw new Error(`分块下载不完整（预期 ${expectedBytes}，实际 ${size}）`);
    }
    return Buffer.concat(chunks, size);
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Download a media URL into `tmpPath` using concurrent HTTP Range chunks when supported,
 * seamlessly falling back to single-stream download for small files or non-Range servers.
 */
async function downloadMediaToFile({
  playInfo,
  tmpPath,
  requestMedia,
  cancelToken,
  signal: externalSignal,
  onProgress,
  onWriter,
  chunkSize = DEFAULT_CHUNK_SIZE,
  minParallelBytes = DEFAULT_MIN_PARALLEL_BYTES,
  concurrency = DEFAULT_CONCURRENCY,
  maxRetries = DEFAULT_MAX_RETRIES,
  cdnPicker = sharedCdnPicker,
  semaphore = sharedDownloadSemaphore,
}) {
  const controller = createAbortController();
  const { signal } = controller;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  let unsubscribeCancel = null;
  if (cancelToken && typeof cancelToken.subscribe === 'function') {
    unsubscribeCancel = () => { try { cancelToken.unsubscribe(onExternalAbort); } catch (_) {} };
    cancelToken.subscribe(onExternalAbort);
  }
  const checkCancelled = () => {
    cancelToken?.throwIfRequested?.();
    throwIfAborted(signal);
  };

  let receivedBytes = 0;
  let totalBytes = 0;
  let lastProgressAt = 0;
  const emitProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 150) return;
    lastProgressAt = now;
    onProgress({ receivedBytes, totalBytes });
  };

  const candidates = cdnPicker.order(collectCandidatePlayInfos(playInfo));
  const probeSize = Math.max(256 * 1024, Math.min(chunkSize, 1024 * 1024));

  try {
    checkCancelled();
    // Probe byte 0..(probeSize-1) to detect Range support & total length while already pulling the first block.
    let probeRes = null;
    let probeInfo = candidates[0];
    let probeStarted = Date.now();
    for (let i = 0; i < candidates.length; i += 1) {
      checkCancelled();
      probeInfo = candidates[i];
      probeStarted = Date.now();
      try {
        probeRes = await requestMedia(probeInfo, {
          cancelToken,
          signal,
          headers: { Range: `bytes=0-${probeSize - 1}` },
        });
        break;
      } catch (error) {
        if (isNonRetryableError(error, signal, cancelToken)) throw error;
        cdnPicker.noteFail(probeInfo.url);
        if (i === candidates.length - 1) throw error;
      }
    }

    checkCancelled();
    const rangeInfo = probeRes.status === 206 ? parseContentRangeTotal(probeRes.headers?.['content-range']) : null;

    // Fallback 1: server ignored Range (HTTP 200) or did not return valid Content-Range -> stream directly to file.
    if (!rangeInfo || rangeInfo.start !== 0) {
      totalBytes = Number(probeRes.headers?.['content-length']) || 0;
      const writer = fs.createWriteStream(tmpPath);
      if (onWriter) onWriter(writer);
      probeRes.data.on('data', (chunk) => {
        receivedBytes += chunk.length;
        emitProgress(receivedBytes === totalBytes);
      });
      await pipeline(probeRes.data, writer);
      checkCancelled();
      emitProgress(true);
      cdnPicker.noteRate(probeInfo.url, receivedBytes, Date.now() - probeStarted);
      return { receivedBytes, totalBytes: totalBytes || receivedBytes, parallel: false };
    }

    totalBytes = rangeInfo.total;
    const firstChunkLen = rangeInfo.end - rangeInfo.start + 1;
    const firstBuf = await streamToBuffer(probeRes.data, firstChunkLen, signal, (delta) => {
      receivedBytes += delta;
      emitProgress(false);
    });
    cdnPicker.noteRate(probeInfo.url, firstBuf.length, Date.now() - probeStarted);
    checkCancelled();

    // Fast path: entire file already arrived in the first probe chunk!
    if (firstBuf.length >= totalBytes) {
      await fsp.writeFile(tmpPath, firstBuf);
      emitProgress(true);
      return { receivedBytes: totalBytes, totalBytes, parallel: false };
    }

    // Small file below parallel threshold: fetch remainder in one single Range request.
    if (totalBytes < minParallelBytes || concurrency <= 1) {
      const fh = await fsp.open(tmpPath, 'w');
      try {
        await fh.write(firstBuf, 0, firstBuf.length, 0);
        const restStart = firstBuf.length;
        const restLen = totalBytes - restStart;
        const t0 = Date.now();
        const restRes = await requestMedia(probeInfo, {
          cancelToken,
          signal,
          headers: { Range: `bytes=${restStart}-${totalBytes - 1}` },
        });
        const restBuf = await streamToBuffer(restRes.data, restLen, signal, (delta) => {
          receivedBytes += delta;
          emitProgress(false);
        });
        await fh.write(restBuf, 0, restBuf.length, restStart);
        cdnPicker.noteRate(probeInfo.url, restBuf.length, Date.now() - t0);
      } finally {
        await fh.close();
      }
      emitProgress(true);
      return { receivedBytes: totalBytes, totalBytes, parallel: false };
    }

    // Parallel chunked download: pre-allocate/write chunks concurrently at exact offsets.
    const jobs = [];
    for (let offset = firstBuf.length; offset < totalBytes; offset += chunkSize) {
      const end = Math.min(totalBytes - 1, offset + chunkSize - 1);
      jobs.push({ start: offset, end, length: end - offset + 1 });
    }

    const fh = await fsp.open(tmpPath, 'w');
    let firstError = null;
    try {
      await fh.write(firstBuf, 0, firstBuf.length, 0);
      let cursor = 0;

      const fetchAndWriteChunk = async (job) => {
        let lastErr = null;
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          checkCancelled();
          const ordered = cdnPicker.order(candidates);
          const chosen = ordered[attempt % ordered.length] || probeInfo;
          let chunkDelta = 0;
          const releasePermit = semaphore ? await semaphore.acquire(signal) : null;
          const started = Date.now();
          try {
            checkCancelled();
            const res = await requestMedia(chosen, {
              cancelToken,
              signal,
              headers: { Range: `bytes=${job.start}-${job.end}` },
            });
            if (res.status !== 206) {
              try { res.data?.destroy?.(); } catch (_) {}
              throw new Error(`分块请求未返回 206（HTTP ${res.status}）`);
            }
            const buf = await streamToBuffer(res.data, job.length, signal, (delta) => {
              chunkDelta += delta;
              receivedBytes += delta;
              emitProgress(false);
            });
            checkCancelled();
            await fh.write(buf, 0, buf.length, job.start);
            cdnPicker.noteRate(chosen.url, buf.length, Date.now() - started);
            return;
          } catch (error) {
            if (chunkDelta > 0) {
              receivedBytes = Math.max(0, receivedBytes - chunkDelta);
            }
            if (isNonRetryableError(error, signal, cancelToken)) throw error;
            cdnPicker.noteFail(chosen.url);
            lastErr = error;
          } finally {
            if (releasePermit) releasePermit();
          }
        }
        throw lastErr;
      };

      const workerCount = Math.max(1, Math.min(concurrency, jobs.length));
      const workers = Array.from({ length: workerCount }, async () => {
        try {
          while (!firstError) {
            checkCancelled();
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
      // Always wait for every worker to settle after abort before closing the file handle (prevents EBADF).
      await Promise.allSettled(workers);
      if (firstError) throw firstError;
    } finally {
      await fh.close();
    }

    checkCancelled();
    emitProgress(true);
    return { receivedBytes, totalBytes, parallel: true };
  } finally {
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (unsubscribeCancel) unsubscribeCancel();
    controller.abort();
  }
}

module.exports = {
  DEFAULT_CHUNK_SIZE,
  DEFAULT_MIN_PARALLEL_BYTES,
  DEFAULT_CONCURRENCY,
  DEFAULT_GLOBAL_MAX_CHUNKS,
  parseContentRangeTotal,
  createCdnLinePicker,
  createSemaphore,
  sharedDownloadSemaphore,
  downloadMediaToFile,
};
