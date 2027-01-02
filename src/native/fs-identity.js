'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MOUNTINFO_PATH = '/proc/self/mountinfo';
const BY_UUID_DIR = '/dev/disk/by-uuid';
const BY_PARTUUID_DIR = '/dev/disk/by-partuuid';

// Live-verified hint cache: device realpath -> { kind: 'uuid'|'partuuid', id: string }.
// Every cache hit is verified against the actual symlink target (1 syscall) so mount/device swaps are never stale.
const blockDeviceIdCache = new Map();

function decodeLinuxDev(dev) {
  try {
    const value = typeof dev === 'bigint' ? dev : BigInt(dev);
    if (value < 0n) return '';
    const major = Number(((value >> 8n) & 0xfffn) | ((value >> 32n) & ~0xfffn));
    const minor = Number((value & 0xffn) | ((value >> 12n) & ~0xffn));
    return `${major}:${minor}`;
  } catch (_) {
    return '';
  }
}

function unescapeMountinfoField(value) {
  return String(value || '').replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function normalizePosixPath(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text === '/') return '/';
  return text.replace(/\/+$/, '') || '/';
}

function parseMountinfo(text) {
  const entries = [];
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(' ');
    if (fields.length < 10) continue;
    const sepIdx = fields.indexOf('-', 6);
    if (sepIdx < 6 || sepIdx + 2 >= fields.length) continue;
    entries.push({
      majorMinor: fields[2],
      mountRoot: normalizePosixPath(unescapeMountinfoField(fields[3])),
      mountPoint: normalizePosixPath(unescapeMountinfoField(fields[4])),
      fsType: unescapeMountinfoField(fields[sepIdx + 1]),
      mountSource: unescapeMountinfoField(fields[sepIdx + 2]),
    });
  }
  return entries;
}

function pathWithinMount(targetPath, mountPoint) {
  if (!targetPath || !mountPoint) return false;
  if (mountPoint === '/') return targetPath.startsWith('/');
  return targetPath === mountPoint || targetPath.startsWith(`${mountPoint}/`);
}

function findMountForPath(realPath, dev, entries) {
  const target = normalizePosixPath(realPath);
  if (!target || !Array.isArray(entries) || !entries.length) return null;
  const targetMajorMinor = dev != null ? decodeLinuxDev(dev) : '';
  let bestLen = -1;
  let bestMatches = [];
  for (const entry of entries) {
    if (!pathWithinMount(target, entry.mountPoint)) continue;
    const len = entry.mountPoint.length;
    if (len > bestLen) {
      bestLen = len;
      bestMatches = [entry];
    } else if (len === bestLen) {
      bestMatches.push(entry);
    }
  }
  if (!bestMatches.length) return null;
  if (targetMajorMinor) {
    for (let i = bestMatches.length - 1; i >= 0; i -= 1) {
      if (bestMatches[i].majorMinor === targetMajorMinor) return bestMatches[i];
    }
  }
  return bestMatches[bestMatches.length - 1];
}

function lookupDiskLinkId(sourceReal, kind, dir, fsApi, useCache) {
  if (useCache) {
    const cached = blockDeviceIdCache.get(sourceReal);
    if (cached && cached.kind === kind) {
      try {
        if (fsApi.realpathSync(path.posix.join(dir, cached.id)) === sourceReal) return cached.id;
      } catch (_) {}
      blockDeviceIdCache.delete(sourceReal);
    }
  }
  let names;
  try {
    names = fsApi.readdirSync(dir);
  } catch (_) {
    return '';
  }
  for (const name of names) {
    if (!name || name === '.' || name === '..') continue;
    try {
      const target = fsApi.realpathSync(path.posix.join(dir, name));
      if (target === sourceReal) {
        if (useCache) blockDeviceIdCache.set(sourceReal, { kind, id: name });
        return name;
      }
    } catch (_) {}
  }
  return '';
}

function resolveBlockDeviceFsId(mountSource, mountRoot, deps = {}) {
  const fsApi = deps.fs || fs;
  const useCache = !deps.fs && !deps.byUuidDir && !deps.byPartuuidDir;
  const byUuidDir = deps.byUuidDir || BY_UUID_DIR;
  const byPartuuidDir = deps.byPartuuidDir || BY_PARTUUID_DIR;
  const subvol = mountRoot && mountRoot !== '/' ? `@${mountRoot}` : '';

  let sourceReal = mountSource;
  try {
    sourceReal = fsApi.realpathSync(mountSource);
  } catch (_) {}

  const uuid = lookupDiskLinkId(sourceReal, 'uuid', byUuidDir, fsApi, useCache);
  if (uuid) return `uuid:${uuid}${subvol}`;

  const partuuid = lookupDiskLinkId(sourceReal, 'partuuid', byPartuuidDir, fsApi, useCache);
  if (partuuid) return `partuuid:${partuuid}${subvol}`;

  if (mountSource.startsWith(`${byUuidDir}/`)) {
    const inlineUuid = path.posix.basename(mountSource);
    if (inlineUuid && inlineUuid !== '.' && inlineUuid !== '..') return `uuid:${inlineUuid}${subvol}`;
  }
  if (mountSource.startsWith(`${byPartuuidDir}/`)) {
    const inlinePartuuid = path.posix.basename(mountSource);
    if (inlinePartuuid && inlinePartuuid !== '.' && inlinePartuuid !== '..') return `partuuid:${inlinePartuuid}${subvol}`;
  }
  return '';
}

