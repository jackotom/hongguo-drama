import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCompactCountZh,
  formatRatingText,
  formatRatingCountText,
  formatHeatText,
  formatFavoriteText,
  formatPlayCountText,
  formatEpisodeText,
  mergeSeriesMetrics,
  patchCardPublicMetrics,
} from '../seriesMetrics.mjs';

test('formatCompactCountZh formats counts with 万 and 亿 and drops trailing .0', () => {
  assert.equal(formatCompactCountZh(0), '');
  assert.equal(formatCompactCountZh(-5), '');
  assert.equal(formatCompactCountZh(null), '');
  assert.equal(formatCompactCountZh(985), '985');
  assert.equal(formatCompactCountZh(10000), '1万');
  assert.equal(formatCompactCountZh(1226000), '122.6万');
  assert.equal(formatCompactCountZh(100000000), '1亿');
  assert.equal(formatCompactCountZh(135000000), '1.4亿');
});

test('metric formatters return empty string for invalid values and expected labels for valid values', () => {
  assert.equal(formatRatingText(8.8), '8.8分');
  assert.equal(formatRatingText('9.1分'), '9.1分');
  assert.equal(formatRatingText(0), '');
  assert.equal(formatRatingText(11), '');
  assert.equal(formatRatingCountText(6742), '6742人评分');
  assert.equal(formatHeatText({ heat: '8040万热度' }), '8040万热度');
  assert.equal(formatFavoriteText(699000), '69.9万收藏');
  assert.equal(formatPlayCountText(5167000), '516.7万播放');
  assert.equal(formatEpisodeText({ episode_label: '全124集', episode_count: 100 }), '全124集');
  assert.equal(formatEpisodeText({ episode_count: 80 }), '共80集');
  assert.equal(formatEpisodeText({ episode_count: 0 }), '');
});

test('mergeSeriesMetrics preserves existing metrics when incoming values are empty or zero', () => {
  const merged = mergeSeriesMetrics(
    { series_id: '123456', rating: 8.6, heat: '5000万热度', favorite_count: 12000, episode_count: 80, tags: ['玄幻'] },
    { rating: 0, heat: '', favorite_count: null, play_count: 250000, rating_count: 320, tags: [], episodes: [{ vid_index: 1 }], completedCount: 0 },
  );
  assert.equal(merged.rating, 8.6);
  assert.equal(merged.heat, '5000万热度');
  assert.equal(merged.favorite_count, 12000);
  assert.equal(merged.play_count, 250000);
  assert.equal(merged.rating_count, 320);
  assert.equal(merged.episode_count, 80);
  assert.deepEqual(merged.tags, ['玄幻']);
  assert.deepEqual(merged.episodes, [{ vid_index: 1 }]);
  assert.equal(merged.completedCount, 0);
});

test('patchCardPublicMetrics syncs verified public metrics onto list cards without clobbering card fields', () => {
  const card = { series_id: '7720108385269468184', series_title: '全球终考第四季', cover: 'https://example.com/a.jpg', play_count: 7346876 };
  const patched = patchCardPublicMetrics(card, {
    series_id: '7720108385269468184',
    series_title: '不应覆盖',
    cover: 'https://example.com/b.jpg',
    rating: 9.1,
    rating_count: 12114,
    heat: '6088万热度',
    favorite_count: 1082000,
    play_count: 7346876,
    episode_count: 398,
  });
  assert.notEqual(patched, card);
  assert.equal(patched.series_title, '全球终考第四季');
  assert.equal(patched.cover, 'https://example.com/a.jpg');
  assert.equal(patched.rating, 9.1);
  assert.equal(patched.rating_count, 12114);
  assert.equal(patched.heat, '6088万热度');
  assert.equal(patched.favorite_count, 1082000);
  assert.equal(patched.episode_count, 398);

  const unchanged = patchCardPublicMetrics(patched, { rating: 9.1, rating_count: 12114, heat: '6088万热度', favorite_count: 1082000, play_count: 7346876, episode_count: 398 });
  assert.equal(unchanged, patched);
});
