import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const source = fs.readFileSync(new URL('../SynopsisTranslation.jsx', import.meta.url), 'utf8');
const code = transformSync(source, { loader: 'jsx', format: 'cjs' }).code;

function load({ interfaceLanguage = 'en', stored = {}, api } = {}) {
  let state, effect;
  const timers = new Map();
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
    useState: initial => {
      if (state === undefined) state = initial;
      return [state, next => { state = typeof next === 'function' ? next(state) : next; }];
    },
    useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
    useEffect: (run, deps) => {
      if (effect && deps.every((value, index) => value === effect.deps[index])) return;
      effect?.cleanup?.();
      effect = { deps, cleanup: run() };
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: id => (id === 'react' ? react : { t: value => value, tc: value => value, getLanguage: () => interfaceLanguage, useLanguage() {} }),
    setTimeout: run => { const id = {}; timers.set(id, run); return id; },
    clearTimeout: id => timers.delete(id),
    window: { electronAPI: api, localStorage: { getItem: key => stored[key] ?? null } },
  });
  const view = (text, auto) => {
    const { control, ...rest } = module.exports.useSynopsisTranslation(text, auto);
    const [button, error] = control?.children || [];
    return { ...rest, button, label: button ? button.children[0] : '', error: error ? error.children[0] : '' };
  };
  const runTimers = () => { for (const [id, run] of [...timers]) { timers.delete(id); run(); } };
  return { ...module.exports, view, runTimers, timers };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the button translates, switches back to the original, and does not ask twice', async () => {
  const calls = [];
  const { view } = load({ api: { translateSynopsis: async payload => { calls.push({ ...payload }); return { success: true, text: 'Hello' }; } } });
  assert.equal(view('你好').text, '你好');
  assert.equal(calls.length, 0);
  view('你好').button.props.onClick();
  assert.deepEqual([view('你好').label, view('你好').button.props.disabled], ['翻译中…', true]);
  await settle();
  assert.deepEqual(calls, [{ text: '你好', language: 'en', method: '' }]);
  assert.deepEqual([view('你好').text, view('你好').language, view('你好').label], ['Hello', 'en', '显示原文']);
  view('你好').button.props.onClick();
  assert.deepEqual([view('你好').text, view('你好').language], ['你好', undefined]);
  view('你好').button.props.onClick();
  assert.equal(view('你好').text, 'Hello');
  assert.equal(calls.length, 1);
});

test('a late reply never appears under another synopsis', async () => {
  const replies = {};
  const { view } = load({ api: { translateSynopsis: ({ text }) => new Promise(resolve => { replies[text] = resolve; }) } });
  view('甲').button.props.onClick();
  assert.deepEqual([view('乙').text, view('乙').label], ['乙', '翻译简介']);
  view('乙').button.props.onClick();
  replies['甲']({ success: true, text: 'A' });
  await settle();
  assert.deepEqual([view('乙').text, view('乙').label], ['乙', '翻译中…']);
  replies['乙']({ success: true, text: 'B' });
  await settle();
  assert.equal(view('乙').text, 'B');
});

test('a failure keeps the original text and can be tried again', async () => {
  let reply = async () => ({ success: false, error: '请先填写云端 API Key' });
  const { view } = load({ api: { translateSynopsis: () => reply() } });
  view('你好').button.props.onClick();
  await settle();
  assert.deepEqual([view('你好').text, view('你好').error, view('你好').label], ['你好', '请先填写云端 API Key', '翻译简介']);
  reply = async () => { throw new Error('ipc'); };
  view('你好').button.props.onClick();
  await settle();
  assert.equal(view('你好').error, '翻译失败，请重试。');
});

