const fs = require('node:fs/promises');
const disk = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const OWNER_FILE = '.hongguo-owner';
const ownerMarker = token => `hongguo-download-v2:${token}\n`;

// Persist exact IDs as strings: 64-bit file IDs can exceed Number's safe integer range.
const identityOf = stat => typeof stat.ino === 'bigint'
  ? { dev:String(stat.dev), ino:String(stat.ino), birthtimeNs:String(stat.birthtimeNs) }
  : { dev:stat.dev, ino:stat.ino, birthtimeMs:stat.birthtimeMs };
const sameIdentitySnapshot = (a, b) => Boolean(a && b)
  && a.dev === b.dev
  && a.ino === b.ino
  && a.birthtimeNs === b.birthtimeNs
  && a.birthtimeMs === b.birthtimeMs;
const statOptions = identity => ({ bigint:typeof identity?.ino !== 'number' });
const sameIdentity = (stat, identity) => {
  if (typeof identity?.ino === 'number') return Number.isSafeInteger(stat.ino) && stat.ino > 0
    && stat.dev === identity.dev && stat.ino === identity.ino && stat.birthtimeMs === identity.birthtimeMs;
  if (typeof stat.ino !== 'bigint' || stat.ino <= 0n || typeof stat.birthtimeNs !== 'bigint') return false;
  const a = identityOf(stat), b = typeof identity?.ino === 'bigint' ? identityOf(identity) : identity;
  return !!b && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
};
// A live handle can prove a signed file ID exactly; persisted negative IDs remain unverified after restart.
const sameLiveIdentity = (stat, identity) => {
  if (typeof stat.ino !== 'bigint' || stat.ino === 0n || typeof stat.birthtimeNs !== 'bigint') return false;
  const a = identityOf(stat), b = typeof identity?.ino === 'bigint' ? identityOf(identity) : identity;
  return !!b && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
};
// Negative exFAT directory IDs can change; only those receipts fall back to the task-bound marker.
function directoryIsOwned(record, current) {
  try {
    current ||= disk.lstatSync(record.directory, statOptions(record.identity));
    if (!current.isDirectory() || current.isSymbolicLink()) return false;
    if (record.version === 1) return sameIdentity(current, record.identity);
    if (typeof record.markerToken !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(record.markerToken)
      || String(current.dev) !== String(record.identity?.dev)) return false;
    // shortcut: negative IDs cannot distinguish copied markers; exact file receipts remain mandatory until stable directory IDs exist.
    if (!/^-[1-9]\d*$/.test(String(record.identity?.ino)) && !sameIdentity(current, record.identity)) return false;
    return hasOwnerMarker(record.directory, record.markerToken);
  } catch (error) { if (error.code === 'ENOENT') throw error; return false; }
}
function hasOwnerMarker(directory, token) {
  const marker = path.join(directory, OWNER_FILE);
  try {
    if (!disk.lstatSync(marker).isFile()) return false;
    const flags = disk.constants.O_RDONLY | (disk.constants.O_NOFOLLOW || 0);
    const fd = disk.openSync(marker, flags);
    try {
      const stat = disk.fstatSync(fd);
      const expected = ownerMarker(token);
      return stat.isFile() && stat.size === Buffer.byteLength(expected)
        && disk.readFileSync(fd, 'utf8') === expected;
    } finally { disk.closeSync(fd); }
  } catch (_) { return false; }
}
const downloadTemporaryOwner = task => ({ taskId:String(task.id || ''), seriesId:String(task.hongguoInfo?.series_id || ''),
  vid:String(task.hongguoInfo?.vid || ''), vidIndex:Number(task.hongguoInfo?.vid_index), savePath:task.savePath });

