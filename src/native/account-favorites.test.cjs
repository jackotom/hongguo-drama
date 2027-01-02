const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createAccountService } = require('./account-session');

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const shelf = ids => ({ code: 0, data: { video_shelf_info: ids.map(id => ({ video_data: { series_id: id, title: `剧 ${id}` } })) } });
const folderItem = (itemId, seriesId) => ({ item_id: itemId, book_type: 5, content_type: 4, video_detail: { video_data: { series_id: seriesId, title: `剧 ${seriesId}` } } });

async function fixture(t, override = () => undefined) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorite-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  let profileId = '42';
  const service = createAccountService({
    filePath: path.join(root, 'session.bin'),
    safeStorage: { isEncryptionAvailable: () => false },
    webRequest: async () => ({ status: 200, headers: {}, data: JSON.stringify({ message: 'success', data: { user_id_str: profileId, name: `账号 ${profileId}` } }) }),
    identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async (url, options) => {
      const call = { path: new URL(url).pathname, body: options.data ? JSON.parse(options.data.toString()) : null };
      calls.push(call);
      const result = await override(call, calls);
      if (result !== undefined) return result;
      if (call.path.includes('/bookshelf/video/list/')) return shelf(['1001']);
      if (call.path.includes('/bookshelf/video/info/')) return shelf([]);
      if (call.path.includes('/bookshelf_folder/list/')) return { code: 0, data: { folders: [{ folder_id: 7, folder_name: '来源夹' }, { folder_id: 8, folder_name: '目标夹' }], has_more: false } };
      if (call.path.includes('/bookshelf_folder/detail/')) return { code: 0, data: { items: call.body.folder_id === 7 ? [folderItem('2001', '1001')] : [], has_more: false } };
      if (call.path.includes('/update/')) return { code: 0, data: {} };
      throw new Error(`Unexpected mocked request: ${call.path}`);
    },
  });
  await service.completeWebLogin('sessionid=simulated');
  return { service, calls, switchAccount: async () => { profileId = '43'; await service.completeWebLogin('sessionid=simulated-next'); } };
}

test('a valid empty shelf is authoritative and does not resurrect the legacy snapshot', async t => {
  const { service, calls } = await fixture(t, call => {
    if (call.path.includes('/bookshelf/video/list/')) return shelf([]);
    if (call.path.includes('/bookshelf/video/info/')) return shelf(['9999']);
    if (call.path.includes('/bookshelf_folder/list/')) return { code: 0, data: { folders: [], has_more: false } };
  });
  assert.deepEqual((await service.favorites()).results, []);
  assert.equal(calls.some(call => call.path.includes('/bookshelf/video/info/')), false);
});

test('incomplete folder reads are reported and cannot authorize cancellation', async t => {
  const { service, calls } = await fixture(t, call => {
    if (call.path.includes('/bookshelf_folder/list/')) throw new Error('收藏夹读取超时');
  });
  const read = await service.favorites();
  assert.equal(read.complete, false);
  assert.match(read.warning, /收藏夹读取超时/);
  const result = await service.setFavorite('1001', false);
  assert.equal(result.success, false);
  assert.equal(calls.some(call => call.path.includes('/update/')), false);
});

test('a successful cancellation must not be inferred from incomplete readback', async t => {
  let removed = false;
  const { service } = await fixture(t, call => {
    if (call.path.includes('/bookshelf/video/list/')) return shelf(removed ? ['1002'] : ['1001', '1002']);
    if (call.path.includes('/bookshelf_folder/list/') && removed) throw new Error('回读收藏夹失败');
    if (call.path.includes('/bookshelf/video/update/')) { removed = true; return { code: 0, data: {} }; }
  });
  const result = await service.setFavorite('1001', false);
  assert.equal(result.success, false);
  assert.equal(result.confirmed, false);
});

test('switching account during mutation readback cannot confirm the old cancellation', async t => {
  const gate = deferred(), entered = deferred();
  let reads = 0;
  const { service, switchAccount } = await fixture(t, async call => {
    if (call.path.includes('/bookshelf/video/list/') && ++reads === 2) { entered.resolve(); await gate.promise; return shelf([]); }
  });
  const pending = service.setFavorite('1001', false);
  await entered.promise;
  await switchAccount();
  gate.resolve();
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.confirmed === true, false);
});

