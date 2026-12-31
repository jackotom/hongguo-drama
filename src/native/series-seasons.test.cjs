const test = require('node:test');
const assert = require('node:assert/strict');
const { findSeriesSeasons } = require('./watch-history');
const { findSeriesSequels, searchSeries } = require('./series-search');

test('searchSeries expands upcoming season 5 from expandSeasons and preserves schedule metadata', async () => {
  const search = async () => ({
    success: true,
    results: [
      { series_id: '7691938290202577944', series_title: '公路求生榜一第一季', episode_count: 132 },
      { series_id: '7717682679008742424', series_title: '公路求生榜一第四季', episode_count: 191 },
    ],
  });
  const expandSeasons = async () => ({
    success: true,
    results: [
      { series_id: '7700477891418524696', series_title: '公路求生榜一第二季', episode_count: 172, same_series: true },
      { series_id: '7708355462780947518', series_title: '公路求生榜一第三季', episode_count: 207, same_series: true },
      {
        series_id: '7718788359488818238',
        series_title: '公路求生榜一第五季',
        episode_count: 0,
        upcoming: true,
        preview_badge: '预告',
        schedule_text: '预计1月9日上线',
        schedule_publish_time: 1799424000000,
        same_series: true,
      },
    ],
  });
  const res = await searchSeries('公路求生榜一', search, [], { expandSeasons });
  assert.equal(res.success, true);
  assert.deepEqual(
    res.results.map(item => [item.series_title, item.season_number, Boolean(item.upcoming)]),
    [
      ['公路求生榜一第一季', 1, false],
      ['公路求生榜一第二季', 2, false],
      ['公路求生榜一第三季', 3, false],
      ['公路求生榜一第四季', 4, false],
      ['公路求生榜一第五季', 5, true],
    ]
  );
  assert.equal(res.results[4].schedule_text, '预计1月9日上线');
  assert.equal(res.results[4].preview_badge, '预告');
  assert.equal(res.results[4].schedule_publish_time, 1799424000000);
});

test('searchSeries expands upcoming season after base-title fallback for explicit unreleased season query', async () => {
  const search = async kw => {
    if (kw === '公路求生榜一第五季') return { success: true, results: [] };
    if (kw === '公路求生榜一') {
      return {
        success: true,
        results: [
          { series_id: '7691938290202577944', series_title: '公路求生榜一第一季', episode_count: 132 },
          { series_id: '7717682679008742424', series_title: '公路求生榜一第四季', episode_count: 191 },
        ],
      };
    }
    return { success: true, results: [] };
  };
  const expandSeasons = async () => ({
    success: true,
    results: [
      { series_id: '7700477891418524696', series_title: '公路求生榜一第二季', episode_count: 172, same_series: true },
      { series_id: '7708355462780947518', series_title: '公路求生榜一第三季', episode_count: 207, same_series: true },
      {
        series_id: '7718788359488818238',
        series_title: '公路求生榜一第五季',
        episode_count: 0,
        upcoming: true,
        preview_badge: '预告',
        schedule_text: '预计1月9日上线',
        same_series: true,
      },
    ],
  });
  const res = await searchSeries('公路求生榜一第五季', search, [], { expandSeasons });
  assert.equal(res.success, true);
  assert.deepEqual(
    res.results.map(item => [item.series_title, item.season_number, Boolean(item.upcoming)]),
    [
      ['公路求生榜一第一季', 1, false],
      ['公路求生榜一第二季', 2, false],
      ['公路求生榜一第三季', 3, false],
      ['公路求生榜一第四季', 4, false],
      ['公路求生榜一第五季', 5, true],
    ]
  );
  assert.equal(res.results[4].schedule_text, '预计1月9日上线');
});

test('findSeriesSeasons returns all same-source seasons sorted ascending with current marked', () => {
  const current = { series_id: '7000000000000000002', series_title: '春日来信第二季' };
  const candidates = [
    { series_id: '7000000000000000003', series_title: '春日来信第三季' },
    { series_id: '7000000000000000001', series_title: '春日来信' },
    { series_id: '7000000000000000099', series_title: '别的剧第二季' },
    { series_id: 'hema:123', series_title: '春日来信第一季' },
  ];
  const seasons = findSeriesSeasons(current, candidates);
  assert.deepEqual(seasons, [
    { series_id: '7000000000000000001', series_title: '春日来信', season: 1, current: false },
    { series_id: '7000000000000000002', series_title: '春日来信第二季', season: 2, current: true },
    { series_id: '7000000000000000003', series_title: '春日来信第三季', season: 3, current: false },
  ]);
});

test('findSeriesSequels supports direction all for download page multi-season switcher', async () => {
  const current = { series_id: '7000000000000000001', series_title: '春日来信' };
  const search = async (kw) => ({
    success: true,
    results: kw === '春日来信'
      ? [
        { series_id: '7000000000000000001', series_title: '春日来信' },
        { series_id: '7000000000000000002', series_title: '春日来信第二季' },
        { series_id: '7000000000000000003', series_title: '春日来信第三季' },
      ]
      : [],
  });
  const res = await findSeriesSequels(current, [], search, { direction: 'all' });
  assert.equal(res.success, true);
  assert.deepEqual(res.results.map(item => [item.series_id, item.season, item.current]), [
    ['7000000000000000001', 1, true],
    ['7000000000000000002', 2, false],
    ['7000000000000000003', 3, false],
  ]);
});

