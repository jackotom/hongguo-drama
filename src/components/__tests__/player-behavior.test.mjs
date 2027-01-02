import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import * as shortcuts from '../../shortcuts.js';
import { formatMessage } from '../../i18n/translator.mjs';
import * as playerHelpers from '../playerHelpers.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const qualityOptions = JSON.parse(fs.readFileSync(new URL('../../native/quality-options.json', import.meta.url), 'utf8'));
const normalizeQuality = value => qualityOptions.includes(value) ? value : 'auto';
const qualityModel = {
  ONLINE_QUALITY_OPTIONS: qualityOptions,
  DOWNLOAD_QUALITY_OPTIONS: qualityOptions.filter(value => value !== 'compat'),
  normalizeOnlineQuality: normalizeQuality,
  normalizeSavedDownloadQuality: normalizeQuality,
  sourceQuality: value => normalizeQuality(value) === 'compat' ? 'auto' : normalizeQuality(value),
  onlineQualityLabel: value => value,
  downloadQualityLabel: value => value,
};
const realShortcuts = (bindings = {}) => ({
  ...shortcuts,
  readShortcuts: () => ({ ...shortcuts.DEFAULT_SHORTCUTS, speedStep: 1, ...bindings }),
  subscribeShortcuts: () => () => {},
});

function makeVideo() {
  const video = new EventTarget();
  video.paused = true;
  video.currentTime = 0;
  video.duration = NaN;
  video.readyState = 0;
  video.videoWidth = 0;
  video.videoHeight = 0;
  video.playbackRate = 1;
  video.defaultPlaybackRate = 1;
  video.volume = 1;
  video.muted = false;
  video.currentSrc = '';
  video.ended = false;
  video.error = null;
  video.srcObject = null;
  video.src = '';
  video.play = async () => { video.paused = false; video.dispatchEvent(new Event('play')); };
  video.pause = () => { if (!video.paused) { video.paused = true; video.dispatchEvent(new Event('pause')); } };
  video.load = () => {};
  video.removeAttribute = () => {};
  video.ownerDocument = { pictureInPictureElement: null, defaultView: { devicePixelRatio: 1 } };
  return video;
}

function playerApi(overrides = {}) {
  const base = {
    platform: 'darwin',
    getSeriesList: async () => [{ series_id: 's1', updatedAt: Date.now() }],
    getSeriesEpisodes: async () => ({ success: true, data: {
      series_id: 's1', series_title: '剧', total: 1, completedCount: 1,
      episodes: [{ vid: 'v1', vid_index: 1, status: 'completed', fileUrl: 'hongguo-local://f/token', locked: false }],
    } }),
    getPlaybackPosition: async () => null,
    getSettings: async () => ({}),
    savePlaybackPosition: async () => {},
    saveSettings: async () => ({ success: true }),
    ...overrides,
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && prop.startsWith('on')) return undefined;
      return async () => undefined;
    },
  });
}