function inspectLinuxMount(realPath, dev, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'linux') return null;
  const fsApi = deps.fs || fs;
  let text = '';
  try {
    text = typeof deps.readMountinfo === 'function'
      ? String(deps.readMountinfo() || '')
      : fsApi.readFileSync(deps.mountinfoPath || MOUNTINFO_PATH, 'utf8');
  } catch (_) {
    return null;
  }
  const entries = parseMountinfo(text);
  const mount = findMountForPath(realPath, dev, entries);
  if (!mount) return null;

  let fsId = '';
  if (mount.mountSource.startsWith('/')) {
    fsId = resolveBlockDeviceFsId(mount.mountSource, mount.mountRoot, deps);
  } else if (mount.fsType === 'zfs' && mount.mountSource) {
    const subvol = mount.mountRoot && mount.mountRoot !== '/' ? `@${mount.mountRoot}` : '';
    fsId = `zfs:${mount.mountSource}${subvol}`;
  }
  return { ...mount, fsId };
}

function resolvePersistentFsId(realPath, dev, deps = {}) {
  return inspectLinuxMount(realPath, dev, deps)?.fsId || '';
}

function volumeMatchesIdentity(identity, currentDev, currentFsId) {
  const recordedFsId = typeof identity?.fsId === 'string' && identity.fsId ? identity.fsId : '';
  const observedFsId = typeof currentFsId === 'string' && currentFsId ? currentFsId : '';
  if (recordedFsId && observedFsId) return recordedFsId === observedFsId;
  if (recordedFsId && !observedFsId) return false;
  const recordedDev = identity?.device !== undefined ? identity.device : identity?.dev;
  if (recordedDev === undefined || recordedDev === null) return false;
  return String(currentDev) === String(recordedDev);
}

