import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SERIES_SKIP_SECONDS_MAX,
  normalizeSeriesSkipSettings,
  readSeriesSkipSettings,
  saveSeriesSkipSettings,
  seriesIntroSeekTime,
  reachesSeriesOutro,
  shouldTriggerSeriesOutro,
} from '../playerHelpers.mjs';

const values = new Map();
globalThis.window = {
  localStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  },
};

test('series skip seconds are clamped and invalid values disable skipping', () => {
  assert.deepEqual(normalizeSeriesSkipSettings({ intro: 12.6, outro: -3 }), { intro: 13, outro: 0 });
  assert.deepEqual(normalizeSeriesSkipSettings({ intro: 9999, outro: 'bad' }), { intro: SERIES_SKIP_SECONDS_MAX, outro: 0 });
});

test('series skip settings persist separately and zero removes the entry', () => {
  assert.equal(saveSeriesSkipSettings('s1', { intro: 20, outro: 30 }), true);
  assert.equal(saveSeriesSkipSettings('s2', { intro: 5, outro: 0 }), true);
  assert.deepEqual(readSeriesSkipSettings('s1'), { intro: 20, outro: 30 });
  assert.deepEqual(readSeriesSkipSettings('s2'), { intro: 5, outro: 0 });
  assert.equal(saveSeriesSkipSettings('s1', { intro: 0, outro: 0 }), true);
  assert.deepEqual(readSeriesSkipSettings('s1'), { intro: 0, outro: 0 });
});

test('intro and outro thresholds preserve resume positions and short episodes', () => {
  assert.equal(seriesIntroSeekTime(0, 120, 20), 20);
  assert.equal(seriesIntroSeekTime(35, 120, 20), 35);
  assert.equal(seriesIntroSeekTime(0, 12, 20), 7);
  assert.equal(reachesSeriesOutro(105, 120, 15), true);
  assert.equal(reachesSeriesOutro(104, 120, 15), false);
  assert.equal(reachesSeriesOutro(20, 15, 30), true);
  assert.equal(reachesSeriesOutro(1, 120, 0), false);
});

test('outro skipping fires once per loaded episode and never after completion', () => {
  const media = { seriesId: 's1', vidIndex: 2, skip: { outro: 10 } };
  assert.equal(shouldTriggerSeriesOutro(media, 111, 120, ''), true);
  media.outroTriggered = true;
  assert.equal(shouldTriggerSeriesOutro(media, 111, 120, ''), false);
  media.outroTriggered = false;
  assert.equal(shouldTriggerSeriesOutro(media, 111, 120, 's1:2'), false);
});
