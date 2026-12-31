const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  clampOpacity,
  computePortraitFitBounds,
  parsePngDataUrl,
  createDesktopUxController,
} = require('./desktop-ux');

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

test('clampOpacity enforces [0.25, 1] range and handles invalid inputs', () => {
  assert.equal(clampOpacity(0.1), 0.25);
  assert.equal(clampOpacity(0.666), 0.67);
  assert.equal(clampOpacity(1.5), 1);
  assert.equal(clampOpacity('not-a-number'), 1);
});

test('computePortraitFitBounds calculates centered portrait dimensions inside workArea', () => {
  const bounds = computePortraitFitBounds(
    { x: 100, y: 100, width: 1200, height: 800 },
    { x: 0, y: 0, width: 1440, height: 900 },
    720,
    1280,
  );
  assert.ok(bounds.width >= 360 && bounds.width <= 600);
  assert.ok(bounds.height >= 520 && bounds.height <= 900);
  assert.ok(bounds.x >= 0 && bounds.y >= 0);
  assert.throws(() => computePortraitFitBounds({}, {}, 0, 1280), /视频画面尺寸尚未就绪/);
});

test('parsePngDataUrl validates PNG header and rejects non-PNG data', () => {
  const buf = parsePngDataUrl(SAMPLE_PNG_DATA_URL);
  assert.equal(buf[0], 0x89);
  assert.equal(buf[1], 0x50);
  assert.throws(() => parsePngDataUrl('data:image/jpeg;base64,AAAA'), /仅支持 PNG/);
  assert.throws(() => parsePngDataUrl('data:image/png;base64,SGVsbG8gd29ybGQ='), /有效的 PNG/);
});

