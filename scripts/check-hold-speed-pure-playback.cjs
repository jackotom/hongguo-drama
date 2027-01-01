// Regression test for hold-Space pure 2x playback: hides progress bar/menus and shows upper-center translucent 2x badge.
const i18nStub = { t: require('../src/i18n/translator.mjs').formatMessage, useLanguage() {}, getLanguage: () => 'zh-CN' };
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const { mount } = require('./check-player-resume.cjs');

const videoEnhancementStub = {
  __esModule: true, default: () => null, VideoEnhancementControls: () => null,
  useVideoEnhancement: () => ({ mode: 'original', strength: 50, update() {}, status: {}, setStatus() {} }),
};
const qualityOptions = require('../src/native/quality-options.json');
const qualityModel = {
  ONLINE_QUALITY_OPTIONS: qualityOptions,
  DOWNLOAD_QUALITY_OPTIONS: qualityOptions.filter(value => value !== 'compat'),
  normalizeOnlineQuality: value => qualityOptions.includes(value) ? value : 'auto',
  normalizeSavedDownloadQuality: value => qualityOptions.includes(value) ? value : 'auto',
  sourceQuality: value => value === 'compat' ? 'auto' : value,
  onlineQualityLabel: value => value.toUpperCase(),
  downloadQualityLabel: value => value.toUpperCase(),
};

function mountControls() {
  const shortcutModule = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, '../src/shortcuts.js'), 'utf8'), { loader: 'js', format: 'cjs' }).code, { module: shortcutModule, exports: shortcutModule.exports });
  const displayModule = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, '../src/playerDisplay.mjs'), 'utf8'), { loader: 'js', format: 'cjs' }).code, { module: displayModule, exports: displayModule.exports });
  const source = transformSync(fs.readFileSync(path.join(__dirname, '../src/components/PlayerControls.jsx'), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;

  const slots = [], effects = [], cleanups = [], listeners = new Map(), documentListeners = new Map(), stageListeners = new Map(), windowListeners = new Map(), timers = new Map();
  let nextTimer = 0, now = 0, needsRender = false, cursor = 0, tree;
  class TestDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const advance = (ms = 1000) => {
    const until = now + ms;
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].fn();
    }
    now = until;
  };
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(slots[i], next)) needsRender = true; slots[i] = next; }]; },
    useRef: value => { const i = cursor++; return slots[i] ||= { current: value }; },
    useEffect: (fn, deps) => { const i = cursor++; if (!slots[i] || deps.some((v, j) => v !== slots[i][j])) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };
  const media = {
    paused: false, ended: false, currentTime: 10, duration: 100, muted: false, volume: 0.8,
    play: async () => { media.paused = false; listeners.get('play')?.(); },
    pause: () => { media.paused = true; listeners.get('pause')?.(); },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
  };
  const document = {
    activeElement: null, fullscreenElement: null,
    addEventListener: (name, fn) => documentListeners.set(name, fn),
    removeEventListener: (name, fn) => { if (documentListeners.get(name) === fn) documentListeners.delete(name); },
  };
  const stage = {
    ownerDocument: document,
    addEventListener: (name, fn) => stageListeners.set(name, fn),
    removeEventListener: name => stageListeners.delete(name),
  };
  const windowObj = {
    addEventListener: (name, fn) => windowListeners.set(name, fn),
    removeEventListener: name => windowListeners.delete(name),
  };
  document.defaultView = windowObj;
  const props = {
    videoRef: { current: media }, stageRef: { current: stage }, source: 'one', available: true,
    rate: 1, autoContinue: true, holdSpeedActive: false, episodes: [{ vid_index: 1 }, { vid_index: 2 }], currentIndex: 1,
    onRateChange() {}, onError() {}, onEpisodeChange() {},
  };
  const context = {
    module: { exports: {} }, document, Date: TestDate, window: windowObj,
    setTimeout: (fn, delay) => { timers.set(++nextTimer, { fn, at: now + delay }); return nextTimer; },
    clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => { timers.set(++nextTimer, { fn, at: now + delay }); return nextTimer; },
    clearInterval: id => timers.delete(id),
    require: name => name === '../i18n' ? i18nStub
      : name === 'react' ? react
      : name === '../shortcuts' ? shortcutModule.exports
      : name === '../playerDisplay.mjs' ? displayModule.exports
      : name === './qualityModel.mjs' ? qualityModel
      : name === './playerHelpers.mjs' ? { SERIES_SKIP_SECONDS_MAX: 600, normalizeSeriesSkipSettings: v => v }
      : name === './VideoEnhancement' ? videoEnhancementStub : name === './SeasonSwitcher' ? { __esModule: true, default: () => null } : {},
  };
  context.exports = context.module.exports;
  vm.runInNewContext(source, context);
  const nodes = () => { const out = []; const visit = n => { if (!n || typeof n !== 'object') return; out.push(n); n.children?.forEach(visit); }; visit(tree); return out; };
  const find = label => nodes().find(n => n.props['aria-label'] === label);
  const render = () => {
    do {
      needsRender = false; cursor = 0; tree = context.module.exports.default(props);
      for (const node of nodes()) if (node.props.ref) node.props.ref.current = { contains: () => false, focus() {}, querySelector: () => null };
      effects.splice(0).forEach(fn => fn());
    } while (needsRender);
  };
  const hidden = () => tree.props.className.includes('controls-hidden');
  render();
  return { props, media, stageListeners, windowListeners, render, advance, find, hidden, cleanup: () => cleanups.forEach(fn => fn?.()) };
}

