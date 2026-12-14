const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const {
  MAX_IMPORT_FILE_BYTES,
  MAX_CUSTOM_SOURCES,
  normalizeUrlKey,
  parseCustomSourceText,
  planCustomSourceImport,
  commitCustomSourceImport,
  serializeCustomSourcesForExport,
  fetchCustomSourceListFromUrl,
} = require('./custom-source-import');

test('parses standard JSON, wrapped sources, api_site/sites collections and filters non-CMS spiders', () => {
  const mixedJson = JSON.stringify({
    sites: [
      { name: '一号片库', type: 1, api: 'https://one.example' },
      { name: '二号片库', api: 'https://two.example/api.php/provide/vod/', enabled: false },
      { name: '爬虫插件', type: 3, api: 'csp_XBPQ', jar: 'https://jar.example/a.jar' },
      { name: '脚本插件', type: 1, api: 'https://bad.example/spider.py' },
      { name: '内网地址', api: 'http://127.0.0.1/api.php/provide/vod/' },
      { name: '账密地址', api: 'https://secretuser:secretpass@auth.example/api.php/provide/vod/' },
    ],
  });

  const plan = planCustomSourceImport(mixedJson, []);
  assert.equal(plan.format, 'json');
  assert.equal(plan.items.length, 2);
  assert.equal(plan.items[0].name, '一号片库');
  assert.equal(plan.items[0].url, 'https://one.example/api.php/provide/vod/');
  assert.equal(plan.items[0].enabled, true);
  assert.equal(plan.items[1].name, '二号片库');
  assert.equal(plan.items[1].enabled, false);
  assert.equal(plan.items[1].explicitDisabled, true);
  assert.equal(plan.invalidCount, 4);
  assert.ok(plan.invalidSamples.some(item => item.label === '爬虫插件' && /插件/.test(item.reason)));
  assert.ok(plan.invalidSamples.every(item => !JSON.stringify(item).includes('secretpass')));

  const apiSiteJson = JSON.stringify({
    api_site: {
      alpha: { name: 'Alpha 源', api: 'https://alpha.example/api.php/provide/vod/' },
      beta: { api: 'https://www.beta.example/api.php/provide/vod/' },
    },
  });
  const apiSitePlan = planCustomSourceImport(apiSiteJson, []);
  assert.equal(apiSitePlan.items.length, 2);
  assert.equal(apiSitePlan.items[0].name, 'Alpha 源');
  assert.equal(apiSitePlan.items[1].name, 'beta');
});

test('parses BOM, comments, CSV headers, delimited lines, free-form lines and bare URLs', () => {
  const raw = [
    '\uFEFF# 注释行',
    '// 另一条注释',
    '名称,API地址',
    '"逗号,片库","https://csv.example/api.php/provide/vod/",停用',
    '竖线片库|https://pipe.example/api.php/provide/vod/',
    '制表片库\thttps://tab.example/api.php/provide/vod/',
    '空格片库 https://space.example/api.php/provide/vod/',
    'https://www.bare.example/api.php/provide/vod/',
    '无效纯文本行',
  ].join('\n');

  const plan = planCustomSourceImport(raw, []);
  assert.equal(plan.format, 'text');
  assert.equal(plan.items.length, 5);
  assert.deepEqual(
    plan.items.map(item => [item.name, item.url, item.enabled]),
    [
      ['逗号,片库', 'https://csv.example/api.php/provide/vod/', false],
      ['竖线片库', 'https://pipe.example/api.php/provide/vod/', true],
      ['制表片库', 'https://tab.example/api.php/provide/vod/', true],
      ['空格片库', 'https://space.example/api.php/provide/vod/', true],
      ['bare.example', 'https://www.bare.example/api.php/provide/vod/', true],
    ],
  );
  assert.equal(plan.invalidCount, 1);
});

test('deduplicates against existing sources and within batch using normalized URL keys without mutating existing UUIDs', () => {
  const existing = [
    { id: '11111111-1111-4111-8111-111111111111', name: '原名片库', url: 'https://dup.example/api.php/provide/vod/', enabled: false },
  ];
  assert.equal(
    normalizeUrlKey('https://DUP.EXAMPLE/api.php/provide/vod/'),
    normalizeUrlKey('https://dup.example/api.php/provide/vod'),
  );

  const raw = JSON.stringify([
    { name: '改名重复', url: 'https://DUP.EXAMPLE' },
    { name: '新源一', url: 'https://new1.example/api.php/provide/vod/' },
    { name: '新源一重复', url: 'https://new1.example/api.php/provide/vod' },
    { name: '新源二', url: 'https://new2.example/api.php/provide/vod/', enabled: false },
  ]);

  const plan = planCustomSourceImport(raw, existing);
  assert.equal(plan.existingDuplicateCount, 1);
  assert.equal(plan.fileDuplicateCount, 1);
  assert.equal(plan.duplicateCount, 2);
  assert.equal(plan.items.length, 2);

  let seq = 0;
  const committed = commitCustomSourceImport(existing, plan.items, {
    enableImported: true,
    makeId: () => `22222222-2222-4222-8222-22222222220${++seq}`,
  });
  assert.equal(committed.addedCount, 2);
  assert.equal(committed.nextSources.length, 3);
  assert.deepEqual(committed.nextSources[0], existing[0], 'existing source UUID and state must remain untouched');
  assert.equal(committed.nextSources[1].enabled, true);
  assert.equal(committed.nextSources[2].enabled, false, 'explicitly disabled entries preserve disabled state when enableImported=true');

  const disabledAll = commitCustomSourceImport(existing, plan.items, {
    enableImported: false,
    makeId: () => `33333333-3333-4333-8333-33333333330${++seq}`,
  });
  assert.equal(disabledAll.nextSources[1].enabled, false);
  assert.equal(disabledAll.nextSources[2].enabled, false);
});

