const test = require('node:test');
const assert = require('node:assert/strict');
const { findSeriesSeasons } = require('./watch-history');
const { findSeriesSequels } = require('./series-search');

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
