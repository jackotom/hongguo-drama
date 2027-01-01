const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createModuleLifecycle } = require('./module-lifecycle');

test('module-lifecycle starts and stops background timers, hotkeys, tray, bridge and casting idempotently', () => {
  let settings = { disabled_modules: [] };
  const timeouts = new Map();
  const intervals = new Map();
  let nextId = 1;
  const events = [];

  const stealth = {
    enabled: true,
    setEnabled(v) { this.enabled = v; events.push(`stealth:${v}`); },
  };
  const bossKey = {
    hidden: true,
    start() { events.push('bossKey:start'); },
    restore() { this.hidden = false; events.push('bossKey:restore'); },
    dispose() { events.push('bossKey:dispose'); },
  };
  const desktopUx = {
    start() { events.push('desktopUx:start'); },
    dispose() { events.push('desktopUx:dispose'); },
  };
  const strategyHub = {
    stopBridge() { events.push('bridge:stop'); },
    cancelDiagnose() { events.push('ai:cancel'); },
  };
  const sourcePacks = {
    async check() { events.push('sourcePack:check'); return { ok: true }; },
  };

  const lifecycle = createModuleLifecycle({
    getSettings: () => settings,
    refreshWatchHistory: () => { events.push('watch:refresh'); },
    getSourcePacks: () => sourcePacks,
    getStrategyHub: () => strategyHub,
    getStealth: () => stealth,
    getDesktopUx: () => desktopUx,
    getBossKey: () => bossKey,
    syncMainWindowScale: () => { events.push('scale:sync'); },
    closeCasting: () => { events.push('cast:close'); },
    cancelAppUpdate: () => { events.push('update:cancel'); },
    pauseActiveDownloads: () => { events.push('downloads:pause'); },
    setTimeoutFn: (fn, ms) => { const id = nextId++; timeouts.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => { timeouts.delete(id); },
    setIntervalFn: (fn, ms) => { const id = nextId++; intervals.set(id, { fn, ms }); return id; },
    clearIntervalFn: (id) => { intervals.delete(id); },
  });

  // Initial startup starts stealthDesk + schedules
  lifecycle.startDeferred();
  const started = lifecycle.ensureBackgroundSchedules();
  assert.deepEqual(started, { watchHistory: true, sourcePack: true });
  assert.equal(timeouts.size, 1);
  assert.equal(intervals.size, 2);
  assert.deepEqual(lifecycle.getState(), {
    watchHistoryStarted: true,
    sourcePackStarted: true,
    stealthDeskStarted: true,
  });

  // Idempotent second call does not duplicate timers
  const second = lifecycle.ensureBackgroundSchedules();
  assert.deepEqual(second, { watchHistory: false, sourcePack: false });
  assert.equal(intervals.size, 2);

  // Disable all power-managed modules
  const allOff = ['watch_history', 'diagnostics_ai', 'stealth_desk', 'dlna_cast', 'updates_announcements', 'download_suite'];
  settings = { disabled_modules: allOff };
  const offRes = lifecycle.sync([], allOff);
  assert.deepEqual(offRes.actions, [
    'stop:watch_history',
    'stop:diagnostics_ai',
    'stop:stealth_desk',
    'stop:dlna_cast',
    'stop:updates_announcements',
    'stop:download_suite',
  ]);
  assert.equal(timeouts.size, 0);
  assert.equal(intervals.size, 0);
  assert.equal(stealth.enabled, false);
  assert.equal(bossKey.hidden, false);
  assert.ok(events.includes('bossKey:dispose'));
  assert.ok(events.includes('desktopUx:dispose'));
  assert.ok(events.includes('bridge:stop'));
  assert.ok(events.includes('ai:cancel'));
  assert.ok(events.includes('cast:close'));
  assert.ok(events.includes('update:cancel'));
  assert.ok(events.includes('downloads:pause'));

  // Re-enable all modules idempotently
  settings = { disabled_modules: [] };
  const onRes = lifecycle.sync(allOff, []);
  assert.deepEqual(onRes.actions, [
    'start:watch_history',
    'start:diagnostics_ai',
    'start:stealth_desk',
  ]);
  assert.equal(timeouts.size, 1);
  assert.equal(intervals.size, 2);

  lifecycle.dispose();
  assert.equal(timeouts.size, 0);
  assert.equal(intervals.size, 0);
});
