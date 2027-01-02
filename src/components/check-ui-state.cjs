// Run: node src/components/check-ui-state.cjs. No browser, network or media playback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const episode = (n) => ({ vid: `vid${n}`, vid_index: n, status: 'missing' });
const detail = (id) => ({ series_id: id, series_title: id, total: 2, episodes: [episode(1), episode(2)] });
const ok = data => ({ success: true, data });
const memoryStorage = (entries = {}) => ({ memory: new Map(Object.entries(entries)), getItem(key) { return this.memory.get(key) ?? null; }, setItem(key, value) { this.memory.set(String(key), String(value)); }, removeItem(key) { this.memory.delete(key); } });

const transformed = new Map();
function compile(file) {
  if (transformed.has(file)) return transformed.get(file);
  const ext = path.extname(file);
  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: ext === '.mjs' || ext === '.js' ? 'js' : 'jsx', format: 'cjs', jsx: 'transform' }).code;
  transformed.set(file, code);
  return code;
}
async function mount(file, api, props = {}, storage = null, options = {}) {
  const slots = [], effects = [], cleanups = [], cache = new Map();
  const timers = new Map();
  let timerId = 0;
  let cursor = 0, tree, Component, queued = false;
  const changed = (old, deps) => !old || deps.some((d, i) => !Object.is(d, old[i]));
  const requestRender = () => { queued = true; };
  const scheduleEffect = (fn, deps) => { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } };
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    Fragment: 'fragment',
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => {
        const next = typeof value === 'function' ? value(slots[i]) : value;
        if (Object.is(next, slots[i])) return;
        slots[i] = next;
        requestRender();
      }];
    },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
    useEffect: scheduleEffect,
    useLayoutEffect: scheduleEffect,
    useId: () => { const i = cursor++; if (!(i in slots)) slots[i] = `r${i}`; return slots[i]; },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const i = cursor++;
      if (!slots[i]) slots[i] = true;
      if (!cleanups[i]) effects.push(() => { cleanups[i] = subscribe(() => requestRender()); });
      return getSnapshot();
    },
  };
  const localStorage = storage || memoryStorage();
  const fallback = () => Promise.resolve({});
  const window = new EventTarget();
  const document = { documentElement: { dataset: {} }, hidden: false, fullscreenElement: null, activeElement: null, body: {}, exitFullscreen: async () => {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, createElement: () => Object.assign(new EventTarget(), { style: {}, setAttribute() {}, appendChild() {} }) };
  Object.assign(window, {
    document, localStorage, navigator: { platform: 'Linux', userAgent: 'test' },
    electronAPI: new Proxy(api, { get: (obj, key) => (key in obj ? obj[key] : key === 'getMediaSources' ? undefined : typeof key === 'string' && key.startsWith('on') ? () => () => {} : fallback) }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    location: { href: 'http://localhost/' },
  });
  class ResizeObserver { observe() {} unobserve() {} disconnect() {} }
  const activeObservers = new Set();
  class MockIntersectionObserver {
    constructor(cb, opts) { this.cb = cb; this.opts = opts; this.targets = new Set(); }
    observe(target) { this.targets.add(target); activeObservers.add(this); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); activeObservers.delete(this); }
  }
  const shared = { window, document, localStorage, navigator: window.navigator, console, crypto: require('node:crypto').webcrypto, Event, CustomEvent, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, queueMicrotask, structuredClone, ResizeObserver, ...(options.enableIntersectionObserver ? { IntersectionObserver: MockIntersectionObserver } : {}), setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout: id => timers.delete(id), setInterval: () => 1, clearInterval() {}, requestAnimationFrame: fn => { const id = ++timerId; timers.set(id, { fn, delay: 16 }); return id; }, cancelAnimationFrame: id => timers.delete(id) };
  const loadModule = (resolved) => {
    if (resolved.endsWith('.json')) return JSON.parse(fs.readFileSync(resolved, 'utf8'));
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const module = { exports: {} };
    cache.set(resolved, module);
    const localRequire = (spec) => {
      if (spec === 'react' || spec === 'react/jsx-runtime' || spec === 'react/jsx-dev-runtime') return react;
      if (spec === '../i18n' || spec === './i18n') return { t: require('../i18n/translator.mjs').formatMessage, useLanguage() {}, getLanguage: () => 'zh-CN', translateMetric: text => text, formatMonthDay: text => String(text ?? ''), translateSeasonLabel: text => String(text ?? '') };
      if (spec === 'react-dom') return { createPortal: children => children };
      if (spec.endsWith('.css')) return {};
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(resolved), spec);
        const hit = [base, `${base}.js`, `${base}.jsx`, `${base}.mjs`, `${base}.cjs`].find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (!hit) throw new Error(`Cannot resolve ${spec} from ${resolved}`);
        return loadModule(hit);
      }
      return require(spec);
    };
    const sandbox = vm.createContext({ ...shared, module, exports: module.exports, require: localRequire, __dirname: path.dirname(resolved), __filename: resolved });
    vm.runInContext(compile(resolved), sandbox, { filename: resolved });
    return module.exports;
  };
  const Loaded = loadModule(path.resolve(__dirname, `${file}.jsx`)).default;
  Component = (next) => Loaded(file === 'Player' ? { setEpisodesOpen() {}, ...next } : next);
  const syncDivRefs = (root) => {
    if (!options.enableIntersectionObserver) return;
    const walk = n => {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'div' && n.props?.ref && typeof n.props.ref === 'object') {
        n.props.ref.current = n;
      }
      n.children?.forEach(walk);
    };
    walk(root);
  };
  const render = () => {
    let guard = 0;
    do {
      queued = false;
      cursor = 0;
      tree = Component(props);
      syncDivRefs(tree);
      effects.splice(0).forEach((fn) => fn());
      guard += 1;
    } while (queued && guard < 25);
    if (guard > 1) {
      cursor = 0;
      tree = Component(props);
      syncDivRefs(tree);
      effects.splice(0).forEach((fn) => fn());
    }
    return tree;
  };
  const nodes = () => { const out = []; const walk = n => { if (!n || typeof n !== 'object') return; out.push(n); n.children?.forEach(walk); }; walk(tree); return out; };
  const text = n => typeof n === 'string' || typeof n === 'number' ? String(n) : n?.children?.map(text).join('') || '';
  const find = predicate => nodes().find(predicate);
  const button = label => find(n => n.type === 'button' && text(n).includes(label));
  const flush = async () => { for (let i = 0; i < 30; i++) { await Promise.resolve(); render(); } };
  render();
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await Promise.resolve();
    if (!queued) break;
    render();
  }
  const advanceTimers = (ms, exact = false) => { for (const [id, timer] of [...timers]) if (exact ? timer.delay === ms : timer.delay <= ms) { timers.delete(id); timer.fn(); } };
  const triggerIntersection = (isIntersecting = true) => {
    for (const observer of [...activeObservers]) {
      const entries = [...observer.targets].map(target => ({ isIntersecting, target }));
      if (entries.length) observer.cb(entries, observer);
    }
  };
  return { render, flush, find, nodes, button, advanceTimers, triggerIntersection, observerCount: () => activeObservers.size, timerDelays: () => [...timers.values()].map(timer => timer.delay), dispatchEvent: event => window.dispatchEvent(event), localStorage, setProps: next => { props = { ...props, ...next }; render(); }, text: () => text(tree), unmount: () => cleanups.forEach(fn => fn?.()) };
}

