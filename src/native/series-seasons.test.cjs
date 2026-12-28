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