function mountPlayer(props, { api, softwareDecode = false, savedSoftwareDecode, shortcuts } = {}) {
  let cursor = 0, tree;
  const stateSlots = [];
  const effectSlots = [];
  const callbackSlots = [];
  const memoSlots = [];
  const react = {
    createElement: (type, nodeProps, ...children) => ({ type, props: nodeProps || {}, children: children.flat(Infinity) }),
    useState(initial) {
      const at = cursor++;
      if (!(at in stateSlots)) stateSlots[at] = typeof initial === 'function' ? initial() : initial;
      return [stateSlots[at], value => { stateSlots[at] = typeof value === 'function' ? value(stateSlots[at]) : value; }];
    },
    useRef(initial) { const at = cursor++; return stateSlots[at] ||= { current: initial }; },
    useCallback(fn, deps) {
      const at = cursor++, previous = callbackSlots[at];
      if (!previous || (deps || []).some((value, index) => value !== previous.deps[index])) {
        callbackSlots[at] = { fn, deps: deps || [] };
      }
      return callbackSlots[at].fn;
    },
    useMemo(fn, deps) {
      const at = cursor++, previous = memoSlots[at];
      if (!previous || (deps || []).some((value, index) => value !== previous.deps[index])) {
        memoSlots[at] = { value: fn(), deps: deps || [] };
      }
      return memoSlots[at].value;
    },
    useEffect(effect, deps) {
      const at = cursor++, previous = effectSlots[at];
      if (!previous || (deps || []).some((value, index) => value !== previous.deps[index])) {
        previous?.cleanup?.();
        effectSlots[at] = { deps: deps || [], cleanup: undefined };
        effectSlots[at].cleanup = effect();
      }
    },
  };
  react.useLayoutEffect = react.useEffect;

  const modules = {
    '../i18n': { t: formatMessage, useLanguage() {} },
    'react-dom': { createPortal: element => element },
    './useFloatingPlayer': () => ({ floating: false, toggle() {}, attachSlot: {} }),
    './useDialogKeyboard': () => {},
    './PlayerControls': 'PlayerControls',
    './SoftwareVideo': 'SoftwareVideo',
    './touchHoldSpeed.mjs': { bindTouchHoldSpeed: () => () => {} },
    './CommentDanmaku': { default: 'CommentDanmaku', useCommentDanmaku: () => ({}) },
    './OfficialDanmaku': { default: 'OfficialDanmaku', useOfficialDanmaku: () => ({}) },
    './danmakuSource.mjs': { useDanmakuSource: () => ({ sourceKind: 'off', setSource() {} }), writeDanmakuSource: () => {} },
    '../shortcuts': shortcuts || {
      SHORTCUT_ACTIONS: [], formatShortcut: () => '', ignoresPlaybackShortcut: () => false,
      readShortcuts: () => ({}), shortcutKey: () => '', subscribeShortcuts: () => () => {},
    },
    './CommunityPanel': 'CommunityPanel',
    './SynopsisTranslation': 'Synopsis',
    './SequelFinder': 'SequelFinder',
    './NasDownload': 'NasDownload',
    './CastPanel': 'CastPanel',
    './SeriesPicker': 'SeriesPicker',
    './PlayerDialogs': 'PlayerDialogs',
    './VideoEnhancement': {
      default: 'VideoEnhancement', usePlaybackGpuState: () => null, useVideoEnhancement: () => ({}),
    },
    './qualityModel.mjs': qualityModel,
    './playerHelpers.mjs': playerHelpers,
    '../playerDisplay.mjs': { seeksToVideoEnd: () => false },
    './Player.css': {},
    './SeasonSwitcher': 'SeasonSwitcher',
    './icons': Object.fromEntries(['Play', 'Film', 'Download', 'Check', 'RefreshCw', 'Layers', 'X', 'Trash2', 'ChevronDown', 'Zap', 'Moon', 'Sun'].map(name => [name, name])),
  };
  const module = { exports: {} };
  const source = transformSync(fs.readFileSync(new URL('../Player.jsx', import.meta.url), 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
  const windowMock = Object.assign(new EventTarget(), {
    electronAPI: api,
    localStorage: { getItem: key => (key === 'hongguo:software-decode' ? (savedSoftwareDecode !== undefined ? savedSoftwareDecode : (softwareDecode ? 'true' : null)) : null), setItem() {} },
  });
  const documentMock = {
    baseURI: 'file:///software/',
    body: {},
    querySelector: () => null,
    fullscreenElement: null,
    pictureInPictureElement: null,
    addEventListener() {}, removeEventListener() {},
  };
  const fullProps = { setEpisodesOpen: () => {}, onSeriesSelected: () => {}, onFloatingChange: () => {}, ...props };
  const context = {
    module, exports: module.exports,
    require(id) {
      if (id === 'react') return react;
      if (id === '../moduleContext') return { useModuleEnabled: () => true, isModuleEnabledSync: () => true };
      if (id in modules) return modules[id];
      throw new Error(`Unexpected import: ${id}`);
    },
    window: windowMock,
    document: documentMock,
    localStorage: windowMock.localStorage,
    setTimeout: (fn, ms, ...args) => { const timer = setTimeout(fn, ms, ...args); timer.unref?.(); return timer; },
    clearTimeout,
    setInterval: (fn, ms, ...args) => { const timer = setInterval(fn, ms, ...args); timer.unref?.(); return timer; },
    clearInterval, console,
    requestAnimationFrame: fn => { setTimeout(fn, 0); return 0; },
    cancelAnimationFrame: () => {},
    crypto,
  };
  vm.runInNewContext(source, context);

  const findAll = predicate => {
    const matches = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (predicate(node)) matches.push(node);
      node.children?.forEach(visit);
    };
    visit(tree);
    return matches;
  };
  const render = () => {
    cursor = 0;
    tree = module.exports.default(fullProps);
    const video = findAll(node => node.type === 'video')[0];
    const software = findAll(node => node.type === 'SoftwareVideo')[0];
    if (video?.props.ref) video.props.ref.current = video.props.ref.current || makeVideo();
    if (software?.props.videoRef) software.props.videoRef.current = software.props.videoRef.current || makeVideo();
  };
  const unmount = () => {
    for (const slot of effectSlots) {
      if (typeof slot?.cleanup === 'function') { try { slot.cleanup(); } catch {} }
    }
    effectSlots.length = 0;
  };
  render();
  render();
  return {
    render,
    unmount,
    find: predicate => findAll(predicate)[0],
    findAll,
    video: () => findAll(node => node.type === 'video')[0] || findAll(node => node.type === 'SoftwareVideo')[0],
    window: windowMock,
  };
}

function mountShortcutSettings(bindings) {
  let cursor = 0, tree;
  const stateSlots = [], refSlots = [], effectSlots = [];
  const react = {
    Fragment: Symbol.for('Fragment'),
    createElement: (type, nodeProps, ...children) => ({ type, props: nodeProps || {}, children: children.flat(Infinity) }),
    useState(initial) {
      const at = cursor++;
      if (!(at in stateSlots)) stateSlots[at] = typeof initial === 'function' ? initial() : initial;
      return [stateSlots[at], value => { stateSlots[at] = typeof value === 'function' ? value(stateSlots[at]) : value; }];
    },
    useRef(initial) { const at = cursor++; return refSlots[at] ||= { current: initial }; },
    useEffect(effect, deps) {
      const at = cursor++, previous = effectSlots[at];
      if (!previous || (deps || []).some((value, index) => value !== previous.deps[index])) {
        previous?.cleanup?.();
        effectSlots[at] = { deps: deps || [], cleanup: effect() };
      }
    },
  };
  const module = { exports: {} };
  const source = transformSync(fs.readFileSync(new URL('../ShortcutSettings.jsx', import.meta.url), 'utf8'), {
    loader: 'jsx', format: 'cjs',
  }).code;
  const context = {
    module, exports: module.exports,
    require(id) {
      if (id === 'react') return react;
      if (id === '../i18n') return { t: value => value, useLanguage() {} };
      if (id === '../shortcuts') return realShortcuts(bindings);
      if (id === './BossKeySettings') return { default: 'BossKeySettings' };
      throw new Error(`Unexpected import: ${id}`);
    },
    window: Object.assign(new EventTarget(), { localStorage: { getItem: () => null, setItem() {} } }),
    document: {},
    console,
  };
  vm.runInNewContext(source, context);
  cursor = 0;
  tree = module.exports.default({ active: true });
  const findAll = predicate => {
    const matches = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (predicate(node)) matches.push(node);
      node.children?.forEach(visit);
    };
    visit(tree);
    return matches;
  };
  return { find: predicate => findAll(predicate)[0] };
}