(async () => {
  let failures = 0;
  const test = async (name, fn) => { if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return; try { await fn(); console.log(`PASS ${name}`); } catch (e) { failures++; console.error(`FAIL ${name}: ${e.stack}`); } };
  await test('builtin sources settings lock hongguo and persist toggles with failure recovery', async () => {
    let enabled = true, fail = false;
    const saved = [];
    const ui = await mount('BuiltinSources', {
      getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }, ...(enabled ? [{ id: 'xifan', label: '西饭' }] : []), { id: 'hema', label: '河马' }] }),
      setBuiltinSourceEnabled: async (id, value) => {
        saved.push([id, value]);
        if (fail) return { success: false, error: '磁盘空间不足' };
        enabled = value; ui.dispatchEvent(new Event('custom-sources-changed'));
        return { success: true };
      },
    });
    await ui.flush();
    const toggle = id => ui.find(n => n.props['aria-label'] === `${id}来源`);
    assert.equal(toggle('红果').props.checked, true);
    assert.equal(toggle('红果').props.disabled, true);
    await toggle('西饭').props.onChange({ target: { checked: false } }); await ui.flush();
    assert.deepEqual(saved, [['xifan', false]]);
    assert.equal(toggle('西饭').props.checked, false);
    assert.equal(toggle('河马').props.checked, true);
    fail = true;
    await toggle('西饭').props.onChange({ target: { checked: true } }); await ui.flush();
    assert.equal(toggle('西饭').props.checked, false);
    assert.ok(ui.text().includes('磁盘空间不足'));
    ui.unmount();
  });
  await test('builtin source changes invalidate global search and catalogs including late responses', async () => {
    for (const component of ['SearchPanel', 'Browse', 'DramaFeed', 'RandomDrama']) {
      let enabled = true;
      const calls = [], late = deferred();
      const ui = await mount(component, {
        getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }, ...(enabled ? [{ id: 'xifan', label: '西饭' }] : [])] }),
        getSeriesList: async () => [], browseCategories: async () => [],
        browseList: async request => { calls.push(request.source); return request.source === 'xifan' ? late.promise : { success: true, results: [] }; },
        searchSeries: async (kw, request) => { calls.push(request.source); return request.source === 'xifan' ? late.promise : { success: true, results: [] }; },
      }, { active: true });
      await ui.flush();
      const source = ui.find(n => n.type === 'select' && n.children.some(c => c?.type === 'option' && c.props.value === 'xifan'));
      source.props.onChange({ target: { value: 'xifan' } }); await ui.flush();
      if (component === 'SearchPanel') {
        ui.find(n => n.type === 'input' && n.props.type === 'text').props.onChange({ target: { value: '测试短剧' } }); ui.render();
        ui.button('搜索').props.onClick(); await ui.flush();
      }
      enabled = false;
      ui.dispatchEvent(new Event('custom-sources-changed')); await ui.flush();
      assert.equal(ui.find(n => n.type === 'option' && n.props.value === 'xifan'), undefined, component);
      late.resolve({ success: true, results: [{ series_id: 'xifan:drama:1', series_title: '已关闭来源的迟到片单' }] }); await ui.flush();
      assert.ok(!ui.text().includes('已关闭来源的迟到片单'), component);
      if (component === 'SearchPanel') {
        calls.length = 0; ui.button('搜索').props.onClick(); await ui.flush();
        assert.deepEqual(calls, ['hongguo']);
      } else assert.equal(calls.at(-1), 'hongguo', component);
      ui.unmount();
    }
  });
  await test('catalog integration page failure keeps actual page and retries without skipping', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    for (const action of ['重试', '下一页']) {
      let failSecond = true;
      const requests = [];
      const h = fixture(call => {
        if (call.body.offset === 15 && failSecond) { failSecond = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
        const p = categoryPayload('7000001', call.body.offset + 15);
        p.data.video_data[0].title = `游标${call.body.offset}片单`; return p;
      });
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: request => {
        requests.push({ ...request });
        return h.browse(request);
      } });
      await ui.flush();
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('加载失败'), ui.text().slice(-500));
      assert.ok(ui.text().includes('第 1 页'), 'failed page must not relabel the old cards');
      assert.ok(ui.text().includes('游标0片单'));
      const beforeRetry = requests.length;
      ui.button(action).props.onClick(); await ui.flush();
      assert.equal(requests.length, beforeRetry + 1);
      assert.equal(requests.at(-1).page, 2, `${action} must retry the failed page`);
      assert.equal(requests.at(-1).forceRefresh, false, `${action} must reuse the valid App cursor`);
      assert.ok(ui.text().includes('第 2 页')); assert.ok(ui.text().includes('游标15片单'));
      assert.equal(h.calls.at(-1).body.offset, 15, 'retry must use the failed cursor, not skip to page 3');
      ui.unmount();
    }

    const webRequests = [];
    let failWebPage = true;
    const web = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: request => {
      webRequests.push({ ...request });
      if (request.page === 2 && failWebPage) {
        failWebPage = false;
        return { success: false, error: '官网第二页失败' };
      }
      return { success: true, results: [{ series_id: '7000001', series_title: request.page === 2 ? '官网第二页已恢复' : `官网第${request.page}页` }], totalPages: 3 };
    } }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await web.flush();
    web.find(n => n.props['aria-label'] === '下一页').props.onClick(); await web.flush();
    assert.ok(web.text().includes('官网第二页失败'));
    web.button('重试').props.onClick(); await web.flush();
    assert.equal(webRequests.at(-1).page, 2, 'web retry must keep the failed page');
    assert.equal(webRequests.at(-1).forceRefresh, true, 'web retry must bypass a cached failed page');
    assert.ok(web.text().includes('官网第二页已恢复'));
    web.unmount();
  });
  await test('catalog integration expired cursor keeps actual page and offers bounded first-page recovery', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    for (const action of ['重试', '刷新片单']) {
      const h = fixture(call => categoryPayload('7000001', call.body.offset + 15));
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: h.browse }); await ui.flush();
      ui.button('下一页').props.onClick(); await ui.flush(); h.advance(120001);
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('第 2 页')); assert.ok(ui.text().includes('刷新片单'));
      assert.equal(ui.button('下一页').props.disabled, true); assert.equal(ui.button('上一页').props.disabled, true);
      const requests = h.calls.length;
      ui.button(action).props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('第 1 页')); assert.ok(!ui.text().includes('加载失败'));
      assert.equal(h.calls.length, requests + 1, `${action} recovery must fetch only page 1`);
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('第 2 页')); ui.unmount();
    }
  });
  await test('catalog integration cancelled or timed-out next page stays retryable and ignores late cards', async () => {
    for (const stop of ['cancel', 'timeout']) {
      const late = deferred(), pages = []; let pending = true;
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: request => {
        pages.push(request.page);
        if (request.page === 2 && pending) { pending = false; return late.promise; }
        return Promise.resolve({ success: true, results: [{ series_id: '7000001', series_title: `有效片单${request.page}` }], hasMore: true });
      } }); await ui.flush(); pages.length = 0;
      ui.button('下一页').props.onClick(); await ui.flush();
      if (stop === 'cancel') ui.button('取消加载').props.onClick(); else ui.advanceTimers(25000);
      await ui.flush(); assert.ok(ui.text().includes('第 1 页')); assert.ok(ui.text().includes(stop === 'cancel' ? '已取消' : '加载超时'));
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.deepEqual(pages, [2, 2]); assert.ok(ui.text().includes('第 2 页')); assert.ok(ui.text().includes('有效片单2'));
      late.resolve({ success: true, results: [{ series_id: '7000002', series_title: '过期响应' }], hasMore: true }); await ui.flush();
      assert.ok(!ui.text().includes('过期响应')); ui.unmount();
    }
  });
  await test('catalog integration feed refresh preserves inactive Browse third page', async () => {
    const { fixture, categoryPayload, rankPayload } = require('../../scripts/check-app-catalog.cjs');
    const h = fixture(call => {
      if (call.body) return categoryPayload();
      const offset = Number(call.values.offset || 0), p = rankPayload('hot-drama'); p.data.next_offset = offset + 20;
      p.data.cell_view.cell_data[0].video_data.title = `游标${offset}榜单`; return p;
    });
    const browse = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'hot-drama', label: '热播总榜' }], browseList: h.browse }); await browse.flush();
    browse.button('热播总榜').props.onClick(); await browse.flush();
    for (let i = 0; i < 2; i++) { browse.button('下一页').props.onClick(); await browse.flush(); }
    browse.setProps({ active: false }); await browse.flush();
    const feed = await mount('DramaFeed', { browseList: h.browse }); await feed.flush();
    await feed.button('刷新片单').props.onClick(); await feed.flush();
    browse.setProps({ active: true }); await browse.flush();
    assert.ok(!browse.text().includes('加载失败'), 'another consumer must not invalidate Browse pagination');
    assert.ok(browse.text().includes('第 3 页')); assert.ok(browse.text().includes('游标40榜单'));
    browse.button('下一页').props.onClick(); await browse.flush();
    assert.ok(browse.text().includes('第 4 页')); assert.ok(browse.text().includes('游标60榜单')); browse.unmount(); feed.unmount();
  });
  await test('catalog integration failed forced refresh blocks stale cursor navigation until retry', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    let failRefresh = false;
    const h = fixture(call => {
      if (failRefresh) { failRefresh = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
      return categoryPayload('7000001', call.body.offset + 15);
    });
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: h.browse }); await ui.flush();
    ui.button('下一页').props.onClick(); await ui.flush(); failRefresh = true;
    ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 2 页'), 'failed refresh must retain the old cards actual page');
    assert.equal(ui.button('下一页').props.disabled, true, 'the old session was discarded before transport failed');
    assert.equal(ui.button('上一页').props.disabled, true);
    ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 1 页')); assert.ok(!ui.button('下一页').props.disabled);
    ui.button('下一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 2 页')); ui.unmount();
  });
  for (const scenario of ['new-genre', 'expired-back']) await test(`catalog integration first-page failure isolates old pagination: ${scenario}`, async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    const requests = []; let failNext = false;
    const h = fixture(call => {
      if (failNext) { failNext = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
      const p = categoryPayload('7000001', call.body.offset + 15);
      p.data.video_data[0].title = `${call.body.select_items.category_dim_theme[0] || '全部'}游标${call.body.offset}`; return p;
    });
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: options => {
      requests.push(options); return h.browse(options);
    } }); await ui.flush();
    const oldPage = scenario === 'new-genre' ? 3 : 2;
    for (let i = 1; i < oldPage; i++) { ui.button('下一页').props.onClick(); await ui.flush(); }
    failNext = true;
    if (scenario === 'new-genre') ui.button('悬疑').props.onClick();
    else { h.advance(120001); ui.button('上一页').props.onClick(); }
    await ui.flush();
    assert.equal(requests.at(-1).page, 1); assert.ok(/加载失败|刷新失败/.test(ui.text()), ui.text().slice(-600));
    assert.ok(ui.text().includes(`第 ${oldPage} 页`));
    assert.equal(ui.button('下一页').props.disabled, true, 'failed first page cannot use the retained cards cursor chain');
    assert.equal(ui.button('上一页').props.disabled, true);
    const beforeRetry = requests.length;
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(requests.length, beforeRetry, 'stale pager must not dispatch another query');
    ui.button('重试').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).page, 1); assert.equal(requests.length, beforeRetry + 1);
    assert.equal(requests.at(-1).genre, scenario === 'new-genre' ? 'cate_165' : '');
    assert.ok(ui.text().includes('第 1 页')); assert.ok(!ui.text().includes('加载失败'));
    ui.button('下一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 2 页')); ui.unmount();
  });
  await test('catalog integration web genre failure blocks old numbered pages and retries the new first page', async () => {
    const requests = []; let failNext = false;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      requests.push(request);
      if (failNext) { failNext = false; return { success: false, error: 'fixture network failure' }; }
      return { success: true, results: [{ series_id: '7000001', series_title: `${request.genre || '全部'}第${request.page}页` }], totalPages: 5, genres: [{ slug: 'suspense', label: '悬疑' }] };
    } }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' })); await ui.flush();
    const next = () => ui.find(n => n.props['aria-label'] === '下一页');
    for (let i = 0; i < 2; i++) { next().props.onClick(); await ui.flush(); }
    failNext = true; ui.button('悬疑').props.onClick(); await ui.flush();
    assert.equal(next().props.disabled, true, 'old numbered pages belong to the previous genre');
    assert.ok(ui.nodes().filter(n => n.type === 'button' && n.props.className?.startsWith('pager-item')).every(n => n.props.disabled));
    ui.button('重试').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).genre, 'suspense'); assert.equal(requests.at(-1).page, 1);
    next().props.onClick(); await ui.flush(); assert.equal(requests.at(-1).page, 2); ui.unmount();
  });
  await test('catalog integration feed renders App description', async () => {
    const { fixture, rankPayload } = require('../../scripts/check-app-catalog.cjs');
    const h = fixture(() => rankPayload('hot-drama'));
    const ui = await mount('DramaFeed', { browseList: h.browse }); await ui.flush();
    assert.ok(ui.find(n => n.props.className === 'drama-feed-intro').props.text.includes('完整简介')); ui.unmount();
  });
  await test('catalog integration hema and xifan keep hasMore pagination without totalPages', async () => {
    for (const source of ['hema', 'xifan']) {
      const calls = [];
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
        calls.push(request);
        return { success: true, results: [{ series_id: '7000001', series_title: `${request.source}第${request.page}页` }], hasMore: request.page === 1, totalPages: 0 };
      } }); await ui.flush();
      ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: source } }); await ui.flush();
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.equal(calls.at(-1).page, 2); assert.equal(calls.at(-1).source, source);
      assert.ok(ui.text().includes('第 2 页')); assert.equal(ui.button('下一页').props.disabled, true);
      ui.button('上一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 1 页')); ui.unmount();
    }
  });
  await test('feed source switching recovers from failure and cancels stale lists and playback', async () => {
    const custom = 'custom:550e8400-e29b-41d4-a716-446655440000';
    const registry = deferred(), lateList = deferred(), latePlay = deferred(), requests = [], resolved = [], played = [];
    let delayHongguo = false;
    const ui = await mount('DramaFeed', {
      getMediaSources: () => registry.promise,
      browseList: request => {
        requests.push(request);
        if (request.source === 'hongguo') return delayHongguo
          ? lateList.promise : Promise.resolve({ success: false, error: '红果连接失败' });
        return Promise.resolve({ success: true, results: [
          { series_id: request.source === 'xifan' ? 'xifan:drama:7' : `${custom}:8`, series_title: request.source === 'xifan' ? '西饭真实短剧' : '自定义真实短剧', rank: 1 },
          { series_id: '123456', series_title: '混入的红果剧集' },
        ] });
      },
      searchResolve: id => {
        resolved.push(id);
        if (id === 'xifan:drama:7') return latePlay.promise;
        const data = detail(id); data.episodes[0].locked = true;
        return Promise.resolve(ok(data));
      },
      playSeries: async request => { played.push(request); return { success: true }; },
    });
    await ui.flush();
    assert.equal(ui.button('取消加载'), undefined, 'source registry loading must not expose an ineffective list cancellation');
    registry.resolve({ success: true, sources: [
      { id: 'hongguo', label: '红果短剧' }, { id: 'xifan', label: '西饭短剧' },
      { id: 'hema', label: '河马短剧', enabled: false }, { id: custom, label: '测试片库' },
    ] });
    await ui.flush();
    assert.ok(ui.text().includes('红果连接失败'));
    const source = () => ui.find(n => n.props['aria-label'] === '推荐来源');
    assert.ok(source(), 'failed feed must still expose source switching');
    assert.equal(ui.find(n => n.type === 'option' && n.props.value === 'hema'), undefined, 'disabled sources stay hidden');
    delayHongguo = true;
    ui.button('重新加载').props.onClick(); await ui.flush();
    source().props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    assert.ok(ui.text().includes('西饭真实短剧'));
    assert.ok(ui.text().includes('西饭短剧'));
    assert.ok(!ui.text().includes('榜单第 1 名'), 'directory order must not be presented as rankings');
    assert.ok(!ui.text().includes('混入的红果剧集'));
    assert.equal(requests.at(-1).source, 'xifan'); assert.equal(requests.at(-1).category, 'real-drama');
    lateList.resolve({ success: true, results: [{ series_id: '654321', series_title: '过期的红果榜单', rank: 2 }] }); await ui.flush();
    assert.ok(!ui.text().includes('过期的红果榜单'));
    ui.button('在剧库播放').props.onClick(); await ui.flush();
    source().props.onChange({ target: { value: custom } }); await ui.flush();
    latePlay.resolve(ok(detail('xifan:drama:7'))); await ui.flush();
    assert.equal(played.length, 0, 'switching sources must prevent a pending resolve opening the old player');
    assert.ok(ui.text().includes('自定义真实短剧'));
    assert.equal(ui.button('在剧库播放').props.disabled, false, 'switching source resets playback loading');
    assert.equal(requests.at(-1).source, custom);
    await ui.button('在剧库播放').props.onClick(); await ui.flush();
    assert.equal(resolved.at(-1), `${custom}:8`, 'the new source ID must reach episode resolution');
    assert.equal(played.length, 1);
    assert.equal(played[0].seriesId, `${custom}:8`);
    assert.equal(played[0].vidIndex, 2, 'the new source must open its first unlocked episode');
    assert.equal(ui.button('在剧库播放').props.disabled, false);
    assert.equal(ui.find(n => n.props.role === 'alert'), undefined, 'successful playback must not leave an error');
    source().props.onChange({ target: { value: 'hongguo' } }); await ui.flush();
    assert.ok(ui.text().includes('榜单第 2 名'), 'returning to Hongguo preserves real ranking metadata');
    ui.button('漫剧').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).category, 'hot-comic-drama');
    ui.button('摇一摇').props.onClick(); await ui.flush();
    assert.ok(ui.find(n => n.type?.name === 'RandomDrama'), 'random discovery remains available');
    ui.unmount();
  });
  await test('feed channel defaults to App and remembers its own route without changing discovery', async () => {
    const calls = [], storage = memoryStorage({ 'hongguo.catalog.channel.v1': 'web' });
    const api = { browseList: async request => {
      calls.push(request);
      return { success: true, results: [{ series_id: request.source === 'xifan' ? 'xifan:drama:7' : '7000001', series_title: '测试片单' }] };
    } };
    const ui = await mount('DramaFeed', api, {}, storage); await ui.flush();
    const route = () => ui.find(n => n.props['aria-label'] === '推荐目录线路');
    assert.ok(route(), 'Hongguo feed must expose a route selector'); assert.equal(route().props.value, 'app');
    assert.ok(calls.every(request => request.catalogChannel === 'app'));
    assert.ok(ui.text().includes('红果 App 热播榜')); assert.ok(!ui.text().includes('榜单来自红果公开页面'));
    route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.equal(calls.at(-1).catalogChannel, 'web'); assert.ok(ui.text().includes('红果官网热播榜'));
    assert.equal(storage.getItem('hongguo.feed.catalog.channel.v1'), 'web');
    assert.equal(storage.getItem('hongguo.catalog.channel.v1'), 'web');
    ui.button('真人短剧').props.onClick(); await ui.flush(); assert.equal(calls.at(-1).catalogChannel, 'web');
    ui.find(n => n.props['aria-label'] === '推荐来源').props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    assert.equal(route(), undefined); assert.equal(calls.at(-1).catalogChannel, undefined);
    ui.find(n => n.props['aria-label'] === '推荐来源').props.onChange({ target: { value: 'hongguo' } }); await ui.flush();
    assert.equal(route().props.value, 'web');
    ui.button('摇一摇').props.onClick(); await ui.flush(); assert.equal(route(), undefined); ui.unmount();
    calls.length = 0;
    const next = await mount('DramaFeed', api, {}, storage); await next.flush();
    assert.equal(next.find(n => n.props['aria-label'] === '推荐目录线路').props.value, 'web');
    assert.ok(calls.length && calls.every(request => request.catalogChannel === 'web'));
    next.find(n => n.props['aria-label'] === '推荐目录线路').props.onChange({ target: { value: 'app' } }); await next.flush();
    assert.equal(storage.getItem('hongguo.catalog.channel.v1'), 'web', 'feed preference must not change discovery preference'); next.unmount();
  });
  await test('feed channel stays switchable after App timeout without automatic fallback', async () => {
    const calls = [];
    const ui = await mount('DramaFeed', { browseList: async request => {
      calls.push(request);
      return request.catalogChannel === 'web' ? { success: true, results: [{ series_id: '7000001', series_title: '官网可用片单' }] }
        : { success: false, error: 'App 目录加载超时，可重试或切换官网', code: 'APP_TIMEOUT' };
    } }); await ui.flush();
    assert.ok(ui.text().includes('App 目录加载超时'));
    const route = ui.find(n => n.props['aria-label'] === '推荐目录线路'); assert.ok(route); assert.ok(!route.props.disabled);
    assert.ok(calls.every(request => request.catalogChannel === 'app'), 'failure must not silently fetch the website');
    const before = calls.length; route.props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.equal(calls.length, before + 1); assert.equal(calls.at(-1).catalogChannel, 'web');
    assert.ok(ui.text().includes('官网可用片单')); assert.ok(!ui.text().includes('App 目录加载超时')); ui.unmount();
  });
  await test('feed channel isolates cached playlists and cancels stale list and playback callbacks', async () => {
    const list = (id, title) => ({ success: true, results: [{ series_id: id, series_title: title }] });
    const webFirst = deferred(), appRefresh = deferred(), webRefresh = deferred(), oldPlay = deferred(), played = [];
    const responses = { app: Promise.resolve(list('7000001', 'App缓存片单')), web: webFirst.promise };
    const ui = await mount('DramaFeed', {
      browseList: request => responses[request.catalogChannel], searchResolve: () => oldPlay.promise,
      playSeries: async request => { played.push(request); return { success: true }; },
    }); await ui.flush();
    const route = () => ui.find(n => n.props['aria-label'] === '推荐目录线路'); assert.ok(route());
    assert.ok(ui.text().includes('App缓存片单'));
    route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(!ui.text().includes('App缓存片单'), 'a route without cache must clear the previous route immediately');
    webFirst.resolve(list('7000002', '官网缓存片单')); await ui.flush(); assert.ok(ui.text().includes('官网缓存片单'));
    responses.app = appRefresh.promise; route().props.onChange({ target: { value: 'app' } }); await ui.flush();
    assert.ok(ui.text().includes('App缓存片单')); assert.ok(!ui.text().includes('官网缓存片单'));
    const opening = ui.button('在剧库播放').props.onClick(); await ui.flush();
    responses.web = webRefresh.promise; route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网缓存片单')); assert.ok(!ui.text().includes('App缓存片单'));
    appRefresh.resolve(list('7000003', '过期App结果')); oldPlay.resolve(ok(detail('7000001'))); await opening; await ui.flush();
    assert.equal(played.length, 0); assert.ok(!ui.text().includes('过期App结果'));
    webRefresh.resolve({ success: false, error: '官网本次失败' }); await ui.flush();
    assert.ok(ui.text().includes('官网缓存片单')); assert.ok(ui.text().includes('官网本次失败'));
    responses.app = Promise.resolve({ success: false, error: 'App本次失败' });
    route().props.onChange({ target: { value: 'app' } }); await ui.flush();
    assert.ok(ui.text().includes('App缓存片单')); assert.ok(!ui.text().includes('过期App结果'));
    assert.ok(!ui.text().includes('官网缓存片单')); assert.ok(!ui.text().includes('官网本次失败')); ui.unmount();
  });
  await test('feed channel repeated App refresh reuses the existing in-flight transport', async () => {
    const { fixture, rankPayload } = require('../../scripts/check-app-catalog.cjs');
    const pending = deferred();
    const h = fixture((_call, count) => count === 1 ? rankPayload('hot-drama') : pending.promise);
    const ui = await mount('DramaFeed', { browseList: h.browse }); await ui.flush();
    assert.equal(h.calls.length, 1);
    ui.button('刷新片单').props.onClick(); await ui.flush();
    ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(h.calls.length, 2, 'two overlapping refresh clicks must issue only one new transport request');
    pending.resolve(rankPayload('hot-drama')); await ui.flush();
    assert.ok(ui.text().includes('测试 & 剧')); assert.ok(!ui.text().includes('正在更新片单')); ui.unmount();
  });
  await test('feed keeps the current playlist during background refresh and after failures', async () => {
    const gates = new Map();
    const requests = [];
    const lists = {
      'hot-drama': [
        { series_id: '1000001', series_title: '热播旧片单', rank: 1 },
        { series_id: '1000002', series_title: '热播第二部', rank: 2 },
      ],
      'hot-real-drama': [{ series_id: '2000001', series_title: '真人新片单', rank: 1 }],
    };
    const ui = await mount('DramaFeed', {
      getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果短剧' }] }),
      browseList: request => {
        requests.push(request);
        const gate = gates.get(request.category);
        return gate ? gate.promise : Promise.resolve({ success: true, results: lists[request.category] || [] });
      },
    });
    await ui.flush();
    assert.ok(ui.text().includes('热播旧片单'), 'first load must render the ranking');
    ui.button('下一部').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 2 / 2 部'));

    const failed = deferred(); gates.set('hot-drama', failed);
    ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('热播第二部'), 'manual refresh must keep the current playlist while it loads');
    assert.ok(ui.text().includes('正在更新片单'), 'background refresh needs a visible status');
    assert.equal(requests.at(-1).forceRefresh, true, 'manual refresh must bypass caches');
    failed.resolve({ success: false, error: '目录加载超时，请重试' }); await ui.flush();
    assert.ok(ui.text().includes('热播第二部'), 'failed refresh must keep the old playlist');
    assert.ok(ui.text().includes('目录加载超时'));
    assert.ok(ui.text().includes('第 2 / 2 部'), 'failed refresh must keep the current selection');

    const reordered = deferred(); gates.set('hot-drama', reordered);
    ui.button('刷新片单').props.onClick(); await ui.flush();
    reordered.resolve({ success: true, results: [
      { series_id: '1000002', series_title: '热播第二部', rank: 1 },
      { series_id: '1000001', series_title: '热播旧片单', rank: 2 },
    ] }); await ui.flush();
    assert.ok(ui.text().includes('第 1 / 2 部'), 'successful refresh must keep the selected drama instead of jumping to the first entry');
    assert.ok(ui.find(n => n.type === 'h3')?.children?.includes('热播第二部'), 'selected drama must follow its series id');

    const real = deferred(); gates.set('hot-real-drama', real);
    ui.button('真人短剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('正在加载真实片单'), 'a category without cache still shows its first-load state');
    assert.ok(!ui.text().includes('热播第二部'), 'another category must not show the previous list');
    real.resolve({ success: true, results: lists['hot-real-drama'] }); await ui.flush();
    assert.ok(ui.text().includes('真人新片单'));

    const back = deferred(); gates.set('hot-drama', back);
    ui.button('热播总榜').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('热播第二部'), 'returning to a category must paint its cached list first');
    assert.ok(ui.text().includes('正在更新片单'));
    assert.ok(!requests.at(-1).forceRefresh, 'background revalidation must not force a bypass');
    back.resolve({ success: true, results: [] }); await ui.flush();
    assert.ok(ui.text().includes('热播第二部'), 'an empty response must not wipe the last good playlist');
    assert.ok(ui.text().includes('没有返回片单'));

    const cancelled = deferred(); gates.set('hot-drama', cancelled);
    ui.button('刷新片单').props.onClick(); await ui.flush();
    ui.button('取消加载').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('已取消更新'), 'cancelling a background refresh needs feedback');
    assert.ok(ui.text().includes('热播第二部'));
    cancelled.resolve({ success: true, results: [] }); await ui.flush();
    assert.ok(ui.text().includes('热播第二部'), 'a cancelled request must not replace the visible list');
    ui.unmount();
  });
  await test('feed preserves selection made while a cached category revalidates', async () => {
    let pending;
    const results = [
      { series_id: '1000001', series_title: '第一部', rank: 1 },
      { series_id: '1000002', series_title: '第二部', rank: 2 },
    ];
    const ui = await mount('DramaFeed', {
      getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }] }),
      browseList: request => request.category === 'hot-drama' && pending ? pending.promise : Promise.resolve({ success: true, results }),
    });
    try {
      await ui.flush();
      ui.button('真人短剧').props.onClick(); await ui.flush();
      pending = deferred();
      ui.button('热播总榜').props.onClick(); await ui.flush();
      ui.button('下一部').props.onClick(); await ui.flush();
      assert.ok(ui.find(n => n.type === 'h3').children.includes('第二部'));
      pending.resolve({ success: true, results }); await ui.flush();
      assert.ok(ui.find(n => n.type === 'h3').children.includes('第二部'), 'background completion must retain the selection made while browsing cached items');
    } finally { ui.unmount(); }
  });
  await test('feed cancels pending playback when source configuration changes', async () => {
    const pending = deferred(), played = [];
    let slow = true, registryLoads = 0;
    const ui = await mount('DramaFeed', {
      getMediaSources: async () => { registryLoads++; return { success: true, sources: [{ id: 'hongguo', label: '红果' }] }; },
      browseList: async () => ({ success: true, results: [{ series_id: '1000001', series_title: '第一部', rank: 1 }] }),
      searchResolve: id => slow ? pending.promise : Promise.resolve(ok(detail(id))),
      playSeries: async request => { played.push(request); return { success: true }; },
    });
    try {
      await ui.flush();
      const opening = ui.button('在剧库播放').props.onClick(); await ui.flush();
      ui.dispatchEvent(new Event('custom-sources-changed')); await ui.flush();
      assert.equal(registryLoads, 2, 'source event must reach the real registry store');
      pending.resolve(ok(detail('1000001'))); await opening; await ui.flush();
      assert.equal(played.length, 0, 'a resolve from before the source revision must not open the player');
      slow = false;
      assert.equal(ui.button('在剧库播放').props.disabled, false);
      await ui.button('在剧库播放').props.onClick(); await ui.flush();
      assert.equal(played.length, 1, 'playback must work again with the new source revision');
    } finally { ui.unmount(); }
  });
  await test('browse categories: empty refresh preserves cached cards and pagination', async () => {
    let empty = false, realCalls = 0;
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'comic', label: '漫画' }],
      browseList: async request => {
        if (request.category === 'comic') return { success: true, results: [], unsupported: true, emptyMessage: '这里是图文漫画' };
        realCalls++;
        return empty ? { success: true, results: [] } : { success: true,
          results: [{ series_id: '1000001', series_title: '已加载片单' }], total: 48, totalPages: 2,
          genres: [{ slug: 'romance', label: '爱情' }] };
      },
    }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    const cards = () => ui.nodes().filter(n => n.props.className === 'browse-card');
    try {
      await ui.flush();
      assert.equal(cards().length, 1);
      empty = true;
      await ui.button('刷新片单').props.onClick(); await ui.flush();
      assert.equal(cards().length, 1, 'empty refresh must not erase the last good discovery list');
      assert.ok(ui.text().includes('仍显示上次片单'));
      assert.equal(ui.find(n => n.props.className === 'browse-error-state'), undefined, 'cached cards must not be pushed below a full empty-state error');
      assert.ok(ui.text().includes('共 48 部'), 'total must remain from the cached list');
      assert.ok(ui.button('爱情'), 'genres must remain from the cached list');
      assert.ok(ui.nodes().some(n => n.type === 'button' && n.children.includes(2)), 'pagination must remain available');
      const callsAfterRefresh = realCalls;
      ui.button('漫画').props.onClick(); await ui.flush();
      assert.equal(cards().length, 0, 'unsupported categories must not borrow another category cache');
      assert.ok(ui.text().includes('这里是图文漫画'));
      ui.button('真人剧').props.onClick(); await ui.flush();
      assert.equal(cards().length, 1, 'returning must restore the retained cache');
      assert.equal(realCalls, callsAfterRefresh + 1, 'returning tries a new batch while retaining the last successful cards');
    } finally { ui.unmount(); }
  });
  await test('closing a loading detail ignores its late result', async () => {
    const pending = deferred();
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'A', series_title: 'A' }] }), searchResolve: () => pending.promise, getSeriesEpisodes: async () => ok(detail('A')) });
    await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); ui.render();
    const close = ui.find(n => n.type === 'button' && n.props.title === '关闭');
    assert.equal(!!close.props.disabled, false, 'loading drawer must remain cancellable');
    close.props.onClick(); pending.resolve(ok(detail('A'))); await ui.flush();
    assert.equal(ui.find(n => n.props.role === 'dialog'), undefined, 'closed drawer reopened');
    ui.unmount();
  });
  await test('browse play starts an undownloaded episode', async () => {
    let payload;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'A', series_title: 'A' }] }), searchResolve: async () => ok(detail('A')), getSeriesEpisodes: async () => ok(detail('A')), playSeries: async p => { payload = p; return { success: true }; } });
    await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); await ui.flush();
    await ui.button('立即播放').props.onClick(); assert.equal(payload?.vidIndex, 1); ui.unmount();
  });
  await test('library offers the translation only if every episode title is the synopsis', async () => {
    for (const [titles, expected] of [[['简介', '简介'], '简介'], [['第一回', '第二回'], undefined]]) {
      const series = detail('A');
      series.episodes = series.episodes.map((ep, index) => ({ ...ep, title: titles[index % 2] }));
      const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'A' }], getSeriesEpisodes: async () => ok(series), getPlaybackPosition: async () => null });
      await ui.flush();
      const shown = ui.find(n => n.props.className === 'player-now-sub');
      assert.ok(shown, ui.text());
      assert.equal(shown.props.text, expected);
      ui.unmount();
    }
  });
  await test('late old online prepare cannot replace latest episode, and unmount releases it', async () => {
    const first = deferred(), second = deferred(), released = [], requested = [];
    const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'A' }], getSeriesEpisodes: async () => ok(detail('A')), getPlaybackPosition: async () => null, prepareOnlinePlay: p => { requested.push(p); return requested.length === 1 ? first.promise : second.promise; }, releaseOnlinePlay: async p => released.push(p) });
    await ui.flush();
    const firstButton = ui.find(n => n.props['aria-label'] === '第 1 集'); assert.ok(firstButton, ui.text()); firstButton.props.onClick(); ui.render();
    ui.advanceTimers(250, true); ui.render(); await ui.flush();
    ui.find(n => n.props['aria-label'] === '第 2 集').props.onClick(); ui.render();
    ui.advanceTimers(250, true); ui.render();
    second.resolve({ success: true, url: 'hongguo-stream://new', streamId: 'new' }); await ui.flush();
    first.resolve({ success: true, url: 'hongguo-stream://old', streamId: 'old' }); await ui.flush();
    assert.equal(ui.find(n => n.type === 'video')?.props.src, 'hongguo-stream://new');
    assert.ok(requested.every(p => p.requestId), 'each prepare must be cancellable');
    assert.ok(requested.every(p => p.allowLowerQuality === true), 'automatic online quality may accept a lower complete source');
    const prepared = requested.length;
    ui.find(n => n.type === 'video').props.onError({ currentTarget: { error: { code: 2 } } });
    ui.render();
    assert.ok(requested.length > prepared || ui.button('重试') || ui.button('在线播放'), 'network error must retry or offer another attempt');
    assert.ok(!ui.text().includes('当前片源无法正常解码'), 'network error must not claim decoder failure');
    ui.unmount(); assert.ok(released.some(p => p.streamId === 'old')); assert.ok(released.some(p => p.streamId === 'new'));
  });
  await test('browse navigation prepares the requested missing episode without waiting for a download', async () => {
    const requested = [];
    const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'A' }], getSeriesEpisodes: async () => ok(detail('A')), getPlaybackPosition: async () => null, prepareOnlinePlay: async p => { requested.push(p); return { success: true, url: 'hongguo-stream://target' }; } }, { target: { seriesId: 'A', vidIndex: 2, ts: 123 } });
    await ui.flush(); assert.equal(requested.length, 1); assert.equal(requested[0].vidIndex, 2); ui.unmount();
  });
  await test('download latest parse wins over a late earlier parse', async () => {
    const first = deferred(), second = deferred(); let count = 0;
    const ui = await mount('HongguoDownload', { hongguoResolve: () => ++count === 1 ? first.promise : second.promise });
    ui.button('粘贴链接').props.onClick(); ui.render();
    const input = () => ui.find(n => n.props['aria-label'] === '短剧分享链接或剧集 ID');
    input().props.onChange({ target: { value: 'A' } }); ui.render(); input().props.onKeyDown({ key: 'Enter' }); ui.render();
    input().props.onChange({ target: { value: 'B' } }); ui.render(); input().props.onKeyDown({ key: 'Enter' });
    second.resolve(ok(detail('B'))); await ui.flush(); first.resolve(ok(detail('A'))); await ui.flush();
    assert.ok(ui.text().includes('《B》')); assert.ok(!ui.text().includes('《A》')); ui.unmount();
  });
  await test('download play opens the selected series in the library without downloading', async () => {
    for (const id of ['123', 'xifan:test:123', 'hema:123']) {
      let navigate, downloaded = false, played;
      const app = await mount('../App', { getAppInfo: async () => ({}), onNavigate: fn => { navigate = fn; return () => {}; } });
      const ui = await mount('HongguoDownload', { playSeries: async p => { played = p; navigate({ page: 'player', payload: p }); return { success: true }; }, hongguoDownloadBatch: async () => { downloaded = true; } });
      const data = detail(id); data.episodes[0].locked = true;
      ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
      const button = ui.button('立即播放'); assert.ok(button, 'selected-series header must expose play');
      await button.props.onClick(); await ui.flush(); app.render();
      assert.equal(played.seriesId, id); assert.equal(played.vidIndex, 2); assert.equal(downloaded, false);
      const player = app.find(n => n.props.target?.seriesId === id); assert.ok(player); assert.equal(player.props.active, true); assert.equal(player.props.target.vidIndex, 2);
      ui.unmount(); app.unmount();
    }
  });
  await test('download play disables fully locked series', async () => {
    let called = false; const data = detail('hema:123'); data.episodes.forEach(ep => { ep.locked = true; });
    const ui = await mount('HongguoDownload', { playSeries: async () => { called = true; } });
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
    const button = ui.button('立即播放'); assert.ok(button); assert.equal(button.props.disabled, true);
    await button.props.onClick(); assert.equal(called, false); ui.unmount();
  });
  await test('download play prevents duplicate requests and exposes failures', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('HongguoDownload', { playSeries: () => { calls++; return pending.promise; } });
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(detail('123')); ui.render();
    const button = ui.button('立即播放'); assert.ok(button); button.props.onClick(); button.props.onClick(); ui.render();
    assert.equal(calls, 1); assert.ok(ui.find(n => n.type === 'button' && n.props.disabled && n.children.some(c => c?.children?.includes('正在打开…'))));
    pending.resolve({ success: false, error: '打开失败示例' }); await ui.flush();
    assert.ok(ui.text().includes('打开失败示例')); assert.equal(ui.button('立即播放').props.disabled, false); ui.unmount();
  });
  await test('download ignores search selection after leaving its search panel', async () => {
    const ui = await mount('HongguoDownload', { hongguoResolve: async () => ok(detail('B')) });
    const oldSearchResult = ui.find(n => n.props.onSelectSeries).props.onSelectSeries;
    ui.button('粘贴链接').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '短剧分享链接或剧集 ID').props.onChange({ target: { value: 'B' } }); ui.render();
    ui.button('获取剧集').props.onClick(); await ui.flush(); oldSearchResult(detail('A')); ui.render();
    assert.ok(ui.text().includes('《B》')); assert.ok(!ui.text().includes('《A》')); ui.unmount();
  });
  await test('download includes App fallback episodes by default and bounds enormous ranges', async () => {
    const data = detail('A'); data.web_accessible_episodes = 1; data.episodes[0].web_available = true; data.episodes[1].web_available = false;
    const ui = await mount('HongguoDownload', {});
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
    assert.ok(ui.button('下载选中集数 (2/2)'), 'web-unavailable episodes remain selected for the App fallback');
    assert.ok(ui.text().includes('网页源提供前 1 集，后续集数自动尝试 App 片源'));
    ui.find(n => n.props['aria-label'] === '选择集数范围').props.onChange({ target: { value: '1-999999999' } }); ui.render();
    vm.runInNewContext('apply()', { apply: ui.button('应用').props.onClick }, { timeout: 100 }); ui.render();
    assert.ok(ui.button('下载选中集数 (2/2)'), 'manual selection must keep the API fallback available'); ui.unmount();
  });
  await test('reselecting active search tab preserves pending search selection', async () => {
    const ui = await mount('HongguoDownload', {});
    const searchResult = ui.find(n => n.props.onSelectSeries).props.onSelectSeries;
    ui.button('搜索剧集').props.onClick();
    // React does not rerender when setTab receives the same value.
    searchResult(detail('A')); ui.render();
    assert.ok(ui.text().includes('《A》')); ui.unmount();
  });
  await test('browse categories: comic then real returns cached cards and ignores late comic', async () => {
    const pendingComic = deferred(); let realCalls = 0;
    const list = title => ({ success: true, results: [{ series_id: title, series_title: title }], totalPages: 1 });
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'comic', label: '漫画' }], browseList: async p => p.category === 'comic' ? pendingComic.promise : p.category === 'comic-drama' ? list('动态漫剧') : (realCalls++, list('真人缓存')) }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await ui.flush(); const callsBeforeSwitch = realCalls;
    ui.button('漫画').props.onClick(); await ui.flush();
    ui.button('真人剧').props.onClick();
    pendingComic.resolve({ success: true, results: [], unsupported: true, emptyMessage: '这里是图文漫画，暂不支持视频下载；看动态漫画请切换“漫剧”。' }); await Promise.resolve(); await Promise.resolve(); await ui.flush();
    assert.equal(realCalls, callsBeforeSwitch + 1, 'returning to a category must request its next batch or restart at the end');
    assert.ok(ui.text().includes('真人缓存')); assert.ok(!ui.text().includes('这里是图文漫画'));
    ui.button('漫画').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('这里是图文漫画，暂不支持视频下载'));
    assert.ok(!ui.text().includes('暂时没能加载剧集'));
    ui.button('查看漫剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('动态漫剧')); ui.unmount();
  });
  await test('browse categories: timeout ends skeleton and retry rejects the old response', async () => {
    const pending = deferred(); let calls = 0; let hang = true;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => { calls++; return hang ? pending.promise : Promise.resolve({ success: true, results: [{ series_id: 'retry', series_title: '重试成功' }] }); } });
    await ui.flush(); ui.advanceTimers(30000); await ui.flush();
    assert.ok(ui.text().includes('超时'), 'hanging IPC must become a visible timeout');
    assert.equal(ui.find(n => n.props.className === 'browse-loading-state'), undefined);
    hang = false;
    ui.button('重新加载').props.onClick(); await ui.flush();
    pending.resolve({ success: true, results: [{ series_id: 'old', series_title: '旧片单' }] }); await ui.flush();
    assert.ok(ui.text().includes('重试成功')); assert.ok(!ui.text().includes('旧片单')); ui.unmount();
  });
  await test('browse keeps the current cards while a genre refresh is pending', async () => {
    const pending = deferred();
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: ({ genre }) => genre
        ? pending.promise
        : Promise.resolve({ success: true, results: [{ series_id: 'all', series_title: '全部片单' }], genres: [{ slug: 'romance', label: '爱情' }], total: 1, totalPages: 1 }),
    });
    await ui.flush();
    assert.ok(ui.text().includes('全部片单'));
    ui.button('爱情').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('全部片单'), 'old cards must stay while the genre request is pending');
    assert.ok(ui.text().includes('正在更新片单'));
    assert.equal(ui.find(n => n.props.className === 'browse-loading-state'), undefined);
    pending.resolve({ success: true, results: [{ series_id: 'romance', series_title: '爱情片单' }], total: 1, totalPages: 1 });
    await ui.flush();
    assert.ok(ui.text().includes('爱情片单'));
    ui.unmount();
  });
  await test('browse shows the last persisted page immediately on the next launch', async () => {
    const first = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'cached', series_title: '上次片单' }], total: 1, totalPages: 1, sourceUrl: 'https://hongguoduanju.com/category/real-drama' }) }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await first.flush();
    assert.ok(first.text().includes('上次片单'));
    first.unmount();
    const pending = deferred();
    const second = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => pending.promise }, {}, first.localStorage);
    await second.flush();
    assert.ok(second.text().includes('上次片单'), 'persisted catalog must render before the network finishes');
    second.button('刷新片单').props.onClick(); await second.flush();
    assert.ok(second.text().includes('正在更新片单'), 'a forced refresh must keep cached cards visible');
    pending.resolve({ success: true, results: [{ series_id: 'fresh', series_title: '新片单' }], total: 1, totalPages: 1 });
    await second.flush();
    assert.ok(second.text().includes('新片单'));
    second.unmount();
  });
  await test('browse only requests a genre after it is selected', async () => {
    const calls = [];
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      calls.push(request);
      return { success: true, results: [{ series_id: request.genre || 'all', series_title: '片单' }], genres: [{ slug: 'romance', label: '爱情' }, { slug: 'city', label: '都市' }] };
    } });
    await ui.flush();
    const initial = calls.length;
    for (const label of ['爱情', '都市']) {
      ui.button(label).props.onMouseEnter?.();
      ui.button(label).props.onFocus?.();
    }
    await ui.flush();
    assert.equal(calls.length, initial, 'hover and focus must not start background catalog requests');
    ui.button('爱情').props.onClick(); await ui.flush();
    assert.equal(calls.length, initial + 1, 'selecting a genre must request it once');
    assert.equal(calls.at(-1).genre, 'romance');
    ui.unmount();
  });
  await test('browse App route defaults to dynamic genres and cursor paging with a first-page preview', async () => {
    const calls = [];
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, ...['hot-drama', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama'].map(slug => ({ slug, label: slug }))],
      browseList: async request => {
        calls.push(request);
        return { success: true, results: [{ series_id: String(request.page), series_title: 'App片单' + request.page }], total: 0, totalPages: 0, hasMore: request.page < 3, genres: [{ slug: 'cate_42', label: '都市' }] };
      },
    });
    await ui.flush();
    assert.ok(calls.every(call => call.catalogChannel === 'app'), 'the initial Hongguo catalog must use the App route');
    assert.equal(ui.find(n => n.props['aria-label'] === '红果目录线路').props.value, 'app');
    assert.equal(ui.nodes().filter(n => n.props.className?.startsWith('browse-cat ') && n.children[0]?.startsWith?.('hot-')).length, 4);
    assert.ok(!ui.text().includes('共 800 部'));
    const persisted = JSON.parse(ui.localStorage.getItem('hongguo.catalog.page.v1') || '[]');
    assert.ok(persisted.some(entry => entry.key.includes('"app"') && entry.key.includes('real-drama')), 'App first page may be persisted as a stale preview');
    assert.ok(!persisted.some(entry => entry.key.includes('"app"') && entry.key.includes(',2]')), 'App page 2 must not be persisted');
    ui.button('都市').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).genre, 'cate_42');
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).page, 2);
    ui.button('上一页').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 1 页'));
    ui.button('下一页').props.onClick(); await ui.flush();
    const beforeRefresh = calls.length;
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(calls.length, beforeRefresh + 1, 'refresh must request exactly one new first page');
    assert.equal(calls.at(-1).page, 1);
    assert.equal(calls.at(-1).forceRefresh, true);
    assert.ok(ui.text().includes('第 1 页'));
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(calls.length, beforeRefresh + 2, 'a new App session must not reuse old later-page cards');
    ui.button('hot-comic-drama').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).category, 'hot-comic-drama');
    assert.equal(calls.at(-1).genre, '');
    assert.equal(calls.at(-1).page, 1);
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    assert.equal(ui.find(n => n.props['aria-label'] === '红果目录线路'), undefined);
    assert.equal(calls.at(-1).catalogChannel, undefined, 'other providers must not receive the Hongguo route');
    ui.unmount();
  });
  await test('browse category clicks advance each discovery catalog while heat and new-drama rankings stay fixed', async () => {
    const calls = [];
    const slugs = ['real-drama', 'new-drama', 'comic-drama', 'ai-drama'];
    const ranks = ['hot-drama', 'new-drama-rank', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama'];
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [...slugs, ...ranks].map(slug => ({ slug, label: slug })),
      browseList: async request => {
        calls.push(request);
        const isRank = request.category.startsWith('hot-') || request.category === 'new-drama-rank';
        return { success: true, results: [{ series_id: `${request.category}:${request.genre}:${request.page}`, series_title: `${request.category}第${request.page}批` }],
          hasMore: request.page < 3, genres: isRank ? [] : [{ slug: 'cate_165', label: '悬疑' }] };
      },
    });
    await ui.flush();
    for (const slug of slugs) {
      if (slug !== 'real-drama') { ui.button(slug).props.onClick(); await ui.flush(); }
      ui.button(slug).props.onClick(); await ui.flush();
      assert.equal(calls.at(-1).page, 2, `${slug} must advance when clicked again`);
      assert.ok(ui.text().includes(`${slug}第2批`));
    }
    ui.button('real-drama').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).page, 3, 'returning to a category continues from its last successful batch');
    ui.button('悬疑').props.onClick(); await ui.flush();
    ui.button('悬疑').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).genre, 'cate_165');
    assert.equal(calls.at(-1).page, 2, 'repeated genre clicks also change batch');
    for (const slug of ranks) {
      ui.button(slug).props.onClick(); await ui.flush();
      assert.equal(calls.at(-1).page, 1);
      const count = calls.length;
      ui.button(slug).props.onClick(); await ui.flush();
      assert.equal(calls.length, count, 'repeated ranking clicks must preserve real heat order');
    }
    ui.unmount();
  });
  await test('browse category batches wrap at the end and retry failed cursors without skipping', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    let fail = true;
    const h = fixture(call => {
      if (call.body.offset === 15 && fail) { fail = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
      const payload = categoryPayload(String(7000001 + call.body.offset), call.body.offset + 15, call.body.offset < 15, 1);
      payload.data.video_data[0].title = `换批游标${call.body.offset}`;
      return payload;
    });
    const ui = await mount('Browse', { getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }], browseList: request => h.browse(request) });
    await ui.flush();
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('换批游标0'), 'failed category changes keep the previous cards');
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 15, 'the category click retries the failed batch');
    assert.ok(ui.text().includes('换批游标15'));
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 0, 'last-page category clicks start a new cursor chain');
    assert.ok(ui.text().includes('换批游标0'));
    h.advance(121000);
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('分页记录已失效'));
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 0, 'another category click recovers an expired cursor at the first page');
    assert.ok(!ui.text().includes('分页记录已失效'));
    ui.unmount();
  });
  await test('browse change batch follows real App cursors without repeating the fixed first page', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    let fail = false;
    const h = fixture(call => {
      if (fail) throw Object.assign(new Error('fixture reset'), { code: 'ECONNRESET' });
      const offset = call.body.offset;
      const payload = categoryPayload(String(7000001 + offset), offset + 15, offset < 30, 1);
      payload.data.video_data[0].title = `真实游标片单${offset}`;
      return payload;
    });
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: options => h.browse(options),
    });
    await ui.flush();
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('来源返回的短剧及顺序未变化'));
    assert.ok(ui.text().includes('换一批'), 'fixed first-page results need a visible way to discover different dramas');
    ui.button('换一批').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 15);
    assert.ok(ui.text().includes('真实游标片单15'));
    assert.ok(!ui.text().includes('真实游标片单0'));
    fail = true;
    ui.button('换一批').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('真实游标片单15'), 'failed next batches keep the loaded cards');
    assert.equal(ui.button('换一批').props.disabled, true, 'failed page transitions must be retried before skipping ahead');
    fail = false;
    await ui.button('重试').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 30, 'retry must retain the same cursor');
    assert.ok(ui.text().includes('真实游标片单30'));
    assert.equal(ui.button('换一批').props.disabled, true, 'the last page has no invented next batch');
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 0);
    assert.equal(ui.button('换一批').props.disabled, false, 'refresh must start a new usable cursor chain');
    ui.unmount();
  });
  await test('browse change batch supports numbered catalogs and preserves genre filters', async () => {
    const calls = [];
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: async options => {
        calls.push(options);
        return { success: true, results: [{ series_id: `xifan:A:${options.page}`, series_title: `分类片单${options.page}` }],
          total: 4, totalPages: 2, genres: [{ slug: 'romance', label: '爱情' }] };
      },
    });
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    ui.button('爱情').props.onClick(); await ui.flush();
    assert.ok(ui.button('换一批'));
    ui.button('换一批').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).page, 2);
    assert.equal(calls.at(-1).source, 'xifan');
    assert.equal(calls.at(-1).genre, 'romance');
    assert.ok(ui.text().includes('分类片单2'));
    assert.equal(ui.button('换一批').props.disabled, true);
    ui.unmount();
  });
  await test('browse forced catalog refresh reports recovery and isolates stale results', async () => {
    const { fixture, categoryPayload, rankPayload } = require('../../scripts/check-app-catalog.cjs');
    let mode = 'ok', resolveLate;
    const rankPage = call => {
      const payload = rankPayload('hot-drama');
      payload.data.next_offset = Number(call.values?.offset || 0) + 29;
      return payload;
    };
    const h = fixture(call => {
      if (mode === 'fail') throw Object.assign(new Error('fixture reset'), { code: 'ECONNRESET' });
      if (mode === 'late') return new Promise(resolve => { resolveLate = () => resolve(rankPage(call)); });
      if (mode === 'hang') return new Promise(() => {});
      if (mode === 'changed') {
        const payload = rankPage(call);
        payload.data.cell_view.cell_data[0].video_data.series_id = '7697209269287914522';
        payload.data.cell_view.cell_data[0].video_data.title = '更新后的短剧';
        return payload;
      }
      return call.url.includes('/bookmall/') ? rankPage(call) : categoryPayload('7000001', 37, true, 1);
    });
    const requests = [];
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'hot-drama', label: '综合热播榜' }],
      browseList: request => {
        requests.push({ ...request });
        return request.source === 'xifan'
          ? Promise.resolve({ success: true, results: [{ series_id: 'xifan:A:1', series_title: '西饭片单' }], genres: [] })
          : h.browse(request);
      },
    });
    await ui.flush();
    ui.button('综合热播榜').props.onClick(); await ui.flush();
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 2 页'), ui.text().slice(-800));
    const beforeRefresh = h.calls.length;
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).forceRefresh, true, 'the user refresh must bypass the App catalog cache');
    assert.equal(h.calls.length, beforeRefresh + 1, 'the forced refresh must issue one current first-page request');
    assert.ok(ui.text().includes('已重新获取 1 部短剧，已返回第一页。'), 'a later-page refresh needs explicit first-page feedback');
    assert.ok(ui.text().includes('第 1 页'));
    assert.ok(ui.text().includes('测试 & 剧'), 'the existing cards must remain visible after an unchanged refresh');
    const beforeNext = h.calls.length;
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(h.calls.length, beforeNext + 1);
    assert.equal(h.calls.at(-1).values.offset, '29', 'the refreshed first page must expose its new cursor');
    assert.ok(ui.text().includes('第 2 页'));

    mode = 'fail';
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('失败'), 'a failed refresh must show the existing error');
    assert.ok(!ui.text().includes('已重新获取'), 'a failed refresh must clear the older success notice');
    assert.ok(ui.text().includes('测试 & 剧'), 'the old page must remain visible after a failed refresh');

    mode = 'ok';
    await ui.button('重试').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('已重新获取 1 部短剧，已返回第一页。'), 'retry after a failed later-page refresh must retain first-page context');
    const beforeSamePage = h.calls.length;
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(h.calls.length, beforeSamePage + 1);
    assert.ok(ui.text().includes('刷新完成：来源榜单顺序未变化（1 部）。'), 'a same-page refresh with unchanged source order needs explicit feedback');
    mode = 'changed';
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('刷新完成：片单已更新（1 部）。'), 'a changed result must report the successful update');
    assert.ok(ui.text().includes('更新后的短剧'));
    mode = 'ok';
    ui.button('下一页').props.onClick(); await ui.flush();
    mode = 'late';
    ui.button('刷新片单').props.onClick();
    ui.render();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(typeof resolveLate, 'function', 'the late refresh must reach the App catalog');
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'xifan' } });
    await ui.flush();
    resolveLate();
    await ui.flush();
    assert.ok(ui.text().includes('西饭片单'));
    assert.ok(!ui.text().includes('已重新获取'), 'a late response must not restore success feedback after switching source');

    mode = 'ok';
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'hongguo' } });
    await ui.flush();
    mode = 'hang';
    ui.button('刷新片单').props.onClick();
    ui.render();
    await Promise.resolve(); await Promise.resolve();
    h.advance(4000);
    await ui.flush();
    assert.ok(ui.text().includes('App 目录加载超时'));
    assert.ok(!ui.text().includes('已重新获取'), 'a timeout must not leave success feedback behind');
    ui.unmount();
  });
  await test('browse catalog route switching isolates late replies and remembers the web preference', async () => {
    const oldApp = deferred(), calls = [];
    let waiting = true;
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: request => {
        calls.push(request);
        return request.catalogChannel === 'app' && waiting ? oldApp.promise
          : Promise.resolve({ success: true, results: [{ series_id: request.catalogChannel, series_title: request.catalogChannel === 'web' ? '官网片单' : 'App当前片单' }], genres: [] });
      },
    });
    await ui.flush();
    const route = () => ui.find(n => n.props['aria-label'] === '红果目录线路');
    assert.ok(route(), 'Hongguo needs a manual catalog route selector');
    route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网片单'));
    waiting = false;
    oldApp.resolve({ success: true, results: [{ series_id: 'old', series_title: '过期App片单' }] }); await ui.flush();
    assert.ok(!ui.text().includes('过期App片单'));
    route().props.onChange({ target: { value: 'app' } }); await ui.flush();
    assert.ok(ui.text().includes('App当前片单'), 'App must not reuse the website page cache');
    const beforeReturn = calls.length;
    route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网片单'));
    assert.equal(calls.length, beforeReturn, 'returning to web may reuse only its own memory cache');
    assert.equal(ui.localStorage.getItem('hongguo.catalog.channel.v1'), 'web');
    const storage = ui.localStorage;
    ui.unmount();
    const next = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => new Promise(() => {}) }, {}, storage);
    await next.flush();
    assert.equal(next.find(n => n.props['aria-label'] === '红果目录线路').props.value, 'web');
    assert.ok(next.text().includes('官网片单'), 'existing web page cache keys must remain readable');
    next.unmount();
  });
  await test('browse App revisiting the second page always asks the backend for its current session', async () => {
    const calls = [];
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      calls.push(request);
      return { success: true, results: [{ series_id: String(request.page), series_title: 'App第' + request.page + '页' }], total: 0, totalPages: 0, hasMore: true, genres: [] };
    } });
    await ui.flush();
    ui.button('下一页').props.onClick(); await ui.flush();
    ui.button('上一页').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 1 页'));
    const beforeSecondVisit = calls.length;
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(calls.length, beforeSecondVisit + 1, 'App must not reuse a frontend page from an older backend session');
    assert.equal(calls.at(-1).page, 2);
    assert.equal(calls.at(-1).catalogChannel, 'app');
    ui.unmount();
  });
  await test('browse App route failure waits for an explicit switch to web', async () => {
    const calls = [];
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      calls.push(request);
      return request.catalogChannel === 'web' ? { success: true, results: [{ series_id: 'web', series_title: '官网可用片单' }] } : { success: false, error: 'App暂不可用' };
    } });
    await ui.flush();
    assert.ok(ui.text().includes('App暂不可用'));
    assert.ok(calls.every(call => call.catalogChannel === 'app'), 'App failure must not silently mix website results');
    ui.find(n => n.props['aria-label'] === '红果目录线路').props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网可用片单'));
    assert.ok(!ui.text().includes('App暂不可用'));
    ui.unmount();
  });
  await test('browse custom sources ignore persisted pages and refresh after configuration changes', async () => {
    const custom = 'custom:550e8400-e29b-41d4-a716-446655440000';
    const key = 'hongguo.catalog.page.v1';
    const legacy = JSON.stringify([{ key: JSON.stringify([custom, 'real-drama', '', 1]), results: [{ series_id: custom + ':1', series_title: '旧站片单' }], meta: { total: 1, totalPages: 1, genres: [] }, savedAt: Date.now() }]);
    const storage = { value: legacy, getItem(k) { return k === key ? this.value : null; }, setItem(k, value) { if (k === key) this.value = value; } };
    let calls = 0;
    const ui = await mount('Browse', {
      getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }, { id: custom, label: '自定义源' }] }),
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: async request => request.source === custom
        ? { success: true, results: [{ series_id: custom + ':1', series_title: ++calls === 1 ? '当前站片单' : '改址后片单' }] }
        : { success: true, results: [] },
    }, {}, storage);
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: custom } }); await ui.flush();
    assert.ok(ui.text().includes('当前站片单'), 'a custom source must fetch current data instead of trusting old persisted cards');
    assert.ok(!ui.text().includes('旧站片单'));
    assert.equal(storage.value, legacy, 'custom catalog results must not be persisted');
    ui.dispatchEvent(new Event('custom-sources-changed')); await ui.flush();
    assert.ok(ui.text().includes('改址后片单'), 'configuration changes must invalidate the custom source memory cache');
    assert.equal(calls, 2);
    assert.equal(storage.value, legacy);
    ui.unmount();
  });
  await test('browse syncs verified public rating onto list card and strips legacy persisted App category rating', async () => {
    const key = 'hongguo.catalog.page.v1';
    const sid = '7720108385269468184';
    const legacy = JSON.stringify([{
      key: JSON.stringify(['hongguo', 'app', 'real-drama', '', 1]),
      results: [{ series_id: sid, series_title: '全球终考第四季', rating: 8.1, episode_count: 398, play_count: 7346876 }],
      meta: { page: 1, total: 0, totalPages: 0, genres: [], hasMore: false },
      savedAt: Date.now(),
    }]);
    const storage = { value: legacy, getItem(k) { return k === key ? this.value : null; }, setItem(k, value) { if (k === key) this.value = value; } };
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }],
      browseList: async () => ({
        success: true,
        results: [{ series_id: sid, series_title: '全球终考第四季', episode_count: 398, play_count: 7346876 }],
        total: 0, totalPages: 0, hasMore: false, genres: [],
      }),
      searchResolve: async () => ({
        success: true,
        data: { series_id: sid, series_title: '全球终考第四季', total: 398, episodes: [{ vid_index: 1, title: '第1集' }] },
      }),
      getSeriesEpisodes: async () => ({ success: true, data: { episodes: [] } }),
      getPublicDetails: async () => ({
        success: true,
        series_id: sid,
        rating: 9.1,
        rating_count: 12114,
        heat: '6088万热度',
        favorite_count: 1082000,
        play_count: 7346876,
      }),
    }, {}, storage);
    await ui.flush();
    assert.ok(!ui.text().includes('8.1分'), 'stale internal score from legacy cache must not appear on card');
    ui.button('查看').props.onClick();
    await ui.flush();
    const cardMetric = ui.find(n => n.props.className === 'browse-metric-rating');
    const drawerMetric = ui.find(n => n.props.className === 'series-metric-rating');
    assert.ok(cardMetric && ui.text(cardMetric).includes('9.1分'), 'background card must sync verified 9.1分 from detail');
    assert.ok(drawerMetric && ui.text(drawerMetric).includes('9.1分'), 'detail drawer must show verified 9.1分');
    ui.unmount();
  });
  await test('browse invalidation without a replacement request still clears the skeleton', async () => {
    const pending = deferred();
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => pending.promise });
    await ui.flush();
    assert.ok(ui.find(n => n.props.className === 'browse-loading-state'));
    ui.setProps({ active: false }); ui.render();
    ui.advanceTimers(30000); await ui.flush();
    assert.equal(ui.find(n => n.props.className === 'browse-loading-state'), undefined, 'an invalidated request must not leave an endless skeleton');
    ui.unmount();
  });
  await test('browse categories: cancel is immediate and cached cards survive refresh errors', async () => {
    const pending = deferred(); let calls = 0; let hang = false;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => { calls++; return hang ? pending.promise : Promise.resolve({ success: true, results: [{ series_id: 'saved', series_title: '已加载片单' }] }); } }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await ui.flush(); const refresh = ui.button('刷新片单'); assert.ok(refresh, 'cached results need an explicit refresh'); hang = true; refresh.props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('已加载片单'));
    const cancel = ui.button('取消加载'); assert.ok(cancel, 'loading must remain cancellable'); cancel.props.onClick(); ui.render();
    assert.ok(ui.text().includes('已取消')); assert.ok(ui.text().includes('已加载片单'));
    pending.resolve({ success: false, error: '来源不可用' }); await ui.flush();
    assert.ok(!ui.text().includes('来源不可用'), 'cancelled request must not overwrite cancellation');
    ui.button('重试').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('来源不可用')); assert.ok(ui.text().includes('已加载片单')); ui.unmount();
  });

  await test('xifan browse source switch rejects late lists and opens the current source URL', async () => {
    const old = deferred(), opened = [], pages = []; let calls = 0;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: p => p.source === 'xifan' ? (pages.push(p.page), Promise.resolve({ success: true, results: [{ series_id: 'X', series_title: '西饭片单' }], genres: [{ slug: '68', label: '都市' }], total: 0, totalPages: 0, hasMore: p.page === 1 })) : ++calls === 1 ? Promise.resolve({ success: true, results: [{ series_id: 'H', series_title: '红果片单' }], sourceUrl: 'https://www.hongguoduanju.com/category/real-drama' }) : old.promise, searchWindowShow: async (...args) => opened.push(args) }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await ui.flush(); await ui.button('打开来源页面').props.onClick();
    assert.equal(opened[0][1], 'https://www.hongguoduanju.com/category/real-drama');
    ui.button('刷新片单').props.onClick(); ui.render();
    const source = ui.find(n => n.props['aria-label'] === '短剧来源'); assert.ok(source, 'source selector missing');
    source.props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    old.resolve({ success: true, results: [{ series_id: 'late', series_title: '旧红果片单' }] }); await ui.flush();
    assert.ok(ui.text().includes('西饭片单')); assert.ok(!ui.text().includes('旧红果片单'));
    assert.equal(ui.button('打开来源页面'), undefined); assert.ok(ui.button('都市'));
    ui.button('下一页').props.onClick(); await ui.flush(); assert.equal(pages.at(-1), 2); assert.equal(ui.button('下一页').props.disabled, true); assert.ok(ui.text().includes('第 2 页'));
    ui.button('上一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 1 页')); ui.unmount();
  });
  await test('all-source search merges both sources and resolves the original source ID', async () => {
    const first = deferred(), second = deferred(), calls = [], resolved = [], picked = [];
    const ui = await mount('SearchPanel', { searchSeries: (kw, options) => { calls.push([kw, options.source]); return options.source === 'hongguo' ? first.promise : options.source === 'xifan' ? second.promise : Promise.resolve({ success: true, results: [] }); }, searchResolve: async id => { resolved.push(id); return ok(detail(id)); } }, { onSelectSeries: d => picked.push(d) });
    assert.equal(ui.find(n => n.props['aria-label'] === '短剧来源').props.value, 'all');
    assert.ok(ui.find(n => n.type === 'option' && n.props.value === 'all'));
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '同名剧' } }); ui.render(); ui.button('搜索').props.onClick();
    assert.deepEqual(calls, [['同名剧', 'hongguo'], ['同名剧', 'xifan'], ['同名剧', 'hema']], 'all searches start without waiting for each other');
    second.resolve({ success: true, results: [{ series_id: 'xifan:test:123', series_title: '同名剧' }] });
    first.resolve({ success: true, results: [{ series_id: '123', series_title: '同名剧' }] }); await ui.flush();
    const cards = ui.nodes().filter(n => n.props.className?.startsWith('search-card '));
    assert.equal(cards.length, 2, 'same title across sources must remain separately selectable');
    assert.ok(ui.nodes().some(n => n.props.className === 'badge' && n.children.includes('红果短剧')));
    assert.ok(ui.nodes().some(n => n.props.className === 'badge' && n.children.includes('西饭短剧')));
    cards[1].props.onClick(); await ui.flush(); assert.equal(resolved[0], 'xifan:test:123'); assert.equal(picked[0].series_id, 'xifan:test:123'); ui.unmount();
  });
  await test('season search ranks matching titles and exposes supplemental failures without hiding results', async () => {
    const exact = { series_id: '123', series_title: '双子房客' }, next = { series_id: '124', series_title: '双子房客第三季' };
    const ui = await mount('SearchPanel', { searchSeries: async (_kw, { source }) => source === 'hongguo'
      ? { success: true, results: [{ series_id: '125', series_title: '其他短剧' }, next, exact, exact], partial: true, error: '补充搜索未完成：连接超时' }
      : { success: true, results: [] } });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '双子房客' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
    const cards = ui.nodes().filter(n => n.props.className?.startsWith('search-card '));
    assert.deepEqual(cards.map(card => card.props.title), ['点击查看并下载: 双子房客', '点击查看并下载: 双子房客第三季', '点击查看并下载: 其他短剧']);
    assert.ok(ui.text().includes('找到 2 部标题匹配短剧')); assert.ok(ui.text().includes('其他结果（排在后面）'));
    assert.ok(ui.text().includes('补充搜索未完成：连接超时')); assert.ok(ui.find(n => n.props.role === 'status'));
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '新的剧名' } }); ui.render();
    assert.ok(!ui.text().includes('补充搜索未完成')); ui.unmount();
  });
  await test('all-source search keeps successful results when the other source fails', async () => {
    for (const failure of [{ success: false, error: '来源暂不可用' }, new Error('连接超时')]) {
      const ui = await mount('SearchPanel', { searchSeries: async (kw, { source }) => { if (source === 'hongguo') return { success: true, results: [{ series_id: '123', series_title: '仍可查看' }] }; if (failure instanceof Error) throw failure; return failure; } });
      ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('仍可查看')); assert.ok(ui.find(n => n.props.role === 'alert'), 'failed source must not be silently omitted');
      assert.ok(ui.text().includes(failure.message || failure.error)); assert.ok(!ui.text().includes('没有找到相关短剧')); ui.unmount();
    }
  });
  await test('all-source search failures are not shown as an empty successful search', async () => {
    const ui = await mount('SearchPanel', { searchSeries: async () => ({ success: false, error: '网络断开' }) });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
    assert.ok(ui.find(n => n.props.role === 'alert')); assert.ok(!ui.text().includes('没有找到相关短剧')); ui.unmount();
  });
  await test('load more locks duplicate clicks before a render', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => ({ success: true, results: source === 'hongguo' ? [{ series_id: '1000001', series_title: '首屏' }] : [], channel: 'web', page: 1, hasMore: source === 'hongguo' }),
      searchSeriesMore: () => { calls++; return pending.promise; },
    });
    ui.find(n => n.props['aria-label'] === '搜索短剧名称').props.onChange({ target: { value: '剧名' } }); ui.render();
    await ui.button('搜索').props.onClick(); await ui.flush();
    const click = ui.button('加载更多').props.onClick;
    const first = click(), duplicate = click();
    assert.equal(calls, 1, 'a duplicate click must not issue another request for the same page');
    pending.resolve({ success: true, results: [], page: 2, hasMore: false });
    await Promise.all([first, duplicate]); await ui.flush(); ui.unmount();
  });
  for (const transition of ['keyword', 'source', 'search', 'active']) await test(`load more stale completion preserves the new lock after ${transition}`, async () => {
    const old = deferred(), current = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => ({ success: true, results: [{ series_id: `${source}:1`, series_title: '当前首屏' }], channel: 'web', page: 1, hasMore: true }),
      searchSeriesMore: () => { calls++; return calls === 1 ? old.promise : current.promise; },
    });
    const source = () => ui.find(n => n.props['aria-label'] === '短剧来源');
    const input = () => ui.find(n => n.props['aria-label'] === '搜索短剧名称');
    source().props.onChange({ target: { value: 'hongguo' } }); ui.render();
    input().props.onChange({ target: { value: '旧词' } }); ui.render();
    await ui.button('搜索').props.onClick(); await ui.flush();
    const oldTask = ui.button('加载更多').props.onClick(); await ui.flush();
    if (transition === 'keyword') { input().props.onChange({ target: { value: '新词' } }); ui.render(); }
    if (transition === 'source') { source().props.onChange({ target: { value: 'hema' } }); ui.render(); }
    if (transition === 'active') { ui.setProps({ active: false }); ui.setProps({ active: true }); await ui.flush(); }
    else { await ui.button('搜索').props.onClick(); await ui.flush(); }
    const more = ui.button('加载更多');
    assert.ok(more && !more.props.disabled, 'returning to the page must allow a fresh paging request');
    const currentTask = more.props.onClick(); await ui.flush();
    old.resolve({ success: true, results: [{ series_id: '9999999', series_title: '过期第二页' }], channel: 'web', page: 2, hasMore: false });
    await oldTask; await ui.flush();
    assert.ok(ui.button('加载中…')?.props.disabled, 'an obsolete completion cannot unlock the current request');
    assert.ok(!ui.text().includes('过期第二页'), 'cancelled paging must not append its results');
    current.resolve({ success: true, results: [{ series_id: '8888888', series_title: '当前第二页' }], channel: 'web', page: 2, hasMore: false });
    await currentTask; await ui.flush();
    assert.ok(ui.text().includes('当前第二页')); ui.unmount();
  });
  await test('load more deadline keeps completed sources and retries only the unfinished page', async () => {
    const old = deferred(), retry = deferred(), calls = [];
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => ({ success: true, results: source === 'xifan' ? [] : [{ series_id: `${source}:1`, series_title: `${source}首屏` }], channel: 'web', page: 1, cursor: { page: 1 }, hasMore: source !== 'xifan' }),
      searchSeriesMore: (_kw, options) => {
        calls.push(options);
        if (options.source === 'hongguo') return Promise.resolve({ success: true, results: [{ series_id: '1000002', series_title: '已完成第二页' }], channel: 'web', page: 2, hasMore: false });
        return calls.filter(call => call.source === 'hema').length === 1 ? old.promise : retry.promise;
      },
    });
    ui.find(n => n.props['aria-label'] === '搜索短剧名称').props.onChange({ target: { value: '剧名' } }); ui.render();
    await ui.button('搜索').props.onClick(); await ui.flush();
    const firstTask = ui.button('加载更多').props.onClick(); await ui.flush();
    ui.advanceTimers(25000); await ui.flush();
    assert.ok(ui.text().includes('已完成第二页'), 'one hanging source must not discard a completed page');
    assert.ok(ui.text().includes('河马短剧') && ui.text().includes('超时'));
    assert.ok(!ui.button('加载更多').props.disabled, 'the deadline must release its own request lock');
    const nextTask = ui.button('加载更多').props.onClick(); await ui.flush();
    assert.equal(calls.length, 3, 'a completed source must not be requested again');
    assert.equal(calls[2].source, 'hema'); assert.equal(calls[2].page, 2); assert.equal(calls[2].cursor.page, 1);
    old.resolve({ success: true, results: [{ series_id: 'hema:8', series_title: '超时迟到页' }], channel: 'web', page: 2, hasMore: false });
    await firstTask; await ui.flush();
    assert.ok(ui.button('加载中…')?.props.disabled); assert.ok(!ui.text().includes('超时迟到页'));
    retry.resolve({ success: true, results: [{ series_id: 'hema:2', series_title: '重试第二页' }], channel: 'web', page: 2, hasMore: false });
    await nextTask; await ui.flush();
    assert.ok(ui.text().includes('已完成第二页') && ui.text().includes('重试第二页'));
    assert.equal(ui.button('加载更多'), undefined); ui.unmount();
  });
  await test('load more follows the first-page channel and merges results', async () => {
    const calls = [];
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => source === 'hongguo'
        ? { success: true, results: [{ series_id: '1000001', series_title: '第一部' }], channel: 'web', page: 1, hasMore: true, cursor: { page: 1, nextPage: 2 } }
        : { success: true, results: [] },
      searchSeriesMore: async (_kw, options) => {
        calls.push(options);
        return { success: true, results: [{ series_id: '1000002', series_title: '第二部' }], channel: 'web', page: 2, hasMore: false, cursor: { page: 2, nextPage: null } };
      },
    });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '连载剧' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第一部'));
    await ui.button('加载更多').props.onClick(); await ui.flush();
    assert.equal(calls[0].source, 'hongguo');
    assert.equal(calls[0].channel, 'web');
    assert.equal(calls[0].page, 2);
    assert.equal(calls[0].cursor.page, 1);
    assert.equal(calls[0].cursor.nextPage, 2);
    assert.ok(ui.text().includes('第二部'), 'the second page must be merged into the list');
    assert.equal(ui.button('加载更多'), undefined, 'the button must disappear when no source has more');
    ui.unmount();
  });
  await test('empty hongguo results open the source page for the searched keyword', async () => {
    const opened = [];
    const ui = await mount('SearchPanel', {
      searchSeries: async () => ({ success: true, results: [] }),
      searchWindowShow: async (...args) => { opened.push(args); return { success: true }; },
    });
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'hongguo' } }); ui.render();
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '谁说 纨绔' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    await ui.button('打开来源页面').props.onClick(); await ui.flush();
    assert.deepEqual(opened[0], [true, `https://hongguoduanju.com/search/${encodeURIComponent('谁说 纨绔')}`]);
    ui.unmount();
  });
  await test('a search timeout still keeps results from sources that already finished', async () => {
    const pending = deferred();
    const ui = await mount('SearchPanel', { searchSeries: (kw, options) => options.source === 'hongguo'
      ? pending.promise
      : Promise.resolve({ success: true, results: [{ series_id: 'X', series_title: '先返回的剧' }] }) });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush(); await ui.flush();
    assert.ok(ui.text().includes('先返回的剧'), 'a fast source must render before a slow source finishes');
    ui.advanceTimers(26000); await ui.flush();
    assert.ok(ui.text().includes('先返回的剧'), 'completed sources must stay visible after another source times out');
    assert.ok(ui.text().includes('未返回结果'), 'the unfinished source must be named');
    assert.ok(ui.find(n => n.props.role === 'alert'), 'the timeout must be announced');
    pending.resolve({ success: true, results: [] }); await ui.flush(); ui.unmount();
  });
  await test('a failed progressive search pick stops loading and permits the same search again', async () => {
    const slow = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', {
      searchSeries: (_kw, options) => ++calls === 1 && options.source === 'hongguo'
        ? slow.promise
        : Promise.resolve({ success: true, results: [{ series_id: options.source + ':1', series_title: '先返回的剧' }] }),
      searchResolve: async () => ({ success: false, error: '详情解析失败示例' }),
    });
    await ui.flush();
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    const card = ui.find(n => n.props.className?.startsWith('search-card '));
    assert.ok(card, 'completed sources must be selectable while another source is pending');
    await card.props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('详情解析失败示例'));
    assert.equal(ui.button('搜索').props.disabled, false, 'a failed detail pick must leave search enabled');
    ui.advanceTimers(26000); await ui.flush();
    assert.ok(!ui.text().includes('正在寻找相关短剧'));
    ui.button('搜索').props.onClick(); await ui.flush();
    assert.equal(calls, 6, 'the same keyword must start a new search even while an old source is pending');
    slow.resolve({ success: true, results: [{ series_id: 'old', series_title: '过期结果' }] }); await ui.flush();
    assert.ok(!ui.text().includes('过期结果'));
    assert.equal(ui.button('搜索').props.disabled, false);
    ui.unmount();
  });

  await test('a stuck all-source search stops spinning after the safety timeout', async () => {
    const pending = deferred();
    const ui = await mount('SearchPanel', { searchSeries: () => pending.promise });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    ui.advanceTimers(26000); await ui.flush();
    assert.ok(ui.text().includes('搜索超时'), 'a stuck search must surface a timeout');
    assert.ok(!ui.text().includes('正在寻找相关短剧'), 'loading copy must stop after the timeout');
    pending.resolve({ success: true, results: [] }); await ui.flush(); ui.unmount();
  });

  await test('xifan search source change ignores late searches and detail picks', async () => {
    const old = deferred(), pick = deferred(), picked = []; const calls = [];
    const ui = await mount('SearchPanel', { searchSeries: (kw, options) => { calls.push(options); return options?.source === 'xifan' ? Promise.resolve({ success: true, results: [{ series_id: 'X', series_title: '西饭搜索' }] }) : old.promise; }, searchResolve: () => pick.promise }, { onSelectSeries: d => picked.push(d) });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render(); ui.button('搜索').props.onClick(); ui.render();
    const source = ui.find(n => n.props['aria-label'] === '短剧来源'); assert.ok(source, 'source selector missing');
    source.props.onChange({ target: { value: 'xifan' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
    old.resolve({ success: true, results: [{ series_id: 'H', series_title: '旧搜索' }] }); await ui.flush();
    assert.ok(ui.text().includes('西饭搜索')); assert.ok(!ui.text().includes('旧搜索'));
    ui.find(n => n.props.className?.startsWith('search-card ')).props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'hongguo' } }); ui.render();
    pick.resolve(ok(detail('X'))); await ui.flush(); assert.equal(picked.length, 0); assert.equal(calls[0].source, 'hongguo'); ui.unmount();
  });
  await test('xifan locked episodes are excluded from every download selection', async () => {
    const data = detail('xifan:test:A'); data.episodes[0].locked = true; let submitted;
    const ui = await mount('HongguoDownload', { hongguoDownloadBatch: async p => { submitted = p; return { success: true, count: p.episodes.length }; } });
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
    assert.ok(ui.button('下载选中集数 (1/2)'), 'default must exclude locked');
    for (const label of ['全选', '前 10 集', '前 30 集', '后 30 集']) { ui.button(label).props.onClick(); ui.render(); assert.ok(ui.button('下载选中集数 (1/2)'), label); }
    ui.button('反选').props.onClick(); ui.render(); assert.ok(ui.button('下载选中集数 (0/2)'));
    ui.find(n => n.props['aria-label'] === '选择集数范围').props.onChange({ target: { value: '1-2' } }); ui.render(); ui.button('应用').props.onClick(); ui.render();
    assert.ok(ui.button('下载选中集数 (1/2)')); assert.ok(ui.find(n => n.props.className?.startsWith('episode-card') && n.props.disabled));
    await ui.button('下载选中集数').props.onClick(); assert.equal(submitted.episodes.length, 1); assert.equal(submitted.episodes[0].vid_index, 2); ui.unmount();
  });
  const textExportFixture = async (api = {}, seriesId = '7503745441910017049') => {
    let listener, unsubscribed = false;
    const requests = [], saved = [];
    const ui = await mount('HongguoDownload', {
      getSettings: async () => ({ export_text: { comments: true } }),
      saveSettings: async settings => { saved.push(settings); return { success: true }; },
      hongguoDownloadBatch: async payload => { requests.push(payload); return { success: true, count: 2, exportRequested: true, requestId: payload.requestId }; },
      onTextExportDone: cb => { listener = cb; return () => { unsubscribed = true; }; },
      ...api,
    });
    await ui.flush();
    const select = id => { ui.find(n => n.props.onSelectSeries).props.onSelectSeries(detail(id)); ui.render(); };
    select(seriesId);
    return { ui, requests, saved, select, unsubscribed: () => unsubscribed,
      emit: (request, result = {}) => { assert.equal(typeof listener, 'function', 'must subscribe to text export results'); listener({ requestId: request.requestId, seriesId: request.seriesId, kinds: request.export, comments: { ok: 2, fail: 0, skipped: 0, partial: 0 }, ...result }); ui.render(); },
      check: (label, checked) => { const box = ui.find(n => n.props.type === 'checkbox' && n.props['aria-label'] === label); assert.ok(box, `missing ${label} export checkbox`); box.props.onChange({ target: { checked } }); ui.render(); },
    };
  };
  await test('HongguoDownload text export completion before response stays completed', async () => {
    const pending = deferred(); let request;
    const f = await textExportFixture({ hongguoDownloadBatch: payload => { request = payload; return pending.promise; } });
    const submit = f.ui.button('下载选中集数').props.onClick(); f.ui.render();
    assert.match(request.requestId || '', /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i, 'each submission needs a UUID');
    assert.ok(f.ui.text().includes('正在后台导出'), 'pending must be visible before the response');
    f.emit(request); assert.ok(f.ui.text().includes('评论 2'));
    pending.resolve({ success: true, count: 2, exportRequested: true, requestId: request.requestId }); await submit; await f.ui.flush();
    assert.ok(f.ui.text().includes('评论 2')); assert.ok(!f.ui.text().includes('正在后台导出'));
    assert.equal(f.saved[0]?.export_text.comments, true); f.ui.unmount(); assert.equal(f.unsubscribed(), true);
  });
  await test('HongguoDownload text export snapshot keeps failures and partial after checkbox changes', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.check('评论', false); f.check('弹幕', true);
    f.emit(f.requests[0], { comments: { ok: 1, fail: 1, skipped: 0, partial: 1 }, danmaku: { ok: 0, fail: 0, skipped: 0, partial: 0 } });
    assert.ok(f.ui.text().includes('评论 1')); assert.ok(f.ui.text().includes('失败1')); assert.ok(f.ui.text().includes('部分1'));
    assert.ok(!f.ui.text().includes('弹幕 0')); f.ui.unmount();
  });
  await test('HongguoDownload text export distinguishes empty files from actual content', async () => {
    const f = await textExportFixture({ getSettings: async () => ({ export_text: { danmaku: true } }) });
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.emit(f.requests[0], { danmaku: { ok: 2, fail: 0, skipped: 0, partial: 0, items: 0, empty: 2 } });
    assert.ok(f.ui.text().includes('0 条'));
    assert.ok(f.ui.text().includes('空数据2份'));
    f.ui.unmount();
  });
  await test('HongguoDownload text export ignores older requestId for the same series', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.ok(f.requests[0].requestId); assert.notEqual(f.requests[0].requestId, f.requests[1].requestId);
    f.emit(f.requests[0], { failed: true, error: '旧任务失败' });
    assert.ok(f.ui.text().includes('正在后台导出')); assert.ok(!f.ui.text().includes('旧任务失败'));
    f.emit(f.requests[1]); assert.ok(f.ui.text().includes('评论 2'));
    f.emit(f.requests[0], { failed: true, error: '旧任务失败' }); assert.ok(!f.ui.text().includes('旧任务失败')); f.ui.unmount();
  });
  await test('HongguoDownload text export labels source unavailable separately from empty and failure', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.emit(f.requests[0], { comments: { ok: 0, fail: 0, skipped: 0, partial: 0, items: 0, empty: 0, unavailable: 2 } });
    const note = f.ui.find(n => n.props.className === 'batch-export-note' && n.props.role === 'status').children.join('');
    assert.ok(note.includes('来源未开放2集'));
    assert.ok(!note.includes('空数据'));
    assert.ok(!note.includes('失败'));
    f.ui.unmount();
  });
  await test('HongguoDownload text export ignores late results after changing series', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.select('7503745441910017050'); f.emit(f.requests[0], { failed: true, error: '前剧失败' });
    assert.ok(!f.ui.text().includes('前剧失败')); assert.ok(!f.ui.text().includes('正在后台导出'));
    f.select(f.requests[0].seriesId); f.emit(f.requests[0]); assert.ok(!f.ui.text().includes('评论 2')); f.ui.unmount();
  });
  await test('HongguoDownload text export keeps unsent choices across active changes and refreshes quality', async () => {
    let quality = 'auto';
    const f = await textExportFixture({ getSettings: async () => ({ download_quality: quality, export_text: { comments: true } }) });
    f.check('评论', false); f.check('剧评', true);
    f.ui.setProps({ active: false }); quality = '720p'; f.ui.setProps({ active: true }); await f.ui.flush();
    assert.equal(f.ui.find(n => n.props['aria-label'] === '评论').props.checked, false);
    assert.equal(f.ui.find(n => n.props['aria-label'] === '剧评').props.checked, true);
    assert.equal(f.ui.find(n => n.type === 'select' && n.props['aria-describedby'] === 'batch-quality-hint').props.value, '720p'); f.ui.unmount();
  });
  await test('HongguoDownload text export is hidden and disabled for non Hongguo sources', async () => {
    const f = await textExportFixture({}, 'xifan:test:A');
    assert.ok(!f.ui.find(n => n.props.type === 'checkbox' && n.props['aria-label'] === '评论'));
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.deepEqual(JSON.parse(JSON.stringify(f.requests[0].export)), { danmaku: false, comments: false, reviews: false });
    assert.ok(!f.ui.text().includes('正在后台导出')); f.ui.unmount();
  });
  for (const rejected of [false, true]) await test(`HongguoDownload text export preference save ${rejected ? 'rejection' : 'failure'} does not claim video failure`, async () => {
    const f = await textExportFixture({ saveSettings: async () => { if (rejected) throw new Error('磁盘不可写'); return { success: false, error: '磁盘不可写' }; } });
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.ok(f.ui.text().includes('已成功将 2 集提交')); assert.ok(f.ui.text().includes('导出选项未保存')); assert.ok(f.ui.text().includes('磁盘不可写'));
    assert.ok(!f.ui.text().includes('提交下载异常')); f.emit(f.requests[0]); assert.ok(f.ui.text().includes('评论 2')); f.ui.unmount();
  });
  await test('HongguoDownload text export failed submission clears pending and does not save preferences', async () => {
    const f = await textExportFixture({ hongguoDownloadBatch: async () => ({ success: false, error: '无法加入队列' }) });
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.ok(f.ui.text().includes('无法加入队列')); assert.ok(!f.ui.text().includes('正在后台导出')); assert.equal(f.saved.length, 0); f.ui.unmount();
  });
  await test('xifan browse locks selection and starts the first unlocked episode', async () => {
    const data = detail('X'); data.episodes[0].locked = true; let played, submitted;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'X', series_title: 'X' }] }), searchResolve: async () => ok(data), getSeriesEpisodes: async () => ok(data), playSeries: async p => { played = p; return { success: false }; }, hongguoDownloadBatch: async p => { submitted = p; return { success: false }; } });
    await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); await ui.flush();
    assert.ok(ui.button('下载选中 (1)')); ui.button('全选').props.onClick(); ui.render(); assert.ok(ui.button('下载选中 (1)'));
    ui.find(n => n.props['aria-label'] === '选择集数范围').props.onChange({ target: { value: '1-2' } }); ui.render(); ui.button('应用').props.onClick(); ui.render(); assert.ok(ui.button('下载选中 (1)'));
    await ui.button('立即播放').props.onClick(); assert.equal(played.vidIndex, 2);
    await ui.button('下载选中').props.onClick(); assert.equal(submitted.episodes.length, 1); assert.equal(submitted.episodes[0].vid_index, 2); ui.unmount();
  });
  await test('xifan player skips locked episodes in auto next and download missing', async () => {
    const data = detail('X'); data.total = 3; data.episodes.push(episode(3)); data.episodes[1].locked = true;
    const requested = [], downloaded = [];
    const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'X' }], getSeriesEpisodes: async () => ok(data), getPlaybackPosition: async () => null, prepareOnlinePlay: async p => { requested.push(p); return { success: true, url: `hongguo-stream://${p.vidIndex}` }; }, downloadSingleEpisode: async (sid, n) => { downloaded.push(n); return { success: true, count: 1 }; } }, { target: { seriesId: 'X', vidIndex: 1, ts: 1 } });
    await ui.flush(); const locked = ui.find(n => n.props['aria-label'] === '第 2 集'); assert.equal(locked.props.disabled, true);
    locked.props.onClick(); await ui.flush(); assert.equal(requested.length, 1, 'handler must also guard locked');
    ui.find(n => n.type === 'video').props.onEnded(); await ui.flush(); assert.equal(requested.at(-1).vidIndex, 3);
    await ui.button('下载未完成集').props.onClick(); assert.deepEqual(downloaded, [1, 3]); ui.unmount();
  });
  await test('xifan merge progress retains completed episode count', async () => {
    let update;
    const ui = await mount('DownloadManager', { getDownloadTasks: async () => [], getSeriesList: async () => [], getMergeTasks: async () => [{ id: 'm', seriesTitle: '合并', total: 72, done: 0, progress: 0, status: 'running' }], onMergeProgress: fn => { update = fn; return () => {}; } });
    await ui.flush(); update({ id: 'm', progress: 35, done: 24 }); ui.render(); assert.ok(ui.text().includes('24/72 集')); ui.unmount();
  });
  await test('app navigation keeps visited pages and marks background pages inactive', async () => {
    const ui = await mount('../App', { getAppInfo: async () => ({ platform: 'darwin' }) });
    await ui.flush(); ui.button('设置').props.onClick(); ui.render();
    assert.ok(ui.find(n => n.props['data-page'] === 'browse')?.props.hidden, 'browse must remain mounted but hidden');
    assert.equal(ui.find(n => n.props['data-page'] === 'settings')?.props.hidden, false);
    ui.button('我的剧库').props.onClick(); ui.render(); ui.button('发现短剧').props.onClick(); ui.render();
    const player = ui.find(n => n.props['data-page'] === 'player');
    assert.ok(player?.props.hidden, 'visited player must be retained');
    assert.equal(player.children[0]?.props.active, false, 'hidden player must receive inactive state');
    assert.equal(ui.nodes().filter(n => n.props['data-page'] === 'browse').length, 1);
    ui.unmount();
  });
  await test('app ordinary navigation preserves the last playback target', async () => {
    let navigate;
    const ui = await mount('../App', { getAppInfo: async () => ({ platform: 'darwin' }), onNavigate: fn => { navigate = fn; return () => {}; } });
    await ui.flush(); navigate({ page: 'player', payload: { seriesId: 'A', vidIndex: 2 } }); ui.render();
    const player = () => ui.find(n => n.props['data-page'] === 'player').children[0];
    const target = player().props.target;
    assert.equal(target.seriesId, 'A'); assert.equal(target.vidIndex, 2);
    ui.button('下载管理').props.onClick(); ui.render();
    assert.equal(player().props.target, target, 'background navigation must not reset playback initialization');
    ui.button('我的剧库').props.onClick(); ui.render();
    assert.equal(player().props.target, target, 'returning must keep the same playback target');
    ui.unmount();
  });
  await test('download keeps its search panel mounted while selecting episodes', async () => {
    const ui = await mount('HongguoDownload', {});
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(detail('A')); ui.render();
    assert.ok(ui.find(n => n.props.onSelectSeries), 'search results must survive selecting a series');
    ui.button('搜索剧集').props.onClick(); ui.render();
    assert.ok(ui.button('下载选中集数 (2/2)'), 'episode selection must survive returning to search');
    ui.unmount();
  });
  await test('search keyboard ignores IME confirmation and duplicate Enter', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', { searchSeries: () => { calls++; return pending.promise; } });
    const input = () => ui.find(n => n.props['aria-label'] === '搜索短剧名称');
    input().props.onChange({ target: { value: '短剧' } }); ui.render();
    input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {} });
    assert.equal(calls, 0, 'confirming an IME candidate must not search');
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} }); ui.render();
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    assert.equal(calls, 3, 'same pending all-source search must call each source only once');
    pending.resolve({ success: true, results: [] }); await ui.flush(); ui.unmount();
  });
  await test('resolve keyboard ignores IME confirmation and duplicate Enter', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('HongguoDownload', { hongguoResolve: () => { calls++; return pending.promise; } });
    ui.button('粘贴链接').props.onClick(); ui.render();
    const input = () => ui.find(n => n.props['aria-label'] === '短剧分享链接或剧集 ID');
    input().props.onChange({ target: { value: 'A' } }); ui.render();
    input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {} });
    assert.equal(calls, 0);
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} }); input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    assert.equal(calls, 1); pending.resolve(ok(detail('A'))); await ui.flush(); ui.unmount();
  });
  for (const file of ['HongguoDownload', 'Browse']) await test(`${file} range accepts Chinese separators and rejects partial numbers without changing selection`, async () => {
    const data = detail('range'); data.total = 3; data.episodes.push(episode(3));
    const ui = await mount(file, { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'range', series_title: 'range' }] }), searchResolve: async () => ok(data), getSeriesEpisodes: async () => ok(data) });
    if (file === 'Browse') { await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); await ui.flush(); }
    else { ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render(); }
    const input = () => ui.find(n => n.props['aria-label'] === '选择集数范围');
    input().props.onChange({ target: { value: '1，3' } }); ui.render(); ui.button('应用').props.onClick(); ui.render();
    const selected = () => ui.nodes().filter(n => n.props['aria-pressed'] === true && /episode-card|ep-chip/.test(n.props.className || '')).length;
    assert.equal(selected(), 2, 'Chinese commas must select both episodes');
    input().props.onChange({ target: { value: '2oops' } }); ui.render(); ui.button('应用').props.onClick(); ui.render();
    assert.equal(selected(), 2, 'invalid input must preserve selection');
    assert.ok(ui.find(n => n.props.role === 'alert'), 'invalid range needs visible feedback'); ui.unmount();
  });
  await test('proxy test ignores results after the draft changes or closes', async () => {
    const pending = deferred();
    const ui = await mount('Settings', { getSettings: async () => ({ proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: 7890 }), testProxy: () => pending.promise });
    await ui.flush(); ui.button('配置代理').props.onClick(); ui.render(); ui.button('测试连接').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '代理端口').props.onChange({ target: { value: '7891' } }); ui.render();
    pending.resolve({ success: true, message: 'OLD_CONFIG_OK' }); await ui.flush();
    assert.ok(!ui.text().includes('OLD_CONFIG_OK'), 'old test result must not describe the edited draft'); ui.unmount();
  });
  await test('proxy password save and clear refresh the UI without replaying credentials', async () => {
    let stored = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: 7890, proxy_username: 'test-user', proxy_password: '' };
    const submitted = [];
    const ui = await mount('Settings', {
      getSettings: async () => {
        const { proxy_password, clear_proxy_password, ...visible } = stored;
        return { ...visible, proxy_password_set: !!proxy_password };
      },
      saveSettings: async next => {
        submitted.push({ ...next });
        stored = { ...stored, ...next, proxy_password: next.clear_proxy_password ? '' : next.proxy_password || stored.proxy_password };
        return { success: true };
      },
    });
    await ui.flush();
    ui.button('配置代理').props.onClick(); ui.render();
    const password = () => ui.find(n => n.props['aria-label'] === '代理密码');
    password().props.onChange({ target: { value: 'fixture-password' } }); ui.render();
    await ui.button('保存并生效').props.onClick(); await ui.flush();
    assert.equal(stored.proxy_password, 'fixture-password');
    assert.equal(ui.find(n => n.props.role === 'dialog'), undefined);
    ui.button('配置代理').props.onClick(); ui.render();
    assert.equal(password().props.value, '');
    assert.equal(password().props.placeholder, '已保存，留空表示不修改');
    assert.ok(ui.button('清除已保存密码'), 'first password save must immediately enable clearing');
    ui.button('取消').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/fixture-downloads' } }); ui.render();
    await ui.button('保存设置').props.onClick(); await ui.flush();
    assert.equal(Object.hasOwn(submitted.at(-1), 'proxy_password'), false, 'ordinary save must not replay the password');
    ui.button('配置代理').props.onClick(); ui.render();
    ui.button('清除已保存密码').props.onClick(); ui.render();
    await ui.button('保存并生效').props.onClick(); await ui.flush();
    assert.equal(stored.proxy_password, '');
    ui.button('配置代理').props.onClick(); ui.render();
    assert.equal(password().props.placeholder, '密码');
    assert.equal(ui.button('清除已保存密码'), undefined, 'cleared password must not appear saved');
    ui.button('取消').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/fixture-downloads-next' } }); ui.render();
    await ui.button('保存设置').props.onClick(); await ui.flush();
    assert.equal(Object.hasOwn(submitted.at(-1), 'proxy_password'), false);
    assert.equal(Object.hasOwn(submitted.at(-1), 'clear_proxy_password'), false);
    assert.equal(stored.proxy_password, '');
    ui.unmount();
  });
  await test('settings failed save reports the reason and retains the draft', async () => {
    const ui = await mount('Settings', { getSettings: async () => ({ root: '/old' }), saveSettings: async () => ({ success: false, error: '磁盘空间不足' }) });
    await ui.flush(); ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/new' } }); ui.render();
    await ui.button('保存设置').props.onClick(); ui.render();
    assert.ok(ui.text().includes('磁盘空间不足')); assert.equal(ui.find(n => n.props['aria-label'] === '下载目录').props.value, '/new');
    assert.ok(!ui.text().includes('已保存')); ui.unmount();
  });
  await test('settings reactivation reflects playback switches while keeping the draft', async () => {
    let stored = { root: '/old', auto_delete_watched: false, cache_next_episode: false, compat_mode: false };
    const ui = await mount('Settings', { getSettings: async () => ({ ...stored }) });
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/new' } }); ui.render();
    ui.setProps({ active: false });
    stored = { ...stored, auto_delete_watched: true, cache_next_episode: true, compat_mode: true };
    ui.setProps({ active: true }); await ui.flush();
    const label = text => ui.find(n => n.type === 'label' && n.children.some(child => child?.props?.className === 'proxy-switch-text' && child.children[0] === text));
    for (const [text, key] of [['看完自动删除', 'auto_delete_watched'], ['缓存后续 2 集', 'cache_next_episode'], ['自动兼容模式', 'compat_mode']]) {
      const control = label(text);
      assert.ok(control, text);
      assert.equal(control.children.find(n => n?.type === 'input').props.checked, stored[key], `${text} must reflect the latest playback setting`);
    }
    assert.equal(ui.find(n => n.props['aria-label'] === '下载目录').props.value, '/new', 'refreshing must keep the unsaved draft');
    ui.unmount();
  });
  await test('settings retained drafts preserve newer playback options and retry explicit edits', async () => {
    let stored = { root: '/old', auto_delete_watched: true, cache_next_episode: true, compat_mode: true };
    let fail = true;
    const submitted = [];
    const ui = await mount('Settings', {
      getSettings: async () => ({ ...stored }),
      saveSettings: async next => {
        submitted.push({ ...next });
        if (fail) return { success: false, error: '磁盘空间不足' };
        stored = { ...stored, ...next };
        return { success: true };
      },
    });
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/new' } }); ui.render();
    ui.setProps({ active: false });
    stored = { ...stored, auto_delete_watched: false, cache_next_episode: false, compat_mode: false };
    ui.setProps({ active: true }); await ui.flush();
    await ui.button('保存设置').props.onClick(); await ui.flush();
    assert.equal(Object.hasOwn(submitted.at(-1), 'auto_delete_watched'), false, 'unrelated save must not resubmit stale auto-delete');
    assert.equal(ui.find(n => n.props['aria-label'] === '下载目录').props.value, '/new', 'failed save retains draft');
    fail = false;
    await ui.button('保存设置').props.onClick(); await ui.flush();
    assert.equal(stored.root, '/new');
    for (const key of ['auto_delete_watched', 'cache_next_episode', 'compat_mode']) assert.equal(stored[key], false, `preserve latest ${key}`);
    const autoDelete = ui.find(n => n.type === 'label' && n.children.some(child => child?.props?.className === 'proxy-switch-text' && child.children[0] === '看完自动删除'));
    autoDelete.children.find(n => n?.type === 'input').props.onChange({ target: { checked: true } }); ui.render();
    await ui.button('保存设置').props.onClick(); await ui.flush();
    assert.equal(stored.auto_delete_watched, true, 'explicit user edit must still apply');
    stored.auto_delete_watched = false;
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/next' } }); ui.render();
    await ui.button('保存设置').props.onClick(); await ui.flush();
    assert.equal(stored.auto_delete_watched, false, 'successful save clears the earlier edit intent');
    ui.unmount();
  });
  await test('settings download_codec and concurrency selects save immediately and roll back on failure', async () => {
    let stored = { root: '/old', download_codec: 'h264', max_concurrent: 3, max_concurrent_transcode: 1 };
    let failSave = false;
    const submitted = [];
    const ui = await mount('Settings', {
      getSettings: async () => ({ ...stored }),
      saveSettings: async next => {
        submitted.push({ ...next });
        if (failSave) return { success: false, error: '写入失败' };
        stored = { ...stored, ...next };
        return { success: true };
      },
    });
    await ui.flush();
    const codecSelect = () => ui.find(n => n.props.id === 'default-download-codec');
    const dlSelect = () => ui.find(n => n.props['aria-label'] === '最大并发下载数');
    const transcodeSelect = () => ui.find(n => n.props.id === 'max-concurrent-transcode');
    await codecSelect().props.onChange({ target: { value: 'hevc' } }); await ui.flush();
    assert.deepEqual(submitted.at(-1), { download_codec: 'hevc' });
    assert.equal(stored.download_codec, 'hevc');
    assert.equal(codecSelect().props.value, 'hevc');

    await dlSelect().props.onChange({ target: { value: '8' } }); await ui.flush();
    assert.deepEqual(submitted.at(-1), { max_concurrent: 8 });
    assert.equal(stored.max_concurrent, 8);

    await transcodeSelect().props.onChange({ target: { value: '6' } }); await ui.flush();
    assert.deepEqual(submitted.at(-1), { max_concurrent_transcode: 6 });
    assert.equal(stored.max_concurrent_transcode, 6);
    assert.equal(transcodeSelect().props.value, 6);

    // Failed save must roll back UI value and show alert.
    failSave = true;
    await transcodeSelect().props.onChange({ target: { value: '2' } }); await ui.flush();
    assert.equal(transcodeSelect().props.value, 6);
    assert.ok(ui.text().includes('写入失败'));
    ui.unmount();
  });

  const immersiveItems = [
    { series_id: '100001', series_title: '沉浸甲', episode_count: 3 },
    { series_id: '100002', series_title: '沉浸乙', episode_count: 3 },
    { series_id: '100003', series_title: '沉浸丙', episode_count: 3 },
  ];
  async function immersiveFixture({ storage, resolve } = {}) {
    const targets = [], navigations = [];
    const api = {
      browseList: async () => ({ success: true, results: immersiveItems, hasMore: false }),
      getPublicDetails: async () => ({ success: true, reviews: { items: [] } }),
      searchResolve: resolve || (async id => ok({ series_id: id, episodes: [{ vid_index: 1 }] })),
      playSeries: async payload => { navigations.push(payload); return { success: true }; },
    };
    let ui;
    ui = await mount('ImmersiveFeed', api,
      { active: true, onTargetChange: target => { targets.push(target); ui?.setProps({ target }); } }, storage);
    await ui.flush();
    // Initial target can commit before mount returns.
    ui.setProps({ target: targets.at(-1) || null }); await ui.flush();
    return {
      api, ui, targets, navigations,
      player: () => ui.find(n => n.props.immersive === true),
      openDislike: async () => {
        const feed = ui.find(n => typeof n.props.className === 'string' && n.props.className.includes('immersive-feed'));
        if (feed.props.ref && !feed.props.ref.current) {
          feed.props.ref.current = {
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
            addEventListener() {},
            removeEventListener() {},
          };
        }
        feed.props.onContextMenu({ preventDefault() {}, clientX: 100, clientY: 100, target: {} });
        await ui.flush();
        return ui.button('不喜欢');
      },
      favoriteButton: () => ui.find(n => n.type === 'button' && n.props['aria-label'] === '已收藏'),
    };
  }
  await test('immersive preparation stays local and hiding rolls back when the next drama fails', async () => {
    let fail = false;
    const h = await immersiveFixture({ resolve: async id => fail ? { success: false, error: '下一部失败' } : ok({ series_id: id, episodes: [{ vid_index: 1 }] }) });
    try {
      const previous = h.targets.at(-1)?.seriesId;
      assert.ok(previous);
      assert.equal(h.navigations.length, 0, 'immersive requests must not send IPC navigation');
      fail = true;
      await (await h.openDislike()).props.onClick(); await h.ui.flush();
      assert.equal(h.targets.at(-1)?.seriesId, previous);
      assert.equal(h.player()?.props.target.seriesId, previous);
      assert.equal(h.ui.localStorage.getItem('hongguo:immersive-hidden:v1'), null);
      assert.ok(h.ui.text().includes('下一部失败'));
    } finally { h.ui.unmount(); }
  });
  await test('immersive hiding commits only after the next drama resolves', async () => {
    let pending, waiting = false, nextId;
    const h = await immersiveFixture({ resolve: async id => {
      if (!waiting) return ok({ series_id: id, episodes: [{ vid_index: 1 }] });
      nextId = id; return (pending = deferred()).promise;
    } });
    try {
      const previous = h.targets.at(-1)?.seriesId;
      waiting = true;
      const dislike = await h.openDislike();
      const request = dislike.props.onClick(); await h.ui.flush();
      assert.equal(h.ui.localStorage.getItem('hongguo:immersive-hidden:v1'), null);
      assert.equal(h.player()?.props.target.seriesId, previous);
      pending.resolve(ok({ series_id: nextId, episodes: [{ vid_index: 1 }] }));
      await request; await h.ui.flush();
      assert.deepEqual(JSON.parse(h.ui.localStorage.getItem('hongguo:immersive-hidden:v1')), [previous]);
      assert.equal(h.player()?.props.target.seriesId, nextId);
    } finally { h.ui.unmount(); }
  });
  for (const count of [1, 2]) await test(`immersive follow removal synchronizes target with ${count} favorite(s)`, async () => {
    const storage = memoryStorage({ 'hongguo:public-library:v1': JSON.stringify(immersiveItems.slice(0, count).map(item => ({ id: item.series_id, title: item.series_title, published_at: null, favorite: true }))) });
    const h = await immersiveFixture({ storage });
    try {
      h.ui.button('关注').props.onClick(); await h.ui.flush();
      const previous = h.targets.at(-1).seriesId;
      await h.favoriteButton().props.onClick(); await h.ui.flush();
      if (count === 1) {
        assert.equal(h.player(), undefined);
        assert.equal(h.targets.at(-1), null, 'empty follow list clears target');
      } else {
        assert.notEqual(h.targets.at(-1)?.seriesId, previous);
        assert.equal(h.player()?.props.target.seriesId, h.targets.at(-1)?.seriesId);
      }
    } finally { h.ui.unmount(); }
  });
  await test('immersive leaving during resolution drops the late playback target', async () => {
    const pending = deferred();
    const h = await immersiveFixture({ resolve: () => pending.promise });
    h.ui.unmount();
    pending.resolve(ok({ series_id: '100001', episodes: [{ vid_index: 1 }] }));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.equal(h.targets.length, 0);
    assert.equal(h.navigations.length, 0);
  });


  await test('immersive follow ignores late catalogs and keeps playing identity after library reorder', async () => {
    const pending = deferred(), targets = [];
    const favorites = immersiveItems.slice(0, 2).map(item => ({ id: item.series_id, title: item.series_title, published_at: null, favorite: true }));
    const ui = await mount('ImmersiveFeed', {
      browseList: () => pending.promise,
      getPublicDetails: async () => ({ success: true, reviews: { items: [] } }),
      searchResolve: async id => ok({ series_id: id, episodes: [{ vid_index: 2 }] }),
      playSeries: async () => { throw new Error('must not navigate'); },
    }, { onTargetChange: target => { targets.push(target); ui.setProps({ target }); } }, memoryStorage({ 'hongguo:public-library:v1': JSON.stringify(favorites) }));
    try {
      ui.button('关注').props.onClick(); await ui.flush();
      const current = targets.at(-1)?.seriesId;
      assert.ok(current);
      pending.resolve({ success: true, results: immersiveItems, hasMore: false }); await ui.flush();
      assert.equal(targets.at(-1).seriesId, current);
      assert.equal(ui.find(n => n.props.immersive === true)?.props.target.seriesId, current);
      const reordered = JSON.parse(ui.localStorage.getItem('hongguo:public-library:v1')).reverse();
      ui.localStorage.setItem('hongguo:public-library:v1', JSON.stringify(reordered));
      ui.dispatchEvent(new Event('storage')); await ui.flush();
      assert.equal(targets.at(-1).seriesId, current);
      assert.equal(ui.find(n => n.props.immersive === true)?.props.target.seriesId, current);
      assert.ok(ui.text().includes('第 2 集'), 'resumed episode metadata must match target');
    } finally { ui.unmount(); }
  });
  await test('immersive restored hidden entries keep the existing playback selection', async () => {
    const h = await immersiveFixture();
    try {
      await (await h.openDislike()).props.onClick(); await h.ui.flush();
      const current = h.targets.at(-1)?.seriesId;
      assert.ok(current);
      assert.equal(h.player()?.props.target.seriesId, current);
      h.ui.button('猜你喜欢').props.onClick(); await h.ui.flush();
      assert.equal(h.player()?.props.target.seriesId, h.targets.at(-1)?.seriesId);
      assert.equal(h.navigations.length, 0);
    } finally { h.ui.unmount(); }
  });
  await test('immersive chrome ignores automatic episode pauses and appears for user pauses', async () => {
    const h = await immersiveFixture();
    try {
      h.ui.advanceTimers(2500); await h.ui.flush();
      const feed = () => h.ui.find(node => typeof node.props.className === 'string' && node.props.className.includes('immersive-feed'));
      assert.match(feed().props.className, /chrome-hidden/);
      h.player().props.onPlaybackTransitionChange(true); await h.ui.flush();
      assert.match(feed().props.className, /chrome-hidden/, 'automatic transition marks chrome hidden before media pauses');
      h.player().props.onPlaybackPausedChange(true, { automatic: true }); await h.ui.flush();
      assert.match(feed().props.className, /chrome-hidden/, 'automatic switching must not reveal immersive chrome');
      h.player().props.onPlaybackTransitionChange(false); await h.ui.flush();
      assert.match(feed().props.className, /chrome-hidden/, 'finishing the transition must not reveal hidden chrome');
      h.player().props.onPlaybackPausedChange(true, { automatic: false }); await h.ui.flush();
      assert.doesNotMatch(feed().props.className, /chrome-hidden/, 'a user pause reveals immersive chrome');
      h.player().props.onPlaybackPausedChange(false); h.ui.advanceTimers(2500); await h.ui.flush();
      assert.match(feed().props.className, /chrome-hidden/, 'resuming hides chrome again');
    } finally { h.ui.unmount(); }
  });
  await test('immersive follow retry opens the failed favorite again', async () => {
    const h = await immersiveFixture({ resolve: async id => id === '200001'
      ? { success: false, error: '关注剧打开失败' }
      : ok({ series_id: id, episodes: [{ vid_index: 1 }] }),
    storage: memoryStorage({ 'hongguo:public-library:v1': JSON.stringify([
      { id: '200001', title: '关注短剧', published_at: null, favorite: true },
    ]) }) });
    try {
      h.ui.button('关注').props.onClick(); await h.ui.flush();
      assert.ok(h.ui.text().includes('关注剧打开失败'));
      h.api.searchResolve = async id => ok({ series_id: id, episodes: [{ vid_index: 1 }] });
      await h.ui.button('重试').props.onClick(); await h.ui.flush();
      assert.equal(h.targets.at(-1)?.seriesId, '200001');
      assert.equal(h.player()?.props.target.seriesId, '200001');
    } finally { h.ui.unmount(); }
  });
  await test('account page shows a login prompt instead of an empty history before sign-in', async () => {
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => ({ success: true, signedIn: false, account: null }),
    });
    try {
      await ui.flush();
      assert.ok(ui.text().includes('请先登录红果账号查看 APP 观看记录。'));
      assert.ok(!ui.text().includes('APP 还没有观看记录。'));
      const calendar = ui.find(node => node.props?.embedded === true);
      assert.equal(calendar?.props.active, false, 'hidden favorites panel must remain inactive');
    } finally { ui.unmount(); }
  });
  await test('account progress needs an explicit opt-in and shows the last upload', async () => {
    const changes = [];
    let report;
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => ({ success: true, signedIn: true, account: { id: '42', nickname: '测试账号' } }),
      getAccountHistory: async () => ({ success: true, signedIn: true, results: [] }),
      onAccountProgress: cb => { report = cb; },
      setProgressSync: async (id, enabled) => {
        changes.push([id, enabled]);
        return { success: true, progress: { syncId: 'session' } };
      },
    });
    try {
      await ui.flush();
      const checkbox = () => ui.find(node => node.props?.type === 'checkbox');
      assert.equal(checkbox().props.checked, false);
      await checkbox().props.onChange({ target: { checked: true } });
      await ui.flush();
      assert.deepEqual(changes, [['42', true]]);
      assert.equal(checkbox().props.checked, true);
      report({ syncId: 'session', lastUpload: { title: '春日来信', index: 3, seconds: 19 } });
      await ui.flush();
      assert.ok(ui.text().includes('最近上报成功 · 《春日来信》第 3 集 19 秒'));
    } finally { ui.unmount(); }
  });
  await test('account history formats elapsed time as minutes and seconds', async () => {
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => ({ success: true, signedIn: true, account: { id: '42', nickname: '测试账号' } }),
      getAccountHistory: async () => ({ success: true, signedIn: true, results: [{
        series_id: '100001', series_title: '测试短剧', vid_index: 3, total: 10, currentTime: 95, updatedAt: Date.now(),
      }] }),
    });
    try {
      await ui.flush();
      assert.ok(ui.text().includes('1:35'));
      assert.ok(!ui.text().includes('95:35'));
    } finally { ui.unmount(); }
  });

  const officialFavoriteRow = {
    series_id: '100001',
    itemId: '2001',
    series_title: '官方收藏甲',
    cover: '',
    intro: '',
    total: 3,
    collectedAt: Date.now(),
    onShelf: true,
    contentType: 4,
    bookType: 5,
    folderIds: ['7'],
    folderNames: ['来源夹'],
    folderMemberships: [{ folderId: '7', folderName: '来源夹', itemId: '2001', contentType: 4, bookType: 5 }],
  };
  const officialFavoriteFolders = [
    { folder_id: '7', folder_name: '来源夹' },
    { folder_id: '8', folder_name: '目标夹' },
  ];
  const officialFavoritesApi = overrides => ({
    getAccountStatus: async () => ({ success: true, signedIn: true, account: { id: '42', nickname: '测试账号' } }),
    getAccountFavorites: async () => ({ success: true, signedIn: true, results: [officialFavoriteRow], folders: officialFavoriteFolders }),
    ...overrides,
  });
  await test('official favorites removes only after confirmed readback and keeps the row on failure', async () => {
    const calls = [];
    let succeed = false;
    const ui = await mount('OfficialFavorites', officialFavoritesApi({
      setAccountFavorite: async (...args) => {
        calls.push(args);
        return succeed
          ? { success: true, signedIn: true, confirmed: true, results: [], folders: officialFavoriteFolders }
          : { success: false, signedIn: true, confirmed: false, error: '回读未确认' };
      },
    }));
    try {
      await ui.flush();
      assert.ok(ui.button('取消收藏'));
      await ui.button('取消收藏').props.onClick(); await ui.flush();
      assert.deepEqual(calls[0], ['100001', false]);
      assert.ok(ui.button('取消收藏'));
      assert.ok(ui.text().includes('回读未确认'));
      succeed = true;
      await ui.button('取消收藏').props.onClick(); await ui.flush();
      assert.equal(ui.button('取消收藏'), undefined);
      assert.ok(ui.text().includes('已取消收藏《官方收藏甲》'));
    } finally { ui.unmount(); }
  });
  await test('official favorites moves with membership identity only after readback', async () => {
    const calls = [];
    const movedRow = {
      ...officialFavoriteRow,
      folderIds: ['8'],
      folderNames: ['目标夹'],
      folderMemberships: [{ folderId: '8', folderName: '目标夹', itemId: '2001', contentType: 4, bookType: 5 }],
    };
    const ui = await mount('OfficialFavorites', officialFavoritesApi({
      moveAccountFavorite: async payload => {
        calls.push(payload);
        return { success: true, signedIn: true, confirmed: true, results: [movedRow], folders: officialFavoriteFolders };
      },
    }));
    try {
      await ui.flush();
      const moveSelect = ui.nodes().find(node => node.type === 'select'
        && node.children?.some(option => option.props?.value === '8'));
      assert.ok(moveSelect);
      await moveSelect.props.onChange({ target: { value: '8' } }); await ui.flush();
      assert.equal(JSON.stringify(calls[0]), JSON.stringify({
        itemId: '2001', sourceFolderId: '7', targetFolderId: '8', content_type: 4, book_type: 5,
      }));
      assert.ok(ui.text().includes('目标夹'));
      assert.ok(ui.text().includes('已将《官方收藏甲》移动到“目标夹”'));
    } finally { ui.unmount(); }
  });
  await test('official favorites requires an explicit source when a row belongs to multiple folders', async () => {
    const calls = [];
    const folders = [...officialFavoriteFolders, { folder_id: '9', folder_name: '第三夹' }];
    const multiRow = {
      ...officialFavoriteRow,
      folderIds: ['7', '8'],
      folderNames: ['来源夹', '目标夹'],
      folderMemberships: [
        { folderId: '7', folderName: '来源夹', itemId: '2001', contentType: 4, bookType: 5 },
        { folderId: '8', folderName: '目标夹', itemId: '2001', contentType: 4, bookType: 5 },
      ],
    };
    const ui = await mount('OfficialFavorites', officialFavoritesApi({
      getAccountFavorites: async () => ({ success: true, signedIn: true, results: [multiRow], folders }),
      moveAccountFavorite: async payload => {
        calls.push(payload);
        return { success: true, signedIn: true, confirmed: true, results: [multiRow], folders };
      },
    }));
    try {
      await ui.flush();
      assert.ok(!ui.nodes().some(node => node.type === 'select'
        && node.children?.some(option => option.props?.value === '9')), 'all view must not guess a source membership');
      const folderSelect = ui.nodes().find(node => node.type === 'select'
        && node.children?.some(option => option.props?.value === 'folder:7'));
      assert.ok(folderSelect);
      folderSelect.props.onChange({ target: { value: 'folder:7' } }); await ui.flush();
      const moveSelect = ui.nodes().find(node => node.type === 'select'
        && node.children?.some(option => option.props?.value === '9'));
      assert.ok(moveSelect, 'selecting a source folder enables an unambiguous move');
      await moveSelect.props.onChange({ target: { value: '9' } }); await ui.flush();
      assert.equal(calls[0].sourceFolderId, '7');
      assert.equal(calls[0].targetFolderId, '9');
    } finally { ui.unmount(); }
  });
  await test('official favorites exposes an incomplete folder read', async () => {
    const ui = await mount('OfficialFavorites', officialFavoritesApi({
      getAccountFavorites: async () => ({
        success: true, signedIn: true, complete: false, warning: '收藏夹读取不完整',
        results: [officialFavoriteRow], folders: officialFavoriteFolders,
      }),
    }));
    try {
      await ui.flush();
      assert.ok(ui.text().includes('收藏夹读取不完整'));
      assert.ok(ui.button('取消收藏'));
    } finally { ui.unmount(); }
  });

  await test('NewDramas prewarms device, handles progressive calendar updates with requestId isolation, and slices large day lists', async () => {
    let prewarmCalls = 0;
    let calendarUpdateListener = null;
    const calendarCalls = [];
    const makeItems = (count, prefix) => Array.from({ length: count }, (_, idx) => ({
      series_id: `${prefix}${String(idx + 1).padStart(4, '0')}`,
      series_title: `${prefix}剧${idx + 1}`,
      cover: '',
      episode_count: 50,
      upcoming: false,
      publish_time_text: '12/31 18:00',
    }));

    const ui = await mount('NewDramas', {
      prewarmNewDramas: async () => { prewarmCalls += 1; return { success: true }; },
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      onNewDramaCalendarUpdate: (cb) => {
        calendarUpdateListener = cb;
        return () => { calendarUpdateListener = null; };
      },
      getNewDramaCalendar: async (opts) => {
        calendarCalls.push(opts);
        return {
          success: true,
          todayKey: '2026-12-31',
          stage: 'initial',
          syncing: true,
          hasMore: true,
          partial: false,
          totalLoaded: 10,
          days: [
            { dateKey: '2026-12-31', md: '12/31', weekday: '周四', isToday: true, isTomorrow: false, isFuture: false, count: 10, items: makeItems(10, 'P1_') },
            { dateKey: '2027-01-01', md: '01/01', weekday: '周五', isToday: false, isTomorrow: true, isFuture: true, count: 0, items: [] },
          ],
          unscheduled: [],
          undatedReleased: [],
        };
      },
    }, { active: true });

    try {
      await ui.flush();
      assert.equal(prewarmCalls, 1, 'mounting NewDramas must prewarm device identity');

      // 切换到上新日历标签
      ui.button('上新日历').props.onClick();
      await ui.flush();
      assert.equal(calendarCalls.length, 1);
      assert.equal(calendarCalls[0].progressive, true);
      assert.ok(calendarCalls[0].requestId > 0);
      assert.ok(ui.text().includes('正在同步全量排期…'), 'Phase 1 syncing indicator must be visible');
      assert.ok(ui.text().includes('10+ 部'), 'syncing today card must show 10+ count instead of final count');
      assert.ok(!ui.text().includes('0 部'), 'unfetched dates during Phase 1 syncing must NOT display fake 0 部');
      assert.ok(ui.nodes().some(n => n.props?.className === 'day-count is-pending' && n.props?.['aria-label'] === '同步中'), 'pending date must show syncing placeholder');
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 10);

      // 发送过期 requestId 更新 -> 必须忽略，不串台
      calendarUpdateListener({
        success: true,
        requestId: calendarCalls[0].requestId + 999,
        todayKey: '2026-12-31',
        stage: 'complete',
        syncing: false,
        totalLoaded: 999,
        days: [{ dateKey: '2026-12-31', md: '12/31', weekday: '周四', isToday: true, isTomorrow: false, isFuture: false, count: 1, items: makeItems(1, 'STALE_') }],
        unscheduled: [],
        undatedReleased: [],
      });
      await ui.flush();
      assert.ok(!ui.text().includes('STALE_剧1'), 'stale requestId update must be ignored');
      assert.ok(ui.text().includes('正在同步全量排期…'));

      // 发送当前 requestId 的 Phase 2 全量 120 部更新 -> 解除同步态且首屏切片渲染 36 条
      calendarUpdateListener({
        success: true,
        requestId: calendarCalls[0].requestId,
        todayKey: '2026-12-31',
        stage: 'complete',
        syncing: false,
        hasMore: false,
        totalLoaded: 120,
        days: [
          { dateKey: '2026-12-31', md: '12/31', weekday: '周四', isToday: true, isTomorrow: false, isFuture: false, count: 120, items: makeItems(120, 'FULL_') },
          { dateKey: '2027-01-01', md: '01/01', weekday: '周五', isToday: false, isTomorrow: true, isFuture: true, count: 2, items: makeItems(2, 'TOM_') },
        ],
        unscheduled: [],
        undatedReleased: [],
      });
      await ui.flush();
      assert.ok(!ui.text().includes('正在同步全量排期…'), 'syncing badge must clear on Phase 2 complete');
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 36, 'large day list must initially slice to 36 rows');
      const showMoreBtn = ui.button('显示更多（剩余 84 部）');
      assert.ok(showMoreBtn, 'slice expand button must show remaining count');

      // 点击“显示更多”追加 48 条（36 + 48 = 84）
      showMoreBtn.props.onClick();
      await ui.flush();
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 84);
    } finally { ui.unmount(); }
  });

  await test('AccountManagement My Follows tab lists cloud follows, paginates, filters, plays, and unfollows with confirmed readback', async () => {
    const makeFollow = idx => ({
      series_id: `760000000000000${String(idx).padStart(4, '0')}`,
      series_title: `追更短剧${idx}`,
      cover: '',
      intro: `追更简介${idx}`,
      total: 40 + idx,
      collectedAt: 1700000000000 + idx * 1000,
      onShelf: true,
    });
    let currentFollows = Array.from({ length: 25 }, (_, i) => makeFollow(i + 1));
    const played = [];
    const unfollowCalls = [];
    let allowUnfollow = false;
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => ({ success: true, signedIn: true, account: { id: '42', nickname: '测试账号' } }),
      getAccountHistory: async () => ({ success: true, signedIn: true, results: [] }),
      getAccountFollows: async () => ({
        success: true, signedIn: true, items: [...currentFollows], results: [...currentFollows], total: currentFollows.length, hasMore: false, nextOffset: currentFollows.length,
      }),
      setAccountFollow: async (seriesId, following) => {
        unfollowCalls.push([seriesId, following]);
        if (!allowUnfollow) return { success: false, signedIn: true, confirmed: false, error: '取消追更结果未确认' };
        currentFollows = currentFollows.filter(item => item.series_id !== seriesId);
        return { success: true, signedIn: true, confirmed: true, following: false, items: [...currentFollows], results: [...currentFollows], total: currentFollows.length };
      },
      playAccountFavorite: async (seriesId) => {
        played.push(seriesId);
        return { success: true };
      },
    });
    try {
      await ui.flush();
      const followTab = ui.button('我的追更');
      assert.ok(followTab, '我的追更 tab must be rendered');
      followTab.props.onClick();
      await ui.flush();

      const panel = () => ui.find(n => n.props?.id === 'account-follows-panel');
      assert.equal(panel().props.hidden, false);
      const countRows = () => {
        const out = [];
        const walk = n => {
          if (!n || typeof n !== 'object') return;
          if (n.type === 'li' && n.props?.className === 'account-drama-card') out.push(n);
          n.children?.forEach(walk);
        };
        walk(panel());
        return out.length;
      };
      const gridNode = ui.nodes().find(n => n.type === 'ul' && n.props?.className === 'account-drama-grid');
      assert.ok(gridNode, 'My Follows must render inside responsive .account-drama-grid');
      assert.equal(countRows(), 20, 'My Follows initially renders 20 cards');
      assert.ok(ui.text().includes('追更短剧1'));
      assert.ok(!ui.text().includes('追更短剧25'));

      // 点击加载更多展开剩余 5 条
      const loadMoreBtn = ui.nodes().find(n => n.type === 'button' && n.children?.join('').includes('加载更多'));
      assert.ok(loadMoreBtn);
      loadMoreBtn.props.onClick();
      await ui.flush();
      assert.equal(countRows(), 25);
      assert.ok(ui.text().includes('追更短剧25'));

      // 播放第一条
      const openBtn = ui.nodes().find(n => n.type === 'button' && n.props?.className === 'account-drama-card-open');
      await openBtn.props.onClick();
      await ui.flush();
      assert.equal(played[0], currentFollows[0].series_id);

      // 取消追更失败时保留该行并提示错误
      const unfollowBtn = () => ui.nodes().find(n => n.type === 'button' && n.children?.join('').includes('取消追更'));
      await unfollowBtn().props.onClick();
      await ui.flush();
      assert.deepEqual(unfollowCalls[0], [currentFollows[0].series_id, false]);
      assert.equal(countRows(), 25);
      assert.ok(ui.text().includes('取消追更结果未确认'));

      // 取消追更确认后移除该行并提示状态
      allowUnfollow = true;
      await unfollowBtn().props.onClick();
      await ui.flush();
      assert.equal(countRows(), 24);
      assert.ok(ui.text().includes('已取消追更《追更短剧1》'));
    } finally { ui.unmount(); }
  });

  await test('AccountManagement My Reservations tab uses responsive 4-column card grid for both upcoming and online views', async () => {
    const css = fs.readFileSync(path.join(__dirname, 'AccountManagement.css'), 'utf8');
    assert.match(css, /\.account-drama-grid[\s\S]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    assert.match(css, /\.account-drama-card-actions\s*\{[^}]*flex-wrap:\s*wrap/);
    assert.match(css, /@container\s+account-workspace\s+\(min-width:\s*1060px\)[\s\S]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    const upcoming = Array.from({ length: 4 }, (_, i) => ({
      series_id: `870000000000000000${i + 1}`,
      reservationId: `res-u-${i + 1}`,
      series_title: `待上线预约剧${i + 1}`,
      cover: '',
      intro: `待上线简介${i + 1}`,
      note: '预计明日上线',
      publishAt: 1799000000000,
    }));
    const online = Array.from({ length: 8 }, (_, i) => ({
      series_id: `880000000000000000${i + 1}`,
      reservationId: `res-o-${i + 1}`,
      series_title: `已上线预约剧${i + 1}`,
      cover: '',
      intro: `已上线简介${i + 1}`,
      total: 60 + i,
      publishAt: 1798700000000,
    }));
    const played = [];
    const deleted = [];
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => ({ success: true, signedIn: true, account: { id: '42', nickname: '测试账号' } }),
      getAccountHistory: async () => ({ success: true, signedIn: true, results: [] }),
      getAccountReservations: async ({ online: isOnline }) => ({
        success: true, signedIn: true, items: isOnline ? [...online] : [...upcoming], hasMore: false, nextOffset: isOnline ? online.length : upcoming.length, onlineTotal: online.length,
      }),
      deleteAccountReservations: async ids => {
        deleted.push(ids);
        return { success: true };
      },
      setSeriesReservation: async payload => {
        deleted.push(payload);
        return { success: true };
      },
      playAccountFavorite: async id => {
        played.push(id);
        return { success: true };
      },
    });
    try {
      await ui.flush();
      ui.button('我的预约').props.onClick();
      await ui.flush();
      const panel = () => ui.find(n => n.props?.id === 'account-reservations-panel');
      const cardsInPanel = () => {
        const out = [];
        const walk = n => {
          if (!n || typeof n !== 'object') return;
          if (n.type === 'li' && n.props?.className === 'account-drama-card') out.push(n);
          n.children?.forEach(walk);
        };
        walk(panel());
        return out;
      };
      assert.equal(cardsInPanel().length, 4, 'upcoming view renders 4 cards');

      // 切换到已上线视图
      ui.button('已上线').props.onClick();
      await ui.flush();
      assert.equal(cardsInPanel().length, 8, 'online view renders 8 cards');

      // 已上线卡片可一键播放与删除记录
      const playBtn = ui.nodes().find(n => n.type === 'button' && n.props?.className?.includes('account-drama-btn-play'));
      assert.ok(playBtn, 'online reservation card must render compact Play button');
      await playBtn.props.onClick();
      await ui.flush();
      assert.equal(played[0], online[0].series_id);

      const delBtn = ui.nodes().find(n => n.type === 'button' && n.children?.join('').includes('删除记录'));
      assert.ok(delBtn);
      await delBtn.props.onClick();
      await ui.flush();
      assert.deepEqual([...deleted[0]], [online[0].reservationId]);
      assert.equal(cardsInPanel().length, 7);
    } finally { ui.unmount(); }
  });

  await test('NewDramas reservations tab auto-loads on scroll bottom, prevents re-entry, stops on error/end, and resets on category switch', async () => {
    const resCalls = [];
    let page2Gate = null;
    let failPage3 = false;
    const makeResItems = (category, page, count) => Array.from({ length: count }, (_, idx) => ({
      rank: (page - 1) * 20 + idx + 1,
      series_id: `${category}_${page}_${idx + 1}`,
      series_title: `${category}预约剧P${page}_${idx + 1}`,
      cover: '',
      episode_count: 0,
      upcoming: true,
      reservation_text: '10万人预约',
    }));

    const ui = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      getNewDramaReservations: async (opts) => {
        resCalls.push(opts);
        if (opts.category === 'all' && opts.page === 1) {
          return { success: true, items: makeResItems('all', 1, 20), page: 1, hasMore: true };
        }
        if (opts.category === 'all' && opts.page === 2) {
          if (page2Gate) await page2Gate.promise;
          return { success: true, items: makeResItems('all', 2, 20), page: 2, hasMore: true };
        }
        if (opts.category === 'all' && opts.page === 3) {
          if (failPage3) return { success: false, error: '预约榜第3页超时', items: [], page: 3, hasMore: true };
          return { success: true, items: makeResItems('all', 3, 5), page: 3, hasMore: false };
        }
        if (opts.category === 'comic' && opts.page === 1) {
          return { success: true, items: makeResItems('comic', 1, 6), page: 1, hasMore: false };
        }
        return { success: true, items: [], page: opts.page, hasMore: false };
      },
    }, { active: true }, null, { enableIntersectionObserver: true });

    try {
      await ui.flush();
      // 切换到「新剧预约」标签
      ui.button('新剧预约').props.onClick();
      await ui.flush();
      assert.equal(resCalls.length, 1);
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 20);
      assert.equal(ui.observerCount(), 1, 'reservations sentinel observer must be active when hasMore=true');

      // 触底触发第 2 页加载，加载期间再次触发必须防重入
      page2Gate = deferred();
      ui.triggerIntersection(true);
      ui.triggerIntersection(true);
      await ui.flush();
      assert.equal(resCalls.filter(c => c.category === 'all' && c.page === 2).length, 1, 'must prevent duplicate concurrent page-2 requests');
      page2Gate.resolve();
      page2Gate = null;
      await ui.flush();
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 40);

      // 第 3 页失败后必须断开自动观察避免死循环，并允许手动重试
      failPage3 = true;
      ui.triggerIntersection(true);
      await ui.flush();
      assert.equal(resCalls.filter(c => c.category === 'all' && c.page === 3).length, 1);
      assert.equal(ui.observerCount(), 0, 'observer must detach on load-more error to prevent retry loops');
      assert.ok(ui.text().includes('预约榜第3页超时'));

      // 手动点击重试成功后，hasMore=false 时停止观察并展示已全部加载提示
      failPage3 = false;
      ui.button('重试').props.onClick();
      await ui.flush();
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 45);
      assert.equal(ui.observerCount(), 0, 'observer must stop when hasMore=false');
      assert.ok(ui.text().includes('已加载全部 45 部预约新剧'));

      // 切换分类筛选「漫剧」后正常重置分页与列表
      ui.button('漫剧').props.onClick();
      await ui.flush();
      assert.equal(resCalls.at(-1).category, 'comic');
      assert.equal(resCalls.at(-1).page, 1);
      assert.equal(ui.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row').length, 6);
      assert.ok(ui.text().includes('已加载全部 6 部预约新剧'));
    } finally { ui.unmount(); }
  });

  await test('NewDramas calendar SWR snapshot hydrates at 0ms, blocks Phase 1 regression, keeps manual refresh smooth, and prevents list top-jump', async () => {
    const { getShanghaiTodayKey, CALENDAR_SWR_KEY } = await import('./calendarCache.mjs');
    const todayKey = getShanghaiTodayKey();
    const todayDate = new Date(`${todayKey}T00:00:00Z`);
    const tomorrowKey = new Date(todayDate.getTime() + 86400000).toISOString().slice(0, 10);
    const todayMd = todayKey.slice(5).replace('-', '/');
    const tomorrowMd = tomorrowKey.slice(5).replace('-', '/');

    const storage = memoryStorage();
    let calendarUpdateListener = null;
    const calendarCalls = [];
    const makeRow = (id, title, upcoming = false) => ({
      series_id: id,
      series_title: title,
      cover: '',
      episode_count: upcoming ? 0 : 60,
      upcoming,
      publish_time_text: `${todayMd} 10:00`,
    });

    // 第 1 次冷启（无快照）：Phase 1 仅返回今日 2 部已上线（红蔷薇排第 1）+ 明日未拉取（count=0, loaded=false）
    const ui1 = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      onNewDramaCalendarUpdate: (cb) => {
        calendarUpdateListener = cb;
        return () => { calendarUpdateListener = null; };
      },
      getNewDramaCalendar: async (opts) => {
        calendarCalls.push(opts);
        return {
          success: true,
          todayKey,
          stage: 'initial',
          syncing: true,
          hasMore: true,
          partial: false,
          totalLoaded: 2,
          days: [
            { dateKey: todayKey, md: todayMd, weekday: '周五', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: false, count: 2, items: [makeRow('R1', '红蔷薇：寒晴', false), makeRow('R2', '已上线剧2', false)] },
            { dateKey: tomorrowKey, md: tomorrowMd, weekday: '周六', isToday: false, isTomorrow: true, isFuture: true, loaded: false, synced: false, count: 0, items: [] },
          ],
          unscheduled: [],
          undatedReleased: [],
        };
      },
    }, { active: true }, storage);

    try {
      await ui1.flush();
      ui1.button('上新日历').props.onClick();
      await ui1.flush();
      assert.ok(!ui1.text().includes('0 部'), 'cold start Phase 1 must hide fake 0 部 on pending dates');
      assert.ok(ui1.text().includes('2+ 部'), 'cold start Phase 1 today shows 2+ 部');

      // Phase 2 补齐：今日顶部插入 2 部待上线剧（U1, U2）排在红蔷薇之前，明日补齐 3 部
      calendarUpdateListener({
        success: true,
        requestId: calendarCalls[0].requestId,
        todayKey,
        stage: 'complete',
        syncing: false,
        hasMore: false,
        partial: false,
        totalLoaded: 7,
        days: [
          {
            dateKey: todayKey,
            md: todayMd,
            weekday: '周五',
            isToday: true,
            isTomorrow: false,
            isFuture: false,
            loaded: true,
            synced: true,
            count: 4,
            items: [
              makeRow('U1', '待上线大剧1', true),
              makeRow('U2', '待上线大剧2', true),
              makeRow('R1', '红蔷薇：寒晴', false),
              makeRow('R2', '已上线剧2', false),
            ],
          },
          {
            dateKey: tomorrowKey,
            md: tomorrowMd,
            weekday: '周六',
            isToday: false,
            isTomorrow: true,
            isFuture: true,
            loaded: true,
            synced: true,
            count: 3,
            items: [makeRow('T1', '明日剧1', true), makeRow('T2', '明日剧2', true), makeRow('T3', '明日剧3', true)],
          },
        ],
        unscheduled: [],
        undatedReleased: [],
      });
      await ui1.flush();

      // 验证去顶跳：红蔷薇仍停在第 1 行，同时出现「顶部新增 2 部剧集」与「置顶查看」按钮
      const rowsAfterP2 = ui1.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row');
      assert.equal(rowsAfterP2[0].props['data-series-id'], 'R1', 'Phase 2 must not jump visible first drama off top');
      assert.ok(ui1.text().includes('已同步最新排期，顶部新增 2 部剧集'));
      assert.ok(ui1.text().includes('3 部'), 'completed tomorrow count must render as 3 部');
      assert.ok(storage.getItem(CALENDAR_SWR_KEY), 'Phase 2 complete payload must be saved to SWR snapshot');

      // 点击「置顶查看」切换为规范排序（待上线大剧1 排第一）并收起提示条
      ui1.button('置顶查看').props.onClick();
      await ui1.flush();
      const rowsAfterPinClear = ui1.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row');
      assert.equal(rowsAfterPinClear[0].props['data-series-id'], 'U1', 'clicking View at top switches to canonical upcoming-first order');
      assert.ok(!ui1.text().includes('已同步最新排期，顶部新增'));
    } finally { ui1.unmount(); }

    // 第 2 次重新挂载（命中有效 SWR 快照）：0ms 秒出完整数据 + 后台静默刷新绝不被 Phase 1 15 部覆盖
    let ui2Listener = null;
    const ui2Calls = [];
    const bgGate = deferred();
    const ui2 = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      onNewDramaCalendarUpdate: (cb) => {
        ui2Listener = cb;
        return () => { ui2Listener = null; };
      },
      getNewDramaCalendar: async (opts) => {
        ui2Calls.push(opts);
        if (ui2Calls.length === 1) await bgGate.promise;
        // 故意返回仅 1 部的 Phase 1 局部结果，验证防倒退保护
        return {
          success: true,
          todayKey,
          stage: 'initial',
          syncing: true,
          hasMore: true,
          partial: false,
          totalLoaded: 1,
          days: [
            { dateKey: todayKey, md: todayMd, weekday: '周五', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: false, count: 1, items: [makeRow('R1', '红蔷薇：寒晴', false)] },
            { dateKey: tomorrowKey, md: tomorrowMd, weekday: '周六', isToday: false, isTomorrow: true, isFuture: true, loaded: false, synced: false, count: 0, items: [] },
          ],
          unscheduled: [],
          undatedReleased: [],
        };
      },
    }, { active: true }, storage);

    try {
      await ui2.flush();
      ui2.button('上新日历').props.onClick();
      await ui2.flush();

      // 后台请求尚未 resolve 时，页面已 0ms 渲染完整快照（共 7 部、明日 3 部、无 0 部、轻态提示「正在更新排期…」）
      assert.ok(ui2.text().includes('已加载 2 个日期 · 共 7 部'), 'SWR hit must paint full cached total at 0ms');
      assert.ok(ui2.text().includes('正在更新排期…'), 'SWR background revalidation must show light updating indicator');
      assert.ok(!ui2.text().includes('正在同步全量排期…'));
      const snapRows = ui2.nodes().filter(n => n.type === 'li' && n.props?.className === 'new-drama-row');
      assert.equal(snapRows.length, 4);
      assert.equal(snapRows[0].props['data-series-id'], 'U1', 'SWR snapshot preserves canonical full order');

      // 放行后台请求，返回 1 部 Phase 1 -> 必须被拦截，不能倒退成 1+ 部或 0 部
      bgGate.resolve();
      await ui2.flush();
      assert.ok(ui2.text().includes('已加载 2 个日期 · 共 7 部'), 'Phase 1 must NOT overwrite SWR snapshot');
      assert.ok(!ui2.text().includes('1+ 部'), 'must not regress to Phase 1 partial count');
      assert.ok(ui2.text().includes('正在更新排期…'), 'must keep updating indicator until Phase 2 completes');

      // 后台 Phase 2 完成（8 部）-> 平滑更新并清除更新中提示
      ui2Listener({
        success: true,
        requestId: ui2Calls[0].requestId,
        todayKey,
        stage: 'complete',
        syncing: false,
        hasMore: false,
        partial: false,
        totalLoaded: 8,
        days: [
          { dateKey: todayKey, md: todayMd, weekday: '周五', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: true, count: 4, items: [makeRow('U1', '待上线大剧1', true), makeRow('U2', '待上线大剧2', true), makeRow('R1', '红蔷薇：寒晴', false), makeRow('R2', '已上线剧2', false)] },
          { dateKey: tomorrowKey, md: tomorrowMd, weekday: '周六', isToday: false, isTomorrow: true, isFuture: true, loaded: true, synced: true, count: 4, items: [makeRow('T1', '明日剧1', true), makeRow('T2', '明日剧2', true), makeRow('T3', '明日剧3', true), makeRow('T4', '明日剧4', true)] },
        ],
        unscheduled: [],
        undatedReleased: [],
      });
      await ui2.flush();
      assert.ok(ui2.text().includes('已加载 2 个日期 · 共 8 部'));
      assert.ok(!ui2.text().includes('正在更新排期…'));

      // 切到明日并手动点击「刷新」-> 保留现有数据与选中日期，不被 Phase 1 闪回，Phase 2 完成后一次替换
      ui2.button('明天').props.onClick();
      await ui2.flush();
      assert.ok(ui2.text().includes('明日剧4'));

      ui2.button('刷新').props.onClick();
      await ui2.flush();
      assert.equal(ui2Calls.at(-1).forceRefresh, true);
      assert.ok(ui2.text().includes('已加载 2 个日期 · 共 8 部'), 'manual refresh must NOT flash back to Phase 1 partial count');
      assert.ok(ui2.text().includes('明日剧4'), 'manual refresh must keep selected date items visible while refreshing');
      assert.ok(ui2.text().includes('正在更新排期…'));

      ui2Listener({
        success: true,
        requestId: ui2Calls.at(-1).requestId,
        todayKey,
        stage: 'complete',
        syncing: false,
        hasMore: false,
        partial: false,
        totalLoaded: 9,
        days: [
          { dateKey: todayKey, md: todayMd, weekday: '周五', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: true, count: 4, items: [makeRow('U1', '待上线大剧1', true), makeRow('U2', '待上线大剧2', true), makeRow('R1', '红蔷薇：寒晴', false), makeRow('R2', '已上线剧2', false)] },
          { dateKey: tomorrowKey, md: tomorrowMd, weekday: '周六', isToday: false, isTomorrow: true, isFuture: true, loaded: true, synced: true, count: 5, items: [makeRow('T1', '明日剧1', true), makeRow('T2', '明日剧2', true), makeRow('T3', '明日剧3', true), makeRow('T4', '明日剧4', true), makeRow('T5', '明日刷新新剧5', true)] },
        ],
        unscheduled: [],
        undatedReleased: [],
      });
      await ui2.flush();
      assert.ok(ui2.text().includes('已加载 2 个日期 · 共 9 部'));
      assert.ok(ui2.text().includes('明日刷新新剧5'), 'manual refresh must keep Tomorrow selected after update');
      assert.ok(!ui2.text().includes('正在更新排期…'));
    } finally { ui2.unmount(); }

    // 第 3 次重新挂载：后台刷新失败时保留 SWR 快照不清空，且损坏快照可平滑回落冷启动
    const ui3 = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      getNewDramaCalendar: async () => ({ success: false, error: '网络超时' }),
    }, { active: true }, storage);
    try {
      await ui3.flush();
      ui3.button('上新日历').props.onClick();
      await ui3.flush();
      assert.ok(ui3.text().includes('已加载 2 个日期 · 共 9 部'), 'failed background refresh must preserve SWR snapshot');
      assert.ok(ui3.text().includes('网络超时'), 'failed background refresh must surface non-destructive warning');
      assert.ok(!ui3.text().includes('正在更新排期…'));
    } finally { ui3.unmount(); }

    const corruptStorage = memoryStorage({ [CALENDAR_SWR_KEY]: '{corrupt-json' });
    const ui4 = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      getNewDramaCalendar: async () => ({
        success: true,
        todayKey,
        stage: 'complete',
        syncing: false,
        hasMore: false,
        partial: false,
        totalLoaded: 1,
        days: [{ dateKey: todayKey, md: todayMd, weekday: '周五', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: true, count: 1, items: [makeRow('C1', '恢复剧1', false)] }],
        unscheduled: [],
        undatedReleased: [],
      }),
    }, { active: true }, corruptStorage);
    try {
      await ui4.flush();
      ui4.button('上新日历').props.onClick();
      await ui4.flush();
      assert.ok(ui4.text().includes('恢复剧1'), 'corrupted SWR snapshot must self-heal and load fresh data');
    } finally { ui4.unmount(); }
  });

  await test('sidebar Module Center button navigates to Settings and smoothly focuses #module-center-card from any page or repeatedly on Settings', async () => {
    const app = await mount('../App', {
      getAppInfo: async () => ({ version: '10.7.5' }),
      getSettings: async () => ({ disabled_modules: [], module_preset: 'full' }),
      getWindowLayout: async () => 'landscape',
      getAlwaysOnTop: async () => false,
    });
    try {
      await app.flush();
      const btn = app.button('模块中心');
      assert.ok(btn, 'sidebar footer must render Module Center button');
      assert.equal(btn.props.title, '模块中心');
      assert.equal(btn.props['aria-label'], '跳转功能模块中心');

      // 1) Click from another page (default browse) -> navigates to settings and sets moduleCenterFocus = 1
      btn.props.onClick();
      await app.flush();
      const settingsMain = app.find(n => n.type === 'main' && n.props?.['data-page'] === 'settings');
      assert.ok(settingsMain && settingsMain.props.hidden === false, 'clicking Module Center must open Settings page');
      const settingsEl = app.find(n => n.props && typeof n.props.moduleCenterFocus === 'number');
      assert.equal(settingsEl?.props?.moduleCenterFocus, 1);

      // 2) Click again while already on Settings -> increments moduleCenterFocus = 2
      app.button('模块中心').props.onClick();
      await app.flush();
      const settingsEl2 = app.find(n => n.props && typeof n.props.moduleCenterFocus === 'number');
      assert.equal(settingsEl2?.props?.moduleCenterFocus, 2);
    } finally { app.unmount(); }

    // Verify SettingsPage scrolls #module-center-card into view on each moduleCenterFocus increment while preserving #playback-settings-card
    const moduleScrolls = [];
    const playbackScrolls = [];
    const ui = await mount('Settings', {
      getSettings: async () => ({ disabled_modules: [], module_preset: 'full', cache_next_episode: true }),
      getCacheStatus: async () => ({ success: true, totalBytes: 0, totalFiles: 0, categories: [] }),
    }, { active: true, moduleCenterFocus: 0, playbackSettingsFocus: 0 });
    try {
      await ui.flush();
      const modCard = ui.find(n => n.type === 'section' && n.props?.id === 'module-center-card');
      const playCard = ui.find(n => n.type === 'fieldset' && n.props?.id === 'playback-settings-card');
      assert.ok(modCard, '#module-center-card anchor must exist');
      assert.ok(playCard, '#playback-settings-card anchor must remain intact');
      modCard.props.ref.current = { scrollIntoView: (opts) => moduleScrolls.push(opts) };
      playCard.props.ref.current = { scrollIntoView: (opts) => playbackScrolls.push(opts) };

      ui.setProps({ active: true, moduleCenterFocus: 1, playbackSettingsFocus: 0 });
      ui.advanceTimers(16);
      await ui.flush();
      assert.equal(moduleScrolls.length, 1);
      assert.equal(moduleScrolls[0].behavior, 'smooth');
      assert.equal(moduleScrolls[0].block, 'start');
      assert.ok(ui.find(n => n.props?.id === 'module-center-card').props.className.includes('settings-card-focused'));

      // Repeated trigger while already on Settings must scroll again
      ui.setProps({ active: true, moduleCenterFocus: 2, playbackSettingsFocus: 0 });
      ui.advanceTimers(16);
      await ui.flush();
      assert.equal(moduleScrolls.length, 2);

      // Existing playbackSettingsFocus jump must still work independently
      ui.setProps({ active: true, moduleCenterFocus: 2, playbackSettingsFocus: 1 });
      ui.advanceTimers(16);
      await ui.flush();
      assert.equal(playbackScrolls.length, 1);
      assert.equal(playbackScrolls[0].behavior, 'smooth');
      assert.equal(playbackScrolls[0].block, 'start');
    } finally { ui.unmount(); }

    // Regression for cross-page rAF race: Settings previously visited (settings !== null), left (active: false),
    // then re-entered with active: true + moduleCenterFocus: 1 where refreshSettings() replaces settings object before rAF fires
    const raceScrolls = [];
    let settingsFetchCount = 0;
    const raceUi = await mount('Settings', {
      getSettings: async () => {
        settingsFetchCount += 1;
        return { disabled_modules: [], module_preset: 'full', cache_next_episode: true, _rev: settingsFetchCount };
      },
      getCacheStatus: async () => ({ success: true, totalBytes: 0, totalFiles: 0, categories: [] }),
    }, { active: true, moduleCenterFocus: 0, playbackSettingsFocus: 0 });
    try {
      await raceUi.flush();
      assert.equal(settingsFetchCount, 1);
      // Leave Settings page (active -> false) while keeping mounted settings state
      raceUi.setProps({ active: false, moduleCenterFocus: 0, playbackSettingsFocus: 0 });
      await raceUi.flush();
      const raceCard = raceUi.find(n => n.type === 'section' && n.props?.id === 'module-center-card');
      assert.ok(raceCard);
      raceCard.props.ref.current = { scrollIntoView: (opts) => raceScrolls.push(opts) };

      // Re-enter Settings via sidebar Module Center button: flush microtasks FIRST so refreshSettings() replaces settings object before rAF fires
      raceUi.setProps({ active: true, moduleCenterFocus: 1, playbackSettingsFocus: 0 });
      await raceUi.flush();
      assert.equal(settingsFetchCount, 2, 're-entering Settings must have replaced settings object via refreshSettings');
      raceUi.advanceTimers(16);
      await raceUi.flush();
      assert.equal(raceScrolls.length, 1, 'refreshSettings replacing settings object before rAF must NOT swallow scrollIntoView');
    } finally { raceUi.unmount(); }
  });

  await test('NewDramas calendar hides bottom load-more button when active day is exhausted even if global hasMore is true (#317)', async () => {
    const { getShanghaiTodayKey } = await import('./calendarCache.mjs');
    const todayKey = getShanghaiTodayKey();
    const tomorrowKey = new Date(Date.parse(`${todayKey}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const todayMd = todayKey.slice(5).replace('-', '/');
    const tomorrowMd = tomorrowKey.slice(5).replace('-', '/');
    const calls = [];
    const ui = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      getNewDramaCalendar: async (opts) => {
        calls.push(opts);
        if (opts.loadMore && opts.targetDateKey === tomorrowKey) {
          return {
            success: true,
            todayKey,
            stage: 'complete',
            syncing: false,
            hasMore: true,
            partial: false,
            totalLoaded: 3,
            days: [
              { dateKey: todayKey, md: todayMd, weekday: '周六', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: true, hasMore: false, count: 1, items: [{ series_id: 'T0', series_title: '今日剧', cover: '', episode_count: 10, upcoming: false, publish_time_text: `${todayMd} 08:00` }] },
              { dateKey: tomorrowKey, md: tomorrowMd, weekday: '周日', isToday: false, isTomorrow: true, isFuture: true, loaded: true, synced: true, hasMore: false, count: 2, items: [{ series_id: 'M1', series_title: '明日剧1', cover: '', episode_count: 0, upcoming: true, publish_time_text: `${tomorrowMd} 10:00` }, { series_id: 'M2', series_title: '明日剧2', cover: '', episode_count: 0, upcoming: true, publish_time_text: `${tomorrowMd} 12:00` }] },
            ],
            unscheduled: [],
            undatedReleased: [],
          };
        }
        return {
          success: true,
          todayKey,
          stage: 'complete',
          syncing: false,
          hasMore: true, // global hasMore is true (e.g. another day or releasedCursors), but today's day.hasMore is false
          partial: false,
          totalLoaded: 2,
          days: [
            { dateKey: todayKey, md: todayMd, weekday: '周六', isToday: true, isTomorrow: false, isFuture: false, loaded: true, synced: true, hasMore: false, count: 1, items: [{ series_id: 'T0', series_title: '今日剧', cover: '', episode_count: 10, upcoming: false, publish_time_text: `${todayMd} 08:00` }] },
            { dateKey: tomorrowKey, md: tomorrowMd, weekday: '周日', isToday: false, isTomorrow: true, isFuture: true, loaded: true, synced: true, hasMore: true, count: 1, items: [{ series_id: 'M1', series_title: '明日剧1', cover: '', episode_count: 0, upcoming: true, publish_time_text: `${tomorrowMd} 10:00` }] },
          ],
          unscheduled: [],
          undatedReleased: [],
        };
      },
    }, { active: true }, memoryStorage());
    try {
      await ui.flush();
      ui.button('上新日历').props.onClick();
      await ui.flush();
      assert.equal(ui.button('加载更多排期'), undefined, 'must NOT render bottom load-more button when active day hasMore=false');

      // Switch to Tomorrow (which has day.hasMore=true) -> per-day load-more button appears, sends targetDateKey, and disappears once exhausted
      ui.button('明天').props.onClick();
      await ui.flush();
      const loadMoreBtn = ui.button('加载更多排期');
      assert.ok(loadMoreBtn, 'day with hasMore=true must show per-day load-more button');
      await loadMoreBtn.props.onClick();
      await ui.flush();
      assert.equal(calls.at(-1).loadMore, true);
      assert.equal(calls.at(-1).targetDateKey, tomorrowKey);
      assert.equal(ui.button('加载更多排期'), undefined, 'load-more button must hide once active day hasMore becomes false');
      assert.ok(ui.text().includes('明日剧2'));
    } finally { ui.unmount(); }
  });

  await test('AccountManagement My Reservations & Detail Drawer convert upstream zh-CN note/schedule text via display-only tc without mutating payloads (#334)', async () => {
    const accountSrc = fs.readFileSync(path.join(__dirname, 'AccountManagement.jsx'), 'utf8');
    const drawerSrc = fs.readFileSync(path.join(__dirname, 'SeriesDetailDrawer.jsx'), 'utf8');
    const newDramasSrc = fs.readFileSync(path.join(__dirname, 'NewDramas.jsx'), 'utf8');
    assert.match(accountSrc, /row\.note\s*\?\s*tc\(t\(row\.note\)\)/, 'My Reservations row.note must go through tc(t(...))');
    assert.match(drawerSrc, /detail\.schedule_text\)\s*return\s*tc\(t\(detail\.schedule_text\)\)/, 'SeriesDetailDrawer schedule_text must go through tc(t(...))');
    assert.match(drawerSrc, /detail\.note\)\s*return\s*tc\(t\(detail\.note\)\)/, 'SeriesDetailDrawer note must go through tc(t(...))');
    assert.match(newDramasSrc, /item\.schedule_text\s*\?\s*tc\(t\(item\.schedule_text\)\)/, 'NewDramas schedule_text must go through tc(t(...))');
  });

  await test('WatchHistory & NewDramas use responsive 4-column card grids with wrapping buttons and non-duplicated status rows (#257 #317)', async () => {
    const historyCss = fs.readFileSync(path.join(__dirname, 'WatchHistory.css'), 'utf8');
    const newDramasCss = fs.readFileSync(path.join(__dirname, 'NewDramas.css'), 'utf8');
    assert.match(historyCss, /\.history-list\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/, 'WatchHistory must use 4-column grid on wide screens');
    assert.match(historyCss, /repeat\(3,\s*minmax\(0,\s*1fr\)\)/, 'WatchHistory must adapt to 3 columns');
    assert.match(historyCss, /repeat\(2,\s*minmax\(0,\s*1fr\)\)/, 'WatchHistory must adapt to 2 columns');
    assert.match(historyCss, /flex-wrap:\s*wrap/, 'WatchHistory action buttons must wrap');
    assert.match(newDramasCss, /\.new-dramas-list\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/, 'NewDramas calendar/reservations must use 4-column grid on wide screens');
    assert.match(newDramasCss, /repeat\(3,\s*minmax\(0,\s*1fr\)\)/, 'NewDramas must adapt to 3 columns');
    assert.match(newDramasCss, /repeat\(2,\s*minmax\(0,\s*1fr\)\)/, 'NewDramas must adapt to 2 columns');
    assert.match(newDramasCss, /\.new-drama-row-actions\s*\{[^}]*flex-wrap:\s*wrap/, 'NewDramas card action buttons must wrap');

    // P1-2: NewDramas status row keeps badge on the left and shows clean time text without duplicated prefix
    const { getShanghaiTodayKey } = await import('./calendarCache.mjs');
    const todayKey = getShanghaiTodayKey();
    const todayMd = todayKey.slice(5).replace('-', '/');
    const ui = await mount('NewDramas', {
      prewarmNewDramas: async () => ({ success: true }),
      getAccountReservations: async () => ({ success: true, signedIn: false, items: [] }),
      getNewDramaRecommendations: async () => ({ success: true, items: [], page: 1, hasMore: false }),
      getNewDramaCalendar: async () => ({
        success: true,
        todayKey,
        stage: 'complete',
        syncing: false,
        hasMore: false,
        partial: false,
        totalLoaded: 2,
        days: [{
          dateKey: todayKey,
          md: todayMd,
          weekday: '周六',
          isToday: true,
          isTomorrow: false,
          isFuture: false,
          loaded: true,
          synced: true,
          hasMore: false,
          count: 2,
          items: [
            { series_id: 'R1', series_title: '已上线测试', cover: '', episode_count: 60, upcoming: false, publish_time_text: `${todayMd} 08:00` },
            { series_id: 'U1', series_title: '待上线测试', cover: '', episode_count: 0, upcoming: true, publish_time_text: `${todayMd} 10:00` },
          ],
        }],
        unscheduled: [],
        undatedReleased: [],
      }),
    }, { active: true }, memoryStorage());
    try {
      await ui.flush();
      ui.button('上新日历').props.onClick();
      await ui.flush();
      const schedules = ui.nodes().filter(n => n.props?.className === 'new-drama-schedule').map(n => n.children.join(''));
      assert.deepEqual(schedules, [`${todayMd} 08:00`, `预计 ${todayMd} 10:00 上线`], 'schedule text must not duplicate 待上线/已上线 prefix');
    } finally { ui.unmount(); }
  });

  await test('AccountManagement My Follows & My Reservations auto-load on scroll bottom, prevent re-entry, and clean up observers (#257)', async () => {
    const followCalls = [];
    const resCalls = [];
    let followPage2Gate = null;
    let resPage2Gate = null;
    let failResPage3 = false;
    const makeFollows = (start, count) => Array.from({ length: count }, (_, idx) => ({
      series_id: `f-${start + idx}`,
      series_title: `追更剧 ${start + idx}`,
      total: 40,
      cover: '',
    }));
    const makeRes = (prefix, start, count) => Array.from({ length: count }, (_, idx) => ({
      series_id: `${prefix}-${start + idx}`,
      series_title: `${prefix === 'on' ? '已上线预约' : '待上线预约'} ${start + idx}`,
      total: prefix === 'on' ? 50 : 0,
      cover: '',
    }));
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => ({ success: true, signedIn: true, account: { id: 'u1', nickname: '测试号' } }),
      getAccountHistory: async () => ({ success: true, signedIn: true, results: [] }),
      getAccountMessageUnread: async () => ({ success: true, signedIn: true, counts: { total: 0 } }),
      getAccountFollows: async (opts) => {
        followCalls.push(opts || {});
        if (!opts) {
          return { success: true, signedIn: true, items: makeFollows(1, 20), hasMore: true, nextOffset: 20 };
        }
        if (followPage2Gate) await followPage2Gate.promise;
        return { success: true, signedIn: true, items: makeFollows(21, 10), hasMore: false, nextOffset: 30 };
      },
      getAccountReservations: async (opts) => {
        resCalls.push(opts || {});
        if (opts?.online === true) {
          if ((opts.offset || 0) === 0) return { success: true, signedIn: true, items: makeRes('on', 1, 20), hasMore: true, nextOffset: 20, onlineTotal: 25 };
          return { success: true, signedIn: true, items: makeRes('on', 21, 5), hasMore: false, nextOffset: 25, onlineTotal: 25 };
        }
        if ((opts?.offset || 0) === 0) return { success: true, signedIn: true, items: makeRes('up', 1, 20), hasMore: true, nextOffset: 20 };
        if (opts.offset === 20) {
          if (resPage2Gate) await resPage2Gate.promise;
          return { success: true, signedIn: true, items: makeRes('up', 21, 20), hasMore: true, nextOffset: 40 };
        }
        if (failResPage3) return { success: false, error: '预约第3页超时' };
        return { success: true, signedIn: true, items: makeRes('up', 41, 5), hasMore: false, nextOffset: 45 };
      },
    }, { active: true }, null, { enableIntersectionObserver: true });

    try {
      await ui.flush();
      // 1) Switch to 我的追更 -> observer activates
      ui.button('我的追更').props.onClick();
      await ui.flush();
      assert.equal(followCalls.length, 1);
      assert.equal(ui.observerCount(), 1, 'follows sentinel observer must activate when hasMore=true');

      // Rapid double intersection must only trigger one remote append request
      followPage2Gate = deferred();
      ui.triggerIntersection(true);
      ui.triggerIntersection(true);
      await ui.flush();
      assert.equal(followCalls.length, 2, 'must prevent duplicate concurrent follow load-more calls');
      followPage2Gate.resolve();
      followPage2Gate = null;
      await ui.flush();
      assert.ok(ui.text().includes('追更剧 30'));
      assert.equal(ui.observerCount(), 0, 'observer must stop when follows hasMore=false');

      // 2) Switch to 我的预约 (待上线) -> observer activates
      ui.button('我的预约').props.onClick();
      await ui.flush();
      assert.equal(ui.observerCount(), 1, 'upcoming reservations sentinel observer must activate');
      resPage2Gate = deferred();
      ui.triggerIntersection(true);
      ui.triggerIntersection(true);
      await ui.flush();
      assert.equal(resCalls.filter(c => c.online === false && c.offset === 20).length, 1, 'must prevent concurrent reservation load-more calls');
      resPage2Gate.resolve();
      resPage2Gate = null;
      await ui.flush();
      assert.ok(ui.text().includes('待上线预约 40'));

      // Error on page 3 detaches observer so it won't loop; inline error shows beside fallback button
      failResPage3 = true;
      ui.triggerIntersection(true);
      await ui.flush();
      assert.equal(ui.observerCount(), 0, 'observer must detach on load-more error');
      assert.ok(ui.find(n => n.props?.className === 'account-load-more-error'), 'inline load-more error must render beside button');
      assert.ok(ui.text().includes('预约第3页超时'));
      failResPage3 = false;
      ui.button('加载更多').props.onClick();
      await ui.flush();
      assert.ok(ui.text().includes('待上线预约 45'));
      assert.equal(ui.observerCount(), 0);

      // 3) Switch to 已上线 view -> observer activates and auto-loads page 2
      ui.button('已上线').props.onClick();
      await ui.flush();
      assert.equal(ui.observerCount(), 1, 'online reservations sentinel observer must activate');
      ui.triggerIntersection(true);
      await ui.flush();
      assert.ok(ui.text().includes('已上线预约 25'));
      assert.equal(ui.observerCount(), 0);

      // 4) Switch away tab -> observer remains 0
      ui.button('观看记录').props.onClick();
      await ui.flush();
      assert.equal(ui.observerCount(), 0);
    } finally { ui.unmount(); }
  });

  await test('DownloadManager clears finished merge records with confirmation while preserving active merges and local files (#257)', async () => {
    let mergeTasks = [
      { id: 'm-run', status: 'running', seriesTitle: '正在合并剧', total: 10, done: 3, progress: 30, startTime: Date.now() },
      { id: 'm-done', status: 'completed', seriesTitle: '已合并剧', total: 10, done: 10, output: '/tmp/done.mp4', outputName: 'done.mp4', startTime: Date.now() - 5000, endTime: Date.now() },
      { id: 'm-fail', status: 'failed', seriesTitle: '失败剧', total: 10, done: 0, error: '失败', startTime: Date.now() - 4000 },
    ];
    let clearCalls = 0;
    const ui = await mount('DownloadManager', {
      getDownloadTasks: async () => [],
      getSeriesList: async () => [],
      getQueueStatus: async () => ({ active: 0, queued: 0, activeTasksCount: 0, maxConcurrent: 3 }),
      getMergeTasks: async () => mergeTasks,
      clearMergeTasks: async () => {
        clearCalls += 1;
        mergeTasks = mergeTasks.filter(m => m.status === 'running');
        return { success: true, cleared: 2, remaining: 1 };
      },
    }, { active: true });
    try {
      await ui.flush();
      const clearBtn = ui.button('清空合并记录');
      assert.ok(clearBtn && !clearBtn.props.disabled, 'Clear merge records button must be enabled when finished records exist');
      clearBtn.props.onClick();
      await ui.flush();
      assert.ok(ui.text().includes('不会删除磁盘上已合并生成的本地视频文件'));
      assert.ok(ui.text().includes('1 个进行中或排队中的合并任务'));
      await ui.button('确认清空记录').props.onClick();
      await ui.flush();
      assert.equal(clearCalls, 1);
      assert.ok(ui.text().includes('正在合并剧'), 'running merge task must stay intact');
      assert.ok(!ui.text().includes('已合并剧'), 'finished merge record must be removed after readback');
      assert.equal(ui.button('清空合并记录').props.disabled, true, 'button disables when only running merges remain');
    } finally { ui.unmount(); }
  });

  await test('App sidebar displays real-time download badge (0 hidden, live count, 999+, hidden when disabled) and handles post-download countdown safely (#257)', async () => {
    let onQueueChanged = null;
    let onCompleted = null;
    let onStopped = null;
    let onFailed = null;
    let onTaskAdded = null;
    let quitCalls = 0;
    let currentQueue = { active: 0, queued: 0, activeTasksCount: 0, retryingCount: 0 };
    const app = await mount('../App', {
      getAppInfo: async () => ({ version: '10.7.8' }),
      getSettings: async () => ({ disabled_modules: [], module_preset: 'full' }),
      getWindowLayout: async () => 'landscape',
      getAlwaysOnTop: async () => false,
      getQueueStatus: async () => currentQueue,
      onDownloadQueueChanged: (cb) => { onQueueChanged = cb; return () => { onQueueChanged = null; }; },
      onDownloadCompleted: (cb) => { onCompleted = cb; return () => { onCompleted = null; }; },
      onDownloadStopped: (cb) => { onStopped = cb; return () => { onStopped = null; }; },
      onDownloadFailed: (cb) => { onFailed = cb; return () => { onFailed = null; }; },
      onDownloadTaskAdded: (cb) => { onTaskAdded = cb; return () => { onTaskAdded = null; }; },
      quitAppAfterDownloads: async () => { quitCalls += 1; return { success: true }; },
    });
    try {
      await app.flush();
      const badge = () => app.find(n => n.type === 'span' && n.props?.className === 'sidebar-badge');
      assert.equal(badge(), undefined, 'badge must be hidden when active count is 0');
      assert.equal(app.find(n => n.props?.className === 'app-post-download-banner'), undefined, 'must not trigger countdown on empty startup');

      // Navigate to DownloadManager and verify App passes post-download controls down
      app.button('下载管理').props.onClick();
      await app.flush();
      const dmNode = app.find(n => n.type?.name === 'DownloadManager');
      assert.ok(dmNode && typeof dmNode.props.onPostDownloadActionChange === 'function', 'App must wire post-download controls into DownloadManager');
      dmNode.props.onPostDownloadActionChange('quit');
      await app.flush();

      // Active downloads appear -> badge shows 1200 as 999+
      currentQueue = { active: 3, queued: 1197, activeTasksCount: 1200, retryingCount: 0 };
      onQueueChanged({ activeTasksCount: 1200, retryingCount: 0 });
      await app.flush();
      assert.equal(badge()?.children?.join(''), '999+');

      // P0-1a regression: 1 completes, then user manually stops last task (queue-changed(0, manualPause: true) BEFORE download-stopped)
      currentQueue = { active: 2, queued: 0, activeTasksCount: 2, retryingCount: 0 };
      onQueueChanged({ activeTasksCount: 2, retryingCount: 0 });
      await app.flush();
      onCompleted({ id: 'stop-1' });
      onQueueChanged({ activeTasksCount: 1, retryingCount: 0 });
      await app.flush();
      currentQueue = { active: 0, queued: 0, activeTasksCount: 0, retryingCount: 0 };
      onQueueChanged({ activeTasksCount: 0, retryingCount: 0, manualPause: true });
      onStopped({ id: 'stop-2' });
      await app.flush();
      assert.equal(app.find(n => n.props?.className === 'app-post-download-banner'), undefined, 'P0-1: single-item stop must NOT trigger auto-quit countdown');

      // P0-1b regression: 1 completes, remaining pending task is deleted (no download-stopped, only queue-changed(0, manualPause: true))
      onQueueChanged({ activeTasksCount: 2, retryingCount: 0 });
      await app.flush();
      onCompleted({ id: 'del-1' });
      onQueueChanged({ activeTasksCount: 1, retryingCount: 0 });
      await app.flush();
      onQueueChanged({ activeTasksCount: 0, retryingCount: 0, manualPause: true });
      await app.flush();
      assert.equal(app.find(n => n.props?.className === 'app-post-download-banner'), undefined, 'P0-1: deleting pending task must NOT trigger auto-quit countdown');

      // P1-1 regression: 1 completes, 1 fails with retryAt scheduled (retryingCount: 1) -> must NOT trigger countdown while retry pending
      onQueueChanged({ activeTasksCount: 2, retryingCount: 0 });
      await app.flush();
      onCompleted({ id: 'retry-1' });
      onQueueChanged({ activeTasksCount: 1, retryingCount: 0 });
      await app.flush();
      currentQueue = { active: 0, queued: 0, activeTasksCount: 0, retryingCount: 1 };
      onFailed({ id: 'retry-2', retryAt: Date.now() + 15000 });
      onQueueChanged({ activeTasksCount: 0, retryingCount: 1 });
      await app.flush();
      assert.equal(app.find(n => n.props?.className === 'app-post-download-banner'), undefined, 'P1-1: scheduled retry must prevent early countdown');

      // Retry finishes -> active=0 and retryingCount=0 -> countdown triggers
      currentQueue = { active: 0, queued: 0, activeTasksCount: 0, retryingCount: 0 };
      onQueueChanged({ activeTasksCount: 1, retryingCount: 0 });
      await app.flush();
      onCompleted({ id: 'retry-2' });
      onQueueChanged({ activeTasksCount: 0, retryingCount: 0 });
      await app.flush();
      assert.equal(badge(), undefined, 'badge hides at 0');
      assert.ok(app.find(n => n.props?.className === 'app-post-download-banner'), '10s countdown banner must appear');
      assert.ok(app.text().includes('10 秒后自动关闭'));

      // Also verify DownloadManager selector strictly exposes ONLY none / chime / quit / chime_quit (no sleep/shutdown)
      const dmUi = await mount('DownloadManager', {
        getDownloadTasks: async () => [],
        getSeriesList: async () => [],
        getMergeTasks: async () => [],
        getQueueStatus: async () => ({ active: 0, queued: 0, activeTasksCount: 0, retryingCount: 0, maxConcurrent: 3 }),
      }, { active: true });
      try {
        await dmUi.flush();
        const postSelect = dmUi.find(n => n.type === 'select' && n.props?.id === 'dm-post-download-action');
        assert.ok(postSelect, 'DownloadManager must render post-download action selector');
        const optValues = postSelect.children.filter(c => c?.type === 'option').map(c => c.props.value);
        assert.deepEqual(optValues, ['none', 'chime', 'quit', 'chime_quit'], 'must ONLY offer none / chime / quit / chime_quit');
      } finally { dmUi.unmount(); }

      // Clicking Cancel immediately aborts countdown and never calls quit
      app.button('立即取消').props.onClick();
      await app.flush();
      assert.equal(app.find(n => n.props?.className === 'app-post-download-banner'), undefined);
      app.advanceTimers(15000);
      await app.flush();
      assert.equal(quitCalls, 0, 'canceling countdown must prevent app quit');

      // Trigger another batch completion -> new task joining cancels countdown automatically
      onQueueChanged({ activeTasksCount: 1, retryingCount: 0 });
      await app.flush();
      onCompleted({ id: 't2' });
      onQueueChanged({ activeTasksCount: 0, retryingCount: 0 });
      await app.flush();
      assert.ok(app.find(n => n.props?.className === 'app-post-download-banner'));
      onTaskAdded({ id: 't3' });
      onQueueChanged({ activeTasksCount: 1, retryingCount: 0 });
      await app.flush();
      assert.equal(app.find(n => n.props?.className === 'app-post-download-banner'), undefined, 'new task joining must cancel countdown');
      assert.equal(quitCalls, 0);

      // Final batch completes and countdown reaches 0 -> calls quitAppAfterDownloads once
      onCompleted({ id: 't3' });
      onQueueChanged({ activeTasksCount: 0, retryingCount: 0 });
      await app.flush();
      for (let sec = 0; sec < 10; sec++) {
        app.advanceTimers(1000, true);
        await app.flush();
      }
      assert.equal(quitCalls, 1, 'countdown reaching 0 must call quitAppAfterDownloads');
    } finally { app.unmount(); }
  });

  process.exitCode = failures ? 1 : 0;
})();
