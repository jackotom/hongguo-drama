const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_INITIAL_WIDTH, DEFAULT_INITIAL_HEIGHT, fitInitialWindowBounds, fitWindowBounds, fitImmersiveBounds, getWindowScale, saveWindowZoom } = require('../src/native/window-layout');
const screen = { x: 0, y: 25, width: 1440, height: 850 };
const current = { x: 100, y: 100, width: 1100, height: 750 };
const portrait = fitWindowBounds('portrait', current, screen);
assert(portrait.height > portrait.width);
assert.equal(portrait.width, 620);
assert(portrait.y >= screen.y && portrait.y + portrait.height <= 875);
assert.deepEqual(fitWindowBounds('landscape', current, screen, current), current);
const secondary = { x: -1024, y: 0, width: 1024, height: 700 };
const moved = fitWindowBounds('landscape', portrait, secondary, current);
assert(moved.x >= -1024 && moved.x + moved.width <= 0);
assert(moved.height <= 700);
const small = fitWindowBounds('portrait', current, { x: 0, y: 0, width: 800, height: 600 });
assert(small.width < small.height && small.height <= 600);
assert.deepEqual(fitImmersiveBounds(screen), { x: 8, y: 33, width: 1424, height: 834 }, '1440x850 display fills work area with clean 8px margin');
assert.deepEqual(
  fitInitialWindowBounds({ x: 0, y: 25, width: 1920, height: 1055 }),
  { x: 120, y: 33, width: DEFAULT_INITIAL_WIDTH, height: 1039 },
  'large displays open centered filling up to 1680x1040',
);
assert.deepEqual(
  fitImmersiveBounds({ x: 0, y: 25, width: 1920, height: 1055 }),
  fitInitialWindowBounds({ x: 0, y: 25, width: 1920, height: 1055 }),
  'immersive layout matches first-launch initial window size',
);
for (const workArea of [
  { x: 0, y: 0, width: 600, height: 600 },
  { x: -800, y: 25, width: 600, height: 600 },
  { x: 50, y: -400, width: 800, height: 300 },
  { x: 10, y: 25, width: 320, height: 200 },
  { x: -160, y: -90, width: 160, height: 90 },
  { x: 0, y: 0, width: 1, height: 1 },
]) {
  const bounds = fitImmersiveBounds(workArea);
  const label = `immersive ${workArea.width}x${workArea.height} at ${workArea.x},${workArea.y}`;
  assert(bounds.width > 0 && bounds.width <= workArea.width, `${label}: width stays inside work area`);
  assert(bounds.height > 0 && bounds.height <= workArea.height, `${label}: height stays inside work area`);
  assert(bounds.x >= workArea.x && bounds.x + bounds.width <= workArea.x + workArea.width, `${label}: horizontal edges stay inside work area`);
  assert(bounds.y >= workArea.y && bounds.y + bounds.height <= workArea.y + workArea.height, `${label}: vertical edges stay inside work area`);
}
assert.throws(() => fitWindowBounds('invalid', current, screen), /Invalid/);
assert.equal(getWindowScale(), 1, 'default font size is independent of window width');
assert.equal(getWindowScale(0.8), 0.8, 'only the user preference controls zoom');
for (const invalid of [undefined, null, '0.8', NaN, Infinity]) assert.equal(getWindowScale(invalid), 1);
assert.equal(getWindowScale(0.1), 0.5);
assert.equal(getWindowScale(10), 2);
let saved = { download_quality: '720p', custom_sources: [{ id: 'kept' }] };
const store = { getSettings: () => saved, saveSettings: value => { saved = value; } };
saveWindowZoom(store, 'out');
assert.equal(saved.ui_zoom, 0.9);
assert.equal(saved.download_quality, '720p');
assert.deepEqual(saved.custom_sources, [{ id: 'kept' }]);
assert.equal(getWindowScale(store.getSettings().ui_zoom), 0.9, 'new window restores the saved preference');
saved = { ...saved, max_concurrent: 4 };
saveWindowZoom(store, 'in');
assert.equal(saved.ui_zoom, 1);
assert.equal(saved.max_concurrent, 4, 'zoom merges the latest options');
saveWindowZoom(store, 'out');
saveWindowZoom(store, 'reset');
assert.equal(saved.ui_zoom, 1);
const beforeFailure = saved;
assert.throws(() => saveWindowZoom({ ...store, saveSettings() { throw Error('disk full'); } }, 'out'), /disk full/);
assert.equal(saved, beforeFailure, 'failed zoom save does not mutate existing settings');
assert.throws(() => saveWindowZoom(store, 'invalid'), /Invalid/);
const mainSource = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const setWindowLayout = mainSource.slice(mainSource.indexOf("ipcMain.handle('set-window-layout'"), mainSource.indexOf('// ===== 窗口创建 ====='));
assert.match(setWindowLayout, /if \(mode === 'immersive' && \(win\.isFullScreen\(\) \|\| win\.isMaximized\(\)\)\)\s*\{[\s\S]*?episodePanel\.close\(\);[\s\S]*?windowLayout = targetMode;[\s\S]*?return \{ success: true, mode: targetMode \};[\s\S]*?\}/,
  'switching to immersive feed while fullscreen or maximized must keep fullscreen/maximized active');