test('findSeriesSequels assigns unique ordered seasons and subtitle labels to unnumbered sequels (#257)', async () => {
  const cn = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九'];
  const s1 = { series_id: '7615465407347952664', series_title: '聚宝仙盆之杂灵根才是真BOSS' };
  const numbered = [];
  for (let i = 2; i <= 19; i += 1) {
    numbered.push({
      series_id: String(7615465407347952664n + BigInt(i) * 100000000000000n),
      series_title: `聚宝仙盆之杂灵根才是真BOSS第${cn[i]}季`,
    });
  }
  const s19 = numbered[numbered.length - 1];
  const unnumbered = {
    series_id: '7719651985342876696',
    series_title: '聚宝仙盆之杂灵根才是真BOSS逆命归来',
  };
  const allItems = [s1, ...numbered, unnumbered];
  const expandSeasons = async currentId => ({
    success: true,
    results: allItems.filter(item => item.series_id !== currentId),
  });
  const search = async () => ({ success: true, results: [] });

  const fromS1 = await findSeriesSequels(s1, [], search, { direction: 'all', expandSeasons });
  assert.equal(fromS1.success, true);
  assert.equal(fromS1.results.length, 20);
  assert.deepEqual(
    fromS1.results.map(item => item.season),
    Array.from({ length: 20 }, (_, idx) => idx + 1),
  );
  assert.equal(fromS1.results[0].series_id, s1.series_id);
  assert.equal(fromS1.results[0].season_label, undefined);
  assert.equal(fromS1.results[18].series_id, s19.series_id);
  assert.equal(fromS1.results[18].season_label, undefined);
  assert.equal(fromS1.results[19].series_id, unnumbered.series_id);
  assert.equal(fromS1.results[19].season_label, '逆命归来');

  const fromUnnumbered = await findSeriesSequels(unnumbered, [], search, { direction: 'all', expandSeasons });
  assert.equal(fromUnnumbered.success, true);
  assert.deepEqual(
    fromUnnumbered.results.map(item => [item.series_id, item.season, item.season_label || '']),
    fromS1.results.map(item => [item.series_id, item.season, item.season_label || '']),
  );

  const prevFromUnnumbered = await findSeriesSequels(unnumbered, [], search, { direction: 'prev', expandSeasons });
  assert.equal(prevFromUnnumbered.success, true);
  assert.notEqual(prevFromUnnumbered.atFirstSeason, true);
  assert.equal(prevFromUnnumbered.results[0].series_id, s19.series_id);
});

test('searchSeries does not mark explicit season query matched when expansion omits target season, and attaches upcoming supplement to family (#315)', async () => {
  const { searchSeries } = require('./series-search');
  const queried = [];
  const search = async kw => {
    queried.push(kw);
    return {
      success: true,
      results: [
        { series_id: '7691938290202577944', series_title: '公路求生榜一第一季', episode_count: 132 },
      ],
    };
  };
  const expandSeasons = async () => ({
    success: true,
    results: [
      { series_id: '7700477891418524696', series_title: '公路求生榜一第二季', episode_count: 172 },
      { series_id: '7717682679008742424', series_title: '公路求生榜一第四季', episode_count: 191 },
    ],
  });
  const supplementUpcoming = async () => ([
    { series_id: '7718788359488818238', series_title: '公路求生榜一第五季', episode_count: 0, upcoming: true, preview_badge: '预告' },
  ]);

  const res = await searchSeries('公路求生榜一第五季', search, [], { expandSeasons, supplementUpcoming });
  assert.equal(res.success, true);
  assert.ok(queried.includes('公路求生榜一'), 'missing explicit target season should still trigger base fallback query');
  const s5 = res.results.find(item => item.series_id === '7718788359488818238');
  assert.ok(s5, 'upcoming 5th season from supplement must appear in results');
  assert.equal(s5.upcoming, true);
  assert.equal(s5.same_series, true);
  assert.equal(s5.season_number, 5);
});

test('searchSeries emits onPrimaryResults immediately and skips redundant expandSeasons when primary already covers contiguous seasons + upcoming (#315)', async () => {
  const primaryEmits = [];
  let expandCalls = 0;
  const search = async () => ({
    success: true,
    results: [
      { series_id: '7691938290202577944', series_title: '公路求生榜一第一季', episode_count: 132 },
      { series_id: '7717682679008742424', series_title: '公路求生榜一第四季', episode_count: 191 },
      { series_id: '7708355462780947518', series_title: '公路求生榜一第三季', episode_count: 207 },
      { series_id: '7700477891418524696', series_title: '公路求生榜一第二季', episode_count: 172 },
      { series_id: '7718788359488818238', series_title: '公路求生榜一第五季', episode_count: 0, upcoming: true, preview_badge: '预告' },
    ],
  });
  const res = await searchSeries('公路求生榜一', search, [], {
    expandSeasons: async () => { expandCalls += 1; return { success: true, results: [] }; },
    onPrimaryResults: (payload) => primaryEmits.push(payload),
  });
  assert.equal(res.success, true);
  assert.equal(expandCalls, 0, 'contiguous 1..5 with upcoming already in primary should skip redundant plan/v call');
  assert.equal(primaryEmits.length, 1);
  assert.equal(primaryEmits[0].stage, 'primary');
  assert.deepEqual(
    res.results.map(item => [item.series_title, item.season_number, Boolean(item.upcoming)]),
    [
      ['公路求生榜一第一季', 1, false],
      ['公路求生榜一第二季', 2, false],
      ['公路求生榜一第三季', 3, false],
      ['公路求生榜一第四季', 4, false],
      ['公路求生榜一第五季', 5, true],
    ],
  );
});