function mountSettings() {
  let cursor = 0, tree;
  let stored = { download_quality: 'auto', picture_in_picture_mode: 'custom', show_danmaku_controls: false };
  const stateSlots = [], refSlots = [], effectSlots = [];
  const react = {
    Fragment: Symbol.for('Fragment'),
    createElement: (type, nodeProps, ...children) => ({ type, props: nodeProps || {}, children: children.flat(Infinity) }),
    useState(initial) {
      const at = cursor++;
      if (!(at in stateSlots)) stateSlots[at] = typeof initial === 'function' ? initial() : initial;
      return [stateSlots[at], value => { stateSlots[at] = typeof value === 'function' ? value(stateSlots[at]) : value; }];
    },
    useRef(initial) { const at = cursor++; return refSlots[at] ||= { current: initial }; },
    useEffect(effect, deps) {
      const at = cursor++, previous = effectSlots[at];
      if (!previous || (deps || []).some((value, index) => value !== previous.deps[index])) {
        previous?.cleanup?.();
        effectSlots[at] = { deps: deps || [], cleanup: effect() };
      }
    },
  };
  const windowMock = Object.assign(new EventTarget(), {
    electronAPI: {
      platform: 'darwin',
      getSettings: async () => ({ ...stored }),
      saveSettings: async patch => { stored = { ...stored, ...patch }; return { success: true }; },
    },
    localStorage: { getItem: () => null, setItem() {} },
  });
  const module = { exports: {} };
  const source = transformSync(fs.readFileSync(new URL('../Settings.jsx', import.meta.url), 'utf8'), {
    loader: 'jsx', format: 'cjs',
  }).code;
  const context = {
    module, exports: module.exports,
    require(id) {
      if (id === 'react') return react;
      if (id === '../i18n') return { t: value => value, useLanguage() {} };
      if (id === '../sidebarModules.mjs') return { writePureWatchMode: value => value === true };
      if (id === '../moduleContext') return { setActiveModuleState() {}, useModuleEnabled: () => true, isModuleEnabledSync: () => true };
      if (id === './danmakuSource.mjs') return { useDanmakuSource: () => 'official', writeDanmakuSource() {} };
      if (id === './qualityModel.mjs') return qualityModel;
      if (id === './useDialogKeyboard') return () => {};
      if (id === './Settings.css') return {};
      if (id === './icons') return Object.fromEntries(['Settings', 'Folder', 'Check', 'Globe', 'X', 'RefreshCw', 'AlertCircle', 'Moon', 'Zap'].map(name => [name, name]));
      if (/^\.\/(?:AppearanceSettings|SidebarModulesSettings|ShortcutSettings|StealthWakeRegion\.jsx|SourcePackSettings|CustomSources|BuiltinSources|AnnouncementSettings|DiagnosticsSettings)$/.test(id)) {
        return { default: id.replace('./', '') };
      }
      throw new Error(`Unexpected import: ${id}`);
    },
    window: windowMock,
    document: {},
    CustomEvent,
    setTimeout,
    clearTimeout,
    console,
  };
  vm.runInNewContext(source, context);
  const findAll = predicate => {
    const matches = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (predicate(node)) matches.push(node);
      node.children?.forEach(visit);
    };
    visit(tree);
    return matches;
  };
  const render = () => {
    cursor = 0;
    tree = module.exports.default({ active: true });
  };
  render();
  return {
    window: windowMock,
    render,
    find: predicate => findAll(predicate)[0],
  };
}

