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

test('disabling stealth_desk restores opacity, portrait fit, passthrough notification, prevents tray revival on window close, and gates IPCs', () => {
  const { createDesktopUxController } = require('./desktop-ux');
  const fs = require('node:fs');
  const path = require('node:path');

  let settings = { disabled_modules: [], tray_enabled: true, mouse_passthrough_key: 'CommandOrControl+Shift+T' };
  const rendererEvents = [];
  const winState = {
    opacity: 1,
    ignoreMouse: false,
    alwaysOnTop: false,
    visible: true,
    bounds: { x: 100, y: 100, width: 1200, height: 800 },
  };
  const win = {
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    isMinimized: () => false,
    isVisible: () => winState.visible,
    isAlwaysOnTop: () => winState.alwaysOnTop,
    setOpacity: v => { winState.opacity = v; },
    setIgnoreMouseEvents: v => { winState.ignoreMouse = v; },
    setAlwaysOnTop: v => { winState.alwaysOnTop = v; },
    getBounds: () => ({ ...winState.bounds }),
    getNormalBounds: () => ({ ...winState.bounds }),
    setMinimumSize: () => {},
    setBounds: b => { winState.bounds = { ...b }; },
    hide: () => { winState.visible = false; },
    show: () => { winState.visible = true; },
    focus: () => {},
  };
  let trayCreateCount = 0;
  let trayDestroyed = false;
  class FakeTray {
    constructor() { trayCreateCount += 1; trayDestroyed = false; }
    setToolTip() {}
    on() {}
    setContextMenu() {}
    isDestroyed() { return trayDestroyed; }
    destroy() { trayDestroyed = true; }
  }
  const registeredKeys = new Map();
  let portraitRestoreCalls = 0;

  let lifecycle;
  const desktopUx = createDesktopUxController({
    Tray: FakeTray,
    Menu: { buildFromTemplate: items => items },
    nativeImage: { createEmpty: () => ({ isEmpty: () => true }) },
    globalShortcut: {
      register: (k, fn) => { registeredKeys.set(k, fn); return true; },
      unregister: k => { registeredKeys.delete(k); },
    },
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    getMainWindow: () => win,
    getSettings: () => settings,
    sendToRenderer: (ch, payload) => rendererEvents.push({ ch, payload }),
    onPortraitFitRestore: () => { portraitRestoreCalls += 1; },
    isEnabled: () => lifecycle.isEnabled('stealth_desk'),
  });

  lifecycle = createModuleLifecycle({
    getSettings: () => settings,
    getDesktopUx: () => desktopUx,
  });

  lifecycle.startDeferred();
  assert.equal(trayCreateCount, 1);
  assert.equal(desktopUx.setOpacity(0.35).opacity, 0.35);
  assert.equal(winState.opacity, 0.35);
  assert.equal(desktopUx.fitPortraitWindow({ videoWidth: 720, videoHeight: 1280 }).fitted, true);
  assert.equal(desktopUx.setMousePassthrough(true).enabled, true);
  assert.equal(winState.ignoreMouse, true);
  rendererEvents.length = 0;

  // Disable stealth_desk -> must restore opacity=1, portrait fit, passthrough=false + notify, destroy tray & unregister shortcut
  settings = { ...settings, disabled_modules: ['stealth_desk'] };
  const res = lifecycle.sync([], ['stealth_desk']);
  assert.deepEqual(res.actions, ['stop:stealth_desk']);
  assert.equal(winState.opacity, 1, 'opacity must be restored to 1');
  assert.equal(desktopUx.getOpacity().opacity, 1);
  assert.equal(winState.ignoreMouse, false, 'mouse passthrough must be disabled');
  assert.equal(desktopUx.getMousePassthrough().enabled, false);
  assert.equal(portraitRestoreCalls, 1, 'restorePortraitWindow must be called');
  assert.equal(desktopUx.getPortraitFit().fitted, false);
  assert.equal(trayDestroyed, true, 'tray must be destroyed');
  assert.equal(registeredKeys.size, 0, 'passthrough global shortcut must be unregistered');
  assert.ok(
    rendererEvents.some(e => e.ch === 'mouse-passthrough-state' && e.payload?.enabled === false),
    'must notify renderer that passthrough is off',
  );
  assert.ok(
    rendererEvents.some(e => e.ch === 'window-opacity-changed' && e.payload?.opacity === 1),
    'must notify renderer that opacity is restored to 1',
  );

  // Closing window while stealth_desk is disabled MUST NOT revive tray even if tray_enabled=true
  let prevented = false;
  const handled = desktopUx.handleWindowClose({ preventDefault: () => { prevented = true; } });
  assert.equal(handled, false);
  assert.equal(prevented, false);
  assert.equal(trayCreateCount, 1, 'tray must NOT be re-created on window close');

  // Verify main.js guards window close and all stealth_desk IPCs
  const mainSource = fs.readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');
  assert.match(mainSource, /mainWindow\.on\('close',\s*event => \{\s*if \(!isStealthDeskDisabled\(\)\) desktopUx\.handleWindowClose\(event\);/);
  for (const ch of ['set-window-opacity', 'set-mouse-passthrough', 'toggle-mouse-passthrough', 'set-mouse-passthrough-key', 'fit-portrait-window', 'hide-to-tray', 'set-boss-key', 'set-stealth-mode']) {
    const idx = mainSource.indexOf(`ipcMain.handle('${ch}'`);
    assert.ok(idx !== -1, `IPC ${ch} should exist in main.js`);
    const snippet = mainSource.slice(idx, idx + 320);
    assert.ok(snippet.includes('isStealthDeskDisabled()'), `IPC ${ch} must check isStealthDeskDisabled()`);
  }

  // Verify getMediaSources locks to primary hongguo when multi_sources is disabled
  const { getMediaSources } = require('./media-sources');
  const fullSources = getMediaSources({
    builtin_sources: { xifan: true, hema: true, reelshort: true },
    custom_sources: [{ id: 'c1', name: 'Test', enabled: true }],
    disabled_modules: [],
  });
  assert.ok(fullSources.length > 1);
  const lockedSources = getMediaSources({
    builtin_sources: { xifan: true, hema: true, reelshort: true },
    custom_sources: [{ id: 'c1', name: 'Test', enabled: true }],
    disabled_modules: ['multi_sources'],
  });
  assert.deepEqual(lockedSources, [{ id: 'hongguo', label: '红果' }]);
});

test('api5 concurrency limiter caps concurrent in-flight requests', async () => {
  const { API5_MAX_CONCURRENCY, createConcurrencyLimiter } = require('./hongguo-new-dramas');
  assert.ok(API5_MAX_CONCURRENCY >= 12 && API5_MAX_CONCURRENCY <= 16);
  const limiter = createConcurrencyLimiter(4);
  let active = 0;
  let maxSeen = 0;
  await Promise.all(Array.from({ length: 20 }, (_, idx) => limiter.run(async () => {
    active += 1;
    if (active > maxSeen) maxSeen = active;
    await new Promise(resolve => setTimeout(resolve, 4));
    active -= 1;
    return idx;
  })));
  assert.equal(maxSeen, 4);
  assert.equal(limiter.activeCount, 0);
  assert.equal(limiter.pendingCount, 0);
});
