const crypto = require('node:crypto');
function loadRawFs() {
  try {
    return require('original-fs');
  } catch (err) {
    if (err?.code === 'MODULE_NOT_FOUND') return require('node:fs');
    throw err;
  }
}
const fs = loadRawFs();
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const {
  availableRelease,
  normalizeReleaseVersion,
  r2ReleaseBaseUrl,
  R2_MIRROR_HOST,
} = require('./app-update');
const {
  DEFAULT_UPDATE_CONCURRENCY,
  downloadUpdateParallel,
  normalizeUpdateConcurrency,
} = require('./update-parallel-download');
const { PORTABLE_MARKER } = require('./portable-data');

const RELEASE_API_BASE = 'https://api.github.com/repos/jackotom/hongguo-drama/releases/tags';
const RELEASE_LATEST_API = 'https://api.github.com/repos/jackotom/hongguo-drama/releases/latest';
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  R2_MIRROR_HOST,
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const UPDATE_LOG_FILENAME = '.hongguo-update-last.log';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc, buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf, crc) >>> 0;
  }
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function assertAllowedRedirect(options) {
  const protocol = String(options?.protocol || '').toLowerCase();
  const host = String(options?.hostname || options?.host || '').replace(/:\d+$/, '').toLowerCase();
  if (protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(host)) {
    throw safeError('更新下载地址跳转到不受信任域名，已取消下载。');
  }
}

function assertAllowedRedirectUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw safeError('更新下载地址跳转到不受信任域名，已取消下载。');
  }
  assertAllowedRedirect({ protocol: parsed.protocol, hostname: parsed.hostname });
  return parsed.toString();
}

function classifyPortableError(error) {
  if (typeof error?.userMessage === 'string' && error.userMessage) return error.userMessage;
  const code = String(error?.code || error?.cause?.code || '').toUpperCase();
  const msg = String(error?.message || '');
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) {
    return '便携版所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新。';
  }
  if (['ENOSPC'].includes(code)) {
    return '便携版所在磁盘空间不足，请清理空间后重试。';
  }
  if (['ECONNABORTED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
    || /timeout|timed out|ERR_TIMED_OUT/i.test(msg)) {
    return '便携版更新下载超时，请检查网络或代理设置后重试。';
  }
  if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)
    || /ERR_PROXY|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TUNNEL|fetch failed/i.test(msg)) {
    return '便携版更新连接失败，请检查网络或代理设置后重试。';
  }
  return '便携版更新下载或校验失败，请检查网络或目录写入权限后重试。';
}

async function fetchWithRedirectsDetailed(sessionFetch, initialUrl, {
  headers = {},
  signal,
  timeoutMs = 15000,
  maxRedirects = 5,
  allowStatuses = null,
} = {}) {
  let currentUrl = assertAllowedRedirectUrl(initialUrl);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const hopController = new AbortController();
    let timedOut = false;
    const onAbort = () => hopController.abort();
    if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      hopController.abort();
    }, timeoutMs);
    timer.unref?.();
    let res;
    try {
      // Electron session.fetch throws "Redirect was cancelled" on 302 when redirect is 'manual'.
      res = await sessionFetch(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: hopController.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
      if (timedOut) throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT', cause: err });
      throw err;
    }
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.('location');
      try { await res.body?.cancel?.(); } catch {}
      if (!location) throw new Error(`HTTP ${res.status} without location`);
      if (hop >= maxRedirects) throw safeError('更新下载地址跳转次数过多，已取消下载。');
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertAllowedRedirectUrl(nextUrl);
      continue;
    }
    if (!res.ok && !(allowStatuses && allowStatuses.has(res.status))) {
      try { await res.body?.cancel?.(); } catch {}
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    if (res.url) {
      try {
        assertAllowedRedirectUrl(res.url);
      } catch (err) {
        try { await res.body?.cancel?.(); } catch {}
        throw err;
      }
    }
    return { res, finalUrl: res.url || currentUrl };
  }
  throw safeError('更新下载地址跳转次数过多，已取消下载。');
}

async function fetchWithRedirects(sessionFetch, initialUrl, options = {}) {
  const { res } = await fetchWithRedirectsDetailed(sessionFetch, initialUrl, options);
  return res;
}

function safeError(userMessage) {
  const err = new Error(userMessage);
  err.userMessage = userMessage;
  return err;
}

function resolveFsPath(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw) return '';
  if (process.platform === 'win32') return path.win32.resolve(raw);
  return raw.startsWith('/') ? path.resolve(raw) : path.win32.resolve(raw);
}

function joinLikePath(baseDir, childName) {
  const base = String(baseDir || '');
  if (base.includes('\\') && !base.startsWith('/')) {
    return path.win32.join(base, childName);
  }
  return path.join(base, childName);
}

function resolvePortableExePath({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return '';
  const raw = String(env?.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (!raw || raw.includes('\0')) return '';
  if (!/\.exe$/i.test(raw)) return '';
  return path.win32.resolve(raw);
}

function resolvePortableDirTarget({
  platform = process.platform,
  env = process.env,
  execPath = '',
  existsSync = fs.existsSync,
} = {}) {
  if (platform !== 'win32') return null;
  if (resolvePortableExePath({ platform, env })) return null;
  const raw = String(execPath || '').trim();
  if (!raw || raw.includes('\0') || !/\.exe$/i.test(raw)) return null;
  const targetExe = path.win32.resolve(raw);
  const targetDir = path.win32.dirname(targetExe);
  // Refuse drive roots (e.g. C:\) to prevent accidental root-level directory replacement.
  if (!targetDir || path.win32.dirname(targetDir) === targetDir) return null;
  const fsExe = resolveFsPath(raw);
  const fsDir = path.dirname(fsExe);
  if (!fsDir || path.dirname(fsDir) === fsDir) return null;
  try {
    if (!existsSync(path.join(fsDir, PORTABLE_MARKER))) return null;
  } catch {
    return null;
  }
  return {
    mode: 'dir',
    targetExe,
    targetDir,
    fsExe,
    fsDir,
  };
}

function resolvePortableUpdateTarget({
  platform = process.platform,
  env = process.env,
  execPath = '',
  existsSync = fs.existsSync,
} = {}) {
  if (platform !== 'win32') return null;
  const exePath = resolvePortableExePath({ platform, env });
  if (exePath) {
    const raw = String(env?.PORTABLE_EXECUTABLE_FILE || '').trim();
    const fsExe = resolveFsPath(raw);
    return {
      mode: 'exe',
      targetExe: exePath,
      targetDir: path.win32.dirname(exePath),
      fsExe,
      fsDir: path.dirname(fsExe),
    };
  }
  return resolvePortableDirTarget({ platform, env, execPath, existsSync });
}

function isAllowedDownloadUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host !== 'api.github.com' && ALLOWED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

function buildR2PortablePlan(expectedVersion, mode = 'exe') {
  const normalized = normalizeReleaseVersion(expectedVersion);
  const baseUrl = r2ReleaseBaseUrl(normalized);
  if (!normalized || !baseUrl) return null;
  const assetName = mode === 'dir'
    ? `hongguo-downloader-${normalized}-win-x64.zip`
    : `hongguo-downloader-${normalized}-win-x64.exe`;
  return {
    source: 'r2',
    assetName,
    assetUrl: `${baseUrl}${assetName}`,
    checksumUrl: `${baseUrl}SHA256SUMS.txt`,
    expectedSize: 0,
  };
}

function selectPortableAsset(assets = [], mode = 'exe') {
  if (!Array.isArray(assets)) {
    return { asset: null, exeAsset: null, zipAsset: null, checksumAsset: null };
  }
  const checksumAsset = assets.find((asset) => {
    const name = String(asset?.name || '');
    return /^(?:SHA256SUMS|WINDOWS-SHA256SUMS)\.txt$/i.test(name)
      && isAllowedDownloadUrl(asset?.browser_download_url);
  }) || null;

  if (mode === 'dir') {
    const zipCandidates = assets.filter((asset) => {
      const name = String(asset?.name || '');
      if (!/\.zip$/i.test(name)) return false;
      if (/source|mac|darwin|linux|blockmap/i.test(name)) return false;
      return isAllowedDownloadUrl(asset?.browser_download_url);
    });
    const zipAsset = zipCandidates.find((asset) => /-win-x64\.zip$/i.test(String(asset?.name || '')))
      || zipCandidates.find((asset) => /(便携版|portable).*\.zip$/i.test(String(asset?.name || '')))
      || null;
    return { asset: zipAsset, exeAsset: null, zipAsset, checksumAsset };
  }

  const candidates = assets.filter((asset) => {
    const name = String(asset?.name || '');
    if (!/\.exe$/i.test(name)) return false;
    if (/setup|installer|blockmap/i.test(name)) return false;
    return isAllowedDownloadUrl(asset?.browser_download_url);
  });
  const exeAsset = candidates.find((asset) => /(便携版|portable)/i.test(String(asset?.name || '')))
    || candidates.find((asset) => /-win-x64\.exe$/i.test(String(asset?.name || '')))
    || null;
  return { asset: exeAsset, exeAsset, zipAsset: null, checksumAsset };
}

function parseSha256ForAsset(text, assetName) {
  const target = path.basename(String(assetName || '')).toLowerCase();
  if (!target) return '';
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const candidate = path.basename(match[2].trim().replace(/\\/g, '/')).toLowerCase();
    if (candidate === target) return match[1].toLowerCase();
  }
  return '';
}

function canonicalStagedFilename(version, mode) {
  const normalized = normalizeReleaseVersion(version);
  const ext = mode === 'dir' ? 'new.zip' : 'new.exe';
  return normalized ? `.hongguo-update-v${normalized}.${ext}` : '';
}

function canonicalPayloadDirname(version) {
  const normalized = normalizeReleaseVersion(version);
  return normalized ? `.hongguo-update-v${normalized}.payload` : '';
}

function canonicalPayloadManifestFilename(version) {
  const normalized = normalizeReleaseVersion(version);
  return normalized ? `.hongguo-update-v${normalized}.payload.json` : '';
}

function getHeaderValue(headers, name) {
  if (!headers) return '';
  const lower = String(name || '').toLowerCase();
  if (typeof headers.get === 'function') {
    const value = headers.get(name) ?? headers.get(lower);
    return value == null ? '' : String(value);
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const raw = headers[key];
      if (raw == null) return '';
      return Array.isArray(raw) ? String(raw[raw.length - 1] ?? '') : String(raw);
    }
  }
  return '';
}

function parseContentRangeHeader(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
  if (start < 0 || end < start || total <= end) return null;
  return { start, end, total };
}

function cancelRangeResponse(response) {
  if (!response) return;
  try {
    if (typeof response.cancel === 'function') {
      const res = response.cancel();
      if (res && typeof res.catch === 'function') res.catch(() => {});
      return;
    }
  } catch {}
  try {
    if (typeof response.body?.cancel === 'function') {
      const res = response.body.cancel();
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } else if (typeof response.body?.destroy === 'function') {
      response.body.destroy();
    }
  } catch {}
}

async function readRangeBodyBuffer(response, expectedLen, signal, timeoutMs = 30000) {
  const body = response?.body;
  if (!body) throw new Error('Empty range response body');
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let size = 0;
    let timedOut = false;
    const cancelReader = () => {
      try {
        const res = reader.cancel();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {}
    };
    const onAbort = () => cancelReader();
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; cancelReader(); }, timeoutMs);
      timer.unref?.();
    }
    if (signal?.aborted) {
      clearTimeout(timer);
      cancelReader();
      throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
        const { done, value } = await reader.read();
        if (timedOut) throw Object.assign(new Error('Range request timed out'), { code: 'ETIMEDOUT' });
        if (done) break;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        size += buf.length;
        if (expectedLen > 0 && size > expectedLen) {
          throw new Error('Range response exceeded expected length');
        }
        chunks.push(buf);
      }
      if (expectedLen > 0 && size !== expectedLen) {
        throw new Error('Range response incomplete');
      }
      return Buffer.concat(chunks, size);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer = null;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      body.removeListener?.('data', onData);
      body.removeListener?.('end', onEnd);
      body.removeListener?.('error', onError);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      cancelRangeResponse(response);
      reject(err);
    };
    const onAbort = () => fail(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
    const onError = (err) => fail(signal?.aborted ? Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }) : err);
    const onData = (chunk) => {
      if (settled) return;
      if (signal?.aborted) { fail(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' })); return; }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (expectedLen > 0 && size > expectedLen) {
        fail(new Error('Range response exceeded expected length'));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (expectedLen > 0 && size !== expectedLen) {
        reject(new Error('Range response incomplete'));
        return;
      }
      resolve(Buffer.concat(chunks, size));
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => fail(Object.assign(new Error('Range request timed out'), { code: 'ETIMEDOUT' })), timeoutMs);
      timer.unref?.();
    }
    if (signal?.aborted) { fail(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' })); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    body.on('data', onData);
    body.once('end', onEnd);
    body.once('error', onError);
    body.resume?.();
  });
}

async function fetchByteRange(requestRange, url, start, end, { expectedEtag = '', signal, timeoutMs = 30000 } = {}) {
  const res = await requestRange(url, {
    rangeHeader: `bytes=${start}-${end}`,
    signal,
    timeoutMs,
  });
  if (res.finalUrl) assertAllowedRedirectUrl(res.finalUrl);
  if (res.status !== 206) {
    cancelRangeResponse(res);
    const err = new Error(`Range request returned HTTP ${res.status}`);
    err.status = res.status;
    err.fallback = true;
    throw err;
  }
  const rangeInfo = parseContentRangeHeader(getHeaderValue(res.headers, 'content-range'));
  if (!rangeInfo || rangeInfo.start !== start || rangeInfo.end !== end) {
    cancelRangeResponse(res);
    const err = new Error('Invalid Content-Range header');
    err.fallback = true;
    throw err;
  }
  const etag = getHeaderValue(res.headers, 'etag').trim();
  if (expectedEtag && etag && etag !== expectedEtag) {
    cancelRangeResponse(res);
    const err = new Error('Remote archive ETag changed');
    err.code = 'ERR_ETAG_MISMATCH';
    err.fallback = true;
    throw err;
  }
  const buffer = await readRangeBodyBuffer(res, end - start + 1, signal, timeoutMs);
  return { buffer, rangeInfo, etag, finalUrl: res.finalUrl || url };
}

async function computeFileCrc32AndSize(filePath, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
      return;
    }
    let crc = 0;
    let size = 0;
    const stream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    const onAbort = () => {
      stream.destroy();
      reject(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    stream.on('data', (chunk) => {
      size += chunk.length;
      crc = updateCrc32(crc, chunk);
    });
    stream.once('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    stream.once('end', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ size, crc32: crc >>> 0 });
    });
  });
}