const autoDeleteButton = page => page.find(node => node.type === 'button'
  && node.children?.some(child => child?.type === 'Trash2'));
const playerControls = page => page.find(node => node.type === 'PlayerControls');

test('a retained player syncs auto-delete and danmaku controls from a settings save', async () => {
  const api = playerApi();
  const page = mountPlayer({ active: false, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, { api });
  await tick(); await tick();
  page.render();
  const button = autoDeleteButton(page);
  assert.ok(button, 'player renders the auto-delete toggle');
  assert.equal(button.props['aria-pressed'], false);
  assert.equal(playerControls(page).props.danmaku, null);
  page.window.dispatchEvent(new CustomEvent('hongguo-playback-settings'));
  page.render();
  assert.equal(autoDeleteButton(page).props['aria-pressed'], false, 'an empty event keeps the current switch');
  assert.equal(playerControls(page).props.danmaku, null, 'an empty event keeps danmaku controls hidden');
  page.window.dispatchEvent(new CustomEvent('hongguo-playback-settings', {
    detail: { auto_delete_watched: true, show_danmaku_controls: true },
  }));
  page.render();
  assert.equal(autoDeleteButton(page).props['aria-pressed'], true, 'saved switch reaches an inactive player');
  assert.ok(playerControls(page).props.danmaku, 'saved danmaku setting reaches an inactive player');
  page.window.dispatchEvent(new CustomEvent('hongguo-playback-settings', {
    detail: { auto_delete_watched: false, show_danmaku_controls: false },
  }));
  page.render();
  assert.equal(autoDeleteButton(page).props['aria-pressed'], false, 'turning auto-delete off in settings disables it here');
  assert.equal(playerControls(page).props.danmaku, null, 'turning danmaku off in settings disables it here');
  page.unmount();
});

test('immersive playback respects the saved danmaku switch', () => {
  const source = fs.readFileSync(new URL('../Player.jsx', import.meta.url), 'utf8');
  assert.match(source, /const danmakuActive = visualActive && showDanmakuControls/);
  assert.doesNotMatch(source, /commentDanmaku\.update\(\{ enabled: true \}\)/,
    'entering immersive mode must not rewrite the global danmaku preference');
});

test('S/D use the real configured speed step for repeated keyboard changes', async () => {
  const page = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, {
    api: playerApi(), shortcuts: realShortcuts(),
  });
  await tick(); await tick();
  page.render();
  const media = page.video().props.ref.current;
  const key = (type, value) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, { key: { value }, code: { value: `Key${value.toUpperCase()}` }, repeat: { value: false } });
    page.window.dispatchEvent(event);
  };
  key('keydown', 'd');
  assert.equal(media.playbackRate, 2, 'one D press jumps from 1x to 2x');
  key('keydown', 's');
  assert.equal(media.playbackRate, 1, 'one S press returns from 2x to 1x');
  page.unmount();
});

