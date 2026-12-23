const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  createAccountService, secureSessionStore, parseQr, parseHistory, parseFavorites,
  parseBookshelfFolders, parseBookshelfFolderItem, mergeFavorites,
  favoriteUpdatePayload, folderMovePayload, folderRemovePayload, historyDeletePayload, safeMessage,
} = require('./account-session');
const { preserveLargeJsonIntegers } = require('./app-source');

function webPayload(data) {
  return { status: 200, headers: {}, data: JSON.stringify({ message: 'success', data }) };
}

function fakeEncryption() {
  const key = Buffer.from('hongguo-account-fixture');
  const transform = value => Buffer.from(value).map((byte, index) => byte ^ key[index % key.length]);
  return {
    isEncryptionAvailable: () => true,
    encryptString: value => transform(Buffer.from(value, 'utf8')),
    decryptString: value => transform(value).toString('utf8'),
  };
}

test('account history parser keeps current APP rows with display metadata', () => {
  const rows = parseHistory({
    message: 'SUCCESS',
    data: { data_list: [
      { book_id: '1001', book_id_str: '1001', book_name: '春日来信', thumb_url: 'https://p9-reading-sign.fqnovelpic.com/novel-pic/cover~tplv-shrink:1200:0.heic?x=1', vid: '9001', vid_index: 3, current_play_position: 45000, duration: 90000, episode_cnt: 24, read_timestamp_ms: 1700000000000 },
      { book_id: '1002', book_name: '旧剧', vid: '9002', vid_index: 1, read_timestamp_ms: 1800000000000 },
      { book_id: 'bad', vid: '9003' },
      { book_id: '1003', book_name: '已删除', vid: '9004', is_delete: true },
    ] },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].series_id, '1002');
  assert.equal(rows[1].currentTime, 45);
  assert.equal(rows.find(row => row.series_id === '1001').series_title, '春日来信');
  assert.equal(rows.find(row => row.series_id === '1001').total, 24);
  assert.equal(rows.find(row => row.series_id === '1001').cover, 'https://p3-novel.byteimg.com/novel-pic/cover~tplv-shrink:320:0.webp');
});

test('account covers reject private and loopback image URLs while retaining public CDN images', () => {
  const rows = parseHistory({
    message: 'SUCCESS',
    data: { data_list: [
      { book_id: '1101', book_name: '公开封面', thumb_url: 'https://p3-novel.byteimg.com/public.jpg', vid: '9101', vid_index: 1, read_timestamp_ms: 1700000000000 },
      { book_id: '1102', book_name: '本机封面', thumb_url: 'http://127.0.0.1/private.jpg', vid: '9102', vid_index: 1, read_timestamp_ms: 1700000001000 },
      { book_id: '1103', book_name: '局域网封面', thumb_url: 'http://192.168.1.2/private.jpg', vid: '9103', vid_index: 1, read_timestamp_ms: 1700000002000 },
    ] },
  });
  assert.equal(rows.find(row => row.series_id === '1101').cover, 'https://p3-novel.byteimg.com/public.jpg');
  assert.equal(rows.find(row => row.series_id === '1102').cover, '');
  assert.equal(rows.find(row => row.series_id === '1103').cover, '');
});

test('official favorites parser reads the cloud shelf with nested video data', () => {
  const rows = parseFavorites({
    message: 'success',
    data: { video_shelf_info: [
      { series_title: '云端收藏甲', series_cover_url: 'https://p3-novel.byteimg.com/a.jpg',
        series_intro: '简介甲', collect_time: 1700000000, category_schema: '[{"name":"都市"}]',
        video_data: { series_id: '1001', title: '云端收藏甲', episode_cnt: 30 } },
      { series_title: '云端收藏乙', collect_time: 1800000000000,
        video_data: { series_id: '1002', cover_url: 'https://p3-novel.byteimg.com/b.jpg', episode_count: 12 } },
      { series_title: '无效条目', video_data: { series_id: 'bad' } },
      { series_title: '缺少剧号', video_data: { title: '无 id' } },
    ] },
  });
  assert.equal(rows.length, 2);
  const first = rows.find(row => row.series_id === '1001');
  assert.equal(first.series_title, '云端收藏甲');
  assert.equal(first.cover, 'https://p3-novel.byteimg.com/a.jpg');
  assert.equal(first.total, 30);
  assert.equal(first.intro, '简介甲');
  // collect_time 两种口径都要归一成毫秒，新收藏排在前面。
  assert.equal(first.collectedAt, 1700000000000);
  assert.equal(rows[0].series_id, '1002');
  // 已经是毫秒的值不能再乘一次，否则会落到几百年后。
  assert.equal(rows[0].collectedAt, 1800000000000);
});

test('official favorites parser reports an empty shelf but rejects a changed format', () => {
  // 官方用 null 表示空书架，这是正常状态，不是错误。
  assert.deepEqual(parseFavorites({ message: 'success', data: { video_shelf_info: null } }), []);
  assert.deepEqual(parseFavorites({ message: 'success', data: { video_shelf_info: [] } }), []);
  // 缺少 video_shelf_info 说明官方改了结构，必须报错而不是假装没有收藏。
  assert.throws(() => parseFavorites({ message: 'success', data: { other: [] } }), /格式已变化/);
  // 有条目却一条都解析不出来，同样要如实报错。
  assert.throws(() => parseFavorites({ message: 'success', data: { video_shelf_info: [{ unknown: 1 }] } }), /格式已变化/);
});

test('official favorites parser keeps only well formed series ids and de-duplicates', () => {
  const rows = parseFavorites({
    message: 'success',
    data: { video_shelf_info: [
      { series_title: '重复剧', video_data: { series_id: '2001' } },
      { series_title: '重复剧', video_data: { series_id: '2001' } },
      { series_title: '另一部', video_data: { series_id: '2002' } },
    ] },
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.series_id).sort(), ['2001', '2002']);
});

test('official favorites treats data:null as an empty shelf, not a format change', () => {
  // 新版 info 接口在空书架/部分账号直接返回 data:null；旧逻辑会误报「读取收藏失败」。
  assert.deepEqual(parseFavorites({ code: 0, data: null }), []);
});

test('official favorites keeps 19-digit series ids exact and exposes empty folder slots', () => {
  const rows = parseFavorites({ code: 0, data: { video_shelf_info: [
    { series_id: '7688558312157088793', series_title: '大号剧', book_type: 2, collect_time: 1700000000 },
  ] } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].series_id, '7688558312157088793');
  assert.equal(rows[0].folderName, '');
});

test('bookshelf folder list and detail parse names, previews and folder items', () => {
  const folders = parseBookshelfFolders({ code: 0, data: { folders: [
    { folder_id: 7, folder_name: '都市', item_count: 2, is_publish: false,
      items: [{ series_cover_url: 'https://p3-novel.byteimg.com/a.jpg' }] },
    { folder_id: 0, folder_name: '无效' },
    { folder_id: 8, name: '悬疑' },
  ], has_more: false } });
  assert.equal(folders.length, 2);
  assert.equal(folders[0].folder_name, '都市');
  assert.deepEqual(folders[0].covers, ['https://p3-novel.byteimg.com/a.jpg']);
  assert.equal(folders[1].folder_id, '8');

  const item = parseBookshelfFolderItem({
    item_id: '9001', book_type: 2,
    video_detail: { video_data: { series_id_str: '7688558312157088793', title: '夹内剧', episode_cnt: 12 } },
  }, folders[0]);
  assert.equal(item.series_id, '7688558312157088793');
  assert.equal(item.series_title, '夹内剧');
  assert.equal(item.total, 12);
  assert.equal(item.folderId, '7');
  assert.equal(item.folderName, '都市');
});

test('mergeFavorites de-duplicates by series and keeps folder + shelf metadata', () => {
  const merged = mergeFavorites(
    [{ series_id: '1', series_title: '书架剧', cover: '', intro: '', total: 10, collectedAt: 1700000000000, folderId: '', folderName: '' }],
    [{ series_id: '1', series_title: '书架剧', cover: 'https://x/c.jpg', intro: '', total: 10, collectedAt: 0, folderId: '7', folderName: '都市' },
     { series_id: '2', series_title: '夹内剧', cover: '', intro: '', total: 5, collectedAt: 0, folderId: '7', folderName: '都市' }],
  );
  assert.equal(merged.length, 2);
  const first = merged.find(row => row.series_id === '1');
  assert.equal(first.folderName, '都市');
  assert.equal(first.cover, 'https://x/c.jpg');
  assert.equal(first.collectedAt, 1700000000000);
  assert.equal(merged[0].series_id, '1');
});

