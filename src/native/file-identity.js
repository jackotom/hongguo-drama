const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { resolvePersistentFsId } = require('./fs-identity');

const SAMPLE_BYTES = 16 * 1024;

// Metadata drift is common; sample three regions so same-inode rewrites still change the receipt.
function contentHash(file, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return '';
  const chunk = Math.min(size, SAMPLE_BYTES);
  const starts = size <= chunk ? [0]
    : [0, Math.floor((size - chunk) / 2), size - chunk];
  const buffer = Buffer.allocUnsafe(chunk);
  const fd = fs.openSync(file, 'r');
  try {
    const hash = createHash('sha256').update(String(size));
    for (const start of starts) {
      const length = Math.min(chunk, size - start);
      const read = fs.readSync(fd, buffer, 0, length, start);
      hash.update(String(start)).update(buffer.subarray(0, read));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function readFileIdentity(file, { content = true, fsIdentityDeps } = {}) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('下载视频不是普通文件');
  const size = Number(stat.size);
  const identity = {
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: String(stat.size),
    mtimeNs: String(stat.mtimeNs),
    ctimeNs: String(stat.ctimeNs),
    birthtimeNs: stat.birthtimeNs == null ? '' : String(stat.birthtimeNs),
  };
  const platform = fsIdentityDeps?.platform || process.platform;
  if (platform === 'linux') {
    try {
      const real = fs.realpathSync(file);
      const fsId = resolvePersistentFsId(real, stat.dev, fsIdentityDeps);
      if (fsId) identity.fsId = fsId;
    } catch (_) {}
  }
  if (content) identity.contentHash = contentHash(file, size);
  return identity;
}

async function contentHashAsync(file, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return '';
  const chunk = Math.min(size, SAMPLE_BYTES);
  const starts = size <= chunk ? [0]
    : [0, Math.floor((size - chunk) / 2), size - chunk];
  const buffer = Buffer.allocUnsafe(chunk);
  const handle = await fsp.open(file, 'r');
  try {
    const hash = createHash('sha256').update(String(size));
    for (const start of starts) {
      const length = Math.min(chunk, size - start);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      hash.update(String(start)).update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

async function readFileIdentityAsync(file, { content = true, fsIdentityDeps } = {}) {
  const stat = await fsp.lstat(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('下载视频不是普通文件');
  const size = Number(stat.size);
  const identity = {
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: String(stat.size),
    mtimeNs: String(stat.mtimeNs),
    ctimeNs: String(stat.ctimeNs),
    birthtimeNs: stat.birthtimeNs == null ? '' : String(stat.birthtimeNs),
  };
  const platform = fsIdentityDeps?.platform || process.platform;
  if (platform === 'linux') {
    try {
      const real = await fsp.realpath(file);
      const fsId = resolvePersistentFsId(real, stat.dev, fsIdentityDeps);
      if (fsId) identity.fsId = fsId;
    } catch (_) {}
  }
  if (content) identity.contentHash = await contentHashAsync(file, size);
  return identity;
}

function sameFileVolume(a, b) {
  if (!a || !b) return false;
  const aFs = typeof a.fsId === 'string' && a.fsId ? a.fsId : '';
  const bFs = typeof b.fsId === 'string' && b.fsId ? b.fsId : '';
  if (aFs && bFs) return aFs === bFs;
  return a.dev === b.dev;
}

function sameFileObject(a, b) {
  if (a === null) return b === null;
  if (!b) return false;
  if (!sameFileVolume(a, b) || a.ino !== b.ino || a.size !== b.size) return false;
  return !a.contentHash || !b.contentHash || a.contentHash === b.contentHash;
}

module.exports = { readFileIdentity, readFileIdentityAsync, sameFileObject, sameFileVolume };