test('the speed-step label follows the current slower and faster bindings', () => {
  const page = mountShortcutSettings({ slower: 'j', faster: 'k' });
  assert.ok(page.find(node => node.type === 'span' && node.children?.includes('J / K 倍速调节')));
});

test('customizable volume shortcuts adjust video volume, handle mute transitions, and show volume notice', async () => {
  const page = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, {
    api: playerApi(), shortcuts: realShortcuts({ volumeUp: 'shift+arrowup', volumeDown: 'numpadsubtract' }),
  });
  await tick(); await tick();
  page.render();
  const media = page.video().props.ref.current;
  const pressKey = (key, code, shiftKey = false) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperties(event, { key: { value: key }, code: { value: code }, shiftKey: { value: shiftKey }, repeat: { value: false } });
    page.window.dispatchEvent(event);
    page.render();
  };
  media.volume = 0.1;
  media.muted = false;
  pressKey('-', 'NumpadSubtract');
  assert.equal(media.volume, 0.05);
  assert.equal(media.muted, false);
  assert.ok(page.find(node => node.props?.className === 'player-rate-notice' && node.children?.includes('音量 5%')));
  pressKey('-', 'NumpadSubtract');
  assert.equal(media.volume, 0);
  assert.equal(media.muted, true);
  assert.ok(page.find(node => node.props?.className === 'player-rate-notice' && node.children?.includes('音量 0%')));
  pressKey('ArrowUp', 'ArrowUp', true);
  assert.equal(media.volume, 0.05);
  assert.equal(media.muted, false);
  assert.ok(page.find(node => node.props?.className === 'player-rate-notice' && node.children?.includes('音量 5%')));
  page.unmount();
});