test('desktop-ux controller manages opacity, passthrough, tray, keep-awake, portrait fit, and screenshot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-desktop-ux-'));
  const events = [];
  const winState = {
    opacity: 1,
    ignoreMouse: false,
    alwaysOnTop: false,
    hidden: false,
    bounds: { x: 200, y: 120, width: 1100, height: 760 },
  };
  const win = {
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    isMinimized: () => false,
    setOpacity: v => { winState.opacity = v; },
    setIgnoreMouseEvents: v => { winState.ignoreMouse = v; },
    setAlwaysOnTop: v => { winState.alwaysOnTop = v; },
    getBounds: () => ({ ...winState.bounds }),
    setMinimumSize: () => {},
    setBounds: b => { winState.bounds = { ...b }; },
    hide: () => { winState.hidden = true; },
    show: () => { winState.hidden = false; },
    focus: () => {},
  };
  let trayDestroyed = false;
  class FakeTray {
    setToolTip() {}
    on() {}
    setContextMenu(m) { this.menu = m; }
    isDestroyed() { return trayDestroyed; }
    destroy() { trayDestroyed = true; }
  }
  const activeBlockers = new Set();
  const registeredKeys = new Map();
  let settings = { tray_enabled: false, mouse_passthrough_key: 'CommandOrControl+Shift+T' };

  const ctrl = createDesktopUxController({
    app: { getPath: () => tmpDir },
    Tray: FakeTray,
    Menu: { buildFromTemplate: items => items },
    nativeImage: { createEmpty: () => ({ isEmpty: () => true }) },
    powerSaveBlocker: {
      start: () => { activeBlockers.add(42); return 42; },
      isStarted: id => activeBlockers.has(id),
      stop: id => activeBlockers.delete(id),
    },
    globalShortcut: {
      register: (k, fn) => { registeredKeys.set(k, fn); return true; },
      unregister: k => { registeredKeys.delete(k); },
    },
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    getMainWindow: () => win,
    getSettings: () => settings,
    saveSettingsPatch: patch => { settings = { ...settings, ...patch }; },
    sendToRenderer: (ch, payload) => events.push({ ch, payload }),
  });

  try {
    const op = ctrl.setOpacity(0.5);
    assert.equal(op.opacity, 0.5);
    assert.equal(winState.opacity, 0.5);

    const ptOn = ctrl.setMousePassthrough(true);
    assert.equal(ptOn.enabled, true);
    assert.equal(winState.ignoreMouse, true);
    assert.equal(winState.alwaysOnTop, true);
    assert.ok(registeredKeys.has('CommandOrControl+Shift+T'));

    // Triggering global shortcut toggles passthrough back off and restores alwaysOnTop
    registeredKeys.get('CommandOrControl+Shift+T')();
    assert.equal(winState.ignoreMouse, false);
    assert.equal(winState.alwaysOnTop, false);
    assert.equal(ctrl.getMousePassthrough().enabled, false);

    const keyRes = ctrl.setMousePassthroughKey('Alt+Shift+P');
    assert.equal(keyRes.success, true);
    assert.equal(keyRes.key, 'Alt+Shift+P');
    assert.equal(settings.mouse_passthrough_key, 'Alt+Shift+P');

    assert.equal(ctrl.setKeepAwake(true).active, true);
    assert.equal(activeBlockers.has(42), true);
    assert.equal(ctrl.setKeepAwake(false).active, false);
    assert.equal(activeBlockers.has(42), false);

    const origBounds = { ...winState.bounds };
    const fit = ctrl.fitPortraitWindow({ videoWidth: 1080, videoHeight: 1920 });
    assert.equal(fit.success, true);
    assert.equal(fit.fitted, true);
    assert.ok(winState.bounds.width < winState.bounds.height);
    assert.equal(ctrl.getPortraitFit().fitted, true);

    // Clicking portrait-fit again restores original wide window bounds
    const restored = ctrl.fitPortraitWindow({ restore: true });
    assert.equal(restored.success, true);
    assert.equal(restored.fitted, false);
    assert.deepEqual(winState.bounds, origBounds);
    assert.equal(ctrl.getPortraitFit().fitted, false);

    const shot = await ctrl.saveVideoScreenshot({
      dataUrl: SAMPLE_PNG_DATA_URL,
      seriesTitle: '测试/短剧:01',
      vidIndex: 5,
    });
    const shot2 = await ctrl.saveVideoScreenshot({
      dataUrl: SAMPLE_PNG_DATA_URL,
      seriesTitle: '测试/短剧:01',
      vidIndex: 5,
    });
    assert.equal(shot.success, true);
    assert.equal(shot2.success, true);
    assert.notEqual(shot.fileName, shot2.fileName);
    assert.ok(shot.fileName.includes('第5集'));
    assert.ok(fs.existsSync(shot.filePath));
    assert.ok(fs.existsSync(shot2.filePath));
    assert.equal(events.some(e => e.ch === 'window-opacity-changed'), true);
    assert.equal(events.some(e => e.ch === 'mouse-passthrough-state'), true);
    assert.equal(events.some(e => e.ch === 'portrait-fit-state'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('desktop-ux refuses mouse passthrough lockout and rolls back failed shortcut change', () => {
  const win = {
    isDestroyed: () => false,
    isAlwaysOnTop: () => false,
    setAlwaysOnTop: () => {},
    setIgnoreMouseEvents: () => {},
  };
  let allowRegister = false;
  const registered = new Set();
  const ctrl = createDesktopUxController({
    Tray: null,
    nativeImage: null,
    globalShortcut: {
      register: key => {
        if (!allowRegister && key === 'Bad+Key') return false;
        if (!allowRegister && key === 'CommandOrControl+Shift+T') return false;
        registered.add(key);
        return true;
      },
      unregister: key => { registered.delete(key); },
    },
    getMainWindow: () => win,
    getSettings: () => ({ tray_enabled: false, mouse_passthrough_key: 'CommandOrControl+Shift+T' }),
    iconPath: '/nonexistent/icon.png',
  });
  // Neither shortcut nor tray available -> must refuse passthrough
  const blocked = ctrl.setMousePassthrough(true);
  assert.equal(blocked.success, false);
  assert.equal(ctrl.getMousePassthrough().enabled, false);

  // Register valid key, then fail changing to Bad+Key -> old key must remain registered
  allowRegister = true;
  assert.equal(ctrl.setMousePassthroughKey('Alt+Shift+T').success, true);
  assert.ok(registered.has('Alt+Shift+T'));
  allowRegister = false;
  const failed = ctrl.setMousePassthroughKey('Bad+Key');
  assert.equal(failed.success, false);
  assert.ok(registered.has('Alt+Shift+T'));
  assert.equal(ctrl.getMousePassthrough().key, 'Alt+Shift+T');

  // Single key without modifier and boss-key conflict must be rejected
  assert.equal(ctrl.setMousePassthroughKey('T').success, false);
  assert.equal(ctrl.setMousePassthroughKey('Space').success, false);
  let bossRestored = 0;
  const ctrl2 = createDesktopUxController({
    Tray: null,
    nativeImage: null,
    globalShortcut: {
      register: key => { registered.add(key); return true; },
      unregister: key => { registered.delete(key); },
    },
    getMainWindow: () => win,
    getSettings: () => ({ tray_enabled: true, mouse_passthrough_key: '' }),
    onBeforeShow: () => { bossRestored++; },
    getConflictingShortcut: () => 'Control+Shift+H',
    iconPath: '/nonexistent/icon.png',
  });
  ctrl2.start();
  assert.equal(ctrl2.getMousePassthrough().key, '');
  assert.equal(ctrl2.setMousePassthroughKey('Control+Shift+H').success, false);
  // Tray unavailable -> hideToTray must fail instead of hiding window unreachable
  assert.equal(ctrl2.hideToTray().success, false);
  ctrl2.showMainWindow();
  assert.equal(bossRestored, 1);
});

test('disabling mouse passthrough shortcut unregisters it and exits passthrough when tray is unavailable', () => {
  const registered = new Set();
  const win = {
    isDestroyed: () => false,
    isAlwaysOnTop: () => false,
    setAlwaysOnTop: () => {},
    setIgnoreMouseEvents: () => {},
  };
  let savedSettings = { tray_enabled: false, mouse_passthrough_key: 'Alt+Shift+T' };
  const ctrl = createDesktopUxController({
    Tray: null,
    nativeImage: null,
    globalShortcut: {
      register: key => { registered.add(key); return true; },
      unregister: key => { registered.delete(key); },
    },
    getMainWindow: () => win,
    getSettings: () => savedSettings,
    saveSettingsPatch: patch => { savedSettings = { ...savedSettings, ...patch }; },
    iconPath: '/nonexistent/icon.png',
  });
  ctrl.start();
  assert.ok(registered.has('Alt+Shift+T'));
  assert.equal(ctrl.setMousePassthrough(true).success, true);
  assert.equal(ctrl.getMousePassthrough().enabled, true);

  const disabled = ctrl.setMousePassthroughKey('');
  assert.equal(disabled.success, true);
  assert.equal(disabled.key, '');
  assert.equal(disabled.shortcutRegistered, false);
  assert.equal(registered.size, 0);
  assert.equal(savedSettings.mouse_passthrough_key, '');
  assert.equal(ctrl.getMousePassthrough().enabled, false);
});