async function pipeResponseToFileWithSha256(response, destPath, { signal, onProgress } = {}) {
  const body = response?.body;
  if (!body) throw new Error('Empty response body');
  const total = Number(getHeaderValue(response.headers, 'content-length')) || 0;
  const hash = crypto.createHash('sha256');
  let received = 0;
  const emit = () => {
    if (total > 0 && typeof onProgress === 'function') {
      onProgress(Math.max(0, Math.min(99, Math.floor((received / total) * 100))));
    }
  };
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    const writer = fs.createWriteStream(destPath);
    const donePromise = new Promise((resolve, reject) => {
      writer.once('error', reject);
      writer.once('finish', resolve);
    });
    const onAbort = () => { try { reader.cancel()?.catch?.(() => {}); } catch {} };
    if (signal?.aborted) {
      writer.destroy();
      onAbort();
      donePromise.catch(() => {});
      throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        hash.update(buf);
        received += buf.length;
        if (!writer.write(buf)) await once(writer, 'drain');
        emit();
      }
      writer.end();
      await donePromise;
      return hash.digest('hex').toLowerCase();
    } catch (err) {
      writer.destroy();
      onAbort();
      donePromise.catch(() => {});
      if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(destPath);
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      body.removeListener?.('data', onData);
      body.removeListener?.('end', onEnd);
      body.removeListener?.('error', onError);
      writer.removeListener?.('drain', onDrain);
      writer.removeListener?.('error', onError);
      writer.removeListener?.('finish', onFinish);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      cancelRangeResponse(response);
      writer.destroy();
      reject(err);
    };
    const onAbort = () => fail(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
    const onError = (err) => fail(signal?.aborted ? Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }) : err);
    const onDrain = () => { if (!settled) body.resume?.(); };
    const onData = (chunk) => {
      if (settled) return;
      if (signal?.aborted) { fail(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' })); return; }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buf);
      received += buf.length;
      emit();
      if (!writer.write(buf)) body.pause?.();
    };
    const onEnd = () => { if (!settled) writer.end(); };
    const onFinish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal?.aborted) { reject(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' })); return; }
      resolve(hash.digest('hex').toLowerCase());
    };
    if (signal?.aborted) { fail(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' })); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    writer.on('drain', onDrain);
    writer.once('error', onError);
    writer.once('finish', onFinish);
    body.on('data', onData);
    body.once('end', onEnd);
    body.once('error', onError);
    body.resume?.();
  });
}

async function copyFileVerifyCrc32(srcPath, destPath, expectedSize, expectedCrc, signal) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (expectedSize === 0) {
    const stat = fs.lstatSync(srcPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 0) return { ok: false };
    fs.writeFileSync(destPath, Buffer.alloc(0));
    return { ok: true };
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
      return;
    }
    const reader = fs.createReadStream(srcPath, { highWaterMark: 256 * 1024 });
    const writer = fs.createWriteStream(destPath);
    let size = 0;
    let crc = 0;
    let settled = false;
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const finish = (res) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };
    const failCopy = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reader.destroy();
      writer.destroy();
      try { fs.rmSync(destPath, { force: true }); } catch {}
      if (err?.code === 'ERR_CANCELED') reject(err);
      else finish({ ok: false });
    };
    const onAbort = () => failCopy(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > expectedSize) { failCopy(null); return; }
      crc = updateCrc32(crc, chunk);
      if (!writer.write(chunk)) {
        reader.pause();
        writer.once('drain', () => { if (!settled) reader.resume(); });
      }
    });
    reader.once('end', () => { if (!settled) writer.end(); });
    reader.once('error', failCopy);
    writer.once('error', failCopy);
    writer.once('finish', () => {
      if (settled) return;
      if (size !== expectedSize || (expectedCrc !== 0 && (crc >>> 0) !== (expectedCrc >>> 0))) {
        try { fs.rmSync(destPath, { force: true }); } catch {}
        finish({ ok: false });
        return;
      }
      finish({ ok: true });
    });
  });
}

async function inflateVerifyWrite(compBuf, entry, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (entry.compSize === 0 && entry.uncompSize === 0) {
    fs.writeFileSync(destPath, Buffer.alloc(0));
    return;
  }
  const rawBuf = entry.method === 8
    ? await new Promise((resolve, reject) => {
        zlib.inflateRaw(compBuf, { maxOutputLength: entry.uncompSize + 1 }, (err, out) => {
          if (err) reject(safeError('便携版增量更新包解压失败，将回退整包下载。'));
          else resolve(out);
        });
      })
    : compBuf;
  if (rawBuf.length !== entry.uncompSize) {
    throw safeError('便携版增量更新包解压大小异常，将回退整包下载。');
  }
  if (entry.crc32 !== 0 && (updateCrc32(0, rawBuf) >>> 0) !== (entry.crc32 >>> 0)) {
    throw safeError('便携版增量更新包校验失败，将回退整包下载。');
  }
  fs.writeFileSync(destPath, rawBuf);
}

function hasPeHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(2);
    const bytes = fs.readSync(fd, header, 0, 2, 0);
    return bytes === 2 && header[0] === 0x4d && header[1] === 0x5a;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function hasZipHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(4);
    const bytes = fs.readSync(fd, header, 0, 4, 0);
    return bytes === 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function parseZip64Extra(extraBuf, { needUncomp, needComp, needOffset }) {
  let pos = 0;
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos);
    const dataSize = extraBuf.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extraBuf.length) break;
    if (headerId === 0x0001) {
      let cur = pos;
      const out = {};
      if (needUncomp && cur + 8 <= pos + dataSize) {
        out.uncompSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needComp && cur + 8 <= pos + dataSize) {
        out.compSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needOffset && cur + 8 <= pos + dataSize) {
        out.localHeaderOffset = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      return out;
    }
    pos += dataSize;
  }
  return null;
}

function parseEocdFromTail(tail, fileSize) {
  if (!Buffer.isBuffer(tail) || tail.length < 22 || fileSize < 22) return null;
  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) return null;
  const totalEntries = tail.readUInt16LE(eocdPos + 10);
  const cdSize = tail.readUInt32LE(eocdPos + 12);
  const cdOffset = tail.readUInt32LE(eocdPos + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorPos = eocdPos - 20;
    if (locatorPos < 0 || tail.readUInt32LE(locatorPos) !== 0x07064b50) return null;
    const z64Offset = Number(tail.readBigUInt64LE(locatorPos + 8));
    if (!Number.isSafeInteger(z64Offset) || z64Offset < 0 || z64Offset + 56 > fileSize) return null;
    return { zip64: true, z64Offset };
  }
  return { zip64: false, totalEntries, cdSize, cdOffset };
}

function parseZip64Eocd(z64) {
  if (!Buffer.isBuffer(z64) || z64.length < 56 || z64.readUInt32LE(0) !== 0x06064b50) return null;
  return {
    totalEntries: Number(z64.readBigUInt64LE(32)),
    cdSize: Number(z64.readBigUInt64LE(40)),
    cdOffset: Number(z64.readBigUInt64LE(48)),
  };
}

function parseZipCentralDirectory(cd, totalEntries) {
  const entries = [];
  let pos = 0;
  while (pos + 46 <= cd.length) {
    if (cd.readUInt32LE(pos) !== 0x02014b50) return null;
    const flags = cd.readUInt16LE(pos + 8);
    const method = cd.readUInt16LE(pos + 10);
    const crc32 = cd.readUInt32LE(pos + 16);
    let compSize = cd.readUInt32LE(pos + 20);
    let uncompSize = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const externalAttrs = cd.readUInt32LE(pos + 38);
    let localHeaderOffset = cd.readUInt32LE(pos + 42);
    const end = pos + 46 + nameLen + extraLen + commentLen;
    if (end > cd.length) return null;
    const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const extraBuf = cd.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
      const z64Fields = parseZip64Extra(extraBuf, {
        needUncomp: uncompSize === 0xffffffff,
        needComp: compSize === 0xffffffff,
        needOffset: localHeaderOffset === 0xffffffff,
      });
      if (!z64Fields) return null;
      if (z64Fields.uncompSize !== undefined) uncompSize = z64Fields.uncompSize;
      if (z64Fields.compSize !== undefined) compSize = z64Fields.compSize;
      if (z64Fields.localHeaderOffset !== undefined) localHeaderOffset = z64Fields.localHeaderOffset;
    }
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    const isSymlink = unixMode === 0o120000;
    entries.push({
      name,
      flags,
      method,
      crc32,
      compSize,
      uncompSize,
      localHeaderOffset,
      nameLen,
      extraLen,
      isSymlink,
    });
    pos = end;
  }
  if (pos !== cd.length) return null;
  if (Number.isSafeInteger(totalEntries) && totalEntries > 0 && entries.length !== totalEntries) {
    return null;
  }
  return entries;
}

function readZipEntries(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    if (stat.size < 22) return null;
    const tailLen = Math.min(stat.size, 65557);
    const tailOffset = stat.size - tailLen;
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, tailOffset);
    const eocd = parseEocdFromTail(tail, stat.size);
    if (!eocd) return null;
    let totalEntries = eocd.totalEntries;
    let cdSize = eocd.cdSize;
    let cdOffset = eocd.cdOffset;
    const zip64 = eocd.zip64;

    if (zip64) {
      const z64 = Buffer.alloc(56);
      fs.readSync(fd, z64, 0, 56, eocd.z64Offset);
      const parsed64 = parseZip64Eocd(z64);
      if (!parsed64) return null;
      totalEntries = parsed64.totalEntries;
      cdSize = parsed64.cdSize;
      cdOffset = parsed64.cdOffset;
    }

    if (!Number.isSafeInteger(cdSize) || !Number.isSafeInteger(cdOffset)
      || cdSize <= 0 || cdSize > 64 * 1024 * 1024 || cdOffset < 0 || cdOffset + cdSize > stat.size) {
      return null;
    }
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const entries = parseZipCentralDirectory(cd, totalEntries);
    if (!entries) return null;
    return { zip64, fileSize: stat.size, cdOffset, entries };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function readZipEntryNames(filePath) {
  const parsed = readZipEntries(filePath);
  if (!parsed) return null;
  return { zip64: parsed.zip64, entries: parsed.entries.map((entry) => entry.name) };
}

function inspectPortableDirZipEntries(entries, fileSize) {
  const normalized = [];
  for (const entry of entries) {
    if (entry.isSymlink) return { ok: false, reason: 'unsafe_entry' };
    const clean = String(entry.name || '').replace(/\\/g, '/');
    if (!clean) continue;
    if (clean.startsWith('/') || clean.includes(':') || clean.includes('\0')) {
      return { ok: false, reason: 'unsafe_entry' };
    }
    const parts = clean.split('/').filter(Boolean);
    if (parts.some((part) => part === '..' || part === '.')) {
      return { ok: false, reason: 'unsafe_entry' };
    }
    const isDir = clean.endsWith('/');
    if (!isDir) {
      if ((entry.flags & 1) !== 0) return { ok: false, reason: 'unsupported_entry' };
      if (entry.method !== 0 && entry.method !== 8) return { ok: false, reason: 'unsupported_entry' };
    }
    if (parts.length > 0) {
      normalized.push({ entry, isDir, parts });
    }
  }
  if (normalized.length === 0) return { ok: false, reason: 'empty_zip' };

  const firstSegments = new Set(normalized.map((item) => item.parts[0]));
  const stripTopFolder = firstSegments.size === 1
    && normalized.some((item) => item.parts.length > 1);
  const relFiles = new Set();
  const rootExes = [];
  const plan = [];
  for (const item of normalized) {
    const relParts = stripTopFolder ? item.parts.slice(1) : item.parts;
    if (relParts.length === 0) continue;
    const topName = relParts[0].toLowerCase();
    if (topName === 'data' || topName.startsWith('.hongguo-update-')) continue;
    if (item.isDir) {
      plan.push({ isDir: true, relParts, entry: item.entry });
      continue;
    }
    const relPath = relParts.join('/').toLowerCase();
    if (relFiles.has(relPath)) {
      return { ok: false, reason: 'duplicate_entry' };
    }
    relFiles.add(relPath);
    if (relParts.length === 1 && /\.exe$/i.test(relParts[0])
      && !/(?:uninstall|setup|-win-x64\.exe$)/i.test(relParts[0])) {
      rootExes.push(relParts[0]);
    }
    plan.push({ isDir: false, relParts, entry: item.entry });
  }
  if (!relFiles.has(PORTABLE_MARKER.toLowerCase()) || !relFiles.has('resources/app.asar') || rootExes.length !== 1) {
    return { ok: false, reason: 'not_directory_portable' };
  }
  return {
    ok: true,
    exeName: rootExes[0],
    fileSize,
    plan,
  };
}

function inspectPortableDirZip(filePath) {
  if (!hasZipHeader(filePath)) return { ok: false, reason: 'invalid_zip' };
  const parsed = readZipEntries(filePath);
  if (!parsed) return { ok: false, reason: 'invalid_zip' };
  return inspectPortableDirZipEntries(parsed.entries, parsed.fileSize);
}

function validatePortableDirZip(filePath) {
  const inspected = inspectPortableDirZip(filePath);
  if (!inspected.ok) return { ok: false, reason: inspected.reason };
  return { ok: true, exeName: inspected.exeName };
}

async function extractZipFileEntry(zipPath, fd, fileSize, entry, destPath) {
  const lfh = Buffer.alloc(30);
  const bytesRead = fs.readSync(fd, lfh, 0, 30, entry.localHeaderOffset);
  if (bytesRead !== 30 || lfh.readUInt32LE(0) !== 0x04034b50) {
    throw safeError('便携版更新包压缩头损坏，请重新下载。');
  }
  const lfhNameLen = lfh.readUInt16LE(26);
  const lfhExtraLen = lfh.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
  if (dataOffset < 0 || dataOffset + entry.compSize > fileSize) {
    throw safeError('便携版更新包数据越界，请重新下载。');
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (entry.compSize === 0 && entry.uncompSize === 0) {
    fs.writeFileSync(destPath, Buffer.alloc(0));
    return;
  }

  const reader = fs.createReadStream(zipPath, {
    start: dataOffset,
    end: dataOffset + entry.compSize - 1,
    highWaterMark: 256 * 1024,
  });
  const source = entry.method === 8 ? reader.pipe(zlib.createInflateRaw()) : reader;
  const writer = fs.createWriteStream(destPath);
  let written = 0;
  let actualCrc = 0;

  await new Promise((resolve, reject) => {
    let failed = false;
    const abort = (err) => {
      if (failed) return;
      failed = true;
      reader.destroy();
      if (source !== reader) source.destroy();
      writer.destroy();
      reject(err);
    };
    reader.on('error', abort);
    if (source !== reader) source.on('error', abort);
    writer.on('error', abort);
    source.on('data', (chunk) => {
      if (failed) return;
      written += chunk.length;
      if (written > entry.uncompSize) {
        abort(safeError('便携版更新包解压大小异常，请重新下载。'));
        return;
      }
      actualCrc = updateCrc32(actualCrc, chunk);
      if (!writer.write(chunk)) {
        source.pause();
        writer.once('drain', () => {
          if (!failed) source.resume();
        });
      }
    });
    source.on('end', () => {
      if (failed) return;
      writer.end();
    });
    writer.on('finish', () => {
      if (failed) return;
      if (written !== entry.uncompSize) {
        reject(safeError('便携版更新包解压不完整，请重新下载。'));
        return;
      }
      if (entry.crc32 !== 0 && (actualCrc >>> 0) !== (entry.crc32 >>> 0)) {
        reject(safeError('便携版更新包校验失败，请重新下载。'));
        return;
      }
      resolve();
    });
  });
}

const RETRYABLE_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function retryFsSync(fn, { attempts = 4, delayMs = 120 } = {}) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return fn();
    } catch (err) {
      lastError = err;
      const code = String(err?.code || '').toUpperCase();
      if (!RETRYABLE_FS_CODES.has(code) || i === attempts - 1) throw err;
      const waitUntil = Date.now() + delayMs * (i + 1);
      while (Date.now() < waitUntil) {
        // Short synchronous backoff only for rare AV transient locks during portable install prep.
      }
    }
  }
  throw lastError;
}