test('shortcut settings expose volume up and volume down bindings under unified shortcut controls', () => {
  const page = mountShortcutSettings({ volumeUp: 'numpadadd', volumeDown: 'numpadsubtract' });
  assert.ok(page.find(node => node.type === 'span' && node.children?.includes('增大音量')));
  assert.ok(page.find(node => node.type === 'span' && node.children?.includes('减小音量')));
  assert.ok(page.find(node => node.type === 'button' && node.children?.includes('小键盘 +')));
  assert.ok(page.find(node => node.type === 'button' && node.children?.includes('小键盘 -')));
});

test('saving playback settings dispatches the retained-player sync event', async () => {
  const page = mountSettings();
  const events = [];
  page.window.addEventListener('hongguo-playback-settings', event => events.push(event.detail));
  await tick();
  page.render();
  const danmaku = page.find(node => node.type === 'input' && node.props['aria-label'] === '显示弹幕按钮');
  assert.ok(danmaku);
  danmaku.props.onChange({ target: { checked: true } });
  page.render();
  const save = page.find(node => node.type === 'button' && node.props['aria-label'] === '保存当前设置');
  assert.ok(save);
  await save.props.onClick();
  assert.equal(events.length, 1);
  assert.equal(events[0].show_danmaku_controls, true);
});

test('software decode ends the buffering overlay on metadata and stays paused', async () => {
  const page = mountPlayer({ active: false, target: { seriesId: 's1', vidIndex: 1, autoplay: true } },
    { api: playerApi(), softwareDecode: true });
  await tick(); await tick();
  page.render();
  const node = page.video();
  assert.ok(node, 'software video element renders');
  const media = node.props.videoRef.current;
  node.props.onWaiting();
  page.render();
  assert.ok(page.find(n => n.type === 'p' && n.children?.some(c => c === '正在加载视频…')),
    'waiting shows the buffering overlay');
  node.props.onLoadedMetadata({ currentTarget: media });
  page.render();
  assert.equal(page.find(n => n.type === 'p' && n.children?.some(c => c === '正在加载视频…')),
    undefined, 'metadata clears the buffering overlay');
  assert.equal(media.paused, true, 'a paused software decode is not resumed by metadata');
  page.unmount();
});

test('a saved decoder position is not overwritten by the parent cleanup after destroy', async () => {
  const saved = [];
  const page = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } },
    { api: playerApi({ savePlaybackPosition: async (seriesId, vidIndex, seconds) => { saved.push(seconds); } }), softwareDecode: true });
  await tick(); await tick();
  page.render();
  const node = page.video();
  assert.ok(node);
  const media = node.props.videoRef.current;
  media.currentTime = 37.25;
  node.props.onLoadedMetadata({ currentTarget: media });
  node.props.onPlaying({ currentTarget: media });
  node.props.onBeforeDestroy();
  media.__softwareDestroyed = true;
  media.currentTime = 0;
  page.unmount();
  assert.ok(saved.length > 0, 'a position was persisted before unmount');
  assert.ok(saved.every(seconds => seconds === 37.25), `only the logical position is saved, got ${JSON.stringify(saved)}`);
});

test('settings checkboxes for lights-off mode and background pre-transcode default to off and save immediately', async () => {
  const page = mountSettings();
  const events = [];
  page.window.addEventListener('hongguo-playback-settings', event => events.push(event.detail));
  await tick();
  page.render();
  const lightsBox = page.find(node => node.type === 'input' && node.props['aria-label'] === '播放页关灯模式');
  const bgBox = page.find(node => node.type === 'input' && node.props['aria-label'] === '缓存时后台预转码');
  assert.ok(lightsBox, 'settings renders lights-off checkbox');
  assert.ok(bgBox, 'settings renders background pre-transcode checkbox');
  assert.equal(lightsBox.props.checked, false, 'lights-off defaults to off');
  assert.equal(bgBox.props.checked, false, 'background pre-transcode defaults to off');
  await lightsBox.props.onChange({ target: { checked: true } });
  page.render();
  assert.equal(events.at(-1)?.lights_off_mode, true);
  await bgBox.props.onChange({ target: { checked: true } });
  page.render();
  assert.equal(events.at(-1)?.background_compat_transcode, true);
});