function inspectDownloadTemporary(record, owner) {
  const unknown = () => ({ files:[], unverifiedItems:1, unverifiedBytes:null, missing:false, directoryVerified:false });
  if (!record || ![1, 2].includes(record.version) || !owner || !owner.taskId || !owner.seriesId || !owner.vid
    || !Number.isSafeInteger(owner.vidIndex) || !Object.entries(owner).every(([key, value]) => record.owner?.[key] === value)
    || typeof owner.savePath !== 'string' || !path.isAbsolute(owner.savePath)
    || typeof record.directory !== 'string' || !path.isAbsolute(record.directory)
    || path.resolve(record.directory) !== record.directory || path.dirname(record.directory) !== path.dirname(owner.savePath)
    || !/^\.hongguo-download-[A-Za-z0-9]{6}$/.test(path.basename(record.directory)) || !record.files || typeof record.files !== 'object' || Array.isArray(record.files)) return unknown();
  const result = { files:[], unverifiedItems:0, unverifiedBytes:0, missing:false, directoryVerified:true };
  try {
    if (!directoryIsOwned(record)) return unknown();
    const markerOwned = record.version === 2 && hasOwnerMarker(record.directory, record.markerToken);
    for (const name of disk.readdirSync(record.directory)) {
      const file = path.join(record.directory, name);
      try {
        if (name === OWNER_FILE && markerOwned) continue;
        const stat = disk.lstatSync(file, statOptions(record.files[name]));
        if (['input.enc.tmp', 'decoded.mp4', 'transcoded.mp4'].includes(name) && stat.isFile() && sameIdentity(stat, record.files[name])) {
          result.files.push({ file, identity:record.files[name], size:Number(stat.size) });
        } else {
          result.unverifiedItems++;
          result.unverifiedBytes = stat.isFile() && result.unverifiedBytes !== null ? result.unverifiedBytes + Number(stat.size) : null;
        }
      } catch (_) { result.unverifiedItems++; result.unverifiedBytes = null; }
    }
    return result;
  } catch (error) { return error.code === 'ENOENT' ? { ...result, missing:true } : unknown(); }
}

async function cleanupDownloadTemporary(record, owner, canRemove = () => true) {
  let state = inspectDownloadTemporary(record, owner), count = 0, freed = 0, failed = 0;
  if (!state.missing && state.directoryVerified) {
    for (const item of state.files) {
      try {
        const current = await fs.lstat(record.directory, statOptions(record.identity));
        if (!canRemove() || !directoryIsOwned(record, current)) break;
        if (await removeOwnedFile(item.file, item.identity, () => canRemove() && directoryIsOwned(record))) { count++; freed += item.size; }
      } catch (_) { failed++; }
    }
    try {
      const current = await fs.lstat(record.directory, statOptions(record.identity));
      if (canRemove() && directoryIsOwned(record, current)) {
        if (record.version === 1) await fs.rmdir(record.directory);
        else {
          const names = disk.readdirSync(record.directory);
          // Keep the recovery credential until every data file is gone.
          if (names.length === 1 && names[0] === OWNER_FILE && canRemove() && directoryIsOwned(record)) {
            const before = identityOf(disk.lstatSync(record.directory, statOptions(record.identity)));
            await fs.unlink(path.join(record.directory, OWNER_FILE));
            let removed = false;
            try {
              if (canRemove()) { await fs.rmdir(record.directory); removed = true; }
            } finally {
              if (!removed) {
                try {
                  const stat = disk.lstatSync(record.directory, statOptions(record.identity)), after = identityOf(stat);
                  if (stat.isDirectory() && Object.keys(before).every(key => before[key] === after[key])) {
                    await fs.writeFile(path.join(record.directory, OWNER_FILE), ownerMarker(record.markerToken), { flag:'wx', mode:0o600 });
                  }
                } catch (error) { if (error.code !== 'ENOENT') throw error; }
              }
            }
          }
        }
      }
    } catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) failed++; }
    state = inspectDownloadTemporary(record, owner);
  }
  return { ...state, count, freed, failed };
}