function classifyInstallPrepError(err, phase) {
  if (typeof err?.userMessage === 'string' && err.userMessage) return err.userMessage;
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const phaseLabel = phase === 'extract'
    ? '解压更新包'
    : phase === 'backup'
      ? '准备备份目录'
      : phase === 'bridge'
        ? '准备更新中转环境'
        : phase === 'script'
          ? '写入替换脚本'
          : '准备安装';
  const detail = code ? `（${phaseLabel}，错误码：${code}）` : `（${phaseLabel}）`;
  if (code === 'ENOSPC') {
    return `便携版所在磁盘空间不足${detail}，请清理空间后重试，或查看程序目录 ${UPDATE_LOG_FILENAME}。`;
  }
  if (code === 'ENAMETOOLONG') {
    return `便携版目录路径过长${detail}，请移到较短路径（如 D:\\Hongguo）后重试，或查看程序目录 ${UPDATE_LOG_FILENAME}。`;
  }
  if (['EACCES', 'EPERM', 'EBUSY', 'EROFS'].includes(code)) {
    return `便携版安装准备受阻，目录权限不足或文件被安全软件临时占用${detail}，当前版本仍可使用，请放行后重试或查看程序目录 ${UPDATE_LOG_FILENAME}。`;
  }
  return `无法启动便携版替换脚本${detail}，当前版本仍可使用，请重试或前往发布页手动更新（详情见程序目录 ${UPDATE_LOG_FILENAME}）。`;
}

async function extractPortableDirZip(zipPath, extractDir, { targetExeName = '' } = {}) {
  const inspected = inspectPortableDirZip(zipPath);
  if (!inspected.ok) {
    if (inspected.reason === 'not_directory_portable') {
      throw safeError('该版本压缩包不是目录便携版格式，请前往发布页手动下载更新。');
    }
    throw safeError('便携版更新包校验失败，请重新下载。');
  }
  const resolvedRoot = path.resolve(extractDir);
  const rootPrefix = `${resolvedRoot}${path.sep}`;
  retryFsSync(() => fs.rmSync(resolvedRoot, { recursive: true, force: true }));
  retryFsSync(() => fs.mkdirSync(resolvedRoot, { recursive: true }));

  let fd;
  try {
    fd = fs.openSync(zipPath, 'r');
    for (const item of inspected.plan) {
      const destPath = path.resolve(resolvedRoot, ...item.relParts);
      if (!destPath.startsWith(rootPrefix)) {
        throw safeError('便携版更新包路径异常，已取消安装。');
      }
      if (item.isDir) {
        retryFsSync(() => fs.mkdirSync(destPath, { recursive: true }));
      } else {
        await extractZipFileEntry(zipPath, fd, inspected.fileSize, item.entry, destPath);
      }
    }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  const markerPath = path.join(resolvedRoot, PORTABLE_MARKER);
  const asarPath = path.join(resolvedRoot, 'resources', 'app.asar');
  const extractedExePath = path.join(resolvedRoot, inspected.exeName);
  if (!fs.existsSync(markerPath) || !fs.existsSync(asarPath) || !hasPeHeader(extractedExePath)) {
    throw safeError('便携版更新包解压后缺少必要文件，已取消安装。');
  }

  let finalExeName = inspected.exeName;
  const normalizedTargetName = path.basename(String(targetExeName || '').trim());
  if (normalizedTargetName && /\.exe$/i.test(normalizedTargetName)
    && normalizedTargetName.toLowerCase() !== inspected.exeName.toLowerCase()) {
    const renamedExePath = path.join(resolvedRoot, normalizedTargetName);
    retryFsSync(() => fs.renameSync(extractedExePath, renamedExePath));
    finalExeName = normalizedTargetName;
  }

  return {
    payloadDir: resolvedRoot,
    exeName: finalExeName,
  };
}

async function computeFileSha256(filePath, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
      return;
    }
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 512 * 1024 });
    const onAbort = () => {
      stream.destroy();
      reject(Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    stream.on('end', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(hash.digest('hex').toLowerCase());
    });
  });
}

async function findVerifiedCachedPackage(writeDir, mode, expectedVersion, expectedHash, signal) {
  const readyExt = mode === 'dir' ? 'new.zip' : 'new.exe';
  const canonicalName = canonicalStagedFilename(expectedVersion, mode);
  let names = [];
  try {
    names = fs.readdirSync(writeDir);
  } catch {
    return '';
  }
  const candidates = [];
  if (canonicalName && names.includes(canonicalName)) {
    candidates.push(canonicalName);
  }
  const extPattern = mode === 'dir'
    ? /^\.hongguo-update-(?:v\d+(?:\.\d+)+|\d+-\d+)\.new\.zip$/i
    : /^\.hongguo-update-(?:v\d+(?:\.\d+)+|\d+-\d+)\.new\.exe$/i;
  for (const name of names) {
    if (name === canonicalName) continue;
    if (extPattern.test(name)) candidates.push(name);
  }

  for (const name of candidates) {
    const candidatePath = path.join(writeDir, name);
    try {
      const stat = fs.lstatSync(candidatePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) continue;
    } catch {
      continue;
    }
    const structureOk = mode === 'dir'
      ? validatePortableDirZip(candidatePath).ok
      : hasPeHeader(candidatePath);
    if (!structureOk) continue;
    let actualHash = '';
    try {
      actualHash = await computeFileSha256(candidatePath, signal);
    } catch (err) {
      if (err?.code === 'ERR_CANCELED') throw err;
      continue;
    }
    if (actualHash === expectedHash) {
      if (canonicalName && name !== canonicalName) {
        const canonicalPath = path.join(writeDir, canonicalName);
        try {
          if (fs.existsSync(canonicalPath)) fs.rmSync(canonicalPath, { force: true });
          fs.renameSync(candidatePath, canonicalPath);
          return canonicalPath;
        } catch {
          return candidatePath;
        }
      }
      return candidatePath;
    }
  }
  return '';
}

