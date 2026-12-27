import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTasteFilter } from '../tasteFilter.mjs';
import * as shortcuts from '../../shortcuts.js';
import {
  filterHiddenItems,
  IMMERSIVE_TABS,
  normalizeImmersiveItems,
  officialShareUrl,
  randomFeedIndex,
  selectFeedBatch,
  stepFeedIndex,
  wheelFeedAction,
} from '../immersiveFeedModel.mjs';

test('immersive tabs keep the product order', () => {
  assert.deepEqual(IMMERSIVE_TABS.map(([, label]) => label), ['关注', '排行榜', '推荐', '新剧', '漫剧', '真人剧', '猜你喜欢']);
});

test('immersive feed keeps valid unique Hongguo dramas', () => {
  assert.deepEqual(normalizeImmersiveItems([
    { series_id: 123456, series_title: ' 第一部 ' },
    { series_id: '123456', series_title: '重复' },
    { series_id: 'custom:1', series_title: '非红果' },
    { series_id: '654321', series_title: '' },
    { series_id: '654322', series_title: '第二部' },
  ]), [
    { series_id: '123456', series_title: '第一部' },
    { series_id: '654322', series_title: '第二部' },
  ]);
});

test('immersive feed hides disliked dramas and clamps navigation', () => {
  const items = [{ series_id: '1' }, { series_id: '2' }, { series_id: '3' }];
  assert.deepEqual(filterHiddenItems(items, ['2']), [{ series_id: '1' }, { series_id: '3' }]);
  assert.equal(stepFeedIndex(0, 3, -1), 0);
  assert.equal(stepFeedIndex(1, 3, 1), 2);
  assert.equal(stepFeedIndex(2, 3, 1), 2);
});

test('immersive share URL encodes the drama id', () => {
  assert.equal(officialShareUrl('12 34'), 'https://hongguoduanju.com/detail?series_id=12%2034');
});

test('immersive random recommendation avoids the current item', () => {
  for (let index = 0; index < 10; index += 1) {
    assert.notEqual(randomFeedIndex(4, 2, () => index / 10), 2);
  }
  assert.equal(randomFeedIndex(1, 0), 0);
  assert.equal(randomFeedIndex(0, 0), -1);
});

test('immersive refresh prefers a fresh 25-item batch', () => {
  const pool = Array.from({ length: 60 }, (_, index) => ({ series_id: String(100000 + index) }));
  const previousIds = pool.slice(0, 25).map(item => item.series_id);
  const batch = selectFeedBatch(pool, { previousIds, random: () => 0.5 });
  assert.equal(batch.length, 25);
  assert.equal(batch.some(item => previousIds.includes(item.series_id)), false);
});

test('immersive wheel gate blocks momentum tails and accepts a later deliberate scroll', () => {
  let state = wheelFeedAction({ now: 1000, deltaY: 120 });
  assert.equal(state.navigate, true);
  assert.equal(state.locked, true);

  for (let now = 1016; now <= 1560; now += 16) {
    state = wheelFeedAction({
      now,
      deltaY: 120,
      lastEventAt: state.lastEventAt,
      lastNavigationAt: state.lastNavigationAt,
      locked: state.locked,
    });
    assert.equal(state.navigate, false, 'continuous momentum must not jump again after 550ms');
  }
  assert.equal(state.preventDefault, true);

  state = wheelFeedAction({
    now: 1770,
    deltaY: 120,
    lastEventAt: state.lastEventAt,
    lastNavigationAt: state.lastNavigationAt,
    locked: state.locked,
  });
  assert.equal(state.navigate, true, 'a deliberate scroll after the gesture pauses should navigate');
});

