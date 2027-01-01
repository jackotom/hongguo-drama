// Regression check: hide danmaku send inputs when danmaku is disabled and clear focus lock on auto-hide.
const i18nStub = { t: require('../src/i18n/translator.mjs').formatMessage, useLanguage() {}, getLanguage: () => 'zh-CN' };
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const videoEnhancementStub = {
  __esModule: true,
  default: () => null,
  VideoEnhancementControls: () => null,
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

function mountControls(initialProps = {}) {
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
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => {
        const next = typeof value === 'function' ? value(slots[i]) : value;
        if (!Object.is(slots[i], next)) needsRender = true;
        slots[i] = next;
      }];
    },
    useRef: value => { const i = cursor++; return slots[i] ||= { current: value }; },
    useEffect: (fn, deps) => {
      const i = cursor++;
      if (!slots[i] || deps.some((v, j) => v !== slots[i][j])) {
        slots[i] = deps;
        effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); });
      }
    },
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
    videoRef: { current: media },
    stageRef: { current: stage },
    source: 'one',
    available: true,
    rate: 1,
    episodes: [{ vid_index: 1 }],
    currentIndex: 1,
    onRateChange() {},
    onError() {},
    onEpisodeChange() {},
    onSendDanmaku: async () => true,
    ...initialProps,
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
      : name === './VideoEnhancement' ? videoEnhancementStub
      : name === './SeasonSwitcher' ? { __esModule: true, default: () => null }
      : name === './CommentDanmaku' ? { DanmakuSettings: () => null } : {},
  };
  context.exports = context.module.exports;
  vm.runInNewContext(source, context);
  const nodes = () => {
    const out = [];
    const visit = n => { if (!n || typeof n !== 'object') return; out.push(n); n.children?.forEach(visit); };
    visit(tree);
    return out;
  };
  const findByLabel = label => nodes().find(n => n.props['aria-label'] === label);
  const findByClass = cls => nodes().find(n => typeof n.props.className === 'string' && n.props.className.split(/\s+/).includes(cls));
  const render = () => {
    do {
      needsRender = false; cursor = 0; tree = context.module.exports.default(props);
      for (const node of nodes()) if (node.props.ref) node.props.ref.current = { contains: () => false, focus() {}, blur() {}, querySelector: () => null };
      effects.splice(0).forEach(fn => fn());
    } while (needsRender);
  };
  const hidden = () => tree.props.className.includes('controls-hidden');
  render();
  return { props, stageListeners, render, advance, findByLabel, findByClass, hidden, cleanup: () => cleanups.forEach(fn => fn?.()) };
}

(() => {
  const makeDanmaku = enabled => ({ enabled, supported: true, sourceKind: 'official', toggle() {} });
  const ctrl = mountControls({ danmaku: makeDanmaku(false) });
  try {
    // 1. Danmaku off: both inline bar input and options menu compose form are hidden.
    assert.equal(ctrl.findByClass('player-bar-danmaku'), undefined, 'inline danmaku input must be hidden when danmaku is disabled');
    assert.equal(ctrl.findByLabel('发送时间轴弹幕'), undefined);
    ctrl.findByLabel('更多播放选项').props.onClick();
    ctrl.render();
    assert.equal(ctrl.findByClass('player-danmaku-compose'), undefined, 'options menu danmaku compose form must be hidden when danmaku is disabled');
    ctrl.findByLabel('更多播放选项').props.onClick();
    ctrl.render();

    // 2. Danmaku controls absent (null): inputs remain hidden.
    ctrl.props.danmaku = null;
    ctrl.render();
    assert.equal(ctrl.findByClass('player-bar-danmaku'), undefined, 'inline danmaku input must be hidden when danmaku controls are disabled');

    // 3. Danmaku on: inline bar input and options menu compose form both appear.
    ctrl.props.danmaku = makeDanmaku(true);
    ctrl.render();
    assert.ok(ctrl.findByClass('player-bar-danmaku'), 'inline danmaku input must appear when danmaku is enabled');
    const barInput = ctrl.findByLabel('发送时间轴弹幕');
    assert.ok(barInput);
    ctrl.findByLabel('更多播放选项').props.onClick();
    ctrl.render();
    assert.ok(ctrl.findByClass('player-danmaku-compose'), 'options menu compose form must appear when danmaku is enabled');
    ctrl.findByLabel('更多播放选项').props.onClick();
    ctrl.render();

    // 4. Turning danmaku off while inline input is focused clears focus lock so controls auto-hide again.
    ctrl.stageListeners.get('pointermove')?.({ screenX: 20, screenY: 20, movementX: 20, movementY: 0 });
    ctrl.render();
    assert.equal(ctrl.hidden(), false);
    ctrl.findByLabel('发送时间轴弹幕').props.onFocus();
    ctrl.render();
    ctrl.advance(2000);
    ctrl.render();
    assert.equal(ctrl.hidden(), false, 'focusing inline danmaku input keeps controls visible');

    ctrl.props.danmaku = makeDanmaku(false);
    ctrl.render();
    assert.equal(ctrl.findByClass('player-bar-danmaku'), undefined, 'disabling danmaku hides inline input immediately');
    ctrl.advance(1500);
    ctrl.render();
    assert.equal(ctrl.hidden(), true, 'disabling danmaku while input was focused must release controls auto-hide lock');

    // 5. Portrait/floating keep bar input hidden, and options menu compose form still tracks danmaku.enabled.
    ctrl.props.portrait = true;
    ctrl.props.danmaku = makeDanmaku(true);
    ctrl.render();
    assert.equal(ctrl.findByClass('player-bar-danmaku'), undefined, 'portrait mode keeps inline bar input hidden');
    ctrl.findByLabel('更多播放选项').props.onClick();
    ctrl.render();
    assert.ok(ctrl.findByClass('player-danmaku-compose'), 'portrait options menu still allows sending danmaku when enabled');
    ctrl.props.danmaku = makeDanmaku(false);
    ctrl.render();
    assert.equal(ctrl.findByClass('player-danmaku-compose'), undefined, 'portrait options menu hides danmaku compose when disabled');
  } finally {
    ctrl.cleanup();
  }
  console.log('PASS danmaku input visibility: hides inline bar and options compose when danmaku is off, shows when on, releases focus lock');
})();