test('switching account during the pre-write read cannot confirm cancellation or write', async t => {
  const gate = deferred(), entered = deferred();
  const { service, calls, switchAccount } = await fixture(t, async call => {
    if (call.path.includes('/bookshelf/video/list/')) { entered.resolve(); await gate.promise; return shelf([]); }
  });
  const pending = service.setFavorite('1001', false);
  await entered.promise;
  await switchAccount();
  gate.resolve();
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.confirmed === true, false);
  assert.equal(calls.some(call => call.path.includes('/update/')), false);
});

test('folder cancellation preserves membership content and book types', async t => {
  const { service, calls } = await fixture(t);
  await service.setFavorite('1001', false);
  const op = calls.find(call => call.path.includes('/bookshelf_folder/item/update/')).body.operators[0];
  assert.equal(op.content_type, 4);
  assert.equal(op.book_type, 5);
});

test('folder list and contents traverse every advertised page', async t => {
  const { service, calls } = await fixture(t, call => {
    if (call.path.includes('/bookshelf_folder/list/')) return { code: 0, data: { folders: [{ folder_id: call.body.offset ? 8 : 7, folder_name: call.body.offset ? '目标夹' : '来源夹' }], has_more: !call.body.offset, next_offset: 50 } };
    if (call.path.includes('/bookshelf_folder/detail/')) return { code: 0, data: { items: [folderItem(String(call.body.folder_id * 100 + call.body.offset), String(1000 + call.body.folder_id * 100 + call.body.offset))], has_more: !call.body.offset, next_offset: 50 } };
  });
  const result = await service.favorites();
  assert.equal(result.results.length, 5);
  assert.deepEqual(calls.filter(call => call.path.includes('/bookshelf_folder/list/')).map(call => call.body.offset), [0, 50]);
  assert.deepEqual(calls.filter(call => call.path.includes('/bookshelf_folder/detail/')).map(call => [call.body.folder_id, call.body.offset]), [[7, 0], [7, 50], [8, 0], [8, 50]]);
});

for (const kind of ['list', 'detail']) test(`invalid ${kind} pagination is an incomplete read, not a successful truncated list`, async t => {
  const { service } = await fixture(t, call => {
    if (call.path.includes(`/bookshelf_folder/${kind}/`)) return { code: 0, data: kind === 'list'
      ? { folders: [{ folder_id: 7, folder_name: '来源夹' }], has_more: true, next_offset: 0 }
      : { items: [folderItem('2001', '1001')], has_more: true, next_offset: 0 } };
  });
  const result = await service.favorites();
  assert.equal(result.complete, false);
  assert.match(result.warning, /分页/);
});

test('setFavorite(seriesId, true) adds a new series to the official shelf and confirms via readback', async t => {
  let added = false;
  const { service, calls } = await fixture(t, call => {
    if (call.path.includes('/bookshelf/video/list/')) return shelf(added ? ['1001', '1002'] : ['1001']);
    if (call.path.includes('/bookshelf/video/update/')) {
      added = call.body?.update_bookshelf_video_list?.[0]?.book_id === '1002'
        && call.body?.update_bookshelf_video_list?.[0]?.video_shelf_operate_type === 0;
      return { code: 0, data: {} };
    }
  });
  const result = await service.setFavorite('1002', true);
  assert.equal(result.success, true);
  assert.equal(result.confirmed, true);
  assert.equal(result.favorite, true);
  assert.equal(calls.filter(call => call.path.includes('/bookshelf/video/update/')).length, 1);
  assert.equal(result.results.some(item => item.series_id === '1002'), true);
});

test('setFavorite(seriesId, true) is idempotent when series is already on shelf', async t => {
  const { service, calls } = await fixture(t);
  const result = await service.setFavorite('1001', true);
  assert.equal(result.success, true);
  assert.equal(result.confirmed, true);
  assert.equal(result.favorite, true);
  assert.equal(calls.some(call => call.path.includes('/update/')), false);
});

test('setFavorite(seriesId, true) does not treat a folder-only row as a confirmed shelf add', async t => {
  const { service } = await fixture(t, call => {
    if (call.path.includes('/bookshelf/video/list/')) return shelf([]);
    if (call.path.includes('/bookshelf/video/update/')) throw new Error('模拟书架写入失败');
  });
  const result = await service.setFavorite('1001', true);
  assert.equal(result.success, false);
  assert.equal(result.confirmed, false);
  assert.equal(result.results.find(item => item.series_id === '1001')?.onShelf, false);
});

