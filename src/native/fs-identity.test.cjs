'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  decodeLinuxDev,
  parseMountinfo,
  findMountForPath,
  inspectLinuxMount,
  resolvePersistentFsId,
  volumeMatchesIdentity,
  reconcileLinuxTaskIdentitySync,
  reconcileLinuxTaskIdentityAsync,
} = require('./fs-identity');
const {
  readFileIdentity,
  readFileIdentityAsync,
  sameFileObject,
  sameFileVolume,
} = require('./file-identity');

function createFakeLinuxFs(realpaths, dirs) {
  return {
    realpathSync(p) {
      if (Object.prototype.hasOwnProperty.call(realpaths, p)) return realpaths[p];
      const err = new Error(`ENOENT: ${p}`);
      err.code = 'ENOENT';
      throw err;
    },
    readdirSync(p) {
      if (Object.prototype.hasOwnProperty.call(dirs, p)) return dirs[p];
      const err = new Error(`ENOENT: ${p}`);
      err.code = 'ENOENT';
      throw err;
    },
  };
}

test('decodeLinuxDev matches Linux sysmacros major:minor encoding', () => {
  assert.equal(decodeLinuxDev(66310), '259:6');
  assert.equal(decodeLinuxDev(66311), '259:7');
  assert.equal(decodeLinuxDev('66310'), '259:6');
  assert.equal(decodeLinuxDev(1114924n), '259:300');
  assert.equal(decodeLinuxDev(-1), '');
  assert.equal(decodeLinuxDev('not-a-dev'), '');
});

test('parseMountinfo and findMountForPath handle escaped paths, boundaries, btrfs subvolumes, and stacked mounts', () => {
  const mountinfo = [
    '28 1 259:6 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw',
    '42 28 0:35 /@home /home rw,relatime shared:2 - btrfs /dev/nvme1n1p1 rw,subvol=/@home',
    '51 28 8:1 / /mnt/data rw,relatime shared:3 - ext4 /dev/sda1 rw',
    '52 28 8:17 / /mnt/my\\040drive rw,relatime shared:4 - ext4 /dev/sdb1 rw',
    '60 28 0:40 / /tmp rw,nosuid,nodev - tmpfs tmpfs rw',
    '70 28 259:7 / /mnt/stacked rw - ext4 /dev/nvme1n1p2 rw',
    '71 70 259:8 / /mnt/stacked rw - ext4 /dev/nvme1n1p3 rw',
  ].join('\n');
  const entries = parseMountinfo(mountinfo);
  assert.equal(entries.length, 7);

  const rootMatch = findMountForPath('/opt/videos/ep1.mp4', 66310, entries);
  assert.equal(rootMatch.mountPoint, '/');
  assert.equal(rootMatch.mountSource, '/dev/nvme0n1p2');

  // Boundary check: /mnt/data2 must NOT match /mnt/data
  const data2Match = findMountForPath('/mnt/data2/ep1.mp4', 66310, entries);
  assert.equal(data2Match.mountPoint, '/');

  const escapedMatch = findMountForPath('/mnt/my drive/dramas/ep1.mp4', (8 << 8) | 17, entries);
  assert.equal(escapedMatch.mountPoint, '/mnt/my drive');
  assert.equal(escapedMatch.mountSource, '/dev/sdb1');

  const btrfsMatch = findMountForPath('/home/aier/下载/红果短剧', 35, entries);
  assert.equal(btrfsMatch.fsType, 'btrfs');
  assert.equal(btrfsMatch.mountRoot, '/@home');

  // Stacked mountpoint chooses matching major:minor
  const stackedLower = findMountForPath('/mnt/stacked/file.mp4', (259 << 8) | 7, entries);
  assert.equal(stackedLower.mountSource, '/dev/nvme1n1p2');
  const stackedUpper = findMountForPath('/mnt/stacked/file.mp4', (259 << 8) | 8, entries);
  assert.equal(stackedUpper.mountSource, '/dev/nvme1n1p3');
});