test('automatic translation waits, skips passed dramas, and keeps the original after a switch back', async () => {
  const calls = [];
  const stored = { 'hongguo:synopsis-auto': 'on' };
  const { view, runTimers, timers } = load({ stored, api: { translateSynopsis: async ({ text }) => { calls.push(text); return text === '坏' ? { success: false, error: 'E' } : { success: true, text: `T ${text}` }; } } });
  view('甲');
  view('乙');
  assert.deepEqual([calls.length, timers.size], [0, 1]);
  runTimers();
  view('乙');
  await settle();
  assert.deepEqual([calls.join(), view('乙').text, view('乙').label], ['乙', 'T 乙', '显示原文']);
  view('乙').button.props.onClick();
  view('乙');
  assert.deepEqual([view('乙').text, timers.size], ['乙', 0]);

  view('坏');
  runTimers();
  view('坏');
  await settle();
  assert.deepEqual([view('坏').text, view('坏').error, timers.size], ['坏', 'E', 0]);
  view('She returns');
  assert.equal(timers.size, 0);

  // Turning the setting on starts over, also after a switch back.
  stored['hongguo:synopsis-auto'] = '';
  view('乙').button.props.onClick();
  await settle();
  view('乙').button.props.onClick();
  assert.deepEqual([view('乙').text, timers.size], ['乙', 0]);
  stored['hongguo:synopsis-auto'] = 'on';
  view('乙');
  assert.equal(timers.size, 1);
  // A hidden page sends nothing.
  view('丙', false);
  assert.equal(timers.size, 0);

  const off = load({ api: { translateSynopsis() {} } });
  off.view('甲');
  assert.equal(off.timers.size, 0);
});

test('hiding the button keeps automatic translation and its errors', async () => {
  const stored = { 'hongguo:synopsis-hide-button': 'on' };
  const { view, runTimers, timers } = load({ stored, api: { translateSynopsis: async ({ text }) => (text === '坏' ? { success: false, error: 'E' } : { success: true, text: `T ${text}` }) } });
  assert.deepEqual([Boolean(view('甲').button), timers.size], [false, 0]);
  stored['hongguo:synopsis-auto'] = 'on';
  for (const [text, shown, error] of [['甲', 'T 甲', ''], ['坏', '坏', 'E']]) {
    view(text);
    runTimers();
    view(text);
    await settle();
    const result = view(text);
    assert.deepEqual([result.text, result.error, Boolean(result.button)], [shown, error, false]);
  }
});

test('a new translation method or language asks again', async () => {
  const calls = [];
  const stored = {};
  const { view } = load({ stored, api: { translateSynopsis: async payload => { calls.push(`${payload.method}:${payload.language}`); return { success: true, text: 'x' }; } } });
  const click = async () => { view('甲').button.props.onClick(); await settle(); };
  await click();
  stored['hongguo:synopsis-method'] = 'ai';
  assert.equal(view('甲').label, '翻译简介');
  await click();
  stored['hongguo:synopsis-language'] = 'th';
  await click();
  assert.deepEqual(calls, [':en', 'ai:en', 'ai:th']);
});

test('the button appears only where a translation is possible and useful', () => {
  const api = { translateSynopsis() {} };
  const shown = (text, options) => Boolean(load({ api, ...options }).view(text).button);
  assert.equal(shown('你好'), true);
  assert.equal(shown('', {}), false);
  assert.equal(shown(undefined), false);
  assert.equal(shown('你好', { api: {} }), false);
  assert.equal(shown('She returns — at last!'), false);
  assert.equal(shown('She returns', { interfaceLanguage: 'vi' }), true);
  for (const interfaceLanguage of ['zh-CN', 'zh-TW']) {
    assert.equal(shown('你好', { interfaceLanguage }), false);
    assert.equal(shown('She returns', { interfaceLanguage }), true);
    assert.equal(shown('彼女は帰る', { interfaceLanguage }), true);
    assert.equal(shown('你好', { interfaceLanguage, stored: { 'hongguo:synopsis-language': 'th' } }), true);
  }
  assert.equal(shown('你好', { interfaceLanguage: 'zh-CN', stored: { 'hongguo:synopsis-language': 'bad' } }), false);
});

test('the language codes match the ones that the main process accepts', () => {
  const { LANGUAGES } = require('../../native/synopsis-translate.js');
  assert.deepEqual([...load().SYNOPSIS_LANGUAGES].map(([id]) => id), Object.keys(LANGUAGES));
});