test('player hides lights control when disabled in settings, and toggling lights-off does not overwrite settings', async () => {
  const saved = [];
  const api = playerApi({
    getSettings: async () => ({ lights_off_mode: false }),
    saveSettings: async patch => { saved.push(patch); return { success: true }; },
  });
  const page = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, { api });
  await tick(); await tick();
  page.render();
  assert.equal(playerControls(page).props.onToggleLightsOff, undefined, 'control bar lights icon is hidden when disabled');
  assert.equal(page.find(node => node.props?.className === 'player-lights-scrim'), undefined);
  // Enable lights-off mode from settings sync
  page.window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { lights_off_mode: true } }));
  page.render();
  const toggle = playerControls(page).props.onToggleLightsOff;
  assert.equal(typeof toggle, 'function', 'control bar lights toggle appears after enabling in settings');
  // Turn lights off
  toggle(true);
  page.render();
  assert.ok(page.find(node => node.props?.className === 'player-lights-scrim'), 'renders backdrop scrim');
  // Turn lights back on: scrim disappears, control stays available, settings untouched
  playerControls(page).props.onToggleLightsOff(false);
  page.render();
  assert.equal(page.find(node => node.props?.className === 'player-lights-scrim'), undefined);
  assert.equal(typeof playerControls(page).props.onToggleLightsOff, 'function', 'lights toggle stays available after turning lights back on');
  assert.equal(saved.length, 0, 'turning lights on/off does not overwrite settings');
  // Disable in settings again -> control disappears
  page.window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { lights_off_mode: false } }));
  page.render();
  assert.equal(playerControls(page).props.onToggleLightsOff, undefined, 'lights control disappears when disabled in settings');
  page.unmount();
});

test('background pre-transcode transcodes prefetched HEVC episodes silently and reuses ready URL on switch', async () => {
  const transcodeCalls = [];
  const api = playerApi({
    getSettings: async () => ({ cache_next_episode: true, compat_mode: true, background_compat_transcode: true }),
    getSeriesEpisodes: async () => ({ success: true, data: {
      series_id: 's1', series_title: '剧', total: 2, completedCount: 1,
      episodes: [
        { vid: 'v1', vid_index: 1, status: 'completed', fileUrl: 'hongguo-local://f/ep1', locked: false },
        { vid: 'v2', vid_index: 2, status: 'missing', locked: false },
      ],
    } }),
    prepareOnlinePlay: async payload => ({
      success: true,
      url: `hongguo-stream://play/${payload.vid}`,
      streamId: `stream-${payload.vid}`,
      codec: 'hevc',
    }),
    transcodeForPlayback: async payload => {
      transcodeCalls.push(payload);
      return { success: true, url: `hongguo-local://f/compat-${payload.vidIndex}`, size: 204800, elapsed: 1.2 };
    },
  });
  const page = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, { api });
  await tick(); await tick();
  page.render();
  const videoNode = page.video();
  const media = videoNode.props.ref.current;
  media.paused = false;
  videoNode.props.onLoadedMetadata({ currentTarget: media });
  videoNode.props.onPlaying({ currentTarget: media });
  await tick(); await tick(); await tick();
  page.render();
  assert.equal(transcodeCalls.length, 1, 'triggers one background pre-transcode for prefetched HEVC episode 2');
  assert.equal(transcodeCalls[0].vidIndex, 2);
  assert.equal(transcodeCalls[0].vid, 'v2', 'prefetch cache identity includes the episode vid');
  assert.equal(transcodeCalls[0].prefetch, true);
  // Switch to episode 2 via PlayerControls and verify instant playback from pre-transcoded URL
  playerControls(page).props.onEpisodeChange(2);
  await tick(); await tick();
  page.render();
  assert.equal(page.video().props.src, 'hongguo-local://f/compat-2');
  assert.equal(transcodeCalls.length, 1, 'reuses ready background transcode without starting a second ffmpeg job');
  page.unmount();
});

