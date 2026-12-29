import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseBalancedBrowseColumns, computeNaturalBrowseColumns, posterScaleForSize } from '../browseGridColumns.mjs';

test('chooseBalancedBrowseColumns eliminates partial trailing rows for fixed-size pages', () => {
  assert.equal(chooseBalancedBrowseColumns(6, 20), 5); // 6x3+2 -> 5x4
  assert.equal(chooseBalancedBrowseColumns(6, 15), 5); // 6x2+3 -> 5x3
  assert.equal(chooseBalancedBrowseColumns(5, 24), 4); // 5x4+4 -> 4x6
  assert.equal(chooseBalancedBrowseColumns(7, 20), 5); // 7x2+6 -> 5x4
  assert.equal(chooseBalancedBrowseColumns(6, 24), null); // already full
  assert.equal(chooseBalancedBrowseColumns(6, 4), null); // fewer items than one row
  assert.equal(chooseBalancedBrowseColumns(3, 20), null); // narrow screen keeps natural cols
  assert.equal(chooseBalancedBrowseColumns(6, 19), null); // prime count cannot divide cleanly
});

test('computeNaturalBrowseColumns mirrors CSS auto-fill poster sizing', () => {
  assert.equal(posterScaleForSize('small'), 0.8);
  assert.equal(posterScaleForSize('medium'), 1);
  assert.equal(posterScaleForSize('large'), 1.3);
  assert.equal(posterScaleForSize('extra-large'), 1.6);
  // 1920px viewport -> clamp(150, 192, 300) = 192px; container 1300px -> floor(1320/212) = 6
  assert.equal(computeNaturalBrowseColumns(1300, 1920, 1, 20), 6);
  // 1280px viewport -> clamp(150, 128, 300) = 150px; container 1000px -> floor(1020/170) = 6
  assert.equal(computeNaturalBrowseColumns(1000, 1280, 1, 20), 6);
  // Large poster scale reduces natural column count
  assert.equal(computeNaturalBrowseColumns(1300, 1920, 1.3, 20), 4);
  assert.equal(computeNaturalBrowseColumns(0, 1920, 1, 20), 0);
});