test('resolvePersistentFsId stays identical across Linux NVMe st_dev swap (issue #343)', () => {
  const bootAMountinfo = '28 1 259:6 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw\n';
  const bootAFs = createFakeLinuxFs(
    {
      '/dev/nvme0n1p2': '/dev/nvme0n1p2',
      '/dev/disk/by-uuid/1111-aaaa-root': '/dev/nvme0n1p2',
    },
    { '/dev/disk/by-uuid': ['1111-aaaa-root'] }
  );
  const bootAId = resolvePersistentFsId('/home/aier/下载/红果短剧', 66310, {
    platform: 'linux',
    readMountinfo: () => bootAMountinfo,
    fs: bootAFs,
  });
  assert.equal(bootAId, 'uuid:1111-aaaa-root');

  // After reboot: NVMe PCI probe order swapped (nvme0 <-> nvme1), st_dev 66310 (259:6) -> 66311 (259:7)
  const bootBMountinfo = '28 1 259:7 / / rw,relatime shared:1 - ext4 /dev/nvme1n1p2 rw\n';
  const bootBFs = createFakeLinuxFs(
    {
      '/dev/nvme1n1p2': '/dev/nvme1n1p2',
      '/dev/disk/by-uuid/1111-aaaa-root': '/dev/nvme1n1p2',
    },
    { '/dev/disk/by-uuid': ['1111-aaaa-root'] }
  );
  const bootBId = resolvePersistentFsId('/home/aier/下载/红果短剧', 66311, {
    platform: 'linux',
    readMountinfo: () => bootBMountinfo,
    fs: bootBFs,
  });
  assert.equal(bootBId, 'uuid:1111-aaaa-root');
  assert.equal(bootAId, bootBId);

  // Non-Linux platforms never emit Linux fsId
  assert.equal(resolvePersistentFsId('/Users/demo/Downloads', 66310, {
    platform: 'darwin',
    readMountinfo: () => bootAMountinfo,
    fs: bootAFs,
  }), '');
  assert.equal(resolvePersistentFsId('C:\\Downloads', 66310, {
    platform: 'win32',
    readMountinfo: () => bootAMountinfo,
    fs: bootAFs,
  }), '');
});

test('inspectLinuxMount distinguishes btrfs subvolumes, falls back to partuuid, supports zfs, and ignores tmpfs/raw dev', () => {
  const mountinfo = [
    '42 28 0:35 /@home /home rw - btrfs /dev/nvme0n1p2 rw',
    '43 28 0:36 /@data /data rw - btrfs /dev/nvme0n1p2 rw',
    '44 28 8:1 / /mnt/partonly rw - ext4 /dev/sda1 rw',
    '45 28 0:50 / /tank/media rw - zfs tank/media rw',
    '46 28 0:60 / /tmp rw - tmpfs tmpfs rw',
    '47 28 259:9 / /mnt/nouuid rw - ext4 /dev/nvme0n1p9 rw',
  ].join('\n');
  const fakeFs = createFakeLinuxFs(
    {
      '/dev/nvme0n1p2': '/dev/nvme0n1p2',
      '/dev/sda1': '/dev/sda1',
      '/dev/nvme0n1p9': '/dev/nvme0n1p9',
      '/dev/disk/by-uuid/btrfs-uuid-1': '/dev/nvme0n1p2',
      '/dev/disk/by-partuuid/part-uuid-9': '/dev/sda1',
    },
    {
      '/dev/disk/by-uuid': ['btrfs-uuid-1'],
      '/dev/disk/by-partuuid': ['part-uuid-9'],
    }
  );
  const deps = { platform: 'linux', readMountinfo: () => mountinfo, fs: fakeFs };
  assert.equal(resolvePersistentFsId('/home/u/v', 35, deps), 'uuid:btrfs-uuid-1@/@home');
  assert.equal(resolvePersistentFsId('/data/u/v', 36, deps), 'uuid:btrfs-uuid-1@/@data');
  assert.equal(resolvePersistentFsId('/mnt/partonly/v', (8 << 8) | 1, deps), 'partuuid:part-uuid-9');
  assert.equal(resolvePersistentFsId('/tank/media/v', 50, deps), 'zfs:tank/media');
  assert.equal(resolvePersistentFsId('/tmp/v', 60, deps), '');
  assert.equal(resolvePersistentFsId('/mnt/nouuid/v', (259 << 8) | 9, deps), '');
});

test('volumeMatchesIdentity and sameFileObject accept drifted st_dev with same fsId and reject swapped volumes', () => {
  const dirRecorded = { directory: '/home/aier/下载/红果短剧', device: 66310, ino: 4063553, fsId: 'uuid:root-1' };
  assert.equal(volumeMatchesIdentity(dirRecorded, 66311, 'uuid:root-1'), true);
  assert.equal(volumeMatchesIdentity(dirRecorded, 66310, 'uuid:other-disk'), false);
  assert.equal(volumeMatchesIdentity(dirRecorded, 66310, ''), false);

  const fileA = { dev: '66310', ino: '9001', size: '514000', contentHash: 'abc', fsId: 'uuid:root-1' };
  const fileBDrifted = { dev: '66311', ino: '9001', size: '514000', contentHash: 'abc', fsId: 'uuid:root-1' };
  const fileCSwapped = { dev: '66310', ino: '9001', size: '514000', contentHash: 'abc', fsId: 'uuid:other-disk' };
  assert.equal(sameFileObject(fileA, fileBDrifted), true);
  assert.equal(sameFileVolume(fileA, fileBDrifted), true);
  assert.equal(sameFileObject(fileA, fileCSwapped), false);

  // macOS / Windows (no fsId) keeps strict dev equality
  const macA = { dev: '16777234', ino: '9001', size: '514000', contentHash: 'abc' };
  const macB = { dev: '16777235', ino: '9001', size: '514000', contentHash: 'abc' };
  assert.equal(sameFileObject(macA, macB), false);
});