function updateIdentityFields(owner, key, patch) {
  const target = owner[key];
  if (!target || typeof target !== 'object') return false;
  let changed = false;
  for (const [field, value] of Object.entries(patch)) {
    if (value !== undefined && target[field] !== value) {
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  if (Object.isFrozen(target) || !Object.isExtensible(target)) {
    owner[key] = { ...target, ...patch };
  } else {
    Object.assign(target, patch);
  }
  return true;
}

function reconcileLinuxTaskIdentitySync(task, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'linux' || !task || task.nasDestination) return { changed: false, migrated: false };
  const dirId = task.directoryIdentity;
  const fileId = task.fileIdentity;
  if ((!dirId || dirId.fsId) && (!fileId || fileId.fsId)) {
    return { changed: false, migrated: false };
  }

  const fsApi = deps.fs || fs;
  const inspectMount = deps.inspectMount || ((p, d) => inspectLinuxMount(p, d, deps));
  const readFileId = deps.readFileIdentity;
  const legacyCheck = deps.legacyFileMatches;

  let dirStat = null;
  let dirFsId = '';
  let dirDrifted = false;
  let isMountRoot = false;

  if (dirId) {
    if (typeof dirId.directory !== 'string' || !dirId.directory) return { changed: false, migrated: false };
    try {
      dirStat = fsApi.lstatSync(dirId.directory);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return { changed: false, migrated: false };
      const realDir = fsApi.realpathSync(dirId.directory);
      if (realDir !== dirId.directory) return { changed: false, migrated: false };
      if (task.savePath) {
        const realParent = fsApi.realpathSync(path.dirname(task.savePath));
        if (realParent !== dirId.directory) return { changed: false, migrated: false };
      }
      if (Number.isSafeInteger(dirId.ino) && dirId.ino > 0
        && Number.isSafeInteger(dirStat.ino) && dirStat.ino > 0
        && Number(dirStat.ino) !== Number(dirId.ino)) {
        return { changed: false, migrated: false };
      }
      const mount = inspectMount(realDir, dirStat.dev);
      dirFsId = mount?.fsId || '';
      if (!dirFsId) return { changed: false, migrated: false };
      if (dirId.fsId && dirId.fsId !== dirFsId) return { changed: false, migrated: false };
      dirDrifted = !dirId.fsId && Number(dirStat.dev) !== Number(dirId.device);
      if (dirDrifted) {
        // Legacy st_dev drift requires a verified positive directory inode.
        if (!Number.isSafeInteger(dirId.ino) || dirId.ino <= 0 || Number(dirStat.ino) !== Number(dirId.ino)) {
          return { changed: false, migrated: false };
        }
        isMountRoot = normalizePosixPath(mount.mountPoint) === normalizePosixPath(realDir);
      }
    } catch (_) {
      return { changed: false, migrated: false };
    }
  }

  let fileCurrent = null;
  let fileFsId = '';
  let fileDrifted = false;

  if (fileId) {
    if (!task.savePath || typeof readFileId !== 'function') return { changed: false, migrated: false };
    try {
      fileCurrent = readFileId(task.savePath, { content: false });
      fileFsId = fileCurrent?.fsId || '';
      if (!fileFsId) return { changed: false, migrated: false };
      if (dirFsId && fileFsId !== dirFsId) return { changed: false, migrated: false };
      if (fileId.fsId && fileId.fsId !== fileFsId) return { changed: false, migrated: false };
      if (fileCurrent.ino !== fileId.ino || fileCurrent.size !== fileId.size) {
        return { changed: false, migrated: false };
      }
      if (dirStat && String(fileCurrent.dev) !== String(dirStat.dev)) {
        return { changed: false, migrated: false };
      }
      fileDrifted = !fileId.fsId && fileCurrent.dev !== fileId.dev;
      if (fileDrifted) {
        if (fileId.contentHash) {
          const full = readFileId(task.savePath, { content: true });
          if (!full || full.ino !== fileId.ino || full.size !== fileId.size
            || full.contentHash !== fileId.contentHash) {
            return { changed: false, migrated: false };
          }
        } else {
          if (isMountRoot) return { changed: false, migrated: false };
          if (fileCurrent.mtimeNs !== fileId.mtimeNs) return { changed: false, migrated: false };
          if (fileId.birthtimeNs && fileCurrent.birthtimeNs !== fileId.birthtimeNs) {
            return { changed: false, migrated: false };
          }
        }
      } else if (fileId.contentHash
        && (fileCurrent.mtimeNs !== fileId.mtimeNs || fileCurrent.ctimeNs !== fileId.ctimeNs
          || fileCurrent.birthtimeNs !== fileId.birthtimeNs)) {
        const full = readFileId(task.savePath, { content: true });
        if (!full || full.contentHash !== fileId.contentHash) return { changed: false, migrated: false };
      }
    } catch (_) {
      return { changed: false, migrated: false };
    }
  } else if (dirDrifted) {
    if (isMountRoot) return { changed: false, migrated: false };
    if (task.status === 'completed' && task.savePath && typeof legacyCheck === 'function') {
      if (!legacyCheck(task, task.savePath)) return { changed: false, migrated: false };
    }
  }

  let changed = false;
  if (dirId && dirFsId) {
    const dirPatch = { fsId: dirFsId };
    if (dirDrifted) dirPatch.device = Number(dirStat.dev);
    if (updateIdentityFields(task, 'directoryIdentity', dirPatch)) changed = true;
  }
  if (fileId && fileFsId) {
    const filePatch = { fsId: fileFsId };
    if (fileDrifted) filePatch.dev = fileCurrent.dev;
    if (updateIdentityFields(task, 'fileIdentity', filePatch)) changed = true;
  }
  return { changed, migrated: changed, drifted: Boolean(dirDrifted || fileDrifted) };
}

async function reconcileLinuxTaskIdentityAsync(task, deps = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'linux' || !task || task.nasDestination) return { changed: false, migrated: false };
  const dirId = task.directoryIdentity;
  const fileId = task.fileIdentity;
  if ((!dirId || dirId.fsId) && (!fileId || fileId.fsId)) {
    return { changed: false, migrated: false };
  }

  const fspApi = deps.fsp || fsp;
  const inspectMount = deps.inspectMount || ((p, d) => inspectLinuxMount(p, d, deps));
  const readFileIdAsync = deps.readFileIdentityAsync;
  const legacyCheckAsync = deps.legacyFileMatchesAsync;

  let dirStat = null;
  let dirFsId = '';
  let dirDrifted = false;
  let isMountRoot = false;

  if (dirId) {
    if (typeof dirId.directory !== 'string' || !dirId.directory) return { changed: false, migrated: false };
    try {
      dirStat = await fspApi.lstat(dirId.directory);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return { changed: false, migrated: false };
      const realDir = await fspApi.realpath(dirId.directory);
      if (realDir !== dirId.directory) return { changed: false, migrated: false };
      if (task.savePath) {
        const realParent = await fspApi.realpath(path.dirname(task.savePath));
        if (realParent !== dirId.directory) return { changed: false, migrated: false };
      }
      if (Number.isSafeInteger(dirId.ino) && dirId.ino > 0
        && Number.isSafeInteger(dirStat.ino) && dirStat.ino > 0
        && Number(dirStat.ino) !== Number(dirId.ino)) {
        return { changed: false, migrated: false };
      }
      const mount = inspectMount(realDir, dirStat.dev);
      dirFsId = mount?.fsId || '';
      if (!dirFsId) return { changed: false, migrated: false };
      if (dirId.fsId && dirId.fsId !== dirFsId) return { changed: false, migrated: false };
      dirDrifted = !dirId.fsId && Number(dirStat.dev) !== Number(dirId.device);
      if (dirDrifted) {
        if (!Number.isSafeInteger(dirId.ino) || dirId.ino <= 0 || Number(dirStat.ino) !== Number(dirId.ino)) {
          return { changed: false, migrated: false };
        }
        isMountRoot = normalizePosixPath(mount.mountPoint) === normalizePosixPath(realDir);
      }
    } catch (_) {
      return { changed: false, migrated: false };
    }
  }

  let fileCurrent = null;
  let fileFsId = '';
  let fileDrifted = false;

  if (fileId) {
    if (!task.savePath || typeof readFileIdAsync !== 'function') return { changed: false, migrated: false };
    try {
      fileCurrent = await readFileIdAsync(task.savePath, { content: false });
      fileFsId = fileCurrent?.fsId || '';
      if (!fileFsId) return { changed: false, migrated: false };
      if (dirFsId && fileFsId !== dirFsId) return { changed: false, migrated: false };
      if (fileId.fsId && fileId.fsId !== fileFsId) return { changed: false, migrated: false };
      if (fileCurrent.ino !== fileId.ino || fileCurrent.size !== fileId.size) {
        return { changed: false, migrated: false };
      }
      if (dirStat && String(fileCurrent.dev) !== String(dirStat.dev)) {
        return { changed: false, migrated: false };
      }
      fileDrifted = !fileId.fsId && fileCurrent.dev !== fileId.dev;
      if (fileDrifted) {
        if (fileId.contentHash) {
          const full = await readFileIdAsync(task.savePath, { content: true });
          if (!full || full.ino !== fileId.ino || full.size !== fileId.size
            || full.contentHash !== fileId.contentHash) {
            return { changed: false, migrated: false };
          }
        } else {
          if (isMountRoot) return { changed: false, migrated: false };
          if (fileCurrent.mtimeNs !== fileId.mtimeNs) return { changed: false, migrated: false };
          if (fileId.birthtimeNs && fileCurrent.birthtimeNs !== fileId.birthtimeNs) {
            return { changed: false, migrated: false };
          }
        }
      } else if (fileId.contentHash
        && (fileCurrent.mtimeNs !== fileId.mtimeNs || fileCurrent.ctimeNs !== fileId.ctimeNs
          || fileCurrent.birthtimeNs !== fileId.birthtimeNs)) {
        const full = await readFileIdAsync(task.savePath, { content: true });
        if (!full || full.contentHash !== fileId.contentHash) return { changed: false, migrated: false };
      }
    } catch (_) {
      return { changed: false, migrated: false };
    }
  } else if (dirDrifted) {
    if (isMountRoot) return { changed: false, migrated: false };
    if (task.status === 'completed' && task.savePath && typeof legacyCheckAsync === 'function') {
      if (!await legacyCheckAsync(task, task.savePath)) return { changed: false, migrated: false };
    }
  }

  let changed = false;
  if (dirId && dirFsId) {
    const dirPatch = { fsId: dirFsId };
    if (dirDrifted) dirPatch.device = Number(dirStat.dev);
    if (updateIdentityFields(task, 'directoryIdentity', dirPatch)) changed = true;
  }
  if (fileId && fileFsId) {
    const filePatch = { fsId: fileFsId };
    if (fileDrifted) filePatch.dev = fileCurrent.dev;
    if (updateIdentityFields(task, 'fileIdentity', filePatch)) changed = true;
  }
  return { changed, migrated: changed, drifted: Boolean(dirDrifted || fileDrifted) };
}

function clearFsIdentityCache() {
  blockDeviceIdCache.clear();
}

module.exports = {
  decodeLinuxDev,
  unescapeMountinfoField,
  parseMountinfo,
  findMountForPath,
  inspectLinuxMount,
  resolvePersistentFsId,
  volumeMatchesIdentity,
  reconcileLinuxTaskIdentitySync,
  reconcileLinuxTaskIdentityAsync,
  clearFsIdentityCache,
};
