const DEFAULT_INITIAL_WIDTH = 1680;
const DEFAULT_INITIAL_HEIGHT = 1040;
const INITIAL_WINDOW_MARGIN = 8;
const WINDOW_STATE_SCHEMA_VERSION = 2;

// Keep the complete window inside the current display, including after unplugging a monitor.
function fitInitialWindowBounds(workArea) {
  const marginX = workArea.width >= 960 ? INITIAL_WINDOW_MARGIN : 0;
  const marginY = workArea.height >= 640 ? INITIAL_WINDOW_MARGIN : 0;
  const width = Math.max(1, Math.min(DEFAULT_INITIAL_WIDTH, workArea.width - marginX * 2));
  const height = Math.max(1, Math.min(DEFAULT_INITIAL_HEIGHT, workArea.height - marginY * 2));
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  };
}
function fitWindowBounds(mode, current, workArea, previous) {
  if (!['portrait', 'landscape'].includes(mode)) throw new Error('Invalid window layout');
  const height = Math.min(mode === 'portrait' ? (previous?.height || 940) : (previous?.height || DEFAULT_INITIAL_HEIGHT), workArea.height);
  const width = Math.min(mode === 'portrait' ? (previous?.width || Math.min(620, Math.round(height * 0.74))) : (previous?.width || DEFAULT_INITIAL_WIDTH), workArea.width);
  const origin = mode === 'landscape' && previous ? previous : {
    x: Math.round(current.x + (current.width - width) / 2),
    y: Math.round(current.y + (current.height - height) / 2),
  };
  return {
    x: Math.max(workArea.x, Math.min(origin.x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(origin.y, workArea.y + workArea.height - height)),
    width, height,
  };
}
function fitImmersiveBounds(workArea) {
  return fitInitialWindowBounds(workArea);
}
// Window resizing changes available space, never the user's chosen text size.
function getWindowScale(value = 1) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(2, Math.max(0.5, value)) : 1;
}
function saveWindowZoom(store, direction) {
  if (!['in', 'out', 'reset'].includes(direction)) throw new Error('Invalid zoom direction');
  const settings = store.getSettings() || {};
  const current = getWindowScale(settings.ui_zoom);
  const next = direction === 'reset' ? 1 : Math.round((current + (direction === 'in' ? 0.1 : -0.1)) * 10) / 10;
  store.saveSettings({ ...settings, ui_zoom: getWindowScale(next) });
}
const validBounds = bounds => bounds && ['x', 'y', 'width', 'height'].every(key =>
  Number.isSafeInteger(bounds[key]) && Math.abs(bounds[key]) <= 2147483647)
  && bounds.width > 0 && bounds.height > 0;

function restoreMainWindowBounds(store, screen) {
  try {
    const saved = store.getSettings()?.main_window_state;
    if (!validBounds(saved?.bounds) || saved?.schemaVersion !== WINDOW_STATE_SCHEMA_VERSION) return {};
    const display = screen.getAllDisplays().find(item => item.id === saved.displayId) || screen.getPrimaryDisplay();
    if (!display) return {};
    const layout = ['portrait', 'landscape'].includes(saved.layout) ? saved.layout : 'landscape';
    const bounds = fitWindowBounds(layout, saved.bounds, display.workArea, {
      width: saved.bounds.width, height: saved.bounds.height,
      x: saved.bounds.x, y: saved.bounds.y,
    });
    return { layout, ...bounds,
      minWidth: Math.min(layout === 'portrait' ? 420 : 900, bounds.width),
      minHeight: Math.min(layout === 'portrait' ? 560 : 620, bounds.height),
    };
  } catch (_) { return {}; }
}

function rememberMainWindowBounds(win, { store, screen, isNormal, getLayout }) {
  let lastNormal = null;
  let enteringFullScreen = false;
  let persistTimer = null;
  const capture = () => {
    if (win.isDestroyed() || enteringFullScreen || !isNormal()
      || win.isFullScreen?.() || win.isMinimized?.() || win.isVisible?.() === false) return;
    // macOS emits intermediate resize events before maximize; its final normal bounds undo those frames.
    const bounds = win.isMaximized?.() ? win.getNormalBounds?.() : win.getBounds?.();
    if (!validBounds(bounds)) return;
    const display = screen.getDisplayMatching(bounds);
    if (!Number.isSafeInteger(display.id)) return;
    lastNormal = {
      schemaVersion: WINDOW_STATE_SCHEMA_VERSION,
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      displayId: display.id,
      layout: getLayout?.() || 'landscape',
    };
  };
  const persist = () => {
    if (!lastNormal) return;
    try {
      const settings = store.getSettings();
      if (JSON.stringify(settings.main_window_state) !== JSON.stringify(lastNormal)) {
        store.saveSettings({ ...settings, main_window_state: lastNormal });
      }
    } catch (_) { /* The store reports storage errors; window memory must not block closing. */ }
  };
  const schedulePersist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      capture();
      persist();
    }, 500);
  };
  capture();
  win.on('move', () => { capture(); schedulePersist(); });
  win.on('resize', () => { capture(); schedulePersist(); });
  win.on('maximize', () => { capture(); schedulePersist(); });
  win.on('will-enter-full-screen', () => { capture(); enteringFullScreen = true; });
  win.on('leave-full-screen', () => { enteringFullScreen = false; capture(); schedulePersist(); });
  win.on('close', () => {
    clearTimeout(persistTimer);
    persistTimer = null;
    capture();
    persist();
  });
}

module.exports = { DEFAULT_INITIAL_WIDTH, DEFAULT_INITIAL_HEIGHT, fitInitialWindowBounds, fitWindowBounds, fitImmersiveBounds, getWindowScale, saveWindowZoom, restoreMainWindowBounds, rememberMainWindowBounds };