test('official favorite writes use the shelf add/remove contract', () => {
  const add = favoriteUpdatePayload('9999999999999999999', true, 1234);
  assert.equal(add.update_bookshelf_video_list[0].book_id, '9999999999999999999');
  assert.equal(add.update_bookshelf_video_list[0].video_shelf_operate_type, 0);
  assert.equal(add.update_bookshelf_video_list[0].modify_time, 1234);
  assert.ok(add.shark_extra);
  const remove = favoriteUpdatePayload('9999999999999999999', false, 5678);
  assert.equal(remove.update_bookshelf_video_list[0].video_shelf_operate_type, 1);
  assert.equal(remove.update_bookshelf_video_list[0].group_name, '');
  assert.equal(remove.shark_extra, undefined);
});

test('official favorite folder moves and removals preserve string item ids', () => {
  const move = folderMovePayload({
    itemId: '9999999999999999999', sourceFolderId: '7', targetFolderId: '8', content_type: 1, modifyTime: 1234,
  });
  assert.deepEqual(move.operators[0], {
    operate_type: 3,
    item_id: '9999999999999999999',
    folder_id: 8,
    book_type: 2,
    content_type: 1,
    origin_folder_id: 7,
    modify_time: 1234,
  });
  const remove = folderRemovePayload('9999999999999999999', ['7', '8', '8'], { content_type: 1 });
  assert.deepEqual(remove.operators.map(op => [op.operate_type, op.folder_id]), [[2, 7], [2, 8]]);

  const bigMove = folderMovePayload({
    itemId: '9999999999999999999',
    sourceFolderId: '7384910283746519283',
    targetFolderId: '7384910283746519284',
    content_type: 1,
    modifyTime: 1234,
  });
  assert.equal(typeof bigMove, 'string');
  assert.ok(bigMove.includes('"folder_id":7384910283746519284'));
  assert.ok(bigMove.includes('"origin_folder_id":7384910283746519283'));
  const bigRemove = folderRemovePayload('9999999999999999999', ['7384910283746519283'], { content_type: 1 });
  assert.equal(typeof bigRemove, 'string');
  assert.ok(bigRemove.includes('"folder_id":7384910283746519283'));
  assert.equal(safeMessage(new Error('sessionid=secret_abc')), 'sessionid=[已隐藏]');
});