test('compatibility prefetch keys distinguish changed episode sources', () => {
  assert.notEqual(
    playerHelpers.compatPrefetchKey('s1', 'v2', 2, 'auto'),
    playerHelpers.compatPrefetchKey('s1', 'v2-new', 2, 'auto'),
  );
  assert.notEqual(
    playerHelpers.compatPrefetchKey('s1', 'v2', 2, '1080p'),
    playerHelpers.compatPrefetchKey('s1', 'v2', 2, 'auto'),
  );
});

test('Linux defaults to software decoding unless explicitly disabled by saved preference', async () => {
  const linuxDefault = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, {
    api: playerApi({ platform: 'linux' }),
    savedSoftwareDecode: null,
  });
  await tick();
  linuxDefault.render();
  assert.equal(playerControls(linuxDefault).props.decoderMode, 'software');
  linuxDefault.unmount();

  const linuxExplicitAuto = mountPlayer({ active: true, target: { seriesId: 's1', vidIndex: 1, autoplay: true } }, {
    api: playerApi({ platform: 'linux' }),
    savedSoftwareDecode: 'false',
  });
  await tick();
  linuxExplicitAuto.render();
  assert.equal(playerControls(linuxExplicitAuto).props.decoderMode, 'auto');
  linuxExplicitAuto.unmount();
});

test('immersive mode respects seriesLocked when finishing mid-series or the last episode', async () => {
  let switchedSeries = 0;
  const twoEpisodeApi = playerApi({
    getSeriesEpisodes: async () => ({
      success: true,
      data: {
        series_id: 's1',
        series_title: '剧',
        total: 2,
        completedCount: 2,
        episodes: [
          { vid: 'v1', vid_index: 1, status: 'completed', fileUrl: 'hongguo-local://f/token1', locked: false },
          { vid: 'v2', vid_index: 2, status: 'completed', fileUrl: 'hongguo-local://f/token2', locked: false },
        ],
      },
    }),
  });
  const page = mountPlayer({
    active: true,
    immersive: true,
    seriesLocked: true,
    onImmersiveEpisodeEnded: () => { switchedSeries += 1; },
    target: { seriesId: 's1', vidIndex: 1, autoplay: true },
  }, { api: twoEpisodeApi });
  await tick(); await tick();
  page.render();
  const video1 = page.video();
  const media1 = video1.props.ref.current;
  media1.paused = false;
  video1.props.onLoadedMetadata({ currentTarget: media1 });
  video1.props.onPlaying({ currentTarget: media1 });
  media1.ended = true;
  video1.props.onEnded({ currentTarget: media1 });
  await tick(); await tick();
  page.render();
  assert.equal(switchedSeries, 0, 'locked immersive playback must advance within the current series instead of switching dramas');
  assert.equal(playerControls(page).props.currentIndex, 2);

  // Now finish the last episode (episode 2 of 2) while still locked
  const video2 = page.video();
  const media2 = video2.props.ref.current;
  media2.paused = false;
  video2.props.onLoadedMetadata({ currentTarget: media2 });
  video2.props.onPlaying({ currentTarget: media2 });
  media2.ended = true;
  video2.props.onEnded({ currentTarget: media2 });
  await tick(); await tick();
  page.render();
  assert.equal(switchedSeries, 0, 'locked immersive playback at the last episode must stay on the current series');
  page.unmount();
});