(async () => {
  // 1. Player integration: holding Space activates pure 2x badge without top-right rateNotice.
  const holdSignals = [];
  const ui = mount({ local: true, props: { onHoldSpeedChange: value => holdSignals.push(value) } });
  try {
    await ui.flush(); ui.metadata(); ui.render();
    const controls = () => ui.find(node => node.props.videoRef && node.props.onRateChange);
    const badge = () => ui.find(node => node.props.className === 'player-hold-speed-badge');
    const rateNotice = () => ui.find(node => node.props.className === 'player-rate-notice');
    const focused = { tagName: 'VIDEO', closest: () => null };

    controls().props.onRateChange(1.25); ui.render();
    assert.ok(rateNotice(), 'normal speed change still displays top-right rateNotice');
    assert.equal(badge(), undefined, 'normal speed change must not show hold-speed badge');

    ui.dispatchKey('keydown', { key: ' ', code: 'Space', target: focused });
    const holdTimer = [...ui.timers].find(([, timer]) => timer.delay === 300);
    assert.ok(holdTimer, 'holding Space arms 300ms temporary 2x timer');
    ui.timers.delete(holdTimer[0]);
    holdTimer[1].fn();
    ui.render();

    assert.equal(ui.media.playbackRate, 2);
    assert.equal(controls().props.holdSpeedActive, true, 'Player passes holdSpeedActive=true to PlayerControls');
    assert.equal(holdSignals.at(-1), true, 'Player notifies parent (e.g. ImmersiveFeed) of active hold-speed');
    assert.ok(badge(), 'upper-center hold-speed badge must be rendered');
    assert.equal(badge().props['aria-label'], '2 倍速播放中');
    assert.equal(rateNotice(), undefined, 'top-right rateNotice must be hidden while hold-speed badge is active');

    // Releasing Space restores speed, hides badge, and clears holdSpeedActive.
    ui.dispatchKey('keyup', { key: ' ', code: 'Space', target: focused });
    ui.render();
    assert.equal(ui.media.playbackRate, 1.25);
    assert.equal(controls().props.holdSpeedActive, false);
    assert.equal(holdSignals.at(-1), false);
    assert.equal(badge(), undefined, 'releasing Space must remove hold-speed badge');

    // Blur while holding Space also clears badge and restores speed.
    ui.dispatchKey('keydown', { key: ' ', code: 'Space', target: focused });
    const holdTimer2 = [...ui.timers].find(([, timer]) => timer.delay === 300);
    ui.timers.delete(holdTimer2[0]);
    holdTimer2[1].fn();
    ui.render();
    assert.ok(badge());
    ui.events.get('blur')();
    ui.render();
    assert.equal(badge(), undefined, 'window blur must clear hold-speed badge');
    assert.equal(controls().props.holdSpeedActive, false);
    assert.equal(ui.media.playbackRate, 1.25);

    // Cross-episode continuity: holding Space across auto-next episode switch preserves 2x, badge, and pure playback.
    ui.dispatchKey('keydown', { key: ' ', code: 'Space', target: focused });
    const holdTimer3 = [...ui.timers].find(([, timer]) => timer.delay === 300);
    ui.timers.delete(holdTimer3[0]);
    holdTimer3[1].fn();
    ui.render();
    assert.equal(ui.media.playbackRate, 2);
    assert.ok(badge());
    assert.equal(controls().props.holdSpeedActive, true);

    ui.find(node => node.type === 'video').props.onEnded();
    await ui.flush();
    // Simulate browser resetting playbackRate during source handoff before metadata.
    ui.media.playbackRate = 1;
    ui.media.defaultPlaybackRate = 1;
    ui.find(node => node.type === 'video').props.onRateChange({ currentTarget: ui.media });
    ui.metadata();
    // Simulate a late transient ratechange after metadata while still holding Space.
    ui.media.playbackRate = 1;
    ui.find(node => node.type === 'video').props.onRateChange({ currentTarget: ui.media });
    ui.find(node => node.type === 'video').props.onPlaying({ currentTarget: ui.media });
    ui.render();

    assert.equal(controls().props.currentIndex, 2, 'auto-next must advance to episode 2 while holding Space');
    assert.equal(ui.media.playbackRate, 2, 'episode 2 must continue playing at 2x without releasing Space');
    assert.equal(ui.media.defaultPlaybackRate, 2, 'episode 2 defaultPlaybackRate must remain 2x while holding Space');
    assert.equal(controls().props.holdSpeedActive, true, 'holdSpeedActive must remain true across episode switch');
    assert.ok(badge(), 'upper-center 2x badge must stay visible on episode 2 while holding Space');

    // Releasing Space during episode 2 restores the original preferred rate (1.25x).
    ui.dispatchKey('keyup', { key: ' ', code: 'Space', target: focused });
    ui.render();
    assert.equal(ui.media.playbackRate, 1.25, 'releasing Space on episode 2 must restore original preferred speed');
    assert.equal(controls().props.holdSpeedActive, false);
    assert.equal(badge(), undefined);
  } finally {
    ui.unmount();
  }

  // 1b. Cross-episode continuity during online preparation (transient canPlay=false between episodes).
  let finishOnlineEp2;
  const onlineUi = mount({
    local: false,
    props: { target: { seriesId: 'A', vidIndex: 1, ts: 1 } },
    prepare: p => p.vidIndex === 2
      ? new Promise(resolve => { finishOnlineEp2 = resolve; })
      : { success: true, url: `hongguo-stream://ep-${p.vidIndex}` },
  });
  try {
    await onlineUi.flush(); onlineUi.metadata(); onlineUi.render();
    const controls = () => onlineUi.find(node => node.props.videoRef && node.props.onRateChange);
    const badge = () => onlineUi.find(node => node.props.className === 'player-hold-speed-badge');
    const focused = { tagName: 'VIDEO', closest: () => null };

    controls().props.onRateChange(1.5); onlineUi.render();
    onlineUi.dispatchKey('keydown', { key: ' ', code: 'Space', target: focused });
    const holdTimer = [...onlineUi.timers].find(([, timer]) => timer.delay === 300);
    onlineUi.timers.delete(holdTimer[0]);
    holdTimer[1].fn();
    onlineUi.render();
    assert.equal(onlineUi.media.playbackRate, 2);
    assert.ok(badge());

    // Episode 1 ends -> episode 2 starts preparing asynchronously.
    onlineUi.find(node => node.type === 'video').props.onEnded();
    await onlineUi.flush();
    assert.equal(typeof finishOnlineEp2, 'function', 'episode 2 should be preparing online');
    finishOnlineEp2({ success: true, url: 'hongguo-stream://ep-2' });
    await onlineUi.flush();
    onlineUi.metadata();
    onlineUi.find(node => node.type === 'video').props.onPlaying({ currentTarget: onlineUi.media });
    onlineUi.render();

    assert.equal(controls().props.currentIndex, 2);
    assert.equal(onlineUi.media.playbackRate, 2, 'online episode 2 must resume seamlessly at 2x');
    assert.equal(controls().props.holdSpeedActive, true);
    assert.ok(badge());

    onlineUi.dispatchKey('keyup', { key: ' ', code: 'Space', target: focused });
    onlineUi.render();
    assert.equal(onlineUi.media.playbackRate, 1.5, 'releasing Space after online episode handoff must restore 1.5x');
    assert.equal(controls().props.holdSpeedActive, false);
    assert.equal(badge(), undefined);
  } finally {
    onlineUi.unmount();
  }

  // 2. PlayerControls pure-playback hiding behavior during hold-Space 2x.
  const ctrl = mountControls();
  try {
    ctrl.advance(1000); ctrl.render();
    assert.equal(ctrl.hidden(), true, 'idle playing controls start hidden');

    // Pressing Space down does NOT flash controls while distinguishing tap vs hold.
    ctrl.windowListeners.get('keydown')?.({ type: 'keydown', key: ' ', code: 'Space', target: { closest: () => null } });
    ctrl.render();
    assert.equal(ctrl.hidden(), true, 'shared Space keydown must not flash hidden progress bar before hold threshold');

    // Revealing controls + opening options menu, then activating holdSpeedActive hides everything immediately.
    ctrl.stageListeners.get('pointermove')?.({ screenX: 20, screenY: 20, movementX: 20, movementY: 0 });
    ctrl.render();
    assert.equal(ctrl.hidden(), false, 'pointer movement reveals controls');
    ctrl.find('更多播放选项').props.onClick();
    ctrl.render();
    assert.ok(ctrl.find('播放选项'), 'options menu is open');

    ctrl.props.holdSpeedActive = true;
    ctrl.render();
    assert.equal(ctrl.hidden(), true, 'holdSpeedActive immediately hides progress bar and controls');
    assert.equal(ctrl.find('播放选项'), undefined, 'holdSpeedActive closes open options menu');

    // Pointer movement while holding Space must not reveal controls.
    ctrl.stageListeners.get('pointermove')?.({ screenX: 40, screenY: 20, movementX: 20, movementY: 0 });
    ctrl.render();
    assert.equal(ctrl.hidden(), true, 'pointer movement during hold-Space must keep pure playback hidden');

    // Releasing holdSpeedActive keeps controls cleanly hidden without flashing.
    ctrl.props.holdSpeedActive = false;
    ctrl.render();
    assert.equal(ctrl.hidden(), true, 'releasing hold-Space keeps controls hidden until user moves pointer or pauses');

    // Short-tap Space pause still reveals controls immediately even with autoContinue=true.
    ctrl.windowListeners.get('keydown')?.({ type: 'keydown', key: ' ', code: 'Space', target: { closest: () => null } });
    ctrl.media.pause();
    ctrl.render();
    assert.equal(ctrl.hidden(), false, 'short-tap Space pause reveals controls immediately');
  } finally {
    ctrl.cleanup();
  }

  // 3. CSS visual contract check for upper-center translucent 2x badge.
  const css = fs.readFileSync(path.join(__dirname, '../src/components/Player.css'), 'utf8');
  const badgeRule = css.match(/\.player-hold-speed-badge\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.match(badgeRule, /left:\s*50%;[\s\S]*transform:\s*translateX\(-50%\);[\s\S]*pointer-events:\s*none;/);
  assert.match(badgeRule, /background:\s*linear-gradient\([\s\S]*rgba\(/);
  assert.doesNotMatch(badgeRule, /backdrop-filter\s*:/, 'hold-speed badge must not use backdrop-filter so DirectComposition hardware video overlays / Auto HDR stay active');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*\.player-hold-speed-badge/);

  console.log('PASS hold-Space pure 2x playback: hidden progress bar/menus, no keydown flash, upper-center translucent 2x badge, release/blur restore');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