test('follows() reads only the cloud bookshelf without querying custom folders and preserves CN region headers', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-follows-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const service = createAccountService({
    filePath: path.join(root, 'session.bin'),
    safeStorage: { isEncryptionAvailable: () => false },
    webRequest: async () => ({ status: 200, headers: {}, data: JSON.stringify({ message: 'success', data: { user_id_str: '42', name: '账号 42' } }) }),
    identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async (url, options) => {
      const parsed = new URL(url);
      calls.push({ path: parsed.pathname, headers: options.headers });
      if (parsed.pathname.includes('/bookshelf/video/list/')) {
        return {
          code: 0,
          data: {
            video_shelf_info: [
              { series_title: '追更剧一', collect_time: 1700000003, video_data: { series_id: '3001', title: '追更剧一', episode_cnt: 40 } },
              { series_title: '追更剧二', collect_time: 1700000002, video_data: { series_id: '3002', title: '追更剧二', episode_cnt: 50 } },
              { series_title: '追更剧三', collect_time: 1700000001, video_data: { series_id: '3003', title: '追更剧三', episode_cnt: 60 } },
            ],
          },
        };
      }
      if (parsed.pathname.includes('/bookshelf_folder/')) {
        throw new Error('follows() must not query custom folders');
      }
      throw new Error(`Unexpected request: ${parsed.pathname}`);
    },
  });
  await service.completeWebLogin('sessionid=simulated');

  const full = await service.follows();
  assert.equal(full.success, true);
  assert.equal(full.signedIn, true);
  assert.equal(full.total, 3);
  assert.equal(full.hasMore, false);
  assert.deepEqual(full.items.map(item => item.series_id), ['3001', '3002', '3003']);
  assert.equal(calls.some(call => call.path.includes('/bookshelf_folder/')), false);
  assert.equal(calls[0].headers['x-tt-store-region'], 'cn');
  assert.equal(calls[0].headers['x-tt-store-region-src'], 'did');

  const page1 = await service.follows({ offset: 0, limit: 2 });
  assert.deepEqual(page1.items.map(item => item.series_id), ['3001', '3002']);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextOffset, 2);

  const page2 = await service.follows({ offset: 2, limit: 2 });
  assert.deepEqual(page2.items.map(item => item.series_id), ['3003']);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.nextOffset, 3);
});

test('setFollow() toggles only the cloud shelf and leaves custom folders untouched', async t => {
  const shelfIds = new Set(['1001']);
  const { service, calls } = await fixture(t, call => {
    if (call.path.includes('/bookshelf/video/list/')) return shelf([...shelfIds]);
    if (call.path.includes('/bookshelf/video/update/')) {
      const op = call.body?.update_bookshelf_video_list?.[0];
      if (op?.video_shelf_operate_type === 0) shelfIds.add(op.book_id);
      if (op?.video_shelf_operate_type === 1) shelfIds.delete(op.book_id);
      return { code: 0, data: {} };
    }
    if (call.path.includes('/bookshelf_folder/')) {
      throw new Error('setFollow() must not read or mutate custom folders');
    }
  });

  const added = await service.setFollow('1002', true);
  assert.equal(added.success, true);
  assert.equal(added.confirmed, true);
  assert.equal(added.following, true);
  assert.deepEqual(added.items.map(item => item.series_id).sort(), ['1001', '1002']);

  const removed = await service.setFollow('1001', false);
  assert.equal(removed.success, true);
  assert.equal(removed.confirmed, true);
  assert.equal(removed.following, false);
  assert.deepEqual(removed.items.map(item => item.series_id), ['1002']);
  assert.equal(calls.some(call => call.path.includes('/bookshelf_folder/')), false);
});

test('setFollow() rejects unconfirmed readback and account switches during readback', async t => {
  const gate = deferred();
  const entered = deferred();
  let reads = 0;
  const { service, switchAccount } = await fixture(t, async call => {
    if (call.path.includes('/bookshelf/video/list/') && ++reads === 2) {
      entered.resolve();
      await gate.promise;
      return shelf([]);
    }
    if (call.path.includes('/bookshelf/video/update/')) return { code: 0, data: {} };
  });
  const pending = service.setFollow('1001', false);
  await entered.promise;
  await switchAccount();
  gate.resolve();
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.confirmed, false);
});