function appendUpdateLog(logPath, line) {
  if (!logPath) return;
  try {
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\r\n`, 'utf8');
  } catch {}
}

function resolveWindowsPowerShell(env = process.env) {
  const root = String(env?.SystemRoot || env?.WINDIR || '').trim();
  if (root) {
    const full = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      if (fs.existsSync(full)) return full;
    } catch {}
  }
  return 'powershell.exe';
}

function resolveWindowsCmd(env = process.env) {
  const comSpec = String(env?.ComSpec || env?.COMSPEC || '').trim();
  if (comSpec) {
    try {
      if (fs.existsSync(comSpec)) return comSpec;
    } catch {}
  }
  const root = String(env?.SystemRoot || env?.WINDIR || '').trim();
  if (root) {
    const full = path.win32.join(root, 'System32', 'cmd.exe');
    try {
      if (fs.existsSync(full)) return full;
    } catch {}
  }
  return 'cmd.exe';
}

function buildWindowsReplaceScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$oldPid = [int]$env:HG_OLD_PID',
    '$parentPid = 0',
    'if ($env:HG_PARENT_PID -match "^\\d+$") { $parentPid = [int]$env:HG_PARENT_PID }',
    '$target = $env:HG_TARGET_EXE',
    '$staged = $env:HG_STAGED_EXE',
    '$backup = $env:HG_BACKUP_EXE',
    '$relaunch = $env:HG_RELAUNCH',
    '$readyFile = $env:HG_READY_FILE',
    '$logFile = $env:HG_LOG_FILE',
    '$scriptSelf = $MyInvocation.MyCommand.Path',
    '$targetDir = Split-Path -Parent $target',
    '$targetNorm = if ($target) { $target.ToLowerInvariant() } else { "" }',
    'function Write-UpdateLog([string]$msg) {',
    '  if (-not $logFile) { return }',
    '  try { Add-Content -LiteralPath $logFile -Value ("[" + (Get-Date -Format "o") + "] [ps-exe] " + $msg) -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}',
    '}',
    'function Start-TargetApp([string]$exePath, [string]$workDir) {',
    '  if ($relaunch -ne "1" -or -not $exePath -or -not (Test-Path -LiteralPath $exePath -PathType Leaf)) { return }',
    '  Remove-Item Env:PORTABLE_EXECUTABLE_FILE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:PORTABLE_EXECUTABLE_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:PORTABLE_EXECUTABLE_APP_FILENAME -ErrorAction SilentlyContinue',
    '  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_OLD_PID -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_PARENT_PID -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_TARGET_EXE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_TARGET_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_STAGED_EXE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_BACKUP_EXE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_RELAUNCH -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_READY_FILE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_LOG_FILE -ErrorAction SilentlyContinue',
    '  Start-Sleep -Milliseconds 500',
    '  try {',
    '    Start-Process -FilePath $exePath -WorkingDirectory $workDir',
    '  } catch {',
    '    try { Start-Process -FilePath "cmd.exe" -ArgumentList (\'/d /c start "" /D "\' + $workDir + \'" "\' + $exePath + \'"\') -WindowStyle Hidden } catch {}',
    '  }',
    '}',
    'if ($readyFile) { try { Set-Content -LiteralPath $readyFile -Value "ready" -Encoding ASCII -Force } catch {} }',
    'Write-UpdateLog "started oldPid=$oldPid target=$target"',
    'try {',
    '  for ($i = 0; $i -lt 300; $i++) {',
    '    if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { throw "Old process $oldPid did not exit in time" }',
    '  if ($parentPid -gt 0 -and $parentPid -ne $oldPid) {',
    '    for ($i = 0; $i -lt 300; $i++) {',
    '      $p = Get-Process -Id $parentPid -ErrorAction SilentlyContinue',
    '      if (-not $p) { break }',
    '      $pPath = ""',
    '      try { $pPath = $p.Path } catch {}',
    '      if ($pPath -and $targetNorm -and $pPath.ToLowerInvariant() -ne $targetNorm) { break }',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if ($targetNorm) {',
    '    for ($i = 0; $i -lt 300; $i++) {',
    '      $holding = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '        try { $_.Path -and $_.Path.ToLowerInvariant() -eq $targetNorm } catch { $false }',
    '      })',
    '      if ($holding.Count -eq 0) { break }',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if (-not (Test-Path -LiteralPath $staged)) { throw "Staged portable exe missing" }',
    '  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }',
    '  $movedOriginal = $false',
    '  try {',
    '    if (Test-Path -LiteralPath $target) {',
    '      $backupOk = $false',
    '      for ($r = 0; $r -lt 180; $r++) {',
    '        try {',
    '          Move-Item -LiteralPath $target -Destination $backup -Force',
    '          $backupOk = $true',
    '          break',
    '        } catch {',
    '          Start-Sleep -Milliseconds 250',
    '        }',
    '      }',
    '      if (-not $backupOk) { throw "Failed to move original portable exe" }',
    '      $movedOriginal = $true',
    '    }',
    '    $replaceOk = $false',
    '    for ($r = 0; $r -lt 180; $r++) {',
    '      try {',
    '        Move-Item -LiteralPath $staged -Destination $target -Force',
    '        $replaceOk = $true',
    '        break',
    '      } catch {',
    '        try {',
    '          Copy-Item -LiteralPath $staged -Destination $target -Force',
    '          Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue',
    '          $replaceOk = $true',
    '          break',
    '        } catch {',
    '          Start-Sleep -Milliseconds 250',
    '        }',
    '      }',
    '    }',
    '    if (-not $replaceOk) { throw "Failed to place new portable exe" }',
    '  } catch {',
    '    Write-UpdateLog ("replace failed: " + $_.Exception.Message)',
    '    if ($movedOriginal -and (Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $target)) {',
    '      try { Move-Item -LiteralPath $backup -Destination $target -Force } catch {}',
    '    }',
    '    Start-TargetApp $target $targetDir',
    '    exit 1',
    '  }',
    '  if (Test-Path -LiteralPath $backup) {',
    '    for ($r = 0; $r -lt 10; $r++) {',
    '      try {',
    '        Remove-Item -LiteralPath $backup -Force -ErrorAction Stop',
    '        break',
    '      } catch {',
    '        Start-Sleep -Milliseconds 250',
    '      }',
    '    }',
    '  }',
    '  Write-UpdateLog "replace succeeded, relaunching"',
    '  Start-TargetApp $target $targetDir',
    '} catch {',
    '  Write-UpdateLog ("fatal: " + $_.Exception.Message)',
    '  Start-TargetApp $target $targetDir',
    '  exit 1',
    '} finally {',
    '  if ($readyFile -and (Test-Path -LiteralPath $readyFile)) {',
    '    Remove-Item -LiteralPath $readyFile -Force -ErrorAction SilentlyContinue',
    '  }',
    '  if ($scriptSelf -and (Test-Path -LiteralPath $scriptSelf)) {',
    '    Remove-Item -LiteralPath $scriptSelf -Force -ErrorAction SilentlyContinue',
    '  }',
    '}',
    '',
  ].join('\r\n');
}

function buildWindowsReplaceCmdScript() {
  return [
    '@echo off',
    'chcp 65001 >nul 2>nul',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'if defined HG_READY_FILE > "%HG_READY_FILE%" echo ready',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-exe] started pid=%HG_OLD_PID%',
    'set /a WAIT_COUNT=0',
    ':wait_old',
    'tasklist /FI "PID eq %HG_OLD_PID%" 2>nul | find "%HG_OLD_PID%" >nul',
    'if not errorlevel 1 (',
    '  set /a WAIT_COUNT+=1',
    '  if %WAIT_COUNT% GEQ 60 goto fail_relaunch',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait_old',
    ')',
    'if not defined HG_PARENT_PID goto wait_done',
    'if "%HG_PARENT_PID%"=="0" goto wait_done',
    'if "%HG_PARENT_PID%"=="%HG_OLD_PID%" goto wait_done',
    'set /a WAIT_PARENT=0',
    ':wait_parent',
    'tasklist /FI "PID eq %HG_PARENT_PID%" 2>nul | find "%HG_PARENT_PID%" >nul',
    'if not errorlevel 1 (',
    '  set /a WAIT_PARENT+=1',
    '  if %WAIT_PARENT% GEQ 45 goto wait_done',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait_parent',
    ')',
    ':wait_done',
    'if not exist "%HG_STAGED_EXE%" goto fail_relaunch',
    'if exist "%HG_BACKUP_EXE%" del /f /q "%HG_BACKUP_EXE%" >nul 2>nul',
    'set MOVED_OLD=0',
    'if not exist "%HG_TARGET_EXE%" goto move_new',
    'set /a TRY_OLD=0',
    ':move_old',
    'move /y "%HG_TARGET_EXE%" "%HG_BACKUP_EXE%" >nul 2>nul',
    'if not errorlevel 1 (',
    '  set MOVED_OLD=1',
    '  goto move_new',
    ')',
    'set /a TRY_OLD+=1',
    'if %TRY_OLD% GEQ 45 goto fail_relaunch',
    'ping -n 2 127.0.0.1 >nul',
    'goto move_old',
    ':move_new',
    'set /a TRY_NEW=0',
    ':move_new_loop',
    'move /y "%HG_STAGED_EXE%" "%HG_TARGET_EXE%" >nul 2>nul',
    'if not errorlevel 1 goto replaced',
    'copy /y "%HG_STAGED_EXE%" "%HG_TARGET_EXE%" >nul 2>nul',
    'if not errorlevel 1 (',
    '  del /f /q "%HG_STAGED_EXE%" >nul 2>nul',
    '  goto replaced',
    ')',
    'set /a TRY_NEW+=1',
    'if %TRY_NEW% GEQ 45 goto rollback',
    'ping -n 2 127.0.0.1 >nul',
    'goto move_new_loop',
    ':rollback',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-exe] rollback triggered',
    'if "%MOVED_OLD%"=="1" if exist "%HG_BACKUP_EXE%" if not exist "%HG_TARGET_EXE%" move /y "%HG_BACKUP_EXE%" "%HG_TARGET_EXE%" >nul 2>nul',
    'goto fail_relaunch',
    ':replaced',
    'if exist "%HG_BACKUP_EXE%" del /f /q "%HG_BACKUP_EXE%" >nul 2>nul',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-exe] replace succeeded',
    'goto do_relaunch',
    ':fail_relaunch',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-exe] replace failed, relaunching existing binary',
    ':do_relaunch',
    'if not "%HG_RELAUNCH%"=="1" goto cleanup',
    'if not exist "%HG_TARGET_EXE%" goto cleanup',
    'set "PORTABLE_EXECUTABLE_FILE="',
    'set "PORTABLE_EXECUTABLE_DIR="',
    'set "PORTABLE_EXECUTABLE_APP_FILENAME="',
    'set "ELECTRON_RUN_AS_NODE="',
    'set "NODE_OPTIONS="',
    'ping -n 2 127.0.0.1 >nul',
    'start "" /D "%HG_TARGET_DIR%" "%HG_TARGET_EXE%"',
    ':cleanup',
    'if defined HG_READY_FILE if exist "%HG_READY_FILE%" del /f /q "%HG_READY_FILE%" >nul 2>nul',
    'del /f /q "%~f0" >nul 2>nul',
    '',
  ].join('\r\n');
}

function buildWindowsDirReplaceScript() {
  // Uses only built-in PowerShell cmdlets (no Add-Type / .NET static method calls) so it works
  // even under Windows ConstrainedLanguage mode; ZIP extraction is completed in Node before quit.
  return [
    "$ErrorActionPreference = 'Stop'",
    '$oldPid = [int]$env:HG_OLD_PID',
    '$targetDir = $env:HG_TARGET_DIR',
    '$targetExe = $env:HG_TARGET_EXE',
    '$stagedZip = $env:HG_STAGED_ZIP',
    '$payloadDir = $env:HG_PAYLOAD_DIR',
    '$extractDir = $env:HG_EXTRACT_DIR',
    '$backupDir = $env:HG_BACKUP_DIR',
    '$backupCommitted = if ($backupDir) { "$backupDir.ok" } else { "" }',
    '$relaunch = $env:HG_RELAUNCH',
    '$readyFile = $env:HG_READY_FILE',
    '$logFile = $env:HG_LOG_FILE',
    '$scriptSelf = $MyInvocation.MyCommand.Path',
    '$targetDirFull = if ($targetDir) { $targetDir.TrimEnd("\\") } else { "" }',
    '$targetDirPrefix = if ($targetDirFull) { $targetDirFull + "\\" } else { "" }',
    'function Write-UpdateLog([string]$msg) {',
    '  if (-not $logFile) { return }',
    '  try { Add-Content -LiteralPath $logFile -Value ("[" + (Get-Date -Format "o") + "] [ps-dir] " + $msg) -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}',
    '}',
    'function Remove-PathRetry([string]$p, [int]$retries = 10) {',
    '  if (-not $p -or -not (Test-Path -LiteralPath $p)) { return $true }',
    '  for ($r = 0; $r -lt $retries; $r++) {',
    '    try { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop; return $true }',
    '    catch { Start-Sleep -Milliseconds 250 }',
    '  }',
    '  return (-not (Test-Path -LiteralPath $p))',
    '}',
    'function Move-PathRetry([string]$src, [string]$dst, [int]$retries = 180, [bool]$allowCopy = $false) {',
    '  for ($r = 0; $r -lt $retries; $r++) {',
    '    try {',
    '      Move-Item -LiteralPath $src -Destination $dst -Force -ErrorAction Stop',
    '      return',
    '    } catch {',
    '      if ($allowCopy) {',
    '        try {',
    '          if (Test-Path -LiteralPath $dst) {',
    '            if (-not (Remove-PathRetry $dst 4)) { Start-Sleep -Milliseconds 250; continue }',
    '          }',
    '          Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force -ErrorAction Stop',
    '          Remove-PathRetry $src 4 | Out-Null',
    '          return',
    '        } catch {}',
    '      }',
    '      Start-Sleep -Milliseconds 250',
    '    }',
    '  }',
    '  throw "Failed to move $src -> $dst"',
    '}',
    'function Start-TargetApp([string]$exePath, [string]$workDir) {',
    '  if ($relaunch -ne "1" -or -not $exePath -or -not (Test-Path -LiteralPath $exePath -PathType Leaf)) { return }',
    '  Remove-Item Env:PORTABLE_EXECUTABLE_FILE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:PORTABLE_EXECUTABLE_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:PORTABLE_EXECUTABLE_APP_FILENAME -ErrorAction SilentlyContinue',
    '  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_OLD_PID -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_PARENT_PID -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_TARGET_EXE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_TARGET_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_STAGED_ZIP -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_PAYLOAD_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_EXTRACT_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_BACKUP_DIR -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_RELAUNCH -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_READY_FILE -ErrorAction SilentlyContinue',
    '  Remove-Item Env:HG_LOG_FILE -ErrorAction SilentlyContinue',
    '  Start-Sleep -Milliseconds 500',
    '  try {',
    '    Start-Process -FilePath $exePath -WorkingDirectory $workDir',
    '  } catch {',
    '    try { Start-Process -FilePath "cmd.exe" -ArgumentList (\'/d /c start "" /D "\' + $workDir + \'" "\' + $exePath + \'"\') -WindowStyle Hidden } catch {}',
    '  }',
    '}',
    'if ($readyFile) { try { Set-Content -LiteralPath $readyFile -Value "ready" -Encoding ASCII -Force } catch {} }',
    'Write-UpdateLog "started oldPid=$oldPid targetDir=$targetDirFull payloadDir=$payloadDir"',
    'try {',
    '  for ($i = 0; $i -lt 300; $i++) {',
    '    if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { throw "Old process $oldPid did not exit in time" }',
    '  if ($targetDirPrefix) {',
    '    for ($i = 0; $i -lt 150; $i++) {',
    '      $holding = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '        try { $_.Path -and $_.Path.Length -ge $targetDirPrefix.Length -and $_.Path.Substring(0, $targetDirPrefix.Length) -ieq $targetDirPrefix } catch { $false }',
    '      })',
    '      if ($holding.Count -eq 0) { break }',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if (-not $targetDirFull -or -not (Test-Path -LiteralPath $targetDirFull -PathType Container)) { throw "Target directory missing" }',
    '  if (-not $payloadDir -or -not (Test-Path -LiteralPath $payloadDir -PathType Container)) { throw "Pre-extracted payload directory missing" }',
    '  $markerInPayload = Join-Path $payloadDir "portable.marker"',
    '  $asarInPayload = Join-Path $payloadDir "resources\\app.asar"',
    '  if (-not (Test-Path -LiteralPath $markerInPayload -PathType Leaf)) { throw "Payload missing portable.marker" }',
    '  if (-not (Test-Path -LiteralPath $asarInPayload -PathType Leaf)) { throw "Payload missing resources/app.asar" }',
    '  $payloadDataDir = Join-Path $payloadDir "data"',
    '  if (Test-Path -LiteralPath $payloadDataDir) { Remove-PathRetry $payloadDataDir 5 | Out-Null }',
    '  Remove-PathRetry $backupCommitted 5 | Out-Null',
    '  if (Test-Path -LiteralPath $backupDir) {',
    '    if (-not (Test-Path -LiteralPath $backupDir -PathType Container) -or @(Get-ChildItem -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue).Count -gt 0) {',
    '      Remove-PathRetry $backupDir 5 | Out-Null',
    '    }',
    '  }',
    '  if (-not (Test-Path -LiteralPath $backupDir -PathType Container)) {',
    '    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null',
    '  }',
    '  if (-not (Test-Path -LiteralPath $backupDir -PathType Container)) { throw "Failed to create backup directory" }',
    '  $backedUp = @()',
    '  $placed = @()',
    '  try {',
    '    $payloadItems = @(Get-ChildItem -LiteralPath $payloadDir -Force)',
    '    foreach ($item in $payloadItems) {',
    '      $name = $item.Name',
    '      if ($name -ieq "data") { continue }',
    '      if ($name -match "(?i)^\\.hongguo-update-") { continue }',
    '      $dest = Join-Path $targetDirFull $name',
    '      $bak = Join-Path $backupDir $name',
    '      if (Test-Path -LiteralPath $dest) {',
    '        Move-PathRetry $dest $bak 180 $false',
    '        $backedUp += $name',
    '      }',
    '      $placed += $name',
    '      Move-PathRetry $item.FullName $dest 180 $true',
    '    }',
    '  } catch {',
    '    Write-UpdateLog ("replace failed, rolling back: " + $_.Exception.Message)',
    '    for ($i = $placed.Count - 1; $i -ge 0; $i--) {',
    '      $name = $placed[$i]',
    '      if ($name -ieq "data") { continue }',
    '      Remove-PathRetry (Join-Path $targetDirFull $name) 10 | Out-Null',
    '    }',
    '    for ($i = $backedUp.Count - 1; $i -ge 0; $i--) {',
    '      $name = $backedUp[$i]',
    '      $bak = Join-Path $backupDir $name',
    '      $dest = Join-Path $targetDirFull $name',
    '      if (Test-Path -LiteralPath $bak) {',
    '        if (Test-Path -LiteralPath $dest) { Remove-PathRetry $dest 10 | Out-Null }',
    '        if (-not (Test-Path -LiteralPath $dest)) {',
    '          try { Move-PathRetry $bak $dest 30 $true } catch {}',
    '        }',
    '      }',
    '    }',
    '    if ((Test-Path -LiteralPath $backupDir) -and @(Get-ChildItem -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue).Count -eq 0) {',
    '      Remove-PathRetry $backupDir 5 | Out-Null',
    '    }',
    '    Remove-PathRetry $extractDir 5 | Out-Null',
    '    Start-TargetApp $targetExe $targetDirFull',
    '    exit 1',
    '  }',
    '  if ($backupCommitted) { try { Set-Content -LiteralPath $backupCommitted -Value "ok" -Encoding ASCII -Force } catch {} }',
    '  Remove-PathRetry $backupDir 10 | Out-Null',
    '  if ($backupCommitted -and -not (Test-Path -LiteralPath $backupDir)) { Remove-PathRetry $backupCommitted 5 | Out-Null }',
    '  Remove-PathRetry $extractDir 10 | Out-Null',
    '  Remove-PathRetry $stagedZip 10 | Out-Null',
    '  Write-UpdateLog "replace succeeded, relaunching $targetExe"',
    '  Start-TargetApp $targetExe $targetDirFull',
    '} catch {',
    '  Write-UpdateLog ("fatal: " + $_.Exception.Message)',
    '  Remove-PathRetry $extractDir 5 | Out-Null',
    '  Start-TargetApp $targetExe $targetDirFull',
    '  exit 1',
    '} finally {',
    '  if ($readyFile -and (Test-Path -LiteralPath $readyFile)) {',
    '    Remove-Item -LiteralPath $readyFile -Force -ErrorAction SilentlyContinue',
    '  }',
    '  if ($scriptSelf -and (Test-Path -LiteralPath $scriptSelf)) {',
    '    Remove-Item -LiteralPath $scriptSelf -Force -ErrorAction SilentlyContinue',
    '  }',
    '}',
    '',
  ].join('\r\n');
}

function buildWindowsDirReplaceCmdScript() {
  return [
    '@echo off',
    'chcp 65001 >nul 2>nul',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'if defined HG_READY_FILE > "%HG_READY_FILE%" echo ready',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-dir] started pid=%HG_OLD_PID%',
    'set /a WAIT_COUNT=0',
    ':wait_old',
    'tasklist /FI "PID eq %HG_OLD_PID%" 2>nul | find "%HG_OLD_PID%" >nul',
    'if not errorlevel 1 (',
    '  set /a WAIT_COUNT+=1',
    '  if %WAIT_COUNT% GEQ 60 goto fail_relaunch',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait_old',
    ')',
    'ping -n 2 127.0.0.1 >nul',
    'if not exist "%HG_TARGET_DIR%" goto fail_relaunch',
    'if not exist "%HG_PAYLOAD_DIR%\\portable.marker" goto fail_clean',
    'if not exist "%HG_PAYLOAD_DIR%\\resources\\app.asar" goto fail_clean',
    'set "BACKUP_OK=%HG_BACKUP_DIR%.ok"',
    'if exist "%HG_BACKUP_DIR%" rd /s /q "%HG_BACKUP_DIR%" >nul 2>nul',
    'if exist "%BACKUP_OK%" del /f /q "%BACKUP_OK%" >nul 2>nul',
    'if exist "%HG_PAYLOAD_DIR%\\data" rd /s /q "%HG_PAYLOAD_DIR%\\data" >nul 2>nul',
    'mkdir "%HG_BACKUP_DIR%" >nul 2>nul',
    'if not exist "%HG_BACKUP_DIR%" goto fail_clean',
    'set "PLACED_LIST=%HG_EXTRACT_DIR%.placed.list"',
    'type nul > "%PLACED_LIST%"',
    'set "FAILED=0"',
    'for /f "delims=" %%I in (\'dir /a /b "%HG_PAYLOAD_DIR%"\') do call :dispatch_item "%%I"',
    'if not "%FAILED%"=="0" goto rollback',
    '> "%BACKUP_OK%" echo ok',
    'rd /s /q "%HG_BACKUP_DIR%" >nul 2>nul',
    'if not exist "%HG_BACKUP_DIR%" del /f /q "%BACKUP_OK%" >nul 2>nul',
    'rd /s /q "%HG_EXTRACT_DIR%" >nul 2>nul',
    'if defined HG_STAGED_ZIP if exist "%HG_STAGED_ZIP%" del /f /q "%HG_STAGED_ZIP%" >nul 2>nul',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-dir] replace succeeded',
    'goto do_relaunch',
    ':dispatch_item',
    'if not "%FAILED%"=="0" exit /b 0',
    'call :replace_item "%~1"',
    'if errorlevel 1 set "FAILED=1"',
    'exit /b 0',
    ':replace_item',
    'set "ITEM=%~1"',
    'if /I "%ITEM%"=="data" exit /b 0',
    'if /I "%ITEM:~0,16%"==".hongguo-update-" exit /b 0',
    'if not exist "%HG_TARGET_DIR%\\%ITEM%" goto try_new_start',
    'set /a TRY_B=0',
    ':try_bak_loop',
    'move /y "%HG_TARGET_DIR%\\%ITEM%" "%HG_BACKUP_DIR%\\%ITEM%" >nul 2>nul',
    'if not errorlevel 1 goto try_new_start',
    'set /a TRY_B+=1',
    'if %TRY_B% GEQ 45 exit /b 1',
    'ping -n 2 127.0.0.1 >nul',
    'goto try_bak_loop',
    ':try_new_start',
    '>>"%PLACED_LIST%" echo %ITEM%',
    'set /a TRY_N=0',
    ':try_new_loop',
    'move /y "%HG_PAYLOAD_DIR%\\%ITEM%" "%HG_TARGET_DIR%\\%ITEM%" >nul 2>nul',
    'if not errorlevel 1 exit /b 0',
    'set /a TRY_N+=1',
    'if %TRY_N% GEQ 45 exit /b 1',
    'ping -n 2 127.0.0.1 >nul',
    'goto try_new_loop',
    ':rollback',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-dir] rollback triggered',
    'if exist "%PLACED_LIST%" (',
    '  for /f "usebackq delims=" %%I in ("%PLACED_LIST%") do call :remove_placed "%%I"',
    ')',
    'for /f "delims=" %%I in (\'dir /a /b "%HG_BACKUP_DIR%" 2^>nul\') do call :restore_backup "%%I"',
    'rd "%HG_BACKUP_DIR%" >nul 2>nul',
    ':fail_clean',
    'if exist "%HG_EXTRACT_DIR%" rd /s /q "%HG_EXTRACT_DIR%" >nul 2>nul',
    ':fail_relaunch',
    'if defined HG_LOG_FILE >> "%HG_LOG_FILE%" echo [cmd-dir] replace failed, relaunching existing binary',
    ':do_relaunch',
    'if not "%HG_RELAUNCH%"=="1" goto cleanup',
    'if not exist "%HG_TARGET_EXE%" goto cleanup',
    'set "PORTABLE_EXECUTABLE_FILE="',
    'set "PORTABLE_EXECUTABLE_DIR="',
    'set "PORTABLE_EXECUTABLE_APP_FILENAME="',
    'set "ELECTRON_RUN_AS_NODE="',
    'set "NODE_OPTIONS="',
    'ping -n 2 127.0.0.1 >nul',
    'start "" /D "%HG_TARGET_DIR%" "%HG_TARGET_EXE%"',
    ':cleanup',
    'if defined HG_READY_FILE if exist "%HG_READY_FILE%" del /f /q "%HG_READY_FILE%" >nul 2>nul',
    'if defined PLACED_LIST if exist "%PLACED_LIST%" del /f /q "%PLACED_LIST%" >nul 2>nul',
    '(goto) 2>nul & del /f /q "%~f0" >nul 2>nul',
    ':remove_placed',
    'if /I "%~1"=="data" exit /b 0',
    'if exist "%HG_TARGET_DIR%\\%~1" (',
    '  rd /s /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    '  del /a /f /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    ')',
    'exit /b 0',
    ':restore_backup',
    'if /I "%~1"=="data" exit /b 0',
    'if exist "%HG_TARGET_DIR%\\%~1" (',
    '  rd /s /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    '  del /a /f /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    ')',
    'move /y "%HG_BACKUP_DIR%\\%~1" "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    'exit /b 0',
    '',
  ].join('\r\n');
}

async function findVerifiedCachedPayload(writeDir, expectedVersion, expectedHash) {
  const normalized = normalizeReleaseVersion(expectedVersion);
  const dirName = canonicalPayloadDirname(expectedVersion);
  const manifestName = canonicalPayloadManifestFilename(expectedVersion);
  if (!normalized || !dirName || !manifestName) return null;
  const payloadDir = path.join(writeDir, dirName);
  const manifestPath = path.join(writeDir, manifestName);
  try {
    const mStat = fs.lstatSync(manifestPath);
    const dStat = fs.lstatSync(payloadDir);
    if (!mStat.isFile() || mStat.isSymbolicLink() || !dStat.isDirectory() || dStat.isSymbolicLink()) return null;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest?.version !== normalized || manifest?.expectedZipSha256 !== expectedHash) return null;
    if (!manifest?.exeName || !Array.isArray(manifest?.files) || !manifest.files.length) return null;
    const rootPrefix = `${path.resolve(payloadDir)}${path.sep}`;
    for (const file of manifest.files) {
      if (!Array.isArray(file?.relParts) || !file.relParts.length) return null;
      const fullPath = path.resolve(payloadDir, ...file.relParts);
      if (!fullPath.startsWith(rootPrefix)) return null;
      const stat = fs.lstatSync(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== Number(file.size)) return null;
    }
    if (!fs.existsSync(path.join(payloadDir, PORTABLE_MARKER))
      || !fs.existsSync(path.join(payloadDir, 'resources', 'app.asar'))
      || !hasPeHeader(path.join(payloadDir, manifest.exeName))) {
      return null;
    }
    return { payloadDir, manifestPath, manifest };
  } catch {
    return null;
  }
}

async function downloadPortableDirIncremental({
  url,
  expectedVersion,
  expectedZipSha256,
  target,
  writeDir,
  requestRange,
  concurrency = DEFAULT_UPDATE_CONCURRENCY,
  signal,
  onProgress,
  pid = process.pid,
  requestId = 1,
}) {
  const normalized = normalizeReleaseVersion(expectedVersion);
  if (!normalized || !expectedZipSha256) return { fallback: true, reason: 'missing_meta' };

  let probeRes;
  try {
    probeRes = await requestRange(url, { rangeHeader: 'bytes=0-0', signal, timeoutMs: 15000 });
  } catch (err) {
    if (signal?.aborted || err?.code === 'ERR_CANCELED') throw err;
    return { fallback: true, reason: 'probe_failed' };
  }
  if (probeRes.finalUrl) assertAllowedRedirectUrl(probeRes.finalUrl);
  const probeStatus = Number(probeRes.status) || 0;
  if (probeStatus === 200) {
    return { fallback: true, reason: 'no_range', status200Response: probeRes };
  }
  const probeRange = parseContentRangeHeader(getHeaderValue(probeRes.headers, 'content-range'));
  const probeEtag = getHeaderValue(probeRes.headers, 'etag').trim();
  const resolvedUrl = probeRes.finalUrl || url;
  cancelRangeResponse(probeRes);

  if (probeStatus !== 206 || !probeRange || probeRange.total < 64) {
    return { fallback: true, reason: 'no_range' };
  }
  const totalSize = probeRange.total;

  const tailLen = Math.min(totalSize, 65557);
  const tailStart = totalSize - tailLen;
  let tailRes;
  try {
    tailRes = await fetchByteRange(requestRange, resolvedUrl, tailStart, totalSize - 1, {
      expectedEtag: probeEtag,
      signal,
      timeoutMs: 20000,
    });
  } catch (err) {
    if (signal?.aborted || err?.code === 'ERR_CANCELED') throw err;
    return { fallback: true, reason: 'tail_failed' };
  }
  const eocd = parseEocdFromTail(tailRes.buffer, totalSize);
  if (!eocd) return { fallback: true, reason: 'invalid_eocd' };

  let totalEntries = eocd.totalEntries;
  let cdSize = eocd.cdSize;
  let cdOffset = eocd.cdOffset;
  if (eocd.zip64) {
    try {
      const z64Res = await fetchByteRange(requestRange, resolvedUrl, eocd.z64Offset, eocd.z64Offset + 55, {
        expectedEtag: probeEtag,
        signal,
        timeoutMs: 15000,
      });
      const parsed64 = parseZip64Eocd(z64Res.buffer);
      if (!parsed64) return { fallback: true, reason: 'invalid_zip64' };
      totalEntries = parsed64.totalEntries;
      cdSize = parsed64.cdSize;
      cdOffset = parsed64.cdOffset;
    } catch (err) {
      if (signal?.aborted || err?.code === 'ERR_CANCELED') throw err;
      return { fallback: true, reason: 'zip64_failed' };
    }
  }
  if (!Number.isSafeInteger(cdSize) || !Number.isSafeInteger(cdOffset)
    || cdSize <= 0 || cdSize > 64 * 1024 * 1024 || cdOffset < 0 || cdOffset + cdSize > totalSize) {
    return { fallback: true, reason: 'invalid_cd_bounds' };
  }

  let cdBuf;
  if (cdOffset >= tailStart && cdOffset + cdSize <= totalSize) {
    cdBuf = tailRes.buffer.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize);
  } else {
    try {
      const cdRes = await fetchByteRange(requestRange, resolvedUrl, cdOffset, cdOffset + cdSize - 1, {
        expectedEtag: probeEtag,
        signal,
        timeoutMs: 25000,
      });
      cdBuf = cdRes.buffer;
    } catch (err) {
      if (signal?.aborted || err?.code === 'ERR_CANCELED') throw err;
      return { fallback: true, reason: 'cd_failed' };
    }
  }

  const entries = parseZipCentralDirectory(cdBuf, totalEntries);
  if (!entries) return { fallback: true, reason: 'invalid_cd' };
  const inspected = inspectPortableDirZipEntries(entries, totalSize);
  if (!inspected.ok) {
    if (inspected.reason === 'not_directory_portable') {
      const fatal = safeError('该版本压缩包不是目录便携版格式，请前往发布页手动下载更新。');
      fatal.noFallback = true;
      throw fatal;
    }
    return { fallback: true, reason: inspected.reason };
  }

  const targetRootPrefix = `${path.resolve(target.fsDir)}${path.sep}`;
  const fileItems = inspected.plan.filter((item) => !item.isDir);
  const dirItems = inspected.plan.filter((item) => item.isDir);
  const reuseItems = [];
  const downloadItems = [];

  for (const item of fileItems) {
    const isRootExe = item.relParts.length === 1
      && item.relParts[0].toLowerCase() === inspected.exeName.toLowerCase();
    const localPath = isRootExe ? target.fsExe : path.resolve(target.fsDir, ...item.relParts);
    let canReuse = false;
    if (localPath && (isRootExe || localPath.startsWith(targetRootPrefix))) {
      try {
        const stat = fs.lstatSync(localPath);
        if (stat.isFile() && !stat.isSymbolicLink() && stat.size === item.entry.uncompSize) {
          if (item.entry.uncompSize === 0) {
            canReuse = true;
          } else if (item.entry.crc32 !== 0) {
            const localDigest = await computeFileCrc32AndSize(localPath, signal);
            if (localDigest.size === item.entry.uncompSize && (localDigest.crc32 >>> 0) === (item.entry.crc32 >>> 0)) {
              canReuse = true;
            }
          }
        }
      } catch (err) {
        if (err?.code === 'ERR_CANCELED') throw err;
        canReuse = false;
      }
    }
    if (canReuse) reuseItems.push({ ...item, localPath, isRootExe });
    else downloadItems.push({ ...item, isRootExe });
  }

  const initialDownloadCompBytes = downloadItems.reduce((sum, item) => sum + item.entry.compSize, 0);
  if (reuseItems.length === 0 || initialDownloadCompBytes >= totalSize * 0.75) {
    return { fallback: true, reason: reuseItems.length === 0 ? 'no_reuse' : 'too_large' };
  }

  const deltaDir = path.join(writeDir, `.hongguo-update-delta-${pid}-${requestId}`);
  const deltaPrefix = `${path.resolve(deltaDir)}${path.sep}`;
  retryFsSync(() => fs.rmSync(deltaDir, { recursive: true, force: true }));
  retryFsSync(() => fs.mkdirSync(deltaDir, { recursive: true }));

  try {
    for (const item of dirItems) {
      const destDir = path.resolve(deltaDir, ...item.relParts);
      if (!destDir.startsWith(deltaPrefix)) return { fallback: true, reason: 'unsafe_path' };
      fs.mkdirSync(destDir, { recursive: true });
    }

    let reusedCount = 0;
    const reusedBytesList = [];
    for (const item of reuseItems) {
      if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
      const destPath = path.resolve(deltaDir, ...item.relParts);
      if (!destPath.startsWith(deltaPrefix)) return { fallback: true, reason: 'unsafe_path' };
      const copyRes = await copyFileVerifyCrc32(item.localPath, destPath, item.entry.uncompSize, item.entry.crc32, signal);
      if (copyRes.ok) {
        reusedCount += 1;
        reusedBytesList.push(item.entry.uncompSize);
      } else {
        downloadItems.push({ isDir: false, relParts: item.relParts, entry: item.entry, isRootExe: item.isRootExe });
      }
    }

    const totalDownloadCompBytes = downloadItems.reduce((sum, item) => sum + item.entry.compSize, 0);
    if (reusedCount === 0 || totalDownloadCompBytes >= totalSize * 0.75) {
      retryFsSync(() => fs.rmSync(deltaDir, { recursive: true, force: true }));
      return { fallback: true, reason: reusedCount === 0 ? 'toctou_no_reuse' : 'toctou_too_large' };
    }

    // Build sorted unique offset map across ALL entries in archive for exact upper-bound estimation.
    const sortedOffsets = [...new Set(entries.map((e) => e.localHeaderOffset).filter((n) => Number.isSafeInteger(n) && n >= 0 && n < cdOffset))]
      .sort((a, b) => a - b);
    const nextOffsetFor = (offset) => {
      let lo = 0;
      let hi = sortedOffsets.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (sortedOffsets[mid] <= offset) lo = mid + 1;
        else hi = mid - 1;
      }
      return lo < sortedOffsets.length ? sortedOffsets[lo] : cdOffset;
    };

    const rangedItems = downloadItems
      .map((item) => {
        const start = item.entry.localHeaderOffset;
        const estEnd = Math.min(cdOffset - 1, start + 30 + (item.entry.nameLen || 0) + (item.entry.extraLen || 0) + item.entry.compSize - 1);
        const nextBoundary = nextOffsetFor(start) - 1;
        const end = (nextBoundary >= estEnd && nextBoundary - start <= item.entry.compSize + 4096)
          ? Math.min(cdOffset - 1, nextBoundary)
          : estEnd;
        return { ...item, start, end: Math.max(start, end) };
      })
      .sort((a, b) => a.start - b.start);

    const MAX_GAP_BYTES = 64 * 1024;
    const MAX_SPAN_BYTES = 4 * 1024 * 1024;
    const groups = [];
    for (const item of rangedItems) {
      const last = groups[groups.length - 1];
      if (last && item.start - last.end - 1 <= MAX_GAP_BYTES && item.end - last.start + 1 <= MAX_SPAN_BYTES) {
        last.end = Math.max(last.end, item.end);
        last.items.push(item);
      } else {
        groups.push({ start: item.start, end: item.end, items: [item] });
      }
    }

    const totalRangeBytes = groups.reduce((sum, g) => sum + (g.end - g.start + 1), 0);
    let fetchedRangeBytes = 0;
    onProgress?.(reusedCount > 0 ? 5 : 0);

    let nextIdx = 0;
    let groupError = null;
    const workerCount = Math.max(1, Math.min(normalizeUpdateConcurrency(concurrency), groups.length || 1));

    const runGroup = async (group) => {
      const rangeRes = await fetchByteRange(requestRange, resolvedUrl, group.start, group.end, {
        expectedEtag: probeEtag,
        signal,
        timeoutMs: 30000,
      });
      const groupBuf = rangeRes.buffer;
      for (const item of group.items) {
        if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
        const destPath = path.resolve(deltaDir, ...item.relParts);
        if (!destPath.startsWith(deltaPrefix)) throw Object.assign(new Error('unsafe_path'), { fallback: true });

        const lfhOffset = item.entry.localHeaderOffset;
        let lfhBuf;
        if (lfhOffset >= group.start && lfhOffset + 30 <= group.end + 1) {
          lfhBuf = groupBuf.subarray(lfhOffset - group.start, lfhOffset - group.start + 30);
        } else {
          lfhBuf = (await fetchByteRange(requestRange, resolvedUrl, lfhOffset, lfhOffset + 29, {
            expectedEtag: probeEtag,
            signal,
            timeoutMs: 15000,
          })).buffer;
        }
        if (lfhBuf.length !== 30 || lfhBuf.readUInt32LE(0) !== 0x04034b50) {
          throw Object.assign(new Error('invalid_lfh'), { fallback: true });
        }
        const lfhNameLen = lfhBuf.readUInt16LE(26);
        const lfhExtraLen = lfhBuf.readUInt16LE(28);
        const dataOffset = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
        if (dataOffset < lfhOffset || dataOffset + item.entry.compSize > cdOffset) {
          throw Object.assign(new Error('data_out_of_bounds'), { fallback: true });
        }

        let compBuf;
        if (item.entry.compSize === 0) {
          compBuf = Buffer.alloc(0);
        } else if (dataOffset >= group.start && dataOffset + item.entry.compSize <= group.end + 1) {
          compBuf = groupBuf.subarray(dataOffset - group.start, dataOffset - group.start + item.entry.compSize);
        } else {
          compBuf = (await fetchByteRange(requestRange, resolvedUrl, dataOffset, dataOffset + item.entry.compSize - 1, {
            expectedEtag: probeEtag,
            signal,
            timeoutMs: 30000,
          })).buffer;
        }
        await inflateVerifyWrite(compBuf, item.entry, destPath);
      }
      fetchedRangeBytes += (group.end - group.start + 1);
      if (totalRangeBytes > 0) {
        const ratio = Math.min(1, fetchedRangeBytes / totalRangeBytes);
        onProgress?.(Math.min(99, Math.floor(5 + ratio * 94)));
      }
    };

    if (groups.length > 0) {
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (!groupError && nextIdx < groups.length) {
          const idx = nextIdx++;
          try {
            await runGroup(groups[idx]);
          } catch (err) {
            if (!groupError) groupError = err;
          }
        }
      }));
    }
    if (groupError) throw groupError;

    const markerPath = path.join(deltaDir, PORTABLE_MARKER);
    const asarPath = path.join(deltaDir, 'resources', 'app.asar');
    const exePath = path.join(deltaDir, inspected.exeName);
    if (!fs.existsSync(markerPath) || !fs.existsSync(asarPath) || !hasPeHeader(exePath)) {
      throw Object.assign(new Error('missing_core_files'), { fallback: true });
    }

    let finalExeName = inspected.exeName;
    const normalizedTargetName = path.basename(path.win32.basename(String(target.targetExe || '').trim()));
    if (normalizedTargetName && /\.exe$/i.test(normalizedTargetName)
      && normalizedTargetName.toLowerCase() !== inspected.exeName.toLowerCase()) {
      retryFsSync(() => fs.renameSync(exePath, path.join(deltaDir, normalizedTargetName)));
      finalExeName = normalizedTargetName;
    }

    const payloadDir = path.join(writeDir, canonicalPayloadDirname(expectedVersion));
    const manifestPath = path.join(writeDir, canonicalPayloadManifestFilename(expectedVersion));
    const manifestTmpPath = `${manifestPath}.tmp`;
    const manifest = {
      version: normalized,
      expectedZipSha256,
      exeName: finalExeName,
      files: fileItems.map((item) => {
        const relParts = (item.relParts.length === 1 && item.relParts[0].toLowerCase() === inspected.exeName.toLowerCase())
          ? [finalExeName]
          : item.relParts;
        return { relParts, size: item.entry.uncompSize, crc32: item.entry.crc32 >>> 0 };
      }),
      stats: {
        totalFiles: fileItems.length,
        reusedFiles: reusedCount,
        downloadedFiles: downloadItems.length,
        reusedBytes: reusedBytesList.reduce((a, b) => a + b, 0),
        downloadedBytes: totalRangeBytes,
        archiveSize: totalSize,
      },
    };
    retryFsSync(() => fs.rmSync(payloadDir, { recursive: true, force: true }));
    retryFsSync(() => fs.rmSync(manifestPath, { force: true }));
    retryFsSync(() => fs.renameSync(deltaDir, payloadDir));
    fs.writeFileSync(manifestTmpPath, JSON.stringify(manifest), 'utf8');
    retryFsSync(() => fs.renameSync(manifestTmpPath, manifestPath));

    return {
      fallback: false,
      payloadDir,
      manifestPath,
      manifest,
      stats: manifest.stats,
    };
  } catch (err) {
    try { fs.rmSync(deltaDir, { recursive: true, force: true }); } catch {}
    if (signal?.aborted || err?.code === 'ERR_CANCELED' || err?.noFallback) throw err;
    return { fallback: true, reason: err?.message || 'incremental_failed' };
  }
}

function cleanupStaleUpdateFiles(writeDir, { keepPaths = [] } = {}) {
  const keepSet = new Set(keepPaths.filter(Boolean).map((p) => path.resolve(p).toLowerCase()));
  const cleanupFile = (filePath) => {
    if (!filePath) return;
    try { fs.rmSync(filePath, { recursive: true, force: true }); } catch {}
  };
  try {
    for (const name of fs.readdirSync(writeDir)) {
      const fullPath = path.join(writeDir, name);
      if (keepSet.has(path.resolve(fullPath).toLowerCase())) continue;
      if (/^\.hongguo-update-(?:\d+-\d+|v\d+(?:\.\d+)+)\.(?:part|new\.exe|new\.zip)$/i.test(name)
        || /^\.hongguo-update-v\d+(?:\.\d+)+\.payload(?:\.json(?:\.tmp)?)?$/i.test(name)
        || /^\.hongguo-update-(?:stage|delta)-\d+-\d+(?:\.placed\.list)?$/i.test(name)
        || /^\.hongguo-update-helper-\d+-\d+\.(?:ps1|cmd)$/i.test(name)) {
        cleanupFile(fullPath);
        continue;
      }
      if (/^\.hongguo-update-backup-\d+-\d+$/i.test(name)) {
        const backupPath = fullPath;
        const markerPath = `${backupPath}.ok`;
        let removable = fs.existsSync(markerPath);
        if (!removable) {
          try {
            removable = fs.statSync(backupPath).isDirectory() && fs.readdirSync(backupPath).length === 0;
          } catch {}
        }
        if (removable) {
          cleanupFile(backupPath);
          if (!fs.existsSync(backupPath)) cleanupFile(markerPath);
        }
      }
    }
    for (const name of fs.readdirSync(writeDir)) {
      if (/^\.hongguo-update-backup-\d+-\d+\.ok$/i.test(name)) {
        const backupPath = path.join(writeDir, name.slice(0, -3));
        if (!fs.existsSync(backupPath)) cleanupFile(path.join(writeDir, name));
      }
    }
  } catch {}
}

// A detached console helper can lose its stdin on Windows (notably tasklist | find).
// Detach only Electron in Node mode. It must outlive the non-detached script.
function runPortableBridge() {
  const { spawn } = require('node:child_process');
  const fs = require('node:fs');
  const [command, ...args] = process.argv.slice(2);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = message => {
    try { fs.appendFileSync(env.HG_LOG_FILE, '[bridge] ' + message + '\r\n'); } catch {}
  };
  const helper = spawn(command, args, { env, windowsHide: true, detached: false, stdio: 'ignore' });
  helper.once('error', err => { log('spawn failed ' + err.code); process.exitCode = 1; });
  helper.once('spawn', () => log('started pid=' + helper.pid));
  helper.once('exit', (code, signal) => {
    log('exit=' + (code ?? signal));
    process.exitCode = code ?? 1;
  });
}

const bridgeFiles = ['bridge.exe', 'icudtl.dat', 'v8_context_snapshot.bin', 'bridge.cjs'];

async function removePortableBridge(dir) {
  // Never recursively delete a path supplied by another process.
  const stat = await fs.promises.lstat(dir).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
  for (const name of bridgeFiles) {
    await fs.promises.unlink(path.join(dir, name)).catch(() => {});
  }
  await fs.promises.rmdir(dir).catch(() => {});
}

async function sweepStaleBridges(tempDir, staleMs, excludeName = '') {
  const entries = await fs.promises.readdir(tempDir).catch(() => []);
  const now = Date.now();
  for (const name of entries) {
    if (name === excludeName || !/^hongguo-bridge-[a-zA-Z0-9]{6}$/.test(name)) continue;
    const fullPath = path.join(tempDir, name);
    const stat = await fs.promises.lstat(fullPath).catch(() => null);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) continue;
    if (now - stat.mtimeMs >= staleMs) {
      await removePortableBridge(fullPath);
    }
  }
}

function cleanupPreviousBridge({
  env = process.env,
  tempDir = os.tmpdir(),
  delays = [2000, 15000],
  sweepDelayMs = 15000,
  staleMs = 10 * 60 * 1000,
} = {}) {
  const name = env?.HG_UPDATE_BRIDGE_DIR;
  if (env && 'HG_UPDATE_BRIDGE_DIR' in env) {
    delete env.HG_UPDATE_BRIDGE_DIR;
  }
  if (/^hongguo-bridge-[a-zA-Z0-9]{6}$/.test(name || '')) {
    const dir = path.join(tempDir, name);
    for (const delay of delays) {
      setTimeout(() => { void removePortableBridge(dir); }, delay).unref();
    }
  }
  setTimeout(() => { void sweepStaleBridges(tempDir, staleMs, name || ''); }, sweepDelayMs).unref();
}

async function preparePortableBridge(execPath, tempDir) {
  const dir = await fs.promises.mkdtemp(path.join(tempDir, 'hongguo-bridge-'));
  try {
    for (const name of bridgeFiles.slice(0, 3)) {
      const source = name === 'bridge.exe' ? execPath : path.join(path.dirname(execPath), name);
      await fs.promises.copyFile(source, path.join(dir, name));
    }
    await fs.promises.writeFile(path.join(dir, 'bridge.cjs'), '(' + runPortableBridge.toString() + ')();');
    const launch = (command, args, opts) => {
      const env = { ...opts.env, ELECTRON_RUN_AS_NODE: '1', HG_UPDATE_BRIDGE_DIR: path.basename(dir) };
      delete env.NODE_OPTIONS;
      delete env.NODE_PATH;
      return spawn(path.join(dir, 'bridge.exe'), [path.join(dir, 'bridge.cjs'), command, ...args],
        { ...opts, env, detached: true, windowsHide: true, stdio: 'ignore' });
    };
    return {
      launch,
      dispose: async () => {
        await removePortableBridge(dir);
        if (fs.existsSync(dir)) {
          setTimeout(() => { void removePortableBridge(dir); }, 2000).unref();
        }
      },
    };
  } catch (error) {
    await removePortableBridge(dir);
    throw error;
  }
}

function createWinPortableUpdater({
  axios,
  sessionFetch = null,
  currentVersion,
  isEnabled,
  installBlocker,
  emit,
  env = process.env,
  execPath = process.execPath,
  pid = process.pid,
  ppid = process.ppid,
  platform = process.platform,
  quitApp = () => {},
  spawnProcess,
  relaunch = true,
  tempDir = os.tmpdir(),
  readyTimeoutMs = 10000,
  readyPollMs = 40,
  getConcurrency = () => DEFAULT_UPDATE_CONCURRENCY,
  parallelDownloadOptions = {},
} = {}) {
  let state = { supported: true, reason: '', status: 'idle', version: null, percent: 0, error: '', downloaded: false };
  let operation = null;
  let abortController = null;
  let generation = 0;
  let operationGeneration = 0;
  let stagedFile = '';
  let stagedSha256 = '';
  let stagedMode = '';
  let stagedKind = ''; // 'exe' | 'zip' | 'payload'
  let stagedManifest = '';

  const getState = () => ({ ...state });
  const update = (patch) => { state = { ...state, ...patch }; emit?.(getState()); };
  const fail = (error) => ({ success: false, error, state: getState() });

  const cleanupFile = (filePath) => {
    if (!filePath) return;
    try { fs.rmSync(filePath, { recursive: true, force: true }); } catch {}
  };

  async function fetchTextUrl(url, headers, signal, timeoutMs = 15000) {
    const activeFetch = typeof sessionFetch === 'function' ? sessionFetch : null;
    if (activeFetch) {
      const res = await fetchWithRedirects(activeFetch, url, { headers, signal, timeoutMs });
      return res.text();
    }
    const res = await axios.get(url, {
      timeout: timeoutMs,
      maxRedirects: 5,
      beforeRedirect: assertAllowedRedirect,
      responseType: 'text',
      signal,
      headers,
    });
    return typeof res?.data === 'string' ? res.data : JSON.stringify(res?.data ?? '');
  }

  async function fetchJsonUrl(url, headers, signal, timeoutMs = 15000) {
    const activeFetch = typeof sessionFetch === 'function' ? sessionFetch : null;
    if (activeFetch) {
      const res = await fetchWithRedirects(activeFetch, url, { headers, signal, timeoutMs });
      return JSON.parse(await res.text());
    }
    const res = await axios.get(url, {
      timeout: timeoutMs,
      maxRedirects: 5,
      beforeRedirect: assertAllowedRedirect,
      signal,
      headers,
    });
    return res?.data;
  }

  function createRangeRequester() {
    const activeFetch = typeof sessionFetch === 'function' ? sessionFetch : null;
    const allowRangeStatuses = new Set([200, 206, 416]);
    return activeFetch
      ? async (targetUrl, { rangeHeader, signal: rangeSignal, timeoutMs }) => {
        const headers = { 'User-Agent': 'Hongguo-Drama-Portable-Updater' };
        if (rangeHeader) headers.Range = rangeHeader;
        const { res, finalUrl } = await fetchWithRedirectsDetailed(activeFetch, targetUrl, {
          headers,
          signal: rangeSignal,
          timeoutMs: timeoutMs || 30000,
          allowStatuses: allowRangeStatuses,
        });
        return {
          status: Number(res.status) || 200,
          headers: res.headers || {},
          finalUrl,
          body: res.body,
          cancel: () => { try { res.body?.cancel?.().catch?.(() => {}); } catch {} },
        };
      }
      : async (targetUrl, { rangeHeader, signal: rangeSignal, timeoutMs }) => {
        const headers = { 'User-Agent': 'Hongguo-Drama-Portable-Updater' };
        if (rangeHeader) headers.Range = rangeHeader;
        const streamRes = await axios.get(targetUrl, {
          timeout: timeoutMs || 60000,
          maxRedirects: 5,
          beforeRedirect: assertAllowedRedirect,
          responseType: 'stream',
          signal: rangeSignal,
          headers,
          validateStatus: (status) => status === 200 || status === 206 || status === 416,
        });
        const finalUrl = streamRes?.request?.res?.responseUrl || targetUrl;
        return {
          status: Number(streamRes?.status) || 200,
          headers: streamRes?.headers || {},
          finalUrl,
          body: streamRes?.data,
          cancel: () => { try { streamRes?.data?.destroy?.(); } catch {} },
        };
      };
  }

  async function downloadStreamToFile(url, expectedSize, partPath, signal, request) {
    const concurrency = normalizeUpdateConcurrency(
      typeof getConcurrency === 'function' ? getConcurrency() : DEFAULT_UPDATE_CONCURRENCY,
    );
    const requestRange = createRangeRequester();

    const result = await downloadUpdateParallel({
      ...parallelDownloadOptions,
      url,
      destination: partPath,
      requestRange,
      concurrency,
      expectedSize,
      signal,
      hashAlgorithm: 'sha256',
      hashEncoding: 'hex',
      assertFinalUrl: assertAllowedRedirectUrl,
      onProgress: (progress) => {
        if (progress.total > 0 && request === generation && isEnabled()) {
          const percent = Math.max(0, Math.min(99, Math.floor(progress.percent || 0)));
          if (percent !== state.percent) update({ percent });
        }
      },
    });

    return String(result.hash || '').toLowerCase();
  }

  async function resolveGitHubPlan(expectedVersion, mode, signal) {
    const tag = `v${String(expectedVersion || '').replace(/^v/i, '')}`;
    const releaseHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'Hongguo-Drama-Portable-Updater' };
    let releaseData;
    try {
      releaseData = await fetchJsonUrl(`${RELEASE_API_BASE}/${encodeURIComponent(tag)}`, releaseHeaders, signal, 15000);
    } catch (err) {
      if (err?.response?.status === 404 || err?.status === 404) {
        releaseData = await fetchJsonUrl(RELEASE_LATEST_API, releaseHeaders, signal, 15000);
      } else {
        throw err;
      }
    }
    const release = availableRelease(releaseData, currentVersion);
    if (!release || release.version !== expectedVersion) {
      throw safeError('新版信息已变化，请重新检查更新。');
    }
    const { asset: selectedAsset, checksumAsset } = selectPortableAsset(releaseData?.assets, mode);
    if (!selectedAsset || !checksumAsset) {
      throw safeError(mode === 'dir'
        ? '发布页未找到对应的 Windows 便携版 ZIP 或校验文件，请前往发布页手动下载。'
        : '发布页未找到对应的 Windows 便携版或校验文件，请前往发布页手动下载。');
    }
    return {
      source: 'github',
      assetName: selectedAsset.name,
      assetUrl: selectedAsset.browser_download_url,
      checksumUrl: checksumAsset.browser_download_url,
      expectedSize: Number(selectedAsset.size) || 0,
    };
  }

  function cancel() {
    generation++;
    abortController?.abort();
    abortController = null;
    stagedFile = '';
    stagedSha256 = '';
    stagedMode = '';
    stagedKind = '';
    stagedManifest = '';
    update({ status: 'idle', version: null, percent: 0, error: '', downloaded: false });
    return { success: true, state: getState() };
  }

  function download(expectedVersion) {
    if (!isEnabled()) return Promise.resolve(fail('自动检测更新已关闭，请先在设置中开启。'));
    if (state.status === 'installing') return Promise.resolve(fail('正在安装更新。'));
    const target = resolvePortableUpdateTarget({ platform, env, execPath });
    if (!target) return Promise.resolve(fail('未检测到便携版启动路径，请前往发布页手动更新。'));
    if (operation) {
      if (operationGeneration === generation) return operation;
      const queuedGeneration = generation;
      return operation.then(() => (queuedGeneration === generation ? download(expectedVersion) : fail('更新已取消。')));
    }
    if (state.downloaded && state.version === expectedVersion && stagedMode === target.mode && stagedFile && fs.existsSync(stagedFile)) {
      return Promise.resolve({ success: true, state: getState() });
    }

    const request = ++generation;
    operationGeneration = request;
    stagedFile = '';
    stagedSha256 = '';
    stagedMode = '';
    stagedKind = '';
    stagedManifest = '';
    const controller = new AbortController();
    abortController = controller;
    update({ status: 'checking', version: expectedVersion, percent: 0, error: '', downloaded: false });

    operation = (async () => {
      let partPath = '';
      try {
        const writeDir = target.fsDir;
        try {
          fs.accessSync(writeDir, fs.constants.W_OK);
        } catch {
          throw safeError('便携版所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新。');
        }

        const expectedRelease = availableRelease(
          { tag_name: `v${String(expectedVersion || '').replace(/^v/i, '')}` },
          currentVersion,
        );
        if (!expectedRelease || expectedRelease.version !== expectedVersion) {
          throw safeError('新版信息已变化，请重新检查更新。');
        }

        const r2Plan = buildR2PortablePlan(expectedVersion, target.mode);
        const sourceSteps = r2Plan ? ['r2', 'github'] : ['github'];
        let lastError = null;

        for (let stepIdx = 0; stepIdx < sourceSteps.length; stepIdx += 1) {
          const sourceKind = sourceSteps[stepIdx];
          const isLastSource = stepIdx === sourceSteps.length - 1;
          partPath = '';

          try {
            if (stepIdx > 0) {
              update({ status: 'checking', version: expectedVersion, percent: 0, error: '', downloaded: false });
            }
            const plan = sourceKind === 'r2'
              ? r2Plan
              : await resolveGitHubPlan(expectedVersion, target.mode, controller.signal);
            if (request !== generation || !isEnabled()) return fail('更新已取消。');

            const checksumText = await fetchTextUrl(
              plan.checksumUrl,
              { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
              controller.signal,
              15000,
            );
            if (request !== generation || !isEnabled()) return fail('更新已取消。');

            const expectedHash = parseSha256ForAsset(checksumText, plan.assetName);
            if (!expectedHash) {
              throw safeError('未在校验清单中找到便携版摘要，已取消下载。');
            }

            // Reuse any already downloaded & verified package/payload on disk before downloading again.
            if (target.mode === 'dir') {
              const cachedPayload = await findVerifiedCachedPayload(writeDir, expectedVersion, expectedHash);
              if (request !== generation || !isEnabled()) return fail('更新已取消。');
              if (cachedPayload) {
                cleanupStaleUpdateFiles(writeDir, { keepPaths: [cachedPayload.payloadDir, cachedPayload.manifestPath] });
                stagedFile = cachedPayload.payloadDir;
                stagedManifest = cachedPayload.manifestPath;
                stagedSha256 = expectedHash;
                stagedMode = target.mode;
                stagedKind = 'payload';
                update({ status: 'downloaded', percent: 100, error: '', downloaded: true });
                return { success: true, state: getState() };
              }
            }
            const reusedPath = await findVerifiedCachedPackage(
              writeDir,
              target.mode,
              expectedVersion,
              expectedHash,
              controller.signal,
            );
            if (request !== generation || !isEnabled()) return fail('更新已取消。');
            if (reusedPath) {
              cleanupStaleUpdateFiles(writeDir, { keepPaths: [reusedPath] });
              stagedFile = reusedPath;
              stagedManifest = '';
              stagedSha256 = expectedHash;
              stagedMode = target.mode;
              stagedKind = target.mode === 'dir' ? 'zip' : 'exe';
              update({ status: 'downloaded', percent: 100, error: '', downloaded: true });
              return { success: true, state: getState() };
            }

            cleanupStaleUpdateFiles(writeDir);
            let reusedStatus200 = null;
            if (target.mode === 'dir') {
              update({ status: 'downloading', percent: 0 });
              const concurrency = normalizeUpdateConcurrency(
                typeof getConcurrency === 'function' ? getConcurrency() : DEFAULT_UPDATE_CONCURRENCY,
              );
              const incRes = await downloadPortableDirIncremental({
                url: plan.assetUrl,
                expectedVersion,
                expectedZipSha256: expectedHash,
                target,
                writeDir,
                requestRange: createRangeRequester(),
                concurrency,
                signal: controller.signal,
                pid,
                requestId: request,
                onProgress: (percent) => {
                  if (request === generation && isEnabled() && percent !== state.percent) {
                    update({ percent: Math.max(0, Math.min(99, percent)) });
                  }
                },
              });
              if (request !== generation || !isEnabled()) {
                cancelRangeResponse(incRes.status200Response);
                return fail('更新已取消。');
              }
              if (!incRes.fallback) {
                stagedFile = incRes.payloadDir;
                stagedManifest = incRes.manifestPath;
                stagedSha256 = expectedHash;
                stagedMode = target.mode;
                stagedKind = 'payload';
                update({ status: 'downloaded', percent: 100, error: '', downloaded: true });
                return { success: true, state: getState() };
              }
              reusedStatus200 = incRes.status200Response || null;
            }

            partPath = path.join(writeDir, `.hongguo-update-${pid}-${request}.part`);
            const readyName = canonicalStagedFilename(expectedVersion, target.mode)
              || `.hongguo-update-${pid}-${request}.${target.mode === 'dir' ? 'new.zip' : 'new.exe'}`;
            const readyPath = path.join(writeDir, readyName);
            cleanupFile(partPath);
            cleanupFile(readyPath);

            update({ status: 'downloading', percent: 0 });
            const actualHash = reusedStatus200
              ? await pipeResponseToFileWithSha256(reusedStatus200, partPath, {
                  signal: controller.signal,
                  onProgress: (percent) => {
                    if (request === generation && isEnabled() && percent !== state.percent) {
                      update({ percent: Math.max(0, Math.min(99, percent)) });
                    }
                  },
                })
              : await downloadStreamToFile(
                  plan.assetUrl,
                  plan.expectedSize,
                  partPath,
                  controller.signal,
                  request,
                );
            if (request !== generation || !isEnabled()) {
              cleanupFile(partPath);
              return fail('更新已取消。');
            }
            if (actualHash !== expectedHash) {
              cleanupFile(partPath);
              throw safeError('便携版更新包校验失败，已自动清理，请重试。');
            }
            if (target.mode === 'dir') {
              const zipCheck = validatePortableDirZip(partPath);
              if (!zipCheck.ok) {
                cleanupFile(partPath);
                if (zipCheck.reason === 'not_directory_portable') {
                  const fatal = safeError('该版本压缩包不是目录便携版格式，请前往发布页手动下载更新。');
                  fatal.noFallback = true;
                  throw fatal;
                }
                throw safeError('便携版更新包校验失败，已自动清理，请重试。');
              }
            } else if (!hasPeHeader(partPath)) {
              cleanupFile(partPath);
              throw safeError('便携版更新包校验失败，已自动清理，请重试。');
            }

            fs.renameSync(partPath, readyPath);
            partPath = '';
            stagedFile = readyPath;
            stagedManifest = '';
            stagedSha256 = actualHash;
            stagedMode = target.mode;
            stagedKind = target.mode === 'dir' ? 'zip' : 'exe';
            update({ status: 'downloaded', percent: 100, error: '', downloaded: true });
            return { success: true, state: getState() };
          } catch (err) {
            cleanupFile(partPath);
            partPath = '';
            if (request !== generation || !isEnabled() || err?.code === 'ERR_CANCELED') {
              return fail('更新已取消。');
            }
            if (err?.noFallback || isLastSource) {
              throw err;
            }
            lastError = err;
          }
        }
        throw lastError || safeError('便携版更新下载或校验失败，请检查网络或目录写入权限后重试。');
      } catch (error) {
        cleanupFile(partPath);
        if (request !== generation || !isEnabled() || error?.code === 'ERR_CANCELED') {
          return fail('更新已取消。');
        }
        const message = classifyPortableError(error);
        update({ status: 'error', error: message });
        return fail(message);
      }
    })().finally(() => {
      operation = null;
      if (abortController === controller) abortController = null;
    });

    return operation;
  }

  function spawnHelperWithHandshake(launch, command, args, spawnOpts, readyFilePath) {
    return new Promise((resolve) => {
      let child;
      try {
        child = launch(command, args, spawnOpts);
      } catch (err) {
        resolve({ ok: false, reason: err?.message || 'spawn_threw' });
        return;
      }

      if (!child || typeof child.once !== 'function') {
        child?.unref?.();
        resolve({ ok: true, reason: 'sync_stub' });
        return;
      }

      let settled = false;
      let pollTimer = null;
      let timeoutTimer = null;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        if (pollTimer) clearInterval(pollTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        child.unref?.();
        resolve(outcome);
      };

      const checkReady = () => {
        if (settled) return;
        try {
          if (readyFilePath && fs.existsSync(readyFilePath)) {
            finish({ ok: true, reason: 'handshake' });
          }
        } catch {}
      };

      child.once('error', (err) => {
        finish({ ok: false, reason: err?.code || err?.message || 'spawn_error' });
      });
      child.once('exit', (code, signal) => {
        checkReady();
        if (!settled) {
          finish({ ok: false, reason: `exited_${code ?? signal ?? 'unknown'}` });
        }
      });

      pollTimer = setInterval(checkReady, Math.max(10, Number(readyPollMs) || 40));
      pollTimer.unref?.();
      timeoutTimer = setTimeout(() => {
        checkReady();
        if (!settled) {
          if (platform === 'win32' && !spawnProcess && Number.isInteger(child?.pid) && child.pid > 0) {
            try {
              const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
              });
              killer.once('error', () => {});
              killer.unref?.();
            } catch {}
          }
          try { child.kill?.(); } catch {}
          finish({ ok: false, reason: 'handshake_timeout' });
        }
      }, Math.max(50, Number(readyTimeoutMs) || 10000));
      timeoutTimer.unref?.();
      checkReady();
    });
  }

  function install() {
    if (!isEnabled() || !state.downloaded || !['downloaded', 'error'].includes(state.status)) {
      return fail('请先完成更新下载。');
    }
    const blocked = installBlocker?.();
    if (blocked) return fail(blocked);
    const target = resolvePortableUpdateTarget({ platform, env, execPath });
    const isPayload = target?.mode === 'dir' && stagedKind === 'payload';
    const packageOk = target?.mode === 'dir'
      ? (isPayload
        ? (fs.existsSync(path.join(stagedFile, PORTABLE_MARKER)) && fs.existsSync(path.join(stagedFile, 'resources', 'app.asar')))
        : validatePortableDirZip(stagedFile).ok)
      : hasPeHeader(stagedFile);
    if (!target || stagedMode !== target.mode || !stagedFile || !fs.existsSync(stagedFile) || !packageOk) {
      stagedFile = '';
      stagedSha256 = '';
      stagedMode = '';
      stagedKind = '';
      stagedManifest = '';
      update({ status: 'error', downloaded: false, error: '更新文件已失效，请重新下载。' });
      return fail('更新文件已失效，请重新下载。');
    }

    const installGeneration = generation;
    const isDirMode = target.mode === 'dir';
    const stamp = Date.now();
    const scriptPrefix = isDirMode ? 'hongguo-portable-dir-replace' : 'hongguo-portable-replace';
    const logFsPath = path.join(target.fsDir, UPDATE_LOG_FILENAME);
    const logForHelper = joinLikePath(target.targetDir, UPDATE_LOG_FILENAME);
    const readyFilePath = path.join(tempDir, `hongguo-portable-ready-${pid}-${stamp}.ok`);
    const extractFsDir = path.join(target.fsDir, `.hongguo-update-stage-${pid}-${stamp}`);
    const extractForHelper = joinLikePath(target.targetDir, `.hongguo-update-stage-${pid}-${stamp}`);
    const backupFsDir = path.join(target.fsDir, `.hongguo-update-backup-${pid}-${stamp}`);
    const backupForHelper = joinLikePath(target.targetDir, `.hongguo-update-backup-${pid}-${stamp}`);
    const stagedForHelper = joinLikePath(
      target.targetDir,
      path.basename(isPayload && stagedManifest ? stagedManifest : stagedFile),
    );

    update({ status: 'installing', error: '' });

    const runLaunch = async () => {
      let psScriptPath = '';
      let cmdScriptPath = '';
      let phase = 'prepare';
      let bridge;
      let helperCwd = tempDir;
      const writeHelperScript = (ext, content, encoding) => {
        const primaryPath = path.join(tempDir, `${scriptPrefix}-${pid}-${stamp}.${ext}`);
        try {
          fs.writeFileSync(primaryPath, content, encoding);
          helperCwd = tempDir;
          return primaryPath;
        } catch (err) {
          const code = String(err?.code || '').toUpperCase();
          if (!['EPERM', 'EACCES', 'ENOENT'].includes(code) || !target.fsDir) throw err;
          const fallbackPath = path.join(target.fsDir, `.hongguo-update-helper-${pid}-${stamp}.${ext}`);
          appendUpdateLog(logFsPath, `[node] tempDir script write failed (${code}), falling back to ${path.basename(fallbackPath)}`);
          fs.writeFileSync(fallbackPath, content, encoding);
          helperCwd = target.fsDir;
          return fallbackPath;
        }
      };
      try {
        try {
          fs.writeFileSync(
            logFsPath,
            `[${new Date().toISOString()}] [node] start install mode=${target.mode} version=${state.version} pid=${pid} target=${target.targetExe}\r\n`,
            'utf8',
          );
        } catch {}

        if (isDirMode) {
          phase = 'extract';
          if (isPayload) {
            appendUpdateLog(logFsPath, `[node] using verified incremental payload ${path.basename(stagedFile)} -> ${path.basename(extractFsDir)}`);
            retryFsSync(() => fs.rmSync(extractFsDir, { recursive: true, force: true }));
            retryFsSync(() => fs.renameSync(stagedFile, extractFsDir));
            const targetExeName = path.win32.basename(target.targetExe);
            const expectedExePath = path.join(extractFsDir, targetExeName);
            if (!hasPeHeader(expectedExePath)) {
              const exes = fs.readdirSync(extractFsDir).filter((n) => /\.exe$/i.test(n) && !/(?:uninstall|setup|-win-x64\.exe$)/i.test(n));
              if (exes.length === 1 && hasPeHeader(path.join(extractFsDir, exes[0]))) {
                retryFsSync(() => fs.renameSync(path.join(extractFsDir, exes[0]), expectedExePath));
              } else {
                throw safeError('便携版增量更新包缺少有效主程序，请重新下载。');
              }
            }
          } else {
            const targetExeName = path.win32.basename(target.targetExe);
            appendUpdateLog(logFsPath, `[node] pre-extracting zip ${path.basename(stagedFile)} -> ${path.basename(extractFsDir)}`);
            await extractPortableDirZip(stagedFile, extractFsDir, { targetExeName });
          }
          if (installGeneration !== generation || !isEnabled() || state.status !== 'installing') {
            if (isPayload && fs.existsSync(extractFsDir) && !fs.existsSync(stagedFile)) {
              try { retryFsSync(() => fs.renameSync(extractFsDir, stagedFile)); } catch { cleanupFile(extractFsDir); }
            } else {
              cleanupFile(extractFsDir);
            }
            return;
          }
          const lateBlock = installBlocker?.();
          if (lateBlock) {
            if (isPayload && fs.existsSync(extractFsDir) && !fs.existsSync(stagedFile)) {
              try { retryFsSync(() => fs.renameSync(extractFsDir, stagedFile)); } catch { cleanupFile(extractFsDir); }
            } else {
              cleanupFile(extractFsDir);
            }
            update({ status: 'downloaded', error: lateBlock });
            return;
          }
          appendUpdateLog(logFsPath, isPayload ? '[node] incremental payload verified OK' : '[node] pre-extract verified OK');
          phase = 'backup';
          retryFsSync(() => fs.rmSync(backupFsDir, { recursive: true, force: true }));
          retryFsSync(() => fs.mkdirSync(backupFsDir, { recursive: true }));
        }

        phase = 'bridge';
        if (!spawnProcess) bridge = await preparePortableBridge(execPath, tempDir);
        const launch = spawnProcess || bridge.launch;
        phase = 'script';
        const psScript = isDirMode ? buildWindowsDirReplaceScript() : buildWindowsReplaceScript();
        const cmdScript = isDirMode ? buildWindowsDirReplaceCmdScript() : buildWindowsReplaceCmdScript();
        psScriptPath = writeHelperScript('ps1', `\uFEFF${psScript}`, 'utf8');
        cleanupFile(readyFilePath);

        const helperEnv = isDirMode
          ? {
              ...env,
              HG_OLD_PID: String(pid),
              HG_TARGET_DIR: target.targetDir,
              HG_TARGET_EXE: target.targetExe,
              HG_STAGED_ZIP: stagedForHelper,
              HG_PAYLOAD_DIR: extractForHelper,
              HG_EXTRACT_DIR: extractForHelper,
              HG_BACKUP_DIR: backupForHelper,
              HG_RELAUNCH: relaunch ? '1' : '0',
              HG_READY_FILE: readyFilePath,
              HG_LOG_FILE: logForHelper,
            }
          : {
              ...env,
              HG_OLD_PID: String(pid),
              HG_PARENT_PID: Number.isInteger(ppid) && ppid > 0 && ppid !== pid ? String(ppid) : '',
              HG_TARGET_EXE: target.targetExe,
              HG_TARGET_DIR: target.targetDir,
              HG_STAGED_EXE: stagedForHelper,
              HG_BACKUP_EXE: `${target.targetExe}.old-${pid}.exe`,
              HG_RELAUNCH: relaunch ? '1' : '0',
              HG_READY_FILE: readyFilePath,
              HG_LOG_FILE: logForHelper,
            };

        const spawnOpts = {
          cwd: helperCwd,
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
          env: helperEnv,
        };

        appendUpdateLog(logFsPath, '[node] spawning PowerShell replace helper');
        const psResult = await spawnHelperWithHandshake(
          launch,
          resolveWindowsPowerShell(env),
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy', 'Bypass',
            '-WindowStyle', 'Hidden',
            '-File', psScriptPath,
          ],
          spawnOpts,
          readyFilePath,
        );
        if (installGeneration !== generation || !isEnabled() || state.status !== 'installing') {
          await bridge?.dispose();
          if (isDirMode) {
            if (isPayload && fs.existsSync(extractFsDir) && !fs.existsSync(stagedFile)) {
              try { retryFsSync(() => fs.renameSync(extractFsDir, stagedFile)); } catch { cleanupFile(extractFsDir); }
            } else {
              cleanupFile(extractFsDir);
            }
            cleanupFile(backupFsDir);
          }
          cleanupFile(readyFilePath);
          return;
        }
        if (psResult.ok) {
          appendUpdateLog(logFsPath, `[node] PowerShell ready (${psResult.reason}), quitting app`);
          quitApp();
          return;
        }

        appendUpdateLog(logFsPath, `[node] PowerShell failed (${psResult.reason}), falling back to cmd.exe`);
        cleanupFile(psScriptPath);
        cleanupFile(readyFilePath);
        cmdScriptPath = writeHelperScript('cmd', cmdScript, 'ascii');
        const cmdResult = await spawnHelperWithHandshake(
          launch,
          resolveWindowsCmd(env),
          ['/d', '/c', cmdScriptPath],
          { ...spawnOpts, cwd: helperCwd },
          readyFilePath,
        );
        if (installGeneration !== generation || !isEnabled() || state.status !== 'installing') {
          await bridge?.dispose();
          if (isDirMode) {
            if (isPayload && fs.existsSync(extractFsDir) && !fs.existsSync(stagedFile)) {
              try { retryFsSync(() => fs.renameSync(extractFsDir, stagedFile)); } catch { cleanupFile(extractFsDir); }
            } else {
              cleanupFile(extractFsDir);
            }
            cleanupFile(backupFsDir);
          }
          cleanupFile(readyFilePath);
          return;
        }
        if (cmdResult.ok) {
          appendUpdateLog(logFsPath, `[node] cmd.exe ready (${cmdResult.reason}), quitting app`);
          quitApp();
          return;
        }

        await bridge?.dispose();
        appendUpdateLog(logFsPath, `[node] cmd.exe fallback also failed (${cmdResult.reason})`);
        cleanupFile(cmdScriptPath);
        cleanupFile(readyFilePath);
        if (isDirMode) {
          if (isPayload && fs.existsSync(extractFsDir) && !fs.existsSync(stagedFile)) {
            try { retryFsSync(() => fs.renameSync(extractFsDir, stagedFile)); } catch { cleanupFile(extractFsDir); }
          } else {
            cleanupFile(extractFsDir);
          }
          cleanupFile(backupFsDir);
        }
        update({
          status: 'error',
          error: '无法启动便携版替换脚本（可能被系统或安全软件拦截），当前版本仍可使用，请临时放行后重试或前往官网手动覆盖。',
        });
      } catch (err) {
        await bridge?.dispose();
        appendUpdateLog(logFsPath, `[node] install preparation failed phase=${phase} code=${err?.code || 'none'}: ${err?.message || err}`);
        cleanupFile(psScriptPath);
        cleanupFile(cmdScriptPath);
        cleanupFile(readyFilePath);
        if (isDirMode) {
          if (isPayload && fs.existsSync(extractFsDir) && !fs.existsSync(stagedFile)) {
            try { retryFsSync(() => fs.renameSync(extractFsDir, stagedFile)); } catch { cleanupFile(extractFsDir); }
          } else {
            cleanupFile(extractFsDir);
          }
        }
        if (installGeneration !== generation || !isEnabled() || state.status !== 'installing') return;
        update({ status: 'error', error: classifyInstallPrepError(err, phase) });
      }
    };

    setImmediate(() => { void runLaunch(); });
    return { success: true, state: getState() };
  }

  return {
    getState,
    download,
    install,
    cancel,
    _getStagedInfo: () => ({ stagedFile, stagedSha256, stagedMode, stagedKind, stagedManifest }),
  };
}

module.exports = {
  cleanupPreviousBridge,
  preparePortableBridge,
  resolvePortableExePath,
  resolvePortableDirTarget,
  resolvePortableUpdateTarget,
  buildR2PortablePlan,
  selectPortableAsset,
  parseSha256ForAsset,
  canonicalStagedFilename,
  canonicalPayloadDirname,
  canonicalPayloadManifestFilename,
  hasPeHeader,
  hasZipHeader,
  readZipEntries,
  readZipEntryNames,
  validatePortableDirZip,
  extractPortableDirZip,
  findVerifiedCachedPackage,
  findVerifiedCachedPayload,
  downloadPortableDirIncremental,
  assertAllowedRedirect,
  buildWindowsReplaceScript,
  buildWindowsReplaceCmdScript,
  buildWindowsDirReplaceScript,
  buildWindowsDirReplaceCmdScript,
  createWinPortableUpdater,
  UPDATE_LOG_FILENAME,
};