test('switching tabs while resolving aborts the in-flight play request without deadlocking resolving state', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const vm = await import('node:vm');
  const { fileURLToPath } = await import('node:url');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { transformSync } = require('esbuild');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const componentPath = path.join(dir, '../ImmersiveFeed.jsx');
  const code = transformSync(fs.readFileSync(componentPath, 'utf8'), { loader: 'jsx', format: 'cjs' }).code;

  const slots = [];
  const effects = [];
  const cleanups = [];
  let cursor = 0;
  let tree = null;
  let active = true;
  const changed = (old, deps) => !old || deps.some((value, i) => !Object.is(value, old[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
    useEffect: (fn, deps) => { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };

  const playCalls = [];
  let browseCalls = 0;
  const storage = new Map();
  const windowStub = {
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    addEventListener() {},
    removeEventListener() {},
    electronAPI: {
      browseList: async () => {
        browseCalls += 1;
        return {
          success: true,
          hasMore: false,
          results: [
            { series_id: '100001', series_title: '第一部', episode_count: 10 },
            { series_id: '100002', series_title: '第二部', episode_count: 12 },
          ],
        };
      },
      getPublicDetails: async () => ({ success: true, reviews: { items: [], total: 0 } }),
    },
  };
  const iconStub = new Proxy({}, { get: () => () => null });
  const libraryItems = [{ id: '200001', title: '关注短剧', favorite: true }];
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: id => {
      if (id === 'react') return react;
      if (id === '../i18n') return { getLanguage: () => 'zh-CN', t: value => value, useLanguage() {} };
      if (id === './Player') return { __esModule: true, default: () => null };
      if (id === './useMediaSources') return { __esModule: true, default: () => ({ revision: 1 }) };
      if (id === '../localLibrary') return {
        readLocalLibrary: () => ({ items: libraryItems }),
        saveLocalSeries: () => ({ items: libraryItems }),
        subscribeLocalLibrary: () => () => {},
      };
      if (id === './feedCache.mjs') return { feedCacheKey: (...parts) => parts.join(':'), readFeedCache: () => null, writeFeedCache() {} };
      if (id === './randomDramaModel.mjs') return {
        waitForRequest: promise => promise,
        playRecommendedDrama: (_api, item, { signal }) => new Promise((resolve, reject) => {
          playCalls.push({ item, signal, resolve, reject });
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        }),
      };
      if (id === './immersiveFeedModel.mjs') return {
        filterHiddenItems, IMMERSIVE_TABS, normalizeImmersiveItems, officialShareUrl, randomFeedIndex, selectFeedBatch, stepFeedIndex, wheelFeedAction,
      };
      if (id === './tasteFilter.mjs') return { applyTasteFilter };
      if (id === '../shortcuts') return shortcuts;
      if (id === './icons') return iconStub;
      if (id === './ImmersiveFeed.css') return {};
      return {};
    },
    window: windowStub,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  });

  const ImmersiveFeed = mod.exports.default;
  const targets = [];
  const render = () => {
    cursor = 0;
    tree = ImmersiveFeed({ active, target: targets.at(-1) || null, onTargetChange: value => targets.push(value) });
    effects.splice(0).forEach(fn => fn());
  };
  const flush = async () => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); render(); } };
  const findAll = (node, predicate, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.children)) node.children.forEach(child => findAll(child, predicate, out));
    return out;
  };
  const nodeText = node => typeof node === 'string' || typeof node === 'number' ? String(node) : (node?.children || []).map(nodeText).join('');

  render();
  await flush();
  assert.equal(playCalls.length, 1, 'initial feed item should start resolving');
  assert.ok(['100001', '100002'].includes(playCalls[0].item.series_id));
  assert.equal(playCalls[0].signal.aborted, false);
  playCalls[0].resolve({ seriesId: playCalls[0].item.series_id, vidIndex: 1, ts: 1 });
  await flush();
  const firstSeriesId = targets.at(-1)?.seriesId;
  active = false;
  render();
  active = true;
  await flush();
  assert.equal(browseCalls, 1, 'returning to an already mounted feed must not reload and replace the current drama');
  assert.equal(playCalls.length, 1, 'returning must not start another drama');
  assert.equal(targets.at(-1)?.seriesId, firstSeriesId, 'returning must retain the current drama');

  const followButton = findAll(tree, node => node.type === 'button' && nodeText(node).includes('关注'))[0];
  assert.ok(followButton, 'follow tab button must be rendered');
  followButton.props.onClick();
  await flush();

  assert.equal(playCalls[0].signal.aborted, true, 'switching tabs must abort the in-flight play request');
  assert.equal(playCalls.length, 2, 'resolving must reset so the follow tab can immediately start playback');
  assert.equal(playCalls[1].item.series_id, '200001');

  playCalls[1].resolve({ seriesId: '200001', vidIndex: 1, ts: 2 });
  await flush();
  assert.equal(targets.at(-1)?.seriesId, '200001');
  cleanups.forEach(fn => fn?.());
});

