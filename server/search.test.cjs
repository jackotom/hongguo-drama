const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const sourceFile = path.join(__dirname, 'search.cjs');
const req = createRequire(sourceFile);

function load({ appSearch, openhongguo }) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(sourceFile, 'utf8'), {
    module,
    exports: module.exports,
    require(name) {
      if (name === '../src/native/hongguo-app-search') return { searchApp: appSearch };
      if (name === '../src/native/openhongguo-source') return { search: openhongguo };
      return req(name);
    },
    Date,
  }, { filename: sourceFile });
  return module.exports;
}

test('server search uses App results first and reuses their page cursor', async () => {
  const calls = [];
  const search = load({
    appSearch: async (_keyword, options) => {
      calls.push(options);
      return { success: true, results: [{ series_id: '1' }], page: options.page, hasMore: true,
        cursor: { search_id: 'cursor', next_offset: 20 } };
    },
    openhongguo: async () => assert.fail('fallback must not run'),
  });
  await search.search('测试', { page: 1, deadline: Date.now() + 1000 });
  await search.search('测试', { page: 2, deadline: Date.now() + 1000 });
  assert.deepEqual(calls[1].cursor, { search_id: 'cursor', next_offset: 20 });
});

test('server search falls back to signed openhongguo results instead of the blocked website API', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const search = load({
    appSearch: async () => { throw new Error('App search unavailable'); },
    openhongguo: async (keyword, options) => {
      calls.push({ keyword, options });
      return { success: true, results: [{ series_id: '2' }], page: options.page, hasMore: true,
        cursor: { value: 'next-cursor' } };
    },
  });
  const first = await search.search('测试', { page: 1, deadline: 12345, signal });
  const second = await search.search('测试', { page: 2, deadline: 23456 });
  assert.equal(first.results[0].series_id, '2');
  assert.deepEqual(calls[1].options.cursor, { value: 'next-cursor' });
  assert.equal(calls[1].options.deadline, 23456);
  assert.equal(calls[0].options.signal, signal);
  assert.equal(second.page, 2);
});

test('server search also falls back when App search succeeds with an empty page', async () => {
  let fallback = 0;
  const search = load({
    appSearch: async () => ({ success: true, results: [], page: 1, hasMore: false, cursor: null }),
    openhongguo: async () => {
      fallback++;
      return { success: true, results: [{ series_id: '3' }], page: 1, hasMore: false, cursor: { value: null } };
    },
  });
  const result = await search.search('测试', { page: 1, deadline: Date.now() + 1000 });
  assert.equal(fallback, 1);
  assert.equal(result.results[0].series_id, '3');
});

test('server search never passes an App cursor into openhongguo pagination', async () => {
  let fallbackCalls = 0;
  const search = load({
    appSearch: async (_keyword, options) => {
      if (options.page === 1) return { success: true, results: [{ series_id: '4' }], page: 1, hasMore: true,
        cursor: { search_id: 'app-cursor', next_offset: 20 } };
      throw new Error('App page two unavailable');
    },
    openhongguo: async () => {
      fallbackCalls++;
      return { success: true, results: [{ series_id: '5' }], page: 2, hasMore: false, cursor: { value: null } };
    },
  });
  await search.search('测试', { page: 1, deadline: Date.now() + 1000 });
  await assert.rejects(search.search('测试', { page: 2, deadline: Date.now() + 1000 }),
    error => error.status === 409 && /通道/.test(error.message));
  assert.equal(fallbackCalls, 0);
});