test('official favorite mutations write once and verify by reading the account again', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorite-write-'));
  const shelf = new Set(['1001']);
  const folders = new Map([
    ['7', new Map([['2001', '1001']])],
    ['8', new Map()],
  ]);
  const accountRequest = async (url, options) => {
    const target = new URL(url);
    const pathname = target.pathname;
    const body = options.data ? JSON.parse(Buffer.from(options.data).toString('utf8')) : null;
    if (pathname.includes('/bookshelf/video/list/v1/')) {
      return { code: 0, data: { video_shelf_info: [...shelf].map(id => ({
        series_title: `剧 ${id}`, collect_time: 1700000000,
        video_data: { series_id: id, title: `剧 ${id}`, episode_cnt: 20 },
      })) } };
    }
    if (pathname.includes('/bookshelf/video/info/v1/')) return { code: 0, data: null };
    if (pathname.includes('/bookshelf_folder/list/v1/')) {
      return { code: 0, data: { folders: [
        { folder_id: 7, folder_name: '来源夹', item_count: folders.get('7').size },
        { folder_id: 8, folder_name: '目标夹', item_count: folders.get('8').size },
      ], has_more: false } };
    }
    if (pathname.includes('/bookshelf_folder/detail/v1/')) {
      const folderId = String(body.folder_id);
      return { code: 0, data: {
        folder_id: Number(folderId),
        folder_name: folderId === '7' ? '来源夹' : '目标夹',
        items: [...folders.get(folderId)].map(([itemId, seriesId]) => ({
          item_id: itemId, book_type: 2, content_type: 1,
          video_detail: { video_data: { series_id: seriesId, title: `剧 ${seriesId}`, episode_cnt: 20 } },
        })),
        has_more: false,
      } };
    }
    if (pathname.includes('/bookshelf/video/update/v1/')) {
      const op = body.update_bookshelf_video_list[0];
      if (op.video_shelf_operate_type === 0) shelf.add(op.book_id);
      else shelf.delete(op.book_id);
      return { code: 0, data: {} };
    }
    if (pathname.includes('/bookshelf_folder/item/update/v1/')) {
      for (const op of body.operators) {
        if (op.operate_type === 2) folders.get(String(op.folder_id)).delete(op.item_id);
        if (op.operate_type === 3) {
          const item = folders.get(String(op.origin_folder_id)).get(op.item_id);
          folders.get(String(op.origin_folder_id)).delete(op.item_id);
          folders.get(String(op.folder_id)).set(op.item_id, item);
        }
      }
      return { code: 0, data: {} };
    }
    throw new Error(`Unexpected account request: ${pathname}`);
  };
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest,
    });
    await service.completeWebLogin('sessionid=fixture');

    const moved = await service.moveFavorite({
      itemId: '2001', sourceFolderId: '7', targetFolderId: '8', content_type: 1, book_type: 2,
    });
    assert.equal(moved.success, true);
    assert.equal(moved.confirmed, true);
    assert.deepEqual(moved.results[0].folderIds, ['8']);

    const removed = await service.setFavorite('1001', false);
    assert.equal(removed.success, true);
    assert.equal(removed.confirmed, true);
    assert.deepEqual(removed.results, []);
    assert.equal(shelf.has('1001'), false);
    assert.equal(folders.get('8').has('2001'), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an incomplete favorite read blocks folder moves before any write', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-move-incomplete-'));
  let writes = 0;
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      accountRequest: async () => { writes++; throw new Error('write must not run'); },
    });
    await service.completeWebLogin('sessionid=fixture');
    service.favorites = async () => ({ success: true, complete: false, warning: '部分收藏未读取', results: [] });
    const result = await service.moveFavorite({ itemId: '2001', sourceFolderId: '7', targetFolderId: '8' });
    assert.equal(result.success, false);
    assert.equal(result.confirmed, false);
    assert.match(result.error, /部分收藏未读取|不完整/);
    assert.equal(writes, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('large account episode IDs stay exact strings', () => {  const raw = '{"vid":7390123456789012345,"other":7390123456789012345}';
  const preserved = preserveLargeJsonIntegers(raw, ['vid']);
  assert.equal(JSON.parse(preserved).vid, '7390123456789012345');
  assert.equal(typeof JSON.parse(preserved).other, 'number');
});

test('QR payload accepts server image data without exposing cookies', () => {
  const qr = parseQr({ message: 'success', data: { token: 'fixture-token', qrcode: '[image omitted]', expire_time: 180 } });
  assert.equal(qr.token, 'fixture-token');
  assert.match(qr.image, /^data:image\/png;base64,/);
  assert.equal(qr.expiresIn, 180);
});

test('encrypted session store never writes the raw cookie', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-account-store-'));
  const file = path.join(root, 'account-session.bin');
  try {
    const store = secureSessionStore({ filePath: file, safeStorage: fakeEncryption() });
    const session = { cookie: 'sessionid=private-fixture', deviceId: '1', installId: '2', cdid: '00000000-0000-4000-8000-000000000003' };
    store.save(session);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('private-fixture'));
    assert.deepEqual(store.load(), session);
    store.clear();
    assert.equal(fs.existsSync(file), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('session store refuses basic_text backend, stays compatible without the API', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-account-backend-'));
  const file = path.join(root, 'account-session.bin');
  const session = { cookie: 'sessionid=private-fixture' };
  try {
    // Android 等平台没有 getSelectedStorageBackend：仍按 isEncryptionAvailable 工作。
    const legacy = secureSessionStore({ filePath: file, safeStorage: fakeEncryption() });
    legacy.save(session);
    assert.equal(legacy.load().cookie, session.cookie);

    const basicText = { ...fakeEncryption(), getSelectedStorageBackend: () => 'basic_text' };
    const store = secureSessionStore({ filePath: file, safeStorage: basicText });
    assert.throws(() => store.save(session), /安全存储不可用/);
    assert.throws(() => store.load(), /安全存储不可用/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('restore returns a cached profile before background session verification finishes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-account-cache-'));
  const file = path.join(root, 'account-session.bin');
  const encryption = fakeEncryption();
  let verificationFinished = false;
  try {
    secureSessionStore({ filePath: file, safeStorage: encryption }).save({
      cookie: 'sessionid=private-fixture',
      deviceId: '7000000000000000001',
      installId: '7000000000000000002',
      cdid: '00000000-0000-4000-8000-000000000003',
      profile: { id: '42', nickname: '缓存账号' },
    });
    const service = createAccountService({
      filePath: file, safeStorage: encryption,
      webRequest: async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
        verificationFinished = true;
        throw new Error('temporary network failure');
      },
    });
    const status = await service.status();
    assert.equal(status.signedIn, true);
    assert.equal(status.account.nickname, '缓存账号');
    assert.equal(verificationFinished, false);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(verificationFinished, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('website QR flow verifies account, loads APP history and keeps credentials out of renderer data', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-account-flow-'));
  const file = path.join(root, 'account-session.bin');
  const webCalls = [];
    let activeVerificationCalls = 0;
    let maxActiveVerificationCalls = 0;
  try {
    const webRequest = async (url, options) => {
      webCalls.push({ url, cookie: options.headers.Cookie || '' });
      if (url.includes('/passport/web/get_qrcode/')) {
        return { status: 200, headers: { 'set-cookie': ['passport_csrf_token=csrf-fixture; Path=/; Secure'] }, data: JSON.stringify({
          message: 'SUCCESS', data: { token: 'login-token', qrcode: '[image omitted]', expire_time: 180 },
        }) };
      }
      if (url.includes('/passport/web/check_qrconnect/')) {
        return { status: 200, headers: {}, data: JSON.stringify({
          message: 'SUCCESS', data: { status: '3', redirect_url: '/passport/web/redirect' },
        }) };
      }
      if (url.includes('/passport/web/redirect')) {
        return { status: 200, headers: { 'set-cookie': ['sessionid=private-session; Path=/; Secure'] }, data: 'ok' };
      }
      if (url.includes('/passport/account/info/v2/')) {
        activeVerificationCalls++;
        maxActiveVerificationCalls = Math.max(maxActiveVerificationCalls, activeVerificationCalls);
        await new Promise(resolve => setTimeout(resolve, 60));
        activeVerificationCalls--;
        return { status: 200, headers: {}, data: JSON.stringify({
          message: 'SUCCESS', data: { user_id_str: '42', name: '测试账号' },
        }) };
      }
      throw new Error(`Unexpected website request: ${url}`);
    };
    const accountRequest = async (url, options) => {
      assert.deepEqual(options.preserveLargeIntegerFields, ['vid', 'video_id', 'item_id', 'series_id', 'book_id', 'series_id_str', 'book_id_str']);
      if (url.includes('/reading/bookapi/read_history/list/v1/')) return { code: 0, data: { data_list: [
        { book_id: '1001', book_name: '测试短剧', thumb_url: 'https://img.example/test.jpg', vid: '9001', vid_index: 2, current_play_position: 30000, duration: 60000, episode_cnt: 8, read_timestamp_ms: 1700000000000 },
      ] } };
      throw new Error(`Unexpected account request: ${url}`);
    };
    const service = createAccountService({
      filePath: file, safeStorage: fakeEncryption(), webRequest, accountRequest,
      identityRequest: async () => {
        activeVerificationCalls++;
        maxActiveVerificationCalls = Math.max(maxActiveVerificationCalls, activeVerificationCalls);
        await new Promise(resolve => setTimeout(resolve, 60));
        activeVerificationCalls--;
        return { device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' };
      },
    });
    const started = await service.startLogin();
    assert.equal(started.success, true);
    assert.match(started.image, /^data:image\/png;base64,/);
    const signedIn = await service.pollLogin(started.loginId);
    assert.equal(signedIn.status, 'signed-in');
    assert.equal(signedIn.account.nickname, '测试账号');
    assert.ok(!JSON.stringify(signedIn).includes('private-session'));
    const history = await service.history({ refresh: true });
    assert.equal(history.results.length, 1);
    assert.equal(service.row('1001').episode_id, '9001');
    assert.ok(fs.existsSync(file));
    assert.ok(webCalls.some(call => call.cookie.includes('passport_csrf_token=csrf-fixture')));
    assert.ok(webCalls.some(call => call.url.includes('/passport/account/info/v2/') && call.cookie.includes('sessionid=private-session')));
    assert.equal(maxActiveVerificationCalls, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('verified website login does not require an anonymous playback device', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-web-login-'));
  let registrations = 0;
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => { registrations++; throw new Error('device unavailable'); },
    });
    assert.equal((await service.completeWebLogin('sessionid=fixture')).status, 'signed-in');
    assert.equal((await service.status()).signedIn, true);
    assert.equal(registrations, 0);
    await assert.rejects(service.history({ refresh: true }), /device unavailable/);
    assert.equal((await service.status()).signedIn, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('confirmed QR login does not require an anonymous playback device', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-qr-login-'));
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      identityRequest: async () => assert.fail('login must not register a device'),
      webRequest: async url => url.includes('get_qrcode') ? webPayload({ token: 'fixture', qrcode: 'fixture', expire_time: 180 })
        : url.includes('check_qrconnect') ? { ...webPayload({ status: '3' }), headers: { 'set-cookie': ['sessionid=fixture; Path=/'] } }
        : webPayload({ user_id_str: '42', name: '测试账号' }),
    });
    const started = await service.startLogin();
    assert.equal((await service.pollLogin(started.loginId)).status, 'signed-in');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('logout during lazy device registration cannot send the old account cookie', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-history-logout-'));
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  try {
    const service = createAccountService({ filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => { entered(); await gate; return { device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }; },
      accountRequest: async () => assert.fail('logged-out account must not send cookies'),
    });
    await service.completeWebLogin('sessionid=fixture');
    const pending = service.history({ refresh: true });
    await waiting; await service.logout(); release();
    await assert.rejects(pending, /账号已退出/);
  } finally { release?.(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('logout fails closed when the encrypted session file cannot be removed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-logout-clear-fail-'));
  const filePath = path.join(root, 'session.bin');
  try {
    const service = createAccountService({
      filePath, safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
    });
    await service.completeWebLogin('sessionid=fixture');
    fs.unlinkSync(filePath);
    fs.mkdirSync(filePath);
    const result = await service.logout();
    assert.equal(result.success, false);
    assert.match(result.error, /无法清除本机登录凭据/);
    assert.equal((await service.status()).signedIn, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

for (const action of ['cancelLogin', 'logout']) test(`${action} prevents a pending confirmation from saving credentials`, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'hg-login-cancel-'));
  let release, entered;
  const gate = new Promise(resolve=>release=resolve), waiting=new Promise(resolve=>entered=resolve);
  const filePath=path.join(root,'session.bin');
  const service=createAccountService({filePath,safeStorage:fakeEncryption(),identityRequest:async()=>({device_id:'1',iid:'2',cdid:'fixture'}),webRequest:async url=>{
    if(url.includes('get_qrcode'))return webPayload({token:'fixture',qrcode:'fixture',expire_time:180});
    if(url.includes('check_qrconnect'))return {...webPayload({status:'3'}),headers:{'set-cookie':['sessionid=fixture; Path=/']}};
    entered();await gate;return webPayload({user_id_str:'42',name:'Fixture'});
  }});
  try {const qr=await service.startLogin();const pending=service.pollLogin(qr.loginId);await waiting;await service[action](qr.loginId);release();assert.equal((await pending).status,'cancelled');assert.equal((await service.status()).signedIn,false);assert.equal(fs.existsSync(filePath),false);}finally{release();fs.rmSync(root,{recursive:true,force:true});}
});

test('favorites service reads the new list endpoint and merges official folders', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-'));
  const calls = [];
  try {
    const accountRequest = async (url, options) => {
      calls.push({ url, method: options.method, data: options.data });
      if (url.includes('/reading/bookapi/bookshelf/video/list/v1/')) {
        return { code: 0, data: { video_shelf_info: [
          { series_title: '书架剧', collect_time: 1700000000, video_data: { series_id: '1001', title: '书架剧', episode_cnt: 10 } },
        ] } };
      }
      if (url.includes('/reading/distribution/bookshelf_folder/list/v1/')) {
        return { code: 0, data: { folders: [{ folder_id: 7, folder_name: '都市', item_count: 1 }], has_more: false } };
      }
      if (url.includes('/reading/distribution/bookshelf_folder/detail/v1/')) {
        return { code: 0, data: { folder_id: 7, folder_name: '都市', items: [
          { item_id: '2001', book_type: 2, video_detail: { video_data: { series_id: '2002', title: '夹内剧', episode_cnt: 5 } } },
        ], has_more: false } };
      }
      throw new Error(`Unexpected account request: ${url}`);
    };
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest,
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.success, true);
    assert.equal(result.results.length, 2);
    const byId = Object.fromEntries(result.results.map(row => [row.series_id, row]));
    assert.equal(byId['1001'].folderName, '');
    assert.equal(byId['2002'].folderName, '都市');
    // 书架走 GET，收藏夹走带 body 的 POST；收藏查询带上 target_user_id。
    const shelfCall = calls.find(call => call.url.includes('/bookshelf/video/list/v1/'));
    assert.equal(shelfCall.method, 'GET');
    assert.match(String(shelfCall.url), /target_user_id=42/);
    const folderCall = calls.find(call => call.url.includes('/bookshelf_folder/list/v1/'));
    assert.equal(folderCall.method, 'POST');
    assert.ok(Buffer.isBuffer(folderCall.data));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites service falls back to info and treats data:null as an empty shelf', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-empty-'));
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async url => {
        if (url.includes('/reading/bookapi/bookshelf/video/list/v1/')) throw new Error('App 片源请求失败（HTTP 404）');
        if (url.includes('/reading/bookapi/bookshelf/video/info/v1/')) return { code: 0, data: null };
        if (url.includes('/reading/distribution/bookshelf_folder/list/v1/')) return { code: 0, data: { folders: [], has_more: false } };
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.success, true);
    assert.deepEqual(result.results, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites returns collected rows with complete:false when the folder budget expires', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-timeout-'));
  let clock = 1000;
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => clock,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async url => {
        if (url.includes('/reading/bookapi/bookshelf/video/list/v1/')) {
          return { code: 0, data: { video_shelf_info: [
            { series_title: '书架剧', collect_time: 1700000000, video_data: { series_id: '1001', title: '书架剧', episode_cnt: 10 } },
          ] } };
        }
        if (url.includes('/reading/distribution/bookshelf_folder/list/v1/')) {
          return { code: 0, data: { folders: [
            { folder_id: 7, folder_name: '都市' },
            { folder_id: 8, folder_name: '古装' },
          ], has_more: false } };
        }
        if (url.includes('/reading/distribution/bookshelf_folder/detail/v1/')) {
          clock += 21000;
          return { code: 0, data: { items: [
            { item_id: '2001', book_type: 2, video_detail: { video_data: { series_id: '2002', title: '夹内剧', episode_cnt: 5 } } },
          ], has_more: false } };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.success, true);
    assert.equal(result.complete, false);
    assert.match(result.warning, /收藏夹读取超时/);
    assert.deepEqual(result.results.map(row => row.series_id).sort(), ['1001', '2002']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites keeps rows read before a later folder request fails', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-partial-request-'));
  try {
    let detailCalls = 0;
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async url => {
        if (url.includes('/reading/bookapi/bookshelf/video/list/v1/')) {
          return { code: 0, data: { video_shelf_info: [
            { series_title: '书架剧', collect_time: 1700000000, video_data: { series_id: '1001', title: '书架剧', episode_cnt: 10 } },
          ] } };
        }
        if (url.includes('/reading/distribution/bookshelf_folder/list/v1/')) {
          return { code: 0, data: { folders: [
            { folder_id: 7, folder_name: '都市' },
            { folder_id: 8, folder_name: '古装' },
          ], has_more: false } };
        }
        if (url.includes('/reading/distribution/bookshelf_folder/detail/v1/')) {
          detailCalls++;
          if (detailCalls > 1) throw new Error('后续收藏夹请求失败');
          return { code: 0, data: { items: [
            { item_id: '2001', book_type: 2, video_detail: { video_data: { series_id: '2002', title: '夹内剧', episode_cnt: 5 } } },
          ], has_more: false } };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.complete, false);
    assert.match(result.warning, /后续收藏夹请求失败/);
    assert.deepEqual(result.results.map(row => row.series_id).sort(), ['1001', '2002']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('playback upload is opt-in, preserves IDs and milliseconds, and isolates sessions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-progress-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const series = { series_id: '7000000000000000003', series_title: '春日来信', episodes: [{ vid_index: 1, vid: '7000000000000000005' }] };
  const uploads = [];
  let accept = false;
  const options = {
    filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
    webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
    identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async (url, request) => {
      if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [
        { book_id: series.series_id, vid: '54', book_name: '测试剧', read_timestamp_ms: 1700000000000 },
      ] } };
      if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [
        { series_id: series.series_id, vid: series.episodes[0].vid, vid_index: 1, current_play_time: 8000, last_watch_time: 1700000001 },
      ] } };
      if (url.includes('/read_history/update/')) {
        assert.equal(request.method, 'POST');
        assert.match(String(request.data || ''), /"is_delete":false/);
        return { code: accept ? 0 : 7, data: null };
      }
      assert.equal(new URL(url).pathname, '/reading/bookapi/read_progress/upload/v1/');
      assert.equal(request.method, 'POST');
      uploads.push(JSON.parse(request.data));
      return { code: accept ? 0 : 7, data: null };
    },
  };
  const service = createAccountService(options);
  await service.completeWebLogin('sessionid=fixture');
  await service.reportProgress('', series, 1, 10, 60);
  assert.equal(uploads.length, 0);
  const { syncId } = service.setProgressSync('42', true).progress;
  assert.ok(syncId);
  assert.equal(uploads.length, 0);
  await service.reportProgress(syncId, series, 1, 12.375, 60);
  assert.equal('seriesTitle' in uploads[0].books[0], false);
  assert.equal(uploads[0].books[0].item_id, series.episodes[0].vid);
  assert.equal(uploads[0].books[0].book_id, series.series_id);
  assert.equal(uploads[0].books[0].vid_index, 1);
  assert.equal(uploads[0].books[0].episode_count, 1);
  assert.equal(uploads[0].books[0].current_play_time, 12375);
  assert.equal(uploads[0].books[0].current_total_time, 60000);
  assert.equal((await service.status()).progress.pending, 1);
  const restored = createAccountService(options);
  assert.equal((await restored.status()).progress.pending, 1);
  accept = true;
  const rows = (await restored.history({ refresh: true })).results;
  assert.equal(rows[0].series_title, '测试剧');
  assert.equal(rows[0].currentTime, 8);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await restored.status()).progress.pending, 0);
  assert.deepEqual((await restored.status()).progress.lastUpload, { title: '春日来信', index: 1, seconds: 12 });
  assert.equal(uploads.length, 2);
  const old = (await restored.status()).progress.syncId;
  restored.setProgressSync('42', false);
  restored.setProgressSync('42', true);
  await restored.reportProgress(old, series, 1, 18, 60);
  await restored.logout();
  await restored.reportProgress(old, series, 1, 19, 60);
  assert.equal(uploads.length, 2);
});

test('account history merges cloud progress while upload sync is disabled', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-progress-merge-'));
  let progressCalls = 0;
  const service = createAccountService({
    filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
    webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
    identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async url => {
      if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [
        { book_id: '7000000000000000003', book_name: '旧标题', vid: '7000000000000000005', vid_index: 1,
          current_play_position: 1000, read_timestamp_ms: 1700000000000 },
      ] } };
      if (url.includes('/read_progress/list/')) {
        progressCalls++;
        return { code: 0, data: { video_data: [
          { series_id: '7000000000000000003', vid: '7000000000000000006', vid_index: 2,
            current_play_time: 25000, current_total_time: 60000, episode_count: 10, last_watch_time: 1700000001 },
        ] } };
      }
      throw new Error(`Unexpected account request: ${url}`);
    },
  });
  try {
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.history({ refresh: true });
    assert.equal(result.success, true);
    assert.equal(progressCalls, 1);
    assert.equal(result.results[0].series_title, '旧标题');
    assert.equal(result.results[0].vid_index, 2);
    assert.equal(result.results[0].currentTime, 25);
    assert.equal((await service.status()).progress.syncId, '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('disabling sync aborts an in-flight upload and clears pending progress', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-progress-abort-'));
  let uploadSignal;
  let startedResolve;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const service = createAccountService({
    filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
    webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
    identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async (url, request, deadline, signal) => {
      if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
      if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
      uploadSignal = signal;
      startedResolve();
      return new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal?.aborted) return abort();
        signal?.addEventListener('abort', abort, { once: true });
      });
    },
  });
  const series = { series_id: '7000000000000000003', series_title: '春日来信', episodes: [{ vid_index: 1, vid: '7000000000000000005' }] };
  try {
    await service.completeWebLogin('sessionid=fixture');
    const { syncId } = service.setProgressSync('42', true).progress;
    const upload = service.reportProgress(syncId, series, 1, 10, 60);
    await started;
    service.setProgressSync('42', false);
    await upload;
    assert.equal(uploadSignal.aborted, true);
    assert.equal((await service.status()).progress.pending, 0);
    assert.equal((await service.status()).progress.syncId, '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('partial history reads stay uncached and do not retry pending uploads', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-progress-partial-'));
  let historyCalls = 0;
  let uploadCalls = 0;
  let historyFails = true;
  const service = createAccountService({
    filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
    webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
    identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async url => {
      if (url.includes('/read_history/list/')) {
        historyCalls++;
        if (historyFails) throw new Error('history unavailable');
        return { code: 0, data: { data_list: [] } };
      }
      if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
      if (url.includes('/read_progress/upload/')) {
        uploadCalls++;
        return { code: 7, data: null };
      }
      throw new Error(`Unexpected account request: ${url}`);
    },
  });
  const series = { series_id: '7000000000000000003', series_title: '春日来信', episodes: [{ vid_index: 1, vid: '7000000000000000005' }] };
  try {
    await service.completeWebLogin('sessionid=fixture');
    const { syncId } = service.setProgressSync('42', true).progress;
    await service.reportProgress(syncId, series, 1, 10, 60);
    assert.equal(uploadCalls, 1);
    const partial = await service.history({ refresh: true });
    assert.match(partial.warning, /观看历史暂时无法读取/);
    assert.equal(uploadCalls, 1, 'an incomplete refresh must not retry pending uploads');
    assert.equal(historyCalls, 1);
    historyFails = false;
    await service.history();
    assert.equal(historyCalls, 2, 'a partial result must not be cached as loaded');
    await new Promise(resolve => setImmediate(resolve));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('refresh discards pending progress when cloud progress is newer', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-progress-newer-'));
  let uploadCalls = 0;
  const service = createAccountService({
    filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000000000,
    webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
    identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
    accountRequest: async url => {
      if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
      if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [
        { series_id: '7000000000000000003', vid: '7000000000000000005', vid_index: 1,
          current_play_time: 20000, current_total_time: 60000, last_watch_time: 1700000001 },
      ] } };
      if (url.includes('/read_progress/upload/')) {
        uploadCalls++;
        return { code: 7, data: null };
      }
      throw new Error(`Unexpected account request: ${url}`);
    },
  });
  const series = { series_id: '7000000000000000003', series_title: '春日来信', episodes: [{ vid_index: 1, vid: '7000000000000000005' }] };
  try {
    await service.completeWebLogin('sessionid=fixture');
    const { syncId } = service.setProgressSync('42', true).progress;
    await service.reportProgress(syncId, series, 1, 10, 60);
    assert.equal((await service.status()).progress.pending, 1);
    await service.history({ refresh: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await service.status()).progress.pending, 0);
    assert.equal(uploadCalls, 1, 'newer cloud progress must suppress the pending replay');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites retries HTTP 504 across edge hosts, shrinks folder detail batch size, and preserves 19-digit folder ids', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-504-'));
  const hostsSeen = [];
  const detailLimits = [];
  const detailRawBodies = [];
  const largeFolderId = '7688558312157088793';
  try {
    const accountRequest = async (url, options) => {
      const parsed = new URL(url);
      hostsSeen.push({ host: parsed.hostname, path: parsed.pathname });
      if (parsed.pathname === '/reading/bookapi/bookshelf/video/list/v1/') {
        if (parsed.hostname === 'api5-normal-sinfonlinea.fqnovel.com') {
          throw Object.assign(new Error('App 片源请求失败（HTTP 504）'), { status: 504 });
        }
        return { code: 0, data: { video_shelf_info: [] } };
      }
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/list/v1/') {
        assert.ok(options.preserveLargeIntegerFields.includes('folder_id'));
        const reqBody = JSON.parse(Buffer.from(options.data).toString('utf8'));
        assert.equal(reqBody.preview_items_limit, 0);
        assert.equal(reqBody.has_detail, false);
        return { code: 0, data: { folders: [{ folder_id: largeFolderId, folder_name: '大号收藏夹', item_count: 1 }], has_more: false } };
      }
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/detail/v1/') {
        const rawText = Buffer.from(options.data).toString('utf8');
        detailRawBodies.push(rawText);
        const reqBody = JSON.parse(rawText);
        detailLimits.push(reqBody.limit);
        if (reqBody.limit > 10) {
          throw Object.assign(new Error('App 片源请求失败（HTTP 504）'), { status: 504 });
        }
        return { code: 0, data: { items: [
          { item_id: '2001', book_type: 2, video_detail: { video_data: { series_id: '7688558312157088799', title: '缩批恢复剧', episode_cnt: 8 } } },
        ], has_more: false } };
      }
      throw new Error(`Unexpected account request: ${url}`);
    };
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest,
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.success, true);
    assert.equal(result.complete, true);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].series_title, '缩批恢复剧');
    assert.equal(result.results[0].folderId, largeFolderId);
    assert.ok(hostsSeen.some(item => item.path.includes('bookshelf/video/list') && item.host === 'api5-normal-sinfonlineb.fqnovel.com'));
    assert.ok(detailLimits.includes(20) && detailLimits.includes(10));
    assert.ok(detailRawBodies.every(raw => raw.includes(`"folder_id":${largeFolderId}`)));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites still returns folder rows when the shelf endpoint fails with HTTP 504, and writes never retry 504', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-shelf-504-'));
  let writeAttempts = 0;
  try {
    const accountRequest = async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.includes('/bookshelf/video/list/v1/') || parsed.pathname.includes('/bookshelf/video/info/v1/')) {
        throw Object.assign(new Error('App 片源请求失败（HTTP 504）'), { status: 504 });
      }
      if (parsed.pathname.includes('/bookshelf_folder/list/v1/')) {
        return { code: 0, data: { folders: [{ folder_id: 7, folder_name: '都市', item_count: 1 }], has_more: false } };
      }
      if (parsed.pathname.includes('/bookshelf_folder/detail/v1/')) {
        return { code: 0, data: { items: [
          { item_id: '2001', book_type: 2, video_detail: { video_data: { series_id: '2002', title: '夹内保底剧', episode_cnt: 5 } } },
        ], has_more: false } };
      }
      if (parsed.pathname.includes('/bookshelf/video/update/v1/')) {
        writeAttempts += 1;
        throw Object.assign(new Error('App 片源请求失败（HTTP 504）'), { status: 504 });
      }
      throw new Error(`Unexpected account request: ${url}`);
    };
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest,
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.success, true);
    assert.equal(result.complete, false);
    assert.match(result.warning, /504/);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].series_title, '夹内保底剧');
    assert.equal(writeAttempts, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites handles large multi-folder libraries with dynamic budget, concurrency, and on-demand single-folder loading', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-large-'));
  let clock = 1000;
  let activeDetails = 0;
  let maxConcurrentDetails = 0;
  const folderCount = 6;
  const itemsPerFolder = 60;
  try {
    const accountRequest = async (url, options) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/reading/bookapi/bookshelf/video/list/v1/') {
        return { code: 0, data: { video_shelf_info: [] } };
      }
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/list/v1/') {
        return {
          code: 0,
          data: {
            folders: Array.from({ length: folderCount }, (_, idx) => ({
              folder_id: 100 + idx,
              folder_name: `大收藏夹${idx + 1}`,
              item_count: itemsPerFolder,
            })),
            has_more: false,
          },
        };
      }
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/detail/v1/') {
        activeDetails += 1;
        maxConcurrentDetails = Math.max(maxConcurrentDetails, activeDetails);
        await new Promise(resolve => setTimeout(resolve, 1));
        activeDetails -= 1;
        const reqBody = JSON.parse(Buffer.from(options.data).toString('utf8'));
        const folderId = Number(reqBody.folder_id);
        const offset = Number(reqBody.offset) || 0;
        const limit = Number(reqBody.limit) || 20;
        // 模拟单页 1200ms：6 夹 * 3 页 = 18 页，若按旧 20s 固定预算且串行必超时
        clock += 1200;
        const end = Math.min(itemsPerFolder, offset + limit);
        const items = [];
        for (let i = offset; i < end; i += 1) {
          const id = String(folderId * 1000 + i);
          items.push({
            item_id: id,
            book_type: 2,
            video_detail: { video_data: { series_id: id, title: `剧${id}`, episode_cnt: 12 } },
          });
        }
        return {
          code: 0,
          data: {
            folder_id: folderId,
            folder_name: `大收藏夹${folderId - 99}`,
            items,
            has_more: end < itemsPerFolder,
            next_offset: end,
          },
        };
      }
      throw new Error(`Unexpected account request: ${url}`);
    };
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => clock,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest,
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.favorites();
    assert.equal(result.success, true);
    assert.equal(result.complete, true);
    assert.equal(result.results.length, folderCount * itemsPerFolder);
    assert.ok(maxConcurrentDetails > 1 && maxConcurrentDetails <= 3);
    assert.ok(result.folders.every(folder => folder.loaded === true && folder.loaded_count === itemsPerFolder));

    const single = await service.favoriteFolder('103', '大收藏夹4');
    assert.equal(single.success, true);
    assert.equal(single.complete, true);
    assert.equal(single.results.length, itemsPerFolder);
    assert.equal(single.folder.loaded, true);
    assert.equal(single.folder.loaded_count, itemsPerFolder);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('favorites annotates incomplete folders on timeout so favoriteFolder can recover them on demand', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-favorites-recover-'));
  let clock = 1000;
  try {
    const accountRequest = async (url, options) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/reading/bookapi/bookshelf/video/list/v1/') return { code: 0, data: { video_shelf_info: [] } };
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/list/v1/') {
        return { code: 0, data: { folders: [{ folder_id: 7, folder_name: '已读夹' }, { folder_id: 8, folder_name: '待补夹' }], has_more: false } };
      }
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/detail/v1/') {
        const reqBody = JSON.parse(Buffer.from(options.data).toString('utf8'));
        if (Number(reqBody.folder_id) === 7) {
          clock += 21000;
          return { code: 0, data: { items: [{ item_id: '701', book_type: 2, video_detail: { video_data: { series_id: '701', title: '剧701', episode_cnt: 5 } } }], has_more: false } };
        }
        return { code: 0, data: { folder_name: '待补夹', items: [{ item_id: '801', book_type: 2, video_detail: { video_data: { series_id: '801', title: '剧801', episode_cnt: 6 } } }], has_more: false } };
      }
      throw new Error(`Unexpected account request: ${url}`);
    };
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => clock,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '7000000000000000001', iid: '7000000000000000002', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest,
    });
    await service.completeWebLogin('sessionid=fixture');
    const initial = await service.favorites();
    assert.equal(initial.complete, false);
    assert.equal(initial.folders.find(f => f.folder_id === '7').loaded, true);
    assert.equal(initial.folders.find(f => f.folder_id === '8').loaded, false);

    const recovered = await service.favoriteFolder('8', '待补夹');
    assert.equal(recovered.success, true);
    assert.equal(recovered.complete, true);
    assert.equal(recovered.folder.loaded, true);
    assert.deepEqual(recovered.results.map(r => r.series_id), ['801']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('uploadLocalHistory uploads newer Hongguo records, skips newer cloud records, and ignores non-Hongguo ids', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upload-local-'));
  const uploadedPayloads = [];
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000005000,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url, options) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) {
          return {
            code: 0,
            data: {
              video_data: [
                {
                  series_id: '7000000000000000010',
                  vid: '7000000000000000101',
                  vid_index: 5,
                  current_play_time: 20000,
                  current_total_time: 60000,
                  last_watch_time: 1700000002,
                },
              ],
            },
          };
        }
        if (url.includes('/read_progress/upload/')) {
          uploadedPayloads.push(JSON.parse(Buffer.from(options.data).toString('utf8')));
          return { code: 0, data: null };
        }
        if (url.includes('/read_history/update/')) {
          assert.match(Buffer.from(options.data).toString('utf8'), /"is_delete":false/);
          return { code: 0, data: null };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.uploadLocalHistory('42', [
      { series_id: '7000000000000000010', series_title: '云端较新剧', item_id: '7000000000000000101', vid_index: 2, currentTime: 10, duration: 60, total: 20, updatedAt: 1700000001000 },
      { series_id: '7000000000000000011', series_title: '本地较新剧', item_id: '7000000000000000112', vid_index: 8, currentTime: 25, duration: 90, total: 50, updatedAt: 1700000003000 },
      { series_id: 'custom:src:1', series_title: '自定义源剧', item_id: '999', vid_index: 1, currentTime: 10, duration: 60, total: 10, updatedAt: 1700000004000 },
    ]);
    assert.equal(result.success, true);
    assert.equal(result.total, 2);
    assert.equal(result.uploaded, 1);
    assert.equal(result.skipped, 1);
    assert.equal(result.unverified, 0);
    assert.equal(result.failed, 0);
    assert.equal(uploadedPayloads.length, 1);
    assert.equal(uploadedPayloads[0].books.length, 1);
    assert.equal(uploadedPayloads[0].books[0].book_id, '7000000000000000011');
    assert.equal(uploadedPayloads[0].books[0].vid_index, 8);
    assert.equal(uploadedPayloads[0].books[0].current_play_time, 25000);
    assert.equal(result.progress.lastUpload.title, '本地较新剧');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('uploadLocalHistory aborts without uploading when either cloud history or progress read fails', async () => {
  for (const failingEndpoint of ['/read_progress/list/', '/read_history/list/']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upload-partial-'));
    const uploadedPayloads = [];
    try {
      const service = createAccountService({
        filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000005000,
        webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
        identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
        accountRequest: async (url, options) => {
          if (url.includes(failingEndpoint)) {
            throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
          }
          if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
          if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
          if (url.includes('/read_progress/upload/')) {
            uploadedPayloads.push(JSON.parse(Buffer.from(options.data).toString('utf8')));
            return { code: 0, data: null };
          }
          throw new Error(`Unexpected account request: ${url}`);
        },
      });
      await service.completeWebLogin('sessionid=fixture');
      await assert.rejects(
        () => service.uploadLocalHistory('42', [
          { series_id: '7000000000000000099', series_title: '旧进度剧', item_id: '7000000000000000991', vid_index: 1, currentTime: 10, duration: 60, total: 20, updatedAt: 1700000001000 },
        ]),
        /无法完整读取红果云端记录/,
      );
      assert.equal(uploadedPayloads.length, 0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('uploadLocalHistory skips unverified records when cloud progress hits 50-item cap and preserves >50 history rows', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upload-cap-'));
  const uploadedPayloads = [];
  try {
    const cloudProgress50 = Array.from({ length: 50 }, (_, idx) => ({
      series_id: String(7000000000000001000n + BigInt(idx)),
      vid: String(7000000000000002000n + BigInt(idx)),
      vid_index: 5,
      current_play_time: 20000,
      current_total_time: 60000,
      last_watch_time: 1700001000 - idx,
    }));
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700005000000,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url, options) => {
        if (url.includes('/read_history/list/')) {
          return {
            code: 0,
            data: {
              data_list: [
                ...cloudProgress50.map(row => ({
                  book_id: row.series_id,
                  vid: row.vid,
                  vid_index: row.vid_index,
                  current_play_position: row.current_play_time,
                  duration: row.current_total_time,
                  read_timestamp_ms: row.last_watch_time * 1000,
                })),
                {
                  book_id: '7000000000000009051',
                  vid: '7000000000000009951',
                  vid_index: 12,
                  current_play_position: 30000,
                  duration: 60000,
                  read_timestamp_ms: 1700000500000,
                },
              ],
            },
          };
        }
        if (url.includes('/read_progress/list/')) {
          return { code: 0, data: { video_data: cloudProgress50 } };
        }
        if (url.includes('/read_progress/upload/')) {
          uploadedPayloads.push(JSON.parse(Buffer.from(options.data).toString('utf8')));
          return { code: 0, data: null };
        }
        if (url.includes('/read_history/update/')) {
          assert.match(Buffer.from(options.data).toString('utf8'), /"is_delete":false/);
          return { code: 0, data: null };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.uploadLocalHistory('42', [
      // 在云端 50 条进度内且本机更新：允许上传
      { series_id: '7000000000000001000', series_title: '窗口内本机更新', item_id: '7000000000000002000', vid_index: 8, currentTime: 30, duration: 60, total: 20, updatedAt: 1700002000000 },
      // 在云端 50 条进度内且云端较新：正常跳过
      { series_id: '7000000000000001001', series_title: '窗口内云端较新', item_id: '7000000000000002001', vid_index: 2, currentTime: 10, duration: 60, total: 20, updatedAt: 1700000100000 },
      // 在 read_history 第 51 条且云端较新：未被 50 条截断，直接识别为跳过
      { series_id: '7000000000000009051', series_title: '历史51条外云端较新', item_id: '7000000000000009951', vid_index: 3, currentTime: 10, duration: 60, total: 20, updatedAt: 1700000400000 },
      // 不在云端 50 条进度窗口内：无法排除第 51 条外有更新进度，保护跳过不上传
      { series_id: '7000000000000009999', series_title: '50条外未知剧', item_id: '7000000000000009991', vid_index: 1, currentTime: 15, duration: 60, total: 20, updatedAt: 1700000200000 },
    ]);
    assert.equal(result.success, true);
    assert.equal(result.total, 4);
    assert.equal(result.uploaded, 1);
    assert.equal(result.skipped, 2);
    assert.equal(result.unverified, 1);
    assert.equal(result.failed, 0);
    assert.equal(uploadedPayloads.length, 1);
    assert.deepEqual(uploadedPayloads[0].books.map(b => b.book_id), ['7000000000000001000']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('parseHistory filters soft-deleted variants without dropping string zero flags', () => {
  const rows = parseHistory({
    code: 0,
    data: {
      data_list: [
        { book_id: '7001', book_name: '保留剧', vid: '8001', vid_index: 2, is_delete: '0', read_timestamp_ms: 1700000002000 },
        { book_id: '7002', book_name: '数字软删', vid: '8002', vid_index: 1, is_delete: 1, read_timestamp_ms: 1700000003000 },
        { book_id: '7003', book_name: '布尔软删', vid: '8003', vid_index: 1, is_deleted: true, read_timestamp_ms: 1700000004000 },
        { book_id: '7004', book_name: '状态软删', vid: '8004', vid_index: 1, delete_status: 1, read_timestamp_ms: 1700000005000 },
      ],
    },
  });
  assert.deepEqual(rows.map(row => row.series_id), ['7001']);
});

test('refreshHistory does not resurrect App-deleted series lingering in read_progress', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-history-deleted-'));
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async url => {
        if (url.includes('/read_history/list/')) {
          return {
            code: 0,
            data: {
              data_list: [
                { book_id: '7000000000000000011', book_name: '仍在观看', vid: '7000000000000000111', vid_index: 1, current_play_position: 5000, read_timestamp_ms: 1700000000000 },
              ],
            },
          };
        }
        if (url.includes('/read_progress/list/')) {
          return {
            code: 0,
            data: {
              video_data: [
                { series_id: '7000000000000000011', vid: '7000000000000000112', vid_index: 3, current_play_time: 18000, last_watch_time: 1700000005 },
                { series_id: '7000000000000000099', vid: '7000000000000000199', vid_index: 8, current_play_time: 42000, last_watch_time: 1700000009 },
              ],
            },
          };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.history({ refresh: true });
    assert.equal(result.success, true);
    assert.deepEqual(result.results.map(row => row.series_id), ['7000000000000000011']);
    assert.equal(result.results[0].series_title, '仍在观看');
    assert.equal(result.results[0].vid_index, 3);
    assert.equal(result.results[0].currentTime, 18);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('historyDeletePayload preserves 19-digit IDs and deleteHistory verifies readback and clears pending', async () => {
  const payload = historyDeletePayload([
    { series_id: '7491234567890123457', episode_id: '7491234567890123499', vid_index: 4, currentTime: 12.5, updatedAt: 1700000000000 },
  ], 1700000009999);
  assert.match(payload, /"book_id":7491234567890123457,/);
  assert.match(payload, /"vid":7491234567890123499,/);
  assert.match(payload, /"is_delete":true,"use_soft_delete":true/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-history-delete-'));
  try {
    let cloudRows = [
      { book_id: '7491234567890123457', book_name: '待删剧集', vid: '7491234567890123499', vid_index: 4, current_play_position: 12500, read_timestamp_ms: 1700000000000 },
      { book_id: '7491234567890123458', book_name: '保留剧集', vid: '7491234567890123500', vid_index: 2, current_play_position: 6000, read_timestamp_ms: 1699999999000 },
    ];
    let rejectRemoval = false;
    const rawBodies = [];
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000010000,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url, req) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: cloudRows } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [
          { series_id: '7491234567890123457', vid: '7491234567890123499', vid_index: 4, current_play_time: 12500, last_watch_time: 1700000000 },
        ] } };
        if (url.includes('/read_progress/upload/')) return { code: 7, data: null };
        if (url.includes('/read_history/update/')) {
          const text = Buffer.from(req.data).toString('utf8');
          rawBodies.push(text);
          if (!rejectRemoval) {
            const ids = [...text.matchAll(/"book_id":(\d+)/g)].map(match => match[1]);
            cloudRows = cloudRows.filter(row => !ids.includes(row.book_id));
          }
          return { code: 0, data: null };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const { syncId } = service.setProgressSync('42', true).progress;
    await service.reportProgress(syncId, {
      series_id: '7491234567890123457',
      series_title: '待删剧集',
      episodes: [{ vid_index: 4, vid: '7491234567890123499' }],
    }, 4, 15, 60);
    assert.equal((await service.status()).progress.pending, 1);

    const deleted = await service.deleteHistory(['7491234567890123457']);
    assert.equal(deleted.success, true);
    assert.equal(deleted.confirmed, true);
    assert.deepEqual(deleted.deletedIds, ['7491234567890123457']);
    assert.deepEqual(deleted.results.map(row => row.series_id), ['7491234567890123458']);
    assert.equal((await service.status()).progress.pending, 0);
    assert.match(rawBodies[0], /"book_id":7491234567890123457/);

    rejectRemoval = true;
    const unconfirmed = await service.deleteHistory(['7491234567890123458']);
    assert.equal(unconfirmed.success, false);
    assert.equal(unconfirmed.confirmed, false);
    assert.deepEqual(unconfirmed.remainingIds, ['7491234567890123458']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('deleteHistory verifies against untruncated cloud history (>50 rows) and rejects partial reads', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-history-delete-51-'));
  try {
    const makeRow = (idx) => ({
      book_id: String(7491234567890120000n + BigInt(idx)),
      book_name: `剧集 ${idx}`,
      vid: String(7491234567890220000n + BigInt(idx)),
      vid_index: 1,
      current_play_position: 5000,
      read_timestamp_ms: 1700000000000 - idx * 1000,
    });
    let cloudRows = Array.from({ length: 51 }, (_, idx) => makeRow(idx));
    const target51 = cloudRows[50].book_id;
    let actuallyDelete = false;
    let historyHasMore = false;
    let failHistoryRead = false;

    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000010000,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url, req) => {
        if (url.includes('/read_history/list/')) {
          if (failHistoryRead) throw new Error('history temporarily unavailable');
          return { code: 0, data: { data_list: cloudRows, has_more: historyHasMore } };
        }
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        if (url.includes('/read_history/update/')) {
          if (actuallyDelete) {
            const text = Buffer.from(req.data).toString('utf8');
            const ids = [...text.matchAll(/"book_id":(\d+)/g)].map(match => match[1]);
            cloudRows = cloudRows.filter(row => !ids.includes(row.book_id));
          }
          return { code: 0, data: null };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');

    // 1. 目标记录排在第 51 位（掉出界面前 50），服务端未真正删除：绝不能误报已删除
    const stillThere = await service.deleteHistory([target51]);
    assert.equal(stillThere.results.length, 50);
    assert.equal(stillThere.success, false);
    assert.equal(stillThere.confirmed, false);
    assert.equal(stillThere.deleted, 0);
    assert.deepEqual(stillThere.deletedIds, []);
    assert.deepEqual(stillThere.remainingIds, [target51]);
    assert.match(stillThere.error, /未确认删除/);

    // 2. 服务端真正删除了第 51 条：完整历史中已消失，确认删除成功
    actuallyDelete = true;
    const confirmed = await service.deleteHistory([target51]);
    assert.equal(confirmed.results.length, 50);
    assert.equal(confirmed.success, true);
    assert.equal(confirmed.confirmed, true);
    assert.equal(confirmed.deleted, 1);
    assert.deepEqual(confirmed.deletedIds, [target51]);
    assert.deepEqual(confirmed.remainingIds, []);

    // 3. 只读到部分云端记录（has_more=true）：即便目标不在当前页里，也必须返回未确认删除
    historyHasMore = true;
    const partialHasMore = await service.deleteHistory([cloudRows[0].book_id]);
    assert.equal(partialHasMore.success, false);
    assert.equal(partialHasMore.confirmed, false);
    assert.equal(partialHasMore.deleted, 0);
    assert.deepEqual(partialHasMore.deletedIds, []);
    assert.match(partialHasMore.error, /未确认删除/);

    // 4. read_history 接口失败（仅读到 read_progress）：必须返回未确认删除
    historyHasMore = false;
    failHistoryRead = true;
    const historyUnavailable = await service.deleteHistory([cloudRows[0].book_id]);
    assert.equal(historyUnavailable.success, false);
    assert.equal(historyUnavailable.confirmed, false);
    assert.equal(historyUnavailable.deleted, 0);
    assert.deepEqual(historyUnavailable.deletedIds, []);
    assert.match(historyUnavailable.error, /未确认删除/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('parsers reject all-zero series IDs so invalid rows cannot linger undeletable', () => {
  const historyRows = parseHistory({
    code: 0,
    data: {
      data_list: [
        { book_id: '0', book_name: '坏记录', vid: '9001', vid_index: 1, read_timestamp_ms: 1700000000000 },
        { book_id: '1001', book_name: '正常剧集', vid: '9002', vid_index: 1, read_timestamp_ms: 1700000000000 },
      ],
    },
  });
  assert.deepEqual(historyRows.map(row => row.series_id), ['1001']);

  const favRows = parseFavorites({
    code: 0,
    data: {
      video_shelf_info: [
        { series_id: '0', series_title: '坏收藏' },
        { series_id: '2001', series_title: '正常收藏' },
      ],
    },
  });
  assert.deepEqual(favRows.map(row => row.series_id), ['2001']);
});

test('parsePassportProfile prefers screen_name and enriches placeholder nicknames from App profile', async () => {
  const { parsePassportProfile, historyUpsertPayload } = require('./account-session');
  const parsed = parsePassportProfile({ message: 'success', data: { user_id_str: '9988', name: '用户2827905767718', screen_name: '真实昵称' } });
  assert.equal(parsed.nickname, '真实昵称');

  const upsert = historyUpsertPayload([{
    book_id: '7000000000000000123',
    item_id: '7000000000000000456',
    vid_index: 3,
    current_play_time: 12000,
    read_timestamp_ms: 1700000001000,
  }], 1700000002000);
  assert.match(upsert, /"book_id":7000000000000000123/);
  assert.match(upsert, /"vid":7000000000000000456/);
  assert.match(upsert, /"is_delete":false/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-profile-enrich-'));
  try {
    let identityCalls = 0;
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '用户2827905767718' }),
      identityRequest: async () => { identityCalls++; return { device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }; },
      accountRequest: async (url) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        if (url.includes('/reading/user/profile/get/v')) {
          return { code: 0, data: { user_info: { user_id_str: '42', screen_name: '红果官方昵称' } } };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    const signedIn = await service.completeWebLogin('sessionid=fixture');
    assert.equal(identityCalls, 0);
    assert.equal(signedIn.account.nickname, '用户2827905767718');
    const refreshed = await service.history({ refresh: true });
    assert.equal(refreshed.account.nickname, '红果官方昵称');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('uploadLocalHistory retries only read_history/update without duplicating read_progress/upload', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upload-split-'));
  try {
    let progressUploads = 0;
    let historyUpdates = 0;
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000005000,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url, options) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        if (url.includes('/read_progress/upload/')) {
          progressUploads++;
          return { code: 0, data: null };
        }
        if (url.includes('/read_history/update/')) {
          historyUpdates++;
          const body = Buffer.from(options.data).toString('utf8');
          if (historyUpdates === 1) return { code: 7, data: null };
          if (body.includes('7000000000000000022')) return { code: 7, data: null };
          return { code: 0, data: null };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.uploadLocalHistory('42', [
      { series_id: '7000000000000000021', series_title: '剧一', item_id: '7000000000000000121', vid_index: 1, currentTime: 10, duration: 60, total: 10, updatedAt: 1700000001000 },
      { series_id: '7000000000000000022', series_title: '剧二', item_id: '7000000000000000122', vid_index: 2, currentTime: 20, duration: 60, total: 10, updatedAt: 1700000002000 },
    ]);
    assert.equal(progressUploads, 1);
    assert.equal(historyUpdates, 3);
    assert.equal(result.uploaded, 1);
    assert.equal(result.failed, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('enrichProfileFromApp reads /reading/user/info/v1/ and nested ugc_user.base_info for Hongguo nickname and avatar', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-profile-info-'));
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '用户2827905767718' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        if (url.includes('/reading/user/info/v1/')) {
          return {
            code: 0,
            data: {
              user_name: '用户名93742968',
              expand_avatar_url: 'https://p3-reading.byteimg.com/img/tos-cn-i-0000/avatar~tplv-obj.image',
            },
          };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const refreshed = await service.history({ refresh: true });
    assert.equal(refreshed.account.nickname, '用户名93742968');
    assert.equal(refreshed.account.avatar, 'https://p3-reading.byteimg.com/img/tos-cn-i-0000/avatar~tplv-obj.image');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }

  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-profile-ugc-'));
  try {
    const service = createAccountService({
      filePath: path.join(root2, 'session.bin'), safeStorage: fakeEncryption(),
      webRequest: async () => webPayload({ user_id_str: '42', name: '用户2827905767718' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        if (url.includes('/reading/user/info/v1/')) return { code: 0, data: {} };
        if (url.includes('/reading/user/profile/get/v')) {
          return {
            code: 0,
            data: {
              ugc_user: {
                user_id: '42',
                base_info: {
                  user_name: '用户名93742968',
                  user_avatar: 'https://p26.douyinpic.com/aweme/avatar.jpeg',
                },
              },
            },
          };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const refreshed = await service.history({ refresh: true });
    assert.equal(refreshed.account.nickname, '用户名93742968');
    assert.equal(refreshed.account.avatar, 'https://p26.douyinpic.com/aweme/avatar.jpeg');
  } finally { fs.rmSync(root2, { recursive: true, force: true }); }
});

test('uploadLocalHistory backfills missing read_history when read_progress has equal timestamp and includes use_soft_delete:false', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upload-backfill-'));
  let progressUploads = 0;
  let historyBodies = [];
  try {
    const service = createAccountService({
      filePath: path.join(root, 'session.bin'), safeStorage: fakeEncryption(), now: () => 1700000009000,
      webRequest: async () => webPayload({ user_id_str: '42', name: '测试账号' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url, options) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) {
          return {
            code: 0,
            data: {
              video_data: [{
                series_id: '7000000000000000033',
                vid: '7000000000000000133',
                vid_index: 3,
                current_play_time: 12000,
                current_total_time: 60000,
                last_watch_time: 1700000003,
              }],
            },
          };
        }
        if (url.includes('/read_progress/upload/')) {
          progressUploads++;
          return { code: 0, data: null };
        }
        if (url.includes('/read_history/update/')) {
          historyBodies.push(Buffer.from(options.data).toString('utf8'));
          return { code: 0, data: null };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await service.completeWebLogin('sessionid=fixture');
    const result = await service.uploadLocalHistory('42', [
      { series_id: '7000000000000000033', series_title: '仅存进度剧', item_id: '7000000000000000133', vid_index: 3, currentTime: 12, duration: 60, total: 20, updatedAt: 1700000003000 },
    ]);
    assert.equal(result.uploaded, 1);
    assert.equal(result.skipped, 0);
    assert.equal(progressUploads, 0, 'must not redundantly re-upload identical read_progress');
    assert.equal(historyBodies.length, 1);
    assert.match(historyBodies[0], /"book_id":7000000000000000033/);
    assert.match(historyBodies[0], /"is_delete":false,"use_soft_delete":false/);
    assert.match(historyBodies[0], /"read_timestamp_ms":1700000009000/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('restore preserves enriched nickname and avatar when verify returns placeholder, and deleteHistory retries on 504', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-restore-preserve-'));
  const filePath = path.join(root, 'session.bin');
  const encryption = fakeEncryption();
  try {
    const first = createAccountService({
      filePath, safeStorage: encryption,
      webRequest: async () => webPayload({ user_id_str: '42', name: '用户2827905767718' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      accountRequest: async (url) => {
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        if (url.includes('/reading/user/info/v1/')) {
          return { code: 0, data: { user_name: '用户名93742968', avatar_url: 'https://p3-reading.byteimg.com/avatar.jpg' } };
        }
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    await first.completeWebLogin('sessionid=fixture');
    await first.history({ refresh: true });

    let deleteAttempts = 0;
    const profileEvents = [];
    const restored = createAccountService({
      filePath, safeStorage: encryption,
      webRequest: async () => webPayload({ user_id_str: '42', name: '用户2827905767718' }),
      identityRequest: async () => ({ device_id: '1', iid: '2', cdid: '00000000-0000-4000-8000-000000000003' }),
      onProfileUpdated: profile => profileEvents.push(profile),
      accountRequest: async (url) => {
        if (url.includes('/reading/user/info/v1/')) {
          return { code: 0, data: { user_name: '用户名93742968', avatar_url: 'https://p3-reading.byteimg.com/avatar.jpg' } };
        }
        if (url.includes('/read_history/update/')) {
          deleteAttempts++;
          if (deleteAttempts === 1) throw Object.assign(new Error('HTTP 504'), { status: 504 });
          return { code: 0, data: null };
        }
        if (url.includes('/read_history/list/')) return { code: 0, data: { data_list: [] } };
        if (url.includes('/read_progress/list/')) return { code: 0, data: { video_data: [] } };
        throw new Error(`Unexpected account request: ${url}`);
      },
    });
    const st = await restored.status();
    assert.equal(st.account.nickname, '用户名93742968');
    assert.equal(st.account.avatar, 'https://p3-reading.byteimg.com/avatar.jpg');
    await new Promise(resolve => setTimeout(resolve, 30));
    const afterVerify = await restored.status();
    assert.equal(afterVerify.account.nickname, '用户名93742968');
    assert.equal(afterVerify.account.avatar, 'https://p3-reading.byteimg.com/avatar.jpg');
    assert.equal(profileEvents.length, 0);

    const del = await restored.deleteHistory(['7000000000000000055']);
    assert.equal(del.success, true);
    assert.equal(deleteAttempts, 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
