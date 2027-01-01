const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toSimplifiedSearchKeyword } = require('./chinese-search');

test('toSimplifiedSearchKeyword converts Traditional Chinese queries to Simplified and preserves ASCII/Simplified (#334)', () => {
  const tw = toSimplifiedSearchKeyword('七零攜空間下鄉，復仇與重生');
  assert.equal(tw.original, '七零攜空間下鄉，復仇與重生');
  assert.equal(tw.simplified, '七零携空间下乡，复仇与重生');
  assert.equal(tw.changed, true);

  const simp = toSimplifiedSearchKeyword('甜宠逆袭短剧');
  assert.equal(simp.simplified, '甜宠逆袭短剧');
  assert.equal(simp.changed, false);

  const ascii = toSimplifiedSearchKeyword('CEO 2027');
  assert.equal(ascii.simplified, 'CEO 2027');
  assert.equal(ascii.changed, false);
});