test('legacy Linux v10.7.9 records without fsId smoothly migrate across st_dev drift (sync and async)', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-fsid-'));
  try {
    const seriesDir = path.join(tmpRoot, '红果短剧', '测试剧-abc123');
    fs.mkdirSync(seriesDir, { recursive: true });
    const realSeriesDir = fs.realpathSync(seriesDir);
    const ep1 = path.join(realSeriesDir, '测试剧_第001集.mp4');
    const ep2 = path.join(realSeriesDir, '测试剧_第002集.mp4');
    fs.writeFileSync(ep1, Buffer.alloc(128 * 1024, 0x2a));
    fs.writeFileSync(ep2, Buffer.alloc(128 * 1024, 0x3b));

    const dirStat = fs.statSync(realSeriesDir);
    const realId1 = readFileIdentity(ep1);
    const realId2 = await readFileIdentityAsync(ep2);
    const oldDev = dirStat.dev + 1; // Simulate pre-reboot st_dev (e.g. 66310 -> current 66311)

    const fakeInspect = () => ({
      fsId: 'uuid:nvme-root-1234',
      mountPoint: '/',
      mountRoot: '/',
      fsType: 'ext4',
      mountSource: '/dev/nvme1n1p2',
      majorMinor: decodeLinuxDev(dirStat.dev),
    });
    const fakeFsDeps = {
      platform: 'linux',
      readMountinfo: () => `28 1 ${decodeLinuxDev(dirStat.dev)} / / rw - ext4 /dev/nvme1n1p2 rw\n`,
      fs: createFakeLinuxFs(
        { '/dev/nvme1n1p2': '/dev/nvme1n1p2', '/dev/disk/by-uuid/nvme-root-1234': '/dev/nvme1n1p2' },
        { '/dev/disk/by-uuid': ['nvme-root-1234'] }
      ),
    };

    // Sync migration on task 1
    const task1 = {
      id: 't1',
      status: 'completed',
      savePath: ep1,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino },
      fileIdentity: { ...realId1, dev: String(oldDev) },
    };
    delete task1.fileIdentity.fsId;
    const syncRes = reconcileLinuxTaskIdentitySync(task1, {
      platform: 'linux',
      inspectMount: fakeInspect,
      readFileIdentity: (f, opts) => readFileIdentity(f, { ...opts, fsIdentityDeps: fakeFsDeps }),
    });
    assert.equal(syncRes.changed, true);
    assert.equal(syncRes.drifted, true);
    assert.equal(task1.directoryIdentity.device, dirStat.dev);
    assert.equal(task1.directoryIdentity.fsId, 'uuid:nvme-root-1234');
    assert.equal(task1.fileIdentity.dev, String(dirStat.dev));
    assert.equal(task1.fileIdentity.fsId, 'uuid:nvme-root-1234');

    // Async migration on task 2
    const task2 = {
      id: 't2',
      status: 'completed',
      savePath: ep2,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino },
      fileIdentity: { ...realId2, dev: String(oldDev) },
    };
    delete task2.fileIdentity.fsId;
    const asyncRes = await reconcileLinuxTaskIdentityAsync(task2, {
      platform: 'linux',
      inspectMount: fakeInspect,
      readFileIdentityAsync: (f, opts) => readFileIdentityAsync(f, { ...opts, fsIdentityDeps: fakeFsDeps }),
    });
    assert.equal(asyncRes.changed, true);
    assert.equal(asyncRes.drifted, true);
    assert.equal(task2.directoryIdentity.device, dirStat.dev);
    assert.equal(task2.directoryIdentity.fsId, 'uuid:nvme-root-1234');
    assert.equal(task2.fileIdentity.dev, String(dirStat.dev));
    assert.equal(task2.fileIdentity.fsId, 'uuid:nvme-root-1234');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('negative security guards: reject inode change, content tampering, missing dir, bare mountpoint without hash, swapped fsId, and non-Linux', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-fsid-neg-'));
  try {
    const seriesDir = path.join(tmpRoot, '剧集');
    fs.mkdirSync(seriesDir, { recursive: true });
    const realSeriesDir = fs.realpathSync(seriesDir);
    const ep = path.join(realSeriesDir, 'ep1.mp4');
    fs.writeFileSync(ep, Buffer.alloc(128 * 1024, 0x55));

    const dirStat = fs.statSync(realSeriesDir);
    const realId = readFileIdentity(ep);
    const oldDev = dirStat.dev + 1;
    const fakeFsDeps = {
      platform: 'linux',
      readMountinfo: () => `28 1 ${decodeLinuxDev(dirStat.dev)} / / rw - ext4 /dev/nvme1n1p2 rw\n`,
      fs: createFakeLinuxFs(
        { '/dev/nvme1n1p2': '/dev/nvme1n1p2', '/dev/disk/by-uuid/nvme-root-1234': '/dev/nvme1n1p2' },
        { '/dev/disk/by-uuid': ['nvme-root-1234'] }
      ),
    };
    const readWithLinux = (f, opts) => readFileIdentity(f, { ...opts, fsIdentityDeps: fakeFsDeps });
    const readWithLinuxAsync = (f, opts) => readFileIdentityAsync(f, { ...opts, fsIdentityDeps: fakeFsDeps });
    const inspectRoot = () => ({ fsId: 'uuid:nvme-root-1234', mountPoint: '/' });

    // 1. Directory inode changed (directory deleted & recreated) -> MUST REJECT
    const wrongInoTask = {
      id: 'bad-ino',
      status: 'completed',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino + 999 },
      fileIdentity: { ...realId, dev: String(oldDev) },
    };
    assert.equal(reconcileLinuxTaskIdentitySync(wrongInoTask, { platform: 'linux', inspectMount: inspectRoot, readFileIdentity: readWithLinux }).changed, false);
    assert.equal(wrongInoTask.directoryIdentity.device, oldDev);

    // 2. Missing directory inode on legacy drifted record -> MUST REJECT
    const noInoTask = {
      id: 'no-ino',
      status: 'completed',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev },
      fileIdentity: { ...realId, dev: String(oldDev) },
    };
    assert.equal(reconcileLinuxTaskIdentitySync(noInoTask, { platform: 'linux', inspectMount: inspectRoot, readFileIdentity: readWithLinux }).changed, false);

    // 3. Tampered file contentHash -> MUST REJECT
    const badHashTask = {
      id: 'bad-hash',
      status: 'completed',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino },
      fileIdentity: { ...realId, dev: String(oldDev), contentHash: '0'.repeat(64) },
    };
    assert.equal((await reconcileLinuxTaskIdentityAsync(badHashTask, { platform: 'linux', inspectMount: inspectRoot, readFileIdentityAsync: readWithLinuxAsync })).changed, false);
    assert.equal(badHashTask.fileIdentity.dev, String(oldDev));

    // 4. Bare mountpoint root (e.g. swapped USB drive at /mnt/usb where both roots have ino=2) without contentHash -> MUST REJECT
    const mountRootTask = {
      id: 'mount-root',
      status: 'pending',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino },
    };
    assert.equal(reconcileLinuxTaskIdentitySync(mountRootTask, {
      platform: 'linux',
      inspectMount: () => ({ fsId: 'uuid:usb-other', mountPoint: realSeriesDir }),
      readFileIdentity: readWithLinux,
    }).changed, false);

    // 5. Already persisted DIFFERENT fsId (genuine partition swap) -> MUST NEVER overwrite
    const swappedPartitionTask = {
      id: 'swapped-part',
      status: 'completed',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino, fsId: 'uuid:original-disk' },
      fileIdentity: { ...realId, dev: String(oldDev) },
    };
    assert.equal(reconcileLinuxTaskIdentitySync(swappedPartitionTask, { platform: 'linux', inspectMount: inspectRoot, readFileIdentity: readWithLinux }).changed, false);
    assert.equal(swappedPartitionTask.directoryIdentity.fsId, 'uuid:original-disk');

    // 6. Unmounted / tmpfs (no persistent fsId) -> MUST REJECT
    const tmpfsTask = {
      id: 'tmpfs',
      status: 'completed',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino },
      fileIdentity: { ...realId, dev: String(oldDev) },
    };
    assert.equal(reconcileLinuxTaskIdentitySync(tmpfsTask, {
      platform: 'linux',
      inspectMount: () => ({ fsId: '', mountPoint: '/tmp' }),
      readFileIdentity: readWithLinux,
    }).changed, false);

    // 7. Non-Linux platforms (macOS / Windows) -> MUST NOT touch
    const macTask = {
      id: 'mac',
      status: 'completed',
      savePath: ep,
      directoryIdentity: { directory: realSeriesDir, device: oldDev, ino: dirStat.ino },
      fileIdentity: { ...realId, dev: String(oldDev) },
    };
    assert.equal(reconcileLinuxTaskIdentitySync(macTask, { platform: 'darwin', inspectMount: inspectRoot, readFileIdentity: readWithLinux }).changed, false);
    assert.equal(macTask.directoryIdentity.device, oldDev);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
