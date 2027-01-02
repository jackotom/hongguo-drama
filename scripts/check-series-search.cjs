// Focused offline checks: bounded source searches and strict sequel identity.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const file = path.join(__dirname, '../src/native/series-search.js');
const { findSequels, findPrequels } = require('../src/native/watch-history');
const first = { series_id: '1000001', series_title: '双子房客' };
const second = { series_id: '1000002', series_title: '双子房客第二季' };
const third = { series_id: '1000003', series_title: '双子房客第三季' };
const fourth = { series_id: '1000004', series_title: '双子房客第四季' };
const ok = results => ({ success: true, results });
let failures = 0;
async function check(name, fn) { if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return; try { await fn(); console.log('PASS ' + name); } catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); } }
function searchModule() { assert.ok(fs.existsSync(file), 'bounded search module is missing'); return require(file); }
(async () => {
  await check('short titles supplement the first missing season with at most two extra queries', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客', async kw => { calls.push(kw); return ok(kw === '双子房客' ? [first, second] : kw === '双子房客第三季' ? [third] : [third, fourth]); });
    assert.deepEqual(calls, ['双子房客', '双子房客第三季', '双子房客第3季']);
    assert.deepEqual(result.results.map(item => item.series_id), ['1000001', '1000002', '1000003', '1000004']);
    const unrelated = [];
    await searchModule().searchSeries('双子房客', async kw => { unrelated.push(kw); return ok([{ series_id: '1999999', series_title: '另一部剧' }]); });
    assert.deepEqual(unrelated, ['双子房客']);
  });
  await check('explicit season stays exact-first and falls back to the base once when absent', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客第三季', async kw => { calls.push(kw); return ok(kw === '双子房客第三季' ? [second] : [first, third]); });
    assert.deepEqual(calls, ['双子房客第三季', '双子房客']);
    assert.equal(result.results[0].series_id, third.series_id);
    const exactCalls = [];
    await searchModule().searchSeries('双子房客第三季', async kw => { exactCalls.push(kw); return ok([second, third]); });
    assert.deepEqual(exactCalls, ['双子房客第三季']);
  });
  await check('supplement failure preserves initial results and reports a partial search', async () => {
    const result = await searchModule().searchSeries('双子房客', async kw => kw === '双子房客' ? ok([first, second]) : Promise.reject(new Error('offline')));
    assert.equal(result.success, true); assert.equal(result.partial, true);
    assert.deepEqual(result.results.map(item => item.series_id), ['1000001', '1000002']);
    assert.match(result.error, /补充搜索/);
  });
  await check('sequel matching is same-source, same-base, explicit and nearest-season-first', () => {
    const results = findSequels(first, [fourth, { series_id: 'hema:7', series_title: third.series_title }, third, second, second, { series_id: '1999999', series_title: '双子房客番外' }]);
    assert.deepEqual(results.map(item => item.series_id), ['1000002', '1000003', '1000004']);
  });
  await check('bracketed years remain part of the base title while unsafe explicit seasons are rejected', async () => {
    const original = { ...first, series_title: '年轮（2024）' }, sequel = { ...second, series_title: '年轮（2024）第二季' };
    assert.deepEqual(findSequels(original, [sequel]).map(item => item.series_id), [second.series_id]);
    const local = await searchModule().findSeriesSequels(original, [sequel], async () => { throw new Error('localOnly must not search'); }, { localOnly: true });
    assert.equal(local.success, true); assert.equal(local.results[0].series_id, second.series_id);
    assert.deepEqual(findSequels({ ...first, series_title: '年轮第999999999999999999999季' }, [sequel]), []);
  });
  await check('local sequel candidates survive remote failure and localOnly makes no requests', async () => {
    const { findSeriesSequels } = searchModule(); let calls = 0;
    const search = async () => { calls++; throw new Error('offline'); };
    const local = await findSeriesSequels(first, [fourth, second], search, { localOnly: true });
    assert.equal(calls, 0); assert.deepEqual(local.results.map(item => item.series_id), ['1000002', '1000004']);
    const result = await findSeriesSequels(first, [fourth, second], search);
    assert.ok(calls > 0); assert.equal(result.success, true); assert.equal(result.partial, true);
    assert.deepEqual(result.results.map(item => item.series_id), ['1000002', '1000004']);
    assert.match(result.error, /offline/);
  });
  await check('sequel search uses the current season even when the source base query omits it', async () => {
    const calls = [];
    const result = await searchModule().findSeriesSequels(second, [], async kw => { calls.push(kw); return ok(kw === '双子房客' ? [first] : [third]); });
    assert.deepEqual(calls, ['双子房客', '双子房客第三季', '双子房客第3季']);
    assert.equal(result.results[0].series_id, third.series_id);
  });
  await check('non-contiguous search seasons supplement the first missing season', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客', async kw => {
      calls.push(kw); return ok(kw === '双子房客' ? [first, third] : [second]);
    });
    assert.deepEqual(calls, ['双子房客', '双子房客第二季', '双子房客第2季']);
    assert.ok(result.results.some(item => item.series_id === second.series_id));
  });
  await check('non-contiguous sequel candidates never skip the missing season after the current one', async () => {
    const calls = [];
    const result = await searchModule().findSeriesSequels(second, [fourth], async kw => {
      calls.push(kw); return ok(kw === '双子房客' ? [fourth] : [third]);
    });
    assert.deepEqual(calls, ['双子房客', '双子房客第三季', '双子房客第3季']);
    assert.deepEqual(result.results.map(item => item.series_id), [third.series_id, fourth.series_id]);
  });
  await check('an expired total budget skips supplements but keeps the primary results', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客', async kw => { calls.push(kw); return ok([first]); }, [], { deadline: Date.now() - 1 });
    assert.deepEqual(calls, ['双子房客']);
    assert.equal(result.success, true);
    assert.equal(result.partial, true);
    assert.match(result.error, /时间预算/);
  });
  await check('missing or unsupported identities never trigger remote searches', async () => {
    const { findSeriesSequels } = searchModule(); let calls = 0;
    for (const series of [{ ...first, series_title: '' }, { ...first, series_title: '第三季' }, { ...first, series_title: '双子房客第999999999999999999999季' }, { series_id: 'unknown:1', series_title: '双子房客' }]) {
      const result = await findSeriesSequels(series, [], async () => { calls++; return ok([]); });
      assert.equal(result.success, false); assert.ok(result.error);
    }
    assert.equal(calls, 0);
  });
  await check('merged UI results rank exact and contained titles, dedupe within source and retain other sources', () => {
    const module = { exports: {} };
    const source = transformSync(fs.readFileSync(path.join(__dirname, '../src/components/searchRanking.mjs'), 'utf8'), { loader: 'js', format: 'cjs' }).code;
    vm.runInNewContext(source, { module, exports: module.exports, require: () => ({}) });
    assert.equal(typeof module.exports.rankSearchResults, 'function');
    const result = module.exports.rankSearchResults([
      { series_id: 'unrelated', series_title: '无关剧名', source: 'hongguo' },
      { ...third, source: 'hongguo' }, { ...first, source: 'hongguo' }, { ...first, source: 'hongguo' },
      { ...first, source: 'hema' },
    ], ' 双子 房客 ');
    assert.equal(result.length, 4);
    assert.deepEqual(JSON.parse(JSON.stringify(result.map(item => [item.series_id, item.source, item.relevance]))), [[first.series_id, 'hongguo', 0], [first.series_id, 'hema', 0], [third.series_id, 'hongguo', 1], ['unrelated', 'hongguo', 3]]);
  });
  await check('real IPC supplements the selected source and exposes local-first sequel candidates', async () => {
    const mainPath = path.join(__dirname, '../main.js'), req = require('node:module').createRequire(mainPath);
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hongguo-sequel-'));
    try {
      const app = new (require('node:events').EventEmitter)(), handlers = {}, calls = [];
      Object.assign(app, { getVersion: () => 'test', getPath: () => root, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }) });
      const hemaSeries = [first, second, third].map((item, index) => ({ ...item, series_id: `hema:${index + 1}` }));
      const hema = { search: async kw => { calls.push(kw); return ok(kw === '双子房客' ? hemaSeries.slice(0, 2) : hemaSeries.slice(2)); } };
      const electron = { app, ipcMain: { handle: (name, fn) => handlers[name] = fn }, protocol: { registerSchemesAsPrivileged() {} } };
      const context = vm.createContext({ require: name => name === 'electron' ? electron : name === './src/native/hema' ? hema : name === './src/store' ? { getSettings: () => ({ root }) } : req(name), __dirname: path.dirname(mainPath), process: { ...process, env: {} }, Buffer, URL, Response, Request, Headers, AbortController, setTimeout, clearTimeout, console: { log() {}, warn() {}, error() {} } });
      vm.runInContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
      require('./fixtures/trusted-ipc.cjs')(context, handlers);
      context.runSearchSniff = async () => { throw new Error('must not search Hongguo'); };
      const searched = await handlers['search-series']({}, '双子房客', { source: 'hema' });
      assert.equal(searched.success, true); assert.equal(searched.results.length, 3);
      assert.deepEqual(calls, ['双子房客', '双子房客第三季', '双子房客第3季']);
      context.fixture = hemaSeries;
      vm.runInContext('seriesRegistry = fixture', context);
      calls.length = 0;
      const local = await handlers['find-series-sequels']({}, 'hema:1', { localOnly: true });
      assert.equal(local.success, true); assert.deepEqual(local.results.map(item => item.series_id), ['hema:2', 'hema:3']); assert.equal(calls.length, 0);
      hemaSeries[1].dismissed = true;
      hemaSeries[2].dismissed = true; hemaSeries[2].forgotten = true;
      const hidden = await handlers['find-series-sequels']({}, 'hema:1', { localOnly: true });
      assert.deepEqual(hidden.results.map(item => item.series_id), ['hema:2'], 'hidden archives remain discoverable, permanently forgotten ones do not');
      const missing = await handlers['find-series-sequels']({}, 'missing');
      assert.equal(missing.success, false); assert.equal(calls.length, 0);
      const unsupported = await handlers['search-series']({}, '双子房客', { source: 'unknown' });
      assert.equal(unsupported.success, false); assert.equal(calls.length, 0);
      hemaSeries[1].dismissed = false; hemaSeries[2].dismissed = false; hemaSeries[2].forgotten = false;
      const localPrev = await handlers['find-series-sequels']({}, 'hema:3', { localOnly: true, direction: 'prev' });
      assert.equal(localPrev.success, true);
      assert.deepEqual(localPrev.results.map(item => item.series_id), ['hema:2', 'hema:1']);
      const firstPrev = await handlers['find-series-sequels']({}, 'hema:1', { direction: 'prev' });
      assert.equal(firstPrev.success, true); assert.equal(firstPrev.atFirstSeason, true); assert.deepEqual(firstPrev.results, []); assert.equal(calls.length, 0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  await check('prequel matching filters unrelated titles and orders nearest previous season first', () => {
    const jin1 = { series_id: '2000001', series_title: '烬九州' };
    const jin1Explicit = { series_id: '2000002', series_title: '烬九州第一季' };
    const jin2 = { series_id: '2000003', series_title: '烬九州第二季' };
    const jin3 = { series_id: '2000004', series_title: '烬九州第三季' };
    const noise = [
      { series_id: '2000010', series_title: '烬九州之风起' },
      { series_id: '2000011', series_title: '九州风云' },
      { series_id: '2000012', series_title: '烬九州番外' },
      { series_id: 'hema:99', series_title: '烬九州' },
      jin3,
    ];
    assert.deepEqual(findPrequels(jin3, [...noise, jin1, jin2, jin1Explicit]).map(item => item.series_id), ['2000003', '2000001', '2000002']);
    assert.deepEqual(findPrequels(jin1, [jin2, jin3]), []);
  });
  await check('prequel search supplements missing previous season when base search is noisy and short-circuits season 1', async () => {
    const jin1 = { series_id: '2000001', series_title: '烬九州第一季' };
    const jin2 = { series_id: '2000002', series_title: '烬九州第二季' };
    const calls = [];
    const result = await searchModule().findSeriesSequels(jin2, [], async kw => {
      calls.push(kw);
      return ok(kw === '烬九州'
        ? [{ series_id: '2000099', series_title: '九州异闻录' }, { series_id: '2000098', series_title: '烬九州番外' }]
        : kw === '烬九州第一季' ? [jin1] : []);
    }, { direction: 'prev' });
    assert.deepEqual(calls, ['烬九州', '烬九州第一季', '烬九州第1季']);
    assert.equal(result.success, true);
    assert.deepEqual(result.results.map(item => item.series_id), [jin1.series_id]);

    const gapCalls = [];
    const gap = await searchModule().findSeriesSequels(fourth, [first], async kw => {
      gapCalls.push(kw);
      return ok(kw === '双子房客' ? [first, fourth] : kw === '双子房客第三季' ? [third] : []);
    }, { direction: 'prev' });
    assert.deepEqual(gapCalls, ['双子房客', '双子房客第三季', '双子房客第3季']);
    assert.deepEqual(gap.results.map(item => item.series_id), [third.series_id, first.series_id]);

    let firstCalls = 0;
    const atFirst = await searchModule().findSeriesSequels(first, [second], async () => { firstCalls++; return ok([]); }, { direction: 'prev' });
    assert.equal(firstCalls, 0);
    assert.equal(atFirst.success, true);
    assert.equal(atFirst.atFirstSeason, true);
    assert.deepEqual(atFirst.results, []);
  });
  await check('seasonTitle strips separators before explicit seasons while keeping bare trailing digits fuzzy', () => {
    const { seasonTitle } = require('../src/native/watch-history');
    assert.deepEqual(seasonTitle('持械入宋：第一季'), { base: '持械入宋', season: 1, explicit: true });
    assert.deepEqual(seasonTitle('持械入宋：第十二季'), { base: '持械入宋', season: 12, explicit: true });
    assert.deepEqual(seasonTitle('少夫人来自东北'), { base: '少夫人来自东北', season: 1, explicit: false });
    assert.deepEqual(seasonTitle('少夫人来自东北2'), { base: '少夫人来自东北2', season: 1, explicit: false });
    assert.deepEqual(seasonTitle('重返1998'), { base: '重返1998', season: 1, explicit: false });
  });
  await check('searchSeries expands all seasons in order and keeps alternate producer versions grouped', async () => {
    const s1 = { series_id: '7671966197985856536', series_title: '持械入宋：第一季' };
    const s2 = { series_id: '7676706788724460568', series_title: '持械入宋：第二季' };
    const s11 = { series_id: '7704532495357725721', series_title: '持械入宋：第十一季' };
    const alt1 = { series_id: '7666404568275635224', series_title: '持械入宋' };
    const alt2 = { series_id: '7675687876633316377', series_title: '持械入宋第二季' };
    const searchCalls = [];
    const expandCalls = [];
    const expanded = await searchModule().searchSeries(
      '持械入宋：第十一季',
      async kw => { searchCalls.push(kw); return ok([s11, alt1]); },
      [],
      {
        expandSeasons: async id => {
          expandCalls.push(id);
          if (id === s11.series_id) return { success: true, results: [s2, s1] };
          if (id === alt1.series_id) return { success: true, results: [alt2] };
          return { success: true, results: [] };
        },
      }
    );
    assert.deepEqual(searchCalls, ['持械入宋：第十一季'], 'official season expansion skips redundant keyword retries');
    assert.deepEqual(expandCalls, [s11.series_id, alt1.series_id]);
    assert.deepEqual(expanded.results.map(item => item.series_id), [s1.series_id, s2.series_id, s11.series_id, alt1.series_id, alt2.series_id]);
    assert.equal(expanded.results[0].same_series, true);
    assert.equal(expanded.results[0].season_count, 3);
    assert.equal(expanded.results[0].series_group_relevance, 0);
  });
  await check('findSeriesSequels prefers official season expansion for all/next/prev directions', async () => {
    const s1 = { series_id: '7608051391952604185', series_title: '少夫人来自东北' };
    const s2 = { series_id: '7647123569717021720', series_title: '少夫人来自东北2' };
    const s3 = { series_id: '7706512650816982040', series_title: '少夫人来自东北3' };
    let searchCount = 0;
    const expandSeasons = async () => ({ success: true, results: [s1, s3] });
    const all = await searchModule().findSeriesSequels(s2, [], async () => { searchCount++; return ok([]); }, { direction: 'all', expandSeasons });
    assert.equal(searchCount, 0);
    assert.deepEqual(all.results.map(item => item.series_id), [s1.series_id, s2.series_id, s3.series_id]);
    const next = await searchModule().findSeriesSequels(s2, [], async () => { searchCount++; return ok([]); }, { direction: 'next', expandSeasons });
    assert.deepEqual(next.results.map(item => item.series_id), [s3.series_id]);
    const prev = await searchModule().findSeriesSequels(s2, [], async () => { searchCount++; return ok([]); }, { direction: 'prev', expandSeasons });
    assert.deepEqual(prev.results.map(item => item.series_id), [s1.series_id]);
  });
  await check('numeric titles like 重返18 stay season 1 against explicit sequels and skip unrelated/self-only expansion', async () => {
    const r1 = { series_id: '7701000000000000001', series_title: '重返18' };
    const r2 = { series_id: '7701000000000000002', series_title: '重返18：第二季' };
    let kwCalls = 0;
    const expandPair = async () => ({ success: true, results: [r2] });
    const next = await searchModule().findSeriesSequels(r1, [], async () => { kwCalls++; return ok([]); }, { direction: 'next', expandSeasons: expandPair });
    assert.deepEqual(next.results.map(item => item.series_id), [r2.series_id]);
    const prev = await searchModule().findSeriesSequels(r1, [], async () => { kwCalls++; return ok([]); }, { direction: 'prev', expandSeasons: expandPair });
    assert.equal(prev.atFirstSeason, true);
    assert.deepEqual(prev.results, []);
    const prevEmpty = await searchModule().findSeriesSequels(r1, [], async () => { kwCalls++; return ok([]); }, { direction: 'prev', expandSeasons: async () => ({ success: true, results: [] }) });
    assert.equal(prevEmpty.atFirstSeason, true);
    assert.equal(kwCalls, 0, 'non-season trailing numbers must never fall through to beforeSeason=1 keyword searches');

    const zh1 = { series_id: '7702000000000000001', series_title: '少夫人来自东北' };
    const zh2 = { series_id: '7702000000000000002', series_title: '少夫人来自东北二' };
    const zh3 = { series_id: '7702000000000000003', series_title: '少夫人来自东北三' };
    const zhAll = await searchModule().findSeriesSequels(zh2, [], async () => ok([]), {
      direction: 'all',
      expandSeasons: async () => ({ success: true, results: [zh3, zh1] }),
    });
    assert.deepEqual(zhAll.results.map(item => item.series_id), [zh1.series_id, zh2.series_id, zh3.series_id]);

    let unrelatedExpands = 0;
    await searchModule().searchSeries(
      '目标剧名',
      async () => ok([{ series_id: '7703000000000000001', series_title: '完全无关的剧' }]),
      [],
      { expandSeasons: async () => { unrelatedExpands++; return { success: true, results: [] }; } }
    );
    assert.equal(unrelatedExpands, 0, 'unrelated primary results must not trigger season expansion requests');

    const fallbackCalls = [];
    const selfOnly = await searchModule().searchSeries(
      '双子房客',
      async kw => { fallbackCalls.push(kw); return ok(kw === '双子房客' ? [first] : [second]); },
      [],
      { expandSeasons: async () => ({ success: true, results: [first] }) }
    );
    assert.deepEqual(fallbackCalls, ['双子房客', '双子房客第二季', '双子房客第2季'], 'self-only responses must not suppress keyword season fallback');
    assert.ok(selfOnly.results.some(item => item.series_id === second.series_id));
  });
  if (failures) process.exitCode = 1;
})();