test('locking current series in ImmersiveFeed blocks onImmersiveEpisodeEnded from switching dramas', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const vm = await import('node:vm');
  const { fileURLToPath } = await import('node:url');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { transformSync } = require('esbuild');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const componentPath = path.join(dir, '../ImmersiveFeed.jsx');
  const code = transformSync(fs.readFileSync(componentPath, 'utf8'), { loader: 'jsx', format: 'cjs' }).code;

  const slots = [];
  const effects = [];
  const cleanups = [];
  let cursor = 0;
  let tree = null;
  const changed = (old, deps) => !old || deps.some((value, i) => !Object.is(value, old[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
    useEffect: (fn, deps) => { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };

  let playerProps = null;
  const PlayerStub = props => { playerProps = props; return null; };
  const playCalls = [];
  const storage = new Map();
  const windowStub = {
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    addEventListener() {},
    removeEventListener() {},
    electronAPI: {
      browseList: async () => ({
        success: true,
        hasMore: false,
        results: [
          { series_id: '100001', series_title: '第一部', episode_count: 10 },
          { series_id: '100002', series_title: '第二部', episode_count: 12 },
        ],
      }),
      getPublicDetails: async () => ({ success: true, reviews: { items: [], total: 0 } }),
    },
  };
  const iconStub = new Proxy({}, { get: () => () => null });
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: id => {
      if (id === 'react') return react;
      if (id === '../i18n') return { getLanguage: () => 'zh-CN', t: value => value, useLanguage() {} };
      if (id === './Player') return { __esModule: true, default: PlayerStub };
      if (id === './useMediaSources') return { __esModule: true, default: () => ({ revision: 1 }) };
      if (id === '../localLibrary') return { readLocalLibrary: () => ({ items: [] }), saveLocalSeries: () => ({ items: [] }), subscribeLocalLibrary: () => () => {} };
      if (id === './feedCache.mjs') return { feedCacheKey: (...parts) => parts.join(':'), readFeedCache: () => null, writeFeedCache() {} };
      if (id === './randomDramaModel.mjs') return {
        waitForRequest: promise => promise,
        playRecommendedDrama: async (_api, item) => {
          playCalls.push(item.series_id);
          return { seriesId: item.series_id, vidIndex: 1, ts: playCalls.length };
        },
      };
      if (id === './immersiveFeedModel.mjs') return {
        filterHiddenItems, IMMERSIVE_TABS, normalizeImmersiveItems, officialShareUrl, randomFeedIndex, selectFeedBatch, stepFeedIndex, wheelFeedAction,
      };
      if (id === './tasteFilter.mjs') return { applyTasteFilter };
      if (id === '../shortcuts') return shortcuts;
      if (id === './icons') return iconStub;
      if (id === './ImmersiveFeed.css') return {};
      return {};
    },
    window: windowStub,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  });

  const ImmersiveFeed = mod.exports.default;
  const targets = [];
  const findPlayer = node => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === PlayerStub) return node.props;
    for (const child of node.children || []) {
      const hit = findPlayer(child);
      if (hit) return hit;
    }
    return null;
  };
  const render = () => {
    cursor = 0;
    tree = ImmersiveFeed({ active: true, target: targets.at(-1) || null, onTargetChange: value => targets.push(value) });
    playerProps = findPlayer(tree);
    effects.splice(0).forEach(fn => fn());
  };
  const flush = async () => { for (let i = 0; i < 6; i += 1) { await Promise.resolve(); render(); } };

  render();
  await flush();
  assert.equal(playCalls.length, 1);
  assert.ok(playerProps, 'Player must be rendered');
  assert.equal(playerProps.seriesLocked, false);

  // Toggle series lock ON synchronously and immediately trigger onImmersiveEpisodeEnded
  playerProps.onToggleSeriesLock();
  playerProps.onImmersiveEpisodeEnded();
  await flush();
  assert.equal(playCalls.length, 1, 'locked series must never switch to the next drama on episode end');
  assert.equal(playerProps.seriesLocked, true);

  // Unlock and verify episode end now advances to the next drama
  playerProps.onToggleSeriesLock();
  await flush();
  playerProps.onImmersiveEpisodeEnded();
  await flush();
  assert.equal(playCalls.length, 2, 'unlocked series advances to the next drama on episode end');
  cleanups.forEach(fn => fn?.());
});
