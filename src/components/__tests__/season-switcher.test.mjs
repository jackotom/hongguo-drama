import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { formatMessage } from '../../i18n/translator.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const dir = path.dirname(fileURLToPath(import.meta.url));
const componentPath = path.join(dir, '../SeasonSwitcher.jsx');
const compiled = transformSync(fs.readFileSync(componentPath, 'utf8'), { loader: 'jsx', format: 'cjs' }).code;

function mountSeasonSwitcher(findSeriesSequels) {
  const slots = [];
  const effects = [];
  const cleanups = [];
  let cursor = 0;
  let tree = null;
  const changed = (old, deps) => !old || deps.some((v, i) => !Object.is(v, old[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useEffect: (fn, deps) => { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };
  const mod = { exports: {} };
  vm.runInNewContext(compiled, {
    module: mod,
    exports: mod.exports,
    require: id => {
      if (id === 'react') return react;
      if (id === '../i18n') return { t: formatMessage, translateSeasonLabel: label => label, useLanguage() {} };
      if (id === './SeasonSwitcher.css') return {};
      return {};
    },
    window: { electronAPI: { findSeriesSequels } },
    console,
  });
  const Component = mod.exports.default;
  let currentProps = {};
  const render = (props = currentProps) => {
    currentProps = props;
    cursor = 0;
    tree = Component(currentProps);
    effects.splice(0).forEach(fn => fn());
  };
  const flush = async (times = 6) => {
    for (let i = 0; i < times; i += 1) {
      await Promise.resolve();
      render();
    }
  };
  const findAll = (predicate, root = tree) => {
    const out = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (predicate(node)) out.push(node);
      if (Array.isArray(node.children)) node.children.forEach(visit);
    };
    visit(root);
    return out;
  };
  const textOf = node => (typeof node === 'string' || typeof node === 'number' ? String(node) : (node?.children || []).map(textOf).join(''));
  return {
    get tree() { return tree; },
    render,
    flush,
    findAll,
    textOf,
    unmount: () => cleanups.forEach(fn => fn?.()),
  };
}

test('SeasonSwitcher popover hides single-season dramas, highlights current season, and disables upcoming seasons', async () => {
  const selected = [];
  const ui = mountSeasonSwitcher(async (sid, opts) => {
    if (sid === '700000001') {
      return { success: true, results: [{ series_id: '700000001', series_title: '单季短剧', season: 1, current: true }] };
    }
    if (opts?.localOnly) return { success: true, results: [] };
    return {
      success: true,
      results: [
        { series_id: '700000011', series_title: '星海第一季', season: 1, season_label: '第 1 季' },
        { series_id: '700000012', series_title: '星海第二季', season: 2, season_label: '第 2 季', current: true },
        { series_id: '700000013', series_title: '星海第三季', season: 3, season_label: '第 3 季', upcoming: true, preview_badge: '预告', schedule_text: '下周上线' },
      ],
    };
  });

  // 单季剧集不渲染多余空间
  ui.render({ seriesId: '700000001', active: true, variant: 'popover', disableUpcoming: true, onSelectSeason: item => selected.push(item) });
  await ui.flush();
  assert.equal(ui.tree, null, 'single-season drama must render null without occupying space');

  // 多季剧集展示各季，高亮当前季，禁用未上线季
  ui.render({ seriesId: '700000012', active: true, variant: 'popover', disableUpcoming: true, hintText: '共 {0} 季', onSelectSeason: item => selected.push(item) });
  await ui.flush();
  assert.ok(ui.tree, 'multi-season drama must render season switcher');
  assert.match(ui.tree.props.className, /season-switcher-popover/);

  const buttons = ui.findAll(n => n.type === 'button');
  assert.equal(buttons.length, 3);
  assert.equal(buttons[0].props.disabled, false);
  assert.equal(buttons[1].props['aria-current'], 'true');
  assert.equal(buttons[1].props.disabled, true);
  assert.equal(buttons[2].props.disabled, true, 'upcoming season must be disabled');
  assert.equal(buttons[2].props['aria-disabled'], 'true');
  assert.match(buttons[2].props.title, /尚未上线/);

  // 点击预告季不触发回调
  buttons[2].props.onClick();
  assert.equal(selected.length, 0);

  // 点击第 1 季触发回调
  buttons[0].props.onClick();
  assert.equal(selected.length, 1);
  assert.equal(selected[0].series_id, '700000011');
  ui.unmount();
});

test('SeasonSwitcher prevents stale async responses from leaking into a newly switched drama', async () => {
  const pending = new Map();
  const ui = mountSeasonSwitcher((sid, opts) => {
    if (opts?.localOnly) return Promise.resolve({ success: true, results: [] });
    return new Promise(resolve => { pending.set(sid, resolve); });
  });

  // 先打开旧剧 A 的多季查询（尚未返回）
  ui.render({ seriesId: '810000001', active: true, variant: 'popover', disableUpcoming: true });
  await ui.flush(2);
  assert.ok(pending.has('810000001'));

  // 快速切到单季新剧 B
  ui.render({ seriesId: '820000001', active: true, variant: 'popover', disableUpcoming: true });
  await ui.flush(2);
  assert.ok(pending.has('820000001'));

  // 旧剧 A 的慢响应晚到达，绝不可串写到新剧 B
  pending.get('810000001')({
    success: true,
    results: [
      { series_id: '810000001', series_title: '旧剧第一季', season: 1 },
      { series_id: '810000002', series_title: '旧剧第二季', season: 2 },
    ],
  });
  await ui.flush();
  assert.equal(ui.tree, null, 'stale multi-season result for previous drama must never render for current drama');

  // 新剧 B 确认只有单季
  pending.get('820000001')({
    success: true,
    results: [{ series_id: '820000001', series_title: '新剧单季', season: 1 }],
  });
  await ui.flush();
  assert.equal(ui.tree, null);
  ui.unmount();
});
