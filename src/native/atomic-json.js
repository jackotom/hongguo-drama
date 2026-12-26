const fs = require('node:fs');
const path = require('node:path');

const RETRYABLE_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS = Object.freeze([50, 100, 200, 400, 800, 1200]);
let asyncTempSeq = 0;

function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(directory, 'r');
    fs.fsyncSync(fd);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM', 'EBADF'].includes(error.code)) throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

async function syncDirectoryAsync(directory, platform = process.platform) {
  if (platform === 'win32' || process.platform === 'win32') return;
  let handle;
  try {
    handle = await fs.promises.open(directory, 'r');
    await handle.sync();
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM', 'EBADF'].includes(error?.code)) throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function serializeAtomicJson(value, { pretty = 2, maxBytes = 0 } = {}) {
  const serialized = JSON.stringify(value, null, pretty);
  const bytes = Buffer.byteLength(serialized);
  if (maxBytes > 0 && bytes > maxBytes) {
    throw Object.assign(new Error(`本地记录超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限，请清理旧任务或剧库后重试`), {
      code: 'STORE_TOO_LARGE',
      bytes,
      maxBytes,
    });
  }
  return serialized;
}

function markRenameStage(error) {
  if (error && typeof error === 'object') {
    try { error.atomicStage = 'rename'; } catch {}
  }
  return error;
}

function isRetryableRenameError(error, platform = process.platform) {
  if (platform !== 'win32' || !error || !RETRYABLE_RENAME_ERROR_CODES.has(error.code)) return false;
  return error.atomicStage === 'rename' || error.syscall === 'rename';
}

function makeAbortError() {
  return Object.assign(new Error('原子写入已由更新的快照取消'), { code: 'ATOMIC_WRITE_ABORTED' });
}

function defaultSleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function writeJsonAtomic(file, value, {
  pretty = 2,
  temporary = `${file}.tmp`,
  mode = 0o600,
  maxBytes = 0,
} = {}) {
  const directory = path.dirname(file);
  const serialized = serializeAtomicJson(value, { pretty, maxBytes });

  fs.mkdirSync(directory, { recursive: true });
  let fd;
  try {
    try {
      fd = fs.openSync(temporary, 'wx', mode);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = fs.lstatSync(temporary);
      if (!stat.isFile() || stat.isSymbolicLink()) throw error;
      fs.unlinkSync(temporary);
      fd = fs.openSync(temporary, 'wx', mode);
    }
    try {
      fs.writeFileSync(fd, serialized, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
      fd = undefined;
    }
    try {
      fs.renameSync(temporary, file);
    } catch (error) {
      throw markRenameStage(error);
    }
    // The rename is already visible; an unsupported directory fsync must not roll memory back to stale data.
    try { syncDirectory(directory); } catch {}
    return serialized;
  } catch (error) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

async function openExclusiveTempAsync(temporary, mode) {
  try {
    return await fs.promises.open(temporary, 'wx', mode);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = await fs.promises.lstat(temporary);
    if (!stat.isFile() || stat.isSymbolicLink()) throw error;
    await fs.promises.unlink(temporary);
    return fs.promises.open(temporary, 'wx', mode);
  }
}

async function writeJsonAtomicAsync(file, value, {
  pretty = 2,
  temporary,
  mode = 0o600,
  maxBytes = 0,
  retryDelaysMs = DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS,
  platform = process.platform,
  signal = null,
  shouldAbort = null,
  sleep = defaultSleep,
} = {}) {
  const directory = path.dirname(file);
  const serialized = serializeAtomicJson(value, { pretty, maxBytes });
  const checkAborted = () => {
    if (signal?.aborted || shouldAbort?.()) throw makeAbortError();
  };
  checkAborted();

  const tempPath = temporary || `${file}.${process.pid}.${++asyncTempSeq}.tmp`;
  await fs.promises.mkdir(directory, { recursive: true });
  checkAborted();

  let handle;
  try {
    handle = await openExclusiveTempAsync(tempPath, mode);
    try {
      await handle.writeFile(serialized, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
      handle = undefined;
    }

    const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt++) {
      checkAborted();
      try {
        await fs.promises.rename(tempPath, file);
        break;
      } catch (error) {
        markRenameStage(error);
        if (attempt >= delays.length || !isRetryableRenameError(error, platform)) {
          throw error;
        }
        checkAborted();
        await sleep(delays[attempt], signal);
      }
    }

    // The rename is already visible; an unsupported directory fsync must not roll memory back to stale data.
    try { await syncDirectoryAsync(directory, platform); } catch {}
    return serialized;
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(tempPath).catch(() => {});
    throw error;
  }
}

module.exports = {
  writeJsonAtomic,
  writeJsonAtomicAsync,
  syncDirectory,
  isRetryableRenameError,
  DEFAULT_WINDOWS_RENAME_RETRY_DELAYS_MS,
};
