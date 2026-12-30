const test = require('node:test');
const assert = require('node:assert/strict');
const playbackDevice = require('./playback-device');
const { createSpareDevicePool } = require('./app-race-source');

test('playbackDevice rotates across multiple Android device profiles', () => {
  assert.ok(playbackDevice.DEVICE_PROFILES.length >= 26);
  const ids = new Set(playbackDevice.DEVICE_PROFILES.map(p => p.id));
  const models = new Set(playbackDevice.DEVICE_PROFILES.map(p => p.device_model));
  assert.equal(ids.size, playbackDevice.DEVICE_PROFILES.length);
  assert.equal(models.size, playbackDevice.DEVICE_PROFILES.length);
  const first = playbackDevice.getCurrentDeviceProfile();
  const second = playbackDevice.rotateDeviceProfile();
  assert.notEqual(second.id, first.id);
  assert.notEqual(second.device_model, first.device_model);
  playbackDevice.resetPlaybackDevice({ rotateProfile: true });
  const third = playbackDevice.getCurrentDeviceProfile();
  assert.notEqual(third.id, second.id);
});

test('createSpareDevicePool evicts hard-failed device and registers a fresh replacement', async () => {
  let seq = 0;
  let clock = 10000;
  const pool = createSpareDevicePool({
    maxDevices: 2,
    registerPacingMs: 100,
    cooldownMs: 5000,
    evictAfterHardFails: 2,
    now: () => clock,
    registerDevice: async () => {
      seq += 1;
      return { device_id: `dev_${seq}`, iid: `iid_${seq}`, cdid: `cdid_${seq}` };
    },
  });

  const a = await pool.acquire();
  assert.equal(a.identity.device_id, 'dev_1');
  pool.markBad(a.slotIndex, { hard: true });
  clock += 200;
  const b = await pool.acquire();
  assert.equal(b.identity.device_id, 'dev_2');

  // Second hard failure on slot 0 should evict it so a new device can be registered.
  pool.markBad(a.slotIndex, { hard: true });
  assert.equal(pool.size(), 1);
  pool.markBad(b.slotIndex, { hard: true });
  clock += 200;

  const replacement = await pool.acquire();
  assert.equal(replacement.identity.device_id, 'dev_3');
  assert.equal(pool.size(), 2);
});

test('appSource.resetPlaybackState and hongguo.clearResponseCache are exported and video_tab reflects rotated UA', () => {
  const appSource = require('./app-source');
  const hongguo = require('./hongguo');
  assert.equal(typeof appSource.resetPlaybackState, 'function');
  assert.equal(typeof hongguo.clearResponseCache, 'function');
  appSource.resetPlaybackState();
  hongguo.clearResponseCache();
  playbackDevice.resetPlaybackDevice({ rotateProfile: true });
  const profile = playbackDevice.getCurrentDeviceProfile();
  const route = appSource.buildRaceRequest(
    'video_tab',
    { device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' },
    '123456',
    '1004',
  );
  assert.ok(route.headers['User-Agent'].includes(profile.device_model));
});
