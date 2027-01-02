import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chooseBalancedBrowseColumns, computeNaturalBrowseColumns, posterScaleForSize } from '../browseGridColumns.mjs';

test('chooseBalancedBrowseColumns keeps consistent natural column count across all page sizes', () => {
  // 20-item pages (e.g. 新剧) must NOT drop from 6 columns to 5 and enlarge cards
  assert.equal(chooseBalancedBrowseColumns(6, 20), null);
  assert.equal(chooseBalancedBrowseColumns(6, 15), null);
  assert.equal(chooseBalancedBrowseColumns(5, 24), null);
  assert.equal(chooseBalancedBrowseColumns(7, 20), null);
  assert.equal(chooseBalancedBrowseColumns(6, 24), null);
  assert.equal(chooseBalancedBrowseColumns(6, 4), null);
  assert.equal(chooseBalancedBrowseColumns(3, 20), null);
  assert.equal(chooseBalancedBrowseColumns(6, 19), null);
});

test('Browse.jsx does not override browse-grid gridTemplateColumns per page item count', () => {
  const source = fs.readFileSync(new URL('../Browse.jsx', import.meta.url), 'utf8');
  assert.equal(source.includes('gridTemplateColumns'), false, 'Browse grid must keep consistent natural CSS columns across categories');
  assert.equal(source.includes('chooseBalancedBrowseColumns'), false, 'Browse.jsx must not shrink column counts based on page length');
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