test('enforces file size limit and max custom source capacity', () => {
  assert.throws(() => parseCustomSourceText('a'.repeat(MAX_IMPORT_FILE_BYTES + 1)), /1 MB/);
  assert.throws(() => parseCustomSourceText('   '), /为空/);
  assert.throws(() => parseCustomSourceText('{bad json'), /JSON/);

  const existing = Array.from({ length: 3 }, (_, idx) => ({
    id: `11111111-1111-4111-8111-11111111110${idx}`,
    name: `已有${idx}`,
    url: `https://exist${idx}.example/api.php/provide/vod/`,
    enabled: true,
  }));
  const incoming = JSON.stringify(Array.from({ length: 5 }, (_, idx) => ({
    name: `新增${idx}`,
    url: `https://add${idx}.example/api.php/provide/vod/`,
  })));
  const plan = planCustomSourceImport(incoming, existing, { maxTotal: 5 });
  assert.equal(plan.items.length, 2);
  assert.equal(plan.overflowCount, 3);
  assert.equal(plan.maxTotal, 5);
  assert.equal(MAX_CUSTOM_SOURCES, 100);
});

test('export format round-trips cleanly without leaking internal UUIDs', () => {
  const existing = [
    { id: '11111111-1111-4111-8111-111111111111', name: '片库甲', url: 'https://a.example/api.php/provide/vod/', enabled: true },
    { id: '22222222-2222-4222-8222-222222222222', name: '片库乙', url: 'https://b.example/api.php/provide/vod/', enabled: false },
  ];
  const exported = serializeCustomSourcesForExport(existing);
  assert.ok(!exported.includes('11111111-1111-4111-8111-111111111111'));
  const reimported = planCustomSourceImport(exported, []);
  assert.equal(reimported.items.length, 2);
  assert.equal(reimported.items[0].name, '片库甲');
  assert.equal(reimported.items[0].enabled, true);
  assert.equal(reimported.items[1].name, '片库乙');
  assert.equal(reimported.items[1].enabled, false);
});

test('fetches remote subscription list URL with public URL guard and preview planning', async () => {
  for (const bad of ['file:///etc/passwd', 'http://127.0.0.1/list.json', 'https://u:p@sub.example/list.json', '']) {
    await assert.rejects(() => fetchCustomSourceListFromUrl(bad, []), /公网/);
  }

  let requestedUrl = '';
  let capturedOptions = null;
  const fetched = await fetchCustomSourceListFromUrl('https://sub.example/feeds/sources.json#hash', [], {
    guardOptions: () => ({}),
    httpGet: async (url, options) => {
      requestedUrl = url;
      capturedOptions = options;
      return {
        status: 200,
        headers: {},
        data: Readable.from([JSON.stringify([
          { name: '订阅源一', url: 'https://sub1.example/api.php/provide/vod/' },
          { name: '非法内网', url: 'http://10.0.0.2/api.php/provide/vod/' },
        ])]),
      };
    },
  });
  assert.equal(requestedUrl, 'https://sub.example/feeds/sources.json');
  assert.equal(capturedOptions.decompress, false);
  assert.equal(capturedOptions.proxy, false);
  assert.equal(capturedOptions.headers['Accept-Encoding'], 'identity');
  assert.equal(capturedOptions.responseType, 'stream');
  assert.equal(fetched.sourceLabel, 'sub.example/feeds/sources.json');
  assert.equal(fetched.preview.items.length, 1);
  assert.equal(fetched.preview.items[0].name, '订阅源一');
  assert.equal(fetched.preview.invalidCount, 1);

  // Oversized chunked stream (decompression/stream bomb) must be aborted at 1 MB.
  let destroyedOversize = false;
  const oversizeStream = new Readable({
    read() { this.push(Buffer.alloc(256 * 1024, 65)); },
    destroy(err, cb) { destroyedOversize = true; cb(err); },
  });
  await assert.rejects(
    () => fetchCustomSourceListFromUrl('https://sub.example/bomb.txt', [], {
      guardOptions: () => ({}),
      httpGet: async () => ({ status: 200, headers: {}, data: oversizeStream }),
    }),
    /1 MB/,
  );
  assert.equal(destroyedOversize, true);

  // Non-200 responses must be rejected immediately.
  await assert.rejects(
    () => fetchCustomSourceListFromUrl('https://sub.example/missing.json', [], {
      guardOptions: () => ({}),
      httpGet: async () => ({ status: 404, headers: {}, data: Readable.from(['not found']) }),
    }),
    /无法拉取订阅链接/,
  );

  // Oversized IPC commit array must be rejected before looping.
  const tooMany = Array.from({ length: MAX_CUSTOM_SOURCES * 2 + 1 }, (_, i) => ({
    name: `源${i}`,
    url: `https://many${i}.example/api.php/provide/vod/`,
  }));
  assert.throws(() => commitCustomSourceImport([], tooMany), /超过上限/);
});