assert.match(setWindowLayout, /suppressLayoutMemory\(\);\s*win\.setBounds\(bounds\)/,
  'programmatic layout bounds must suppress asynchronous resize memory');
assert.match(mainSource, /Date\.now\(\) >= layoutMemorySuppressedUntil/,
  'window memory eligibility must honor the layout suppression window');
console.log('PASS window layout: portrait, round trip, moved display, small display, invalid mode');
console.log('PASS immersive bounds: normal layout, 600x600, short/narrow/tiny displays and offset origins');
console.log('PASS font size uses only the saved user zoom preference');
console.log('PASS user zoom: activation, resize/fullscreen, layout, reload, latest-setting merge, bounds, reset and save failure');

const postcss = require('postcss');
const sourceRoot = path.join(__dirname, '../src');
for (const file of fs.readdirSync(sourceRoot, { recursive: true }).filter(file => file.endsWith('.css'))) {
  const css = postcss.parse(fs.readFileSync(path.join(sourceRoot, file), 'utf8'));
  const declarations = [];
  css.walkDecls(/^(font|font-size)$/, declaration => declarations.push(declaration));
  declarations.forEach(declaration => {
    assert(!/\b[\d.]+(?:[sld]?v[whib]|[sld]?vmin|[sld]?vmax|cq[whib]|cqmin|cqmax)\b/.test(declaration.value), `${file}: font size must not follow viewport dimensions`);
    for (let parent = declaration.parent; parent; parent = parent.parent) {
      assert(!(parent.type === 'atrule' && parent.name === 'media' && /(?:width|height|orientation)/.test(parent.params)), `${file}: responsive layout must preserve font size`);
    }
  });
}
console.log('PASS responsive CSS preserves font sizes across window dimensions');

// Appearance preferences use the same local profile as the existing theme.
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const memory = new Map();
let failStorage = false;
const dataset = {};
const appearance = { module: { exports: {} }, window: { localStorage: {
  getItem: key => memory.get(key) ?? null,
  setItem(key, value) { if (failStorage) throw Error('disk full'); memory.set(key, value); },
} }, document: { documentElement: { dataset } } };
vm.runInNewContext(transformSync(fs.readFileSync(path.join(sourceRoot, 'theme.js'), 'utf8'), { format: 'cjs' }).code, appearance);
const { getPosterSize, setPosterSize, initializePosterSize } = appearance.module.exports;
assert.equal(typeof getPosterSize, 'function', 'poster size preference is available');
assert.equal(getPosterSize(), 'standard');
initializePosterSize();
assert.equal(dataset.posterSize, 'standard');
for (const size of ['small', 'standard', 'large', 'extra-large']) {
  setPosterSize(size);
  assert.equal(getPosterSize(), size);
  assert.equal(dataset.posterSize, size);
}
assert.throws(() => setPosterSize('invalid'));
assert.equal(getPosterSize(), 'extra-large');
failStorage = true;
assert.throws(() => setPosterSize('small'), /disk full/);
assert.equal(dataset.posterSize, 'extra-large', 'failed persistence preserves visible size');
failStorage = false;
memory.set('hongguo-experience-preview:poster-size', 'invalid');
initializePosterSize();
assert.equal(dataset.posterSize, 'standard', 'invalid stored values fall back safely');
console.log('PASS poster size: presets, startup restore, invalid values and failed saves');