async function isOwnedFile(file, identity) {
  try {
    const current = await fs.lstat(file, statOptions(identity));
    return current.isFile() && sameIdentity(current, identity);
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function removeOwnedFile(file, identity, canRemove = () => true) {
  try {
    const current = await fs.lstat(file, statOptions(identity));
    if (!current.isFile() || !sameIdentity(current, identity) || !canRemove()) return false;
    await fs.unlink(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

async function reserveOwnedFile(file, onChange = () => {}) {
  const handle = await fs.open(file, 'wx', 0o600);
  let identity, notifiedIdentity = null, open = true;
  const notifyIfChanged = stat => {
    const snapshot = identityOf(stat);
    if (sameIdentitySnapshot(notifiedIdentity, snapshot)) return;
    notifiedIdentity = snapshot;
    onChange(stat);
  };
  const inspect = async ({ notify = true } = {}) => {
    let stat = await handle.stat({ bigint:true });
    // Some removable filesystems allocate their durable ID when the first byte is written.
    if (stat.size === 0n) {
      await handle.write(Buffer.alloc(1), 0, 1, 0);
      stat = await handle.stat({ bigint:true });
    }
    const current = await fs.lstat(file, statOptions(stat));
    if (!current.isFile() || !sameLiveIdentity(current, stat)) return null;
    identity = stat;
    if (notify) notifyIfChanged(stat);
    return stat;
  };
  const check = async () => {
    try { const stat = await inspect(); if (stat) return stat; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    throw Object.assign(new Error('下载临时文件已变化，已有文件已保留，请重试'), { code:'EEXIST' });
  };
  try {
    await check();
  } catch (error) { await handle.close().catch(() => {}); throw error; }
  return { check,
    remove: async () => {
      let stat = null;
      try {
        stat = await inspect({ notify: false });
        if (!stat) return false;
        await fs.unlink(file);
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return true;
        if (stat) notifyIfChanged(stat);
        throw error;
      }
    },
    close: async () => { if (open) { open = false; await handle.close(); } } };
}

async function createDownloadTemporary(directory, { owner, onChange = () => {} } = {}) {
  // A fresh private directory avoids legacy leftovers without guessing who owns them.
  const root = await fs.mkdtemp(path.join(directory, '.hongguo-download-'));
  const markerToken = randomUUID();
  const marker = await fs.open(path.join(root, OWNER_FILE), 'wx', 0o600);
  try { await marker.writeFile(ownerMarker(markerToken)); } finally { await marker.close(); }
  const record = { version:2, owner, directory:root, markerToken, identity:identityOf(await fs.lstat(root, { bigint:true })), files:{} };
  const input = path.join(root, 'input.enc.tmp'), output = path.join(root, 'decoded.mp4'), transcoded = path.join(root, 'transcoded.mp4');
  const reservations = new Map();
  const reserve = async file => {
    const key = path.basename(file);
    const previous = reservations.get(key);
    const reservation = await reserveOwnedFile(file, stat => {
      record.files[key] = identityOf(stat); onChange(record);
    });
    if (previous && previous !== reservation) await previous.close().catch(() => {});
    reservations.set(key, reservation);
    return reservation;
  };
  const close = async () => {
    const openReservations = [...reservations.values()];
    reservations.clear();
    await Promise.all(openReservations.map(reserved => reserved.close().catch(() => {})));
  };
  const removeNamed = async (name, file) => {
    if (record.files[name]) {
      const reserved = reservations.get(name);
      if (!await (reserved ? reserved.remove() : removeOwnedFile(file, record.files[name]))) {
        throw Object.assign(new Error('下载临时文件已变化，已有文件已保留，请重试'), { code: 'EEXIST' });
      }
      await reserved?.close(); reservations.delete(name);
      delete record.files[name]; onChange(record);
    }
  };
  const removeOutput = () => removeNamed('decoded.mp4', output);
  const removeTranscoded = () => removeNamed('transcoded.mp4', transcoded);
  const cleanup = async () => {
    try {
      const directoryVerified = inspectDownloadTemporary(record, owner).directoryVerified;
      for (const [name, reserved] of reservations) {
        try {
          if (directoryVerified && directoryIsOwned(record)) await reserved.remove();
        } catch (_) { /* Keep the marker and receipt when live ownership is uncertain. */ }
        finally {
          await reserved.close().catch(() => {});
          reservations.delete(name);
        }
      }
      return await cleanupDownloadTemporary(record, owner);
    } finally { await Promise.all([...reservations.values()].map(reserved => reserved.close())); }
  };
  try { await reserve(input); }
  catch (error) {
    const cleaned = await cleanup().catch(() => null);
    if (!cleaned?.missing) {
      try { onChange(record); } catch (_) {}
    }
    throw error;
  }
  return { input, output, transcoded, record, reserveOutput: () => reserve(output), reserveTranscoded: () => reserve(transcoded),
    removeOutput, removeTranscoded, close, cleanup,
    checkInput: async () => {
      if (reservations.has('input.enc.tmp')) return reservations.get('input.enc.tmp').check();
      if (!record.files['input.enc.tmp'] || !await isOwnedFile(input, record.files['input.enc.tmp'])) {
        throw Object.assign(new Error('下载临时文件已变化，已有文件已保留，请重试'), { code: 'EEXIST' });
      }
    },
    checkOutput: async () => {
      if (reservations.has('decoded.mp4')) return reservations.get('decoded.mp4').check();
      if (!record.files['decoded.mp4'] || !await isOwnedFile(output, record.files['decoded.mp4'])) {
        throw Object.assign(new Error('下载临时文件已变化，已有文件已保留，请重试'), { code: 'EEXIST' });
      }
    },
    checkTranscoded: async () => {
      if (reservations.has('transcoded.mp4')) return reservations.get('transcoded.mp4').check();
      if (!record.files['transcoded.mp4'] || !await isOwnedFile(transcoded, record.files['transcoded.mp4'])) {
        throw Object.assign(new Error('下载临时文件已变化，已有文件已保留，请重试'), { code: 'EEXIST' });
      }
    } };
}

module.exports = { createDownloadTemporary, reserveOwnedFile, removeOwnedFile, isOwnedFile, downloadTemporaryOwner,
  inspectDownloadTemporary, cleanupDownloadTemporary };
