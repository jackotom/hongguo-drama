const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseShareSeriesFromUrl,
  resolveShareLink,
  parseSearchSuggestions,
  generateShareLink,
  normalizeTagList,
  filterByTaste,
} = require('./discovery-extras');

test('parseShareSeriesFromUrl extracts seriesId and episode from official URLs and blocks untrusted hosts', () => {
  const hit = parseShareSeriesFromUrl('https://hongguoduanju.com/detail?series_id=7412345678901234567&episode=12');
  assert.deepEqual(hit, {
    seriesId: '7412345678901234567',
    vidIndex: 12,
    resolvedUrl: 'https://hongguoduanju.com/detail?series_id=7412345678901234567&episode=12',
  });
  assert.equal(parseShareSeriesFromUrl('https://evil.example.com/detail?series_id=7412345678901234567'), null);
});

test('resolveShareLink follows bounded redirects on novelquickapp.com and blocks redirect to disallowed hosts', async () => {
  const ok = await resolveShareLink('免费看剧 https://novelquickapp.com/s/abc12345/ 复制打开', {
    httpRequest: async url => {
      assert.equal(url, 'https://novelquickapp.com/s/abc12345/');
      return {
        status: 302,
        headers: { location: 'https://hongguoduanju.com/video/7412345678901234567?vid_index=3' },
        data: '',
      };
    },
  });
  assert.equal(ok.success, true);
  assert.equal(ok.seriesId, '7412345678901234567');
  assert.equal(ok.vidIndex, 3);

  const blocked = await resolveShareLink('https://novelquickapp.com/s/badhop', {
    httpRequest: async () => ({
      status: 302,
      headers: { location: 'https://malicious.invalid/redirect' },
      data: '',
    }),
  });
  assert.equal(blocked.success, false);
  assert.match(blocked.error, /不受支持的域名/);
});

test('parseSearchSuggestions extracts drama and keyword suggestions cleanly', () => {
  const items = parseSearchSuggestions({
    data: {
      sug_list: [
        { content: '<b>甜宠</b>短剧', book_info: { series_id_str: '7412345678901234567', series_title: '甜宠短剧', category: '甜宠' } },
        { word: '甜宠合集' },
      ],
    },
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'series');
  assert.equal(items[0].seriesId, '7412345678901234567');
  assert.equal(items[0].text, '甜宠短剧');
  assert.equal(items[1].kind, 'keyword');
  assert.equal(items[1].text, '甜宠合集');

  const v2Items = parseSearchSuggestions({
    data: {
      query_result_v2: [
        { name: '公路求生榜一第五季', keyword: '7718788359488818238', pic_url: 'https://p6-novel.byteimg.com/cover.jpg', sug_abstract: '第5季·奇幻' },
        { name: '公路求生第6季', keyword: '10_92e8fe64' },
      ],
    },
  });
  assert.equal(v2Items.length, 2);
  assert.equal(v2Items[0].kind, 'series');
  assert.equal(v2Items[0].seriesId, '7718788359488818238');
  assert.equal(v2Items[0].text, '公路求生榜一第五季');
  assert.equal(v2Items[0].subtitle, '第5季·奇幻');
  assert.equal(v2Items[1].kind, 'keyword');
  assert.equal(v2Items[1].seriesId, '');

  const fallbackKeywords = parseSearchSuggestions({
    data: { query_result: ['公路求生榜一', '公路求生榜一第五季'] },
  });
  assert.deepEqual(fallbackKeywords.map(x => [x.kind, x.text]), [
    ['keyword', '公路求生榜一'],
    ['keyword', '公路求生榜一第五季'],
  ]);
});

test('generateShareLink returns official short URL when available and falls back safely', async () => {
  const shortRes = await generateShareLink(
    { seriesId: '7412345678901234567', seriesTitle: '好剧测试', vidIndex: 2 },
    {
      identityRequest: async () => ({
        device_id: '7412345678901234567',
        iid: '7412345678901234568',
        cdid: '11111111-2222-3333-4444-555555555555',
      }),
      accountRequest: async () => ({ data: { short_url: 'https://novelquickapp.com/s/xyz999/' } }),
    },
  );
  assert.equal(shortRes.success, true);
  assert.equal(shortRes.url, 'https://novelquickapp.com/s/xyz999/');
  assert.match(shortRes.text, /好剧测试/);

  const fallbackRes = await generateShareLink(
    { seriesId: '7412345678901234567', seriesTitle: '回退剧' },
    {
      identityRequest: async () => { throw new Error('network down'); },
      accountRequest: async () => { throw new Error('network down'); },
    },
  );
  assert.equal(fallbackRes.success, true);
  assert.equal(fallbackRes.url, 'https://hongguoduanju.com/video/7412345678901234567');
});

test('normalizeTagList and filterByTaste prioritize preferred tags and drop blocked/disliked dramas', () => {
  assert.deepEqual(normalizeTagList('甜宠，悬疑, 甜宠'), ['甜宠', '悬疑']);
  const items = [
    { series_id: '100001', series_title: '普通都市剧', tags: ['都市'] },
    { series_id: '100002', series_title: '虐恋战神', tags: ['虐恋', '战神'] },
    { series_id: '100003', series_title: '古装甜宠记', tags: ['古装', '甜宠'] },
    { series_id: '100004', series_title: '不感兴趣的剧', tags: ['甜宠'] },
  ];
  const filtered = filterByTaste(items, {
    preferTags: ['甜宠', '古装'],
    blockTags: ['虐恋'],
    dislikedIds: ['100004'],
  });
  assert.deepEqual(filtered.map(x => x.series_id), ['100003', '100001']);
});
