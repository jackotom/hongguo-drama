const assert = require('node:assert/strict');
const { test } = require('node:test');
const order = require('./source-order');

test('playback source order drops unknowns, legacy sdk/openhongguo, duplicates and appends missing providers', () => {
  assert.deepEqual(order.getSourceOrder(), ['app_race', 'app', 'web']);
  assert.deepEqual(order.normalizeSourceOrder(['sdk', 'bad', 'openhongguo', 'app']), ['app', 'app_race', 'web']);
  assert.deepEqual(order.normalizeSourceOrder([]), ['app_race', 'app', 'web']);
  assert.deepEqual(order.setSourceOrder(['web', 'app']), ['web', 'app', 'app_race']);
  assert.deepEqual(order.getSourceOrder(), ['web', 'app', 'app_race']);
  order.setSourceOrder(['app_race', 'app', 'web']);
});

test('user source order and disabled sources allow free reordering and keep at least one enabled', () => {
  assert.deepEqual(order.DEFAULT_USER_SOURCE_ORDER, ['app_race', 'app', 'web']);
  assert.deepEqual(order.DEFAULT_USER_DISABLED_SOURCES, []);
  assert.deepEqual(
    order.getEnabledSourceOrder(order.DEFAULT_USER_SOURCE_ORDER, order.DEFAULT_USER_DISABLED_SOURCES),
    ['app_race', 'app', 'web'],
  );
  assert.deepEqual(
    order.normalizeUserSourceOrder(['app', 'web', 'app_race']),
    ['app', 'web', 'app_race'],
  );
  assert.deepEqual(
    order.normalizeDisabledSources(['web', 'bad', 'openhongguo', 'web'], ['app_race', 'app', 'web']),
    ['web'],
  );

  order.setSourceOrder(['app_race', 'app', 'web']);
  order.setDisabledSources(['app', 'web']);
  assert.deepEqual(order.getDisabledSources(), ['app', 'web']);
  assert.deepEqual(order.getEnabledSourceOrder(), ['app_race']);

  // Disabling every provider keeps the first provider in the current order enabled.
  order.setDisabledSources(['app_race', 'app', 'web']);
  assert.deepEqual(order.getEnabledSourceOrder(), ['app_race']);

  order.setDisabledSources([]);
  order.setSourceOrder(['app_race', 'app', 'web']);
});
