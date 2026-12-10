import test from 'node:test';
import assert from 'node:assert/strict';
import {
  favoriteSeasonTitle,
  filterOfficialFavorites,
  groupFavoriteSeasons,
  sortOfficialFavorites,
} from '../officialFavoritesModel.mjs';

const rows = [
  { series_id: '1', itemId: '101', series_title: '春日来信第二季', folderIds: ['7'], folderNames: ['都市'], collectedAt: 100, total: 20 },
  { series_id: '2', itemId: '102', series_title: '春日来信', folderIds: ['8'], folderNames: ['悬疑'], collectedAt: 300, total: 30 },
  { series_id: '3', itemId: '103', series_title: '另一部剧', folderIds: [], folderNames: [], collectedAt: 200, total: 10 },
];

test('official favorite titles parse seasons and group the same drama family', () => {
  assert.deepEqual(favoriteSeasonTitle('春日来信第二季'), { base: '春日来信', season: 2, explicit: true });
  assert.deepEqual(favoriteSeasonTitle('Spring Story Season 3'), { base: 'springstory', season: 3, explicit: true });
  const groups = groupFavoriteSeasons(rows);
  const family = groups.find(group => group.title === '春日来信');
  assert.deepEqual(family.items.map(item => item.season), [2, 1]);
});

test('official favorites filter by every folder membership and search intro', () => {
  const multi = { ...rows[0], intro: '城市里的重逢', folderIds: ['7', '9'], folderNames: ['都市', '爱情'] };
  assert.deepEqual(filterOfficialFavorites([multi], { folder: '爱情' }).map(row => row.series_id), ['1']);
  assert.deepEqual(filterOfficialFavorites([multi], { folder: 'folder:9' }).map(row => row.series_id), ['1']);
  assert.deepEqual(filterOfficialFavorites([multi], { folder: 'folder:8' }), []);
  assert.deepEqual(filterOfficialFavorites([multi], { folder: 'all', query: '重逢' }).map(row => row.series_id), ['1']);
  assert.deepEqual(filterOfficialFavorites(rows, { folder: 'unfiled' }).map(row => row.series_id), ['3']);
});

test('official favorites support stable local sorting', () => {
  assert.deepEqual(sortOfficialFavorites(rows, 'recent').map(row => row.series_id), ['2', '3', '1']);
  assert.deepEqual(sortOfficialFavorites(rows, 'title').map(row => row.series_id), ['2', '1', '3']);
  assert.deepEqual(sortOfficialFavorites(rows, 'episodes').map(row => row.series_id), ['2', '1', '3']);
});
