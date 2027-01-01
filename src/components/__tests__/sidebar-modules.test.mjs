import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APP_MODULES,
  CORE_BASE_MODULES,
  MODULE_GROUPS,
  MODULE_PRESETS,
  SIDEBAR_MODULE_ITEMS,
  SIDEBAR_VISIBILITY_STORAGE_KEY,
  PURE_WATCH_HIDDEN_IDS,
  normalizeDisabledModules,
  resolvePresetFromDisabled,
  getPresetDisabledModules,
  disabledModulesToHiddenSidebarItems,
  isPageBlockedByModules,
  migrateLegacyToDisabledModules,
  readDisabledModulesMirror,
  writeDisabledModulesMirror,
  readHiddenSidebarItems,
  writeHiddenSidebarItems,
  toggleSidebarItemVisibility,
  resetHiddenSidebarItems,
  readPureWatchMode,
  writePureWatchMode,
  isPureWatchHiddenPage,
  getEffectiveHiddenSidebarItems,
  resolveInitialPage,
} from '../../sidebarModules.mjs';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('sidebar module visibility persists toggled items and ignores invalid or settings ids', () => {
  const storage = memoryStorage();
  assert.equal(readHiddenSidebarItems(storage).size, 0);

  let hidden = toggleSidebarItemVisibility('feed', storage);
  assert.deepEqual([...hidden], ['feed']);

  hidden = toggleSidebarItemVisibility('settings', storage);
  assert.deepEqual([...hidden], ['feed']);

  storage.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, JSON.stringify(['feed', 'settings', 'unknown', 'update']));
  assert.deepEqual([...readHiddenSidebarItems(storage)], ['feed', 'update']);

  hidden = toggleSidebarItemVisibility('feed', storage);
  assert.deepEqual([...hidden], ['update']);

  hidden = resetHiddenSidebarItems(storage);
  assert.equal(hidden.size, 0);
  assert.equal(storage.getItem(SIDEBAR_VISIBILITY_STORAGE_KEY), null);
});

test('resolveInitialPage falls back to the first visible main page or settings', () => {
  assert.equal(resolveInitialPage([]), 'browse');
  assert.equal(resolveInitialPage(['browse']), 'feed');
  const allMain = SIDEBAR_MODULE_ITEMS.filter((item) => item.group === 'main').map((item) => item.id);
  assert.equal(resolveInitialPage(allMain), 'settings');
  assert.equal(writeHiddenSidebarItems(['browse', 'theme'], memoryStorage()).size, 2);
});

test('pure watch mode hides feed, immersive and account without mutating custom sidebar preferences', () => {
  const storage = memoryStorage();
  assert.equal(readPureWatchMode(storage), false);
  writeHiddenSidebarItems(['manager'], storage);

  assert.equal(writePureWatchMode(true, storage), true);
  assert.equal(readPureWatchMode(storage), true);

  const effective = getEffectiveHiddenSidebarItems(readHiddenSidebarItems(storage), true);
  for (const id of PURE_WATCH_HIDDEN_IDS) {
    assert.equal(effective.has(id), true);
    assert.equal(isPureWatchHiddenPage(id), true);
  }
  assert.equal(effective.has('manager'), true);
  assert.equal(isPureWatchHiddenPage('browse'), false);

  assert.equal(writePureWatchMode(false, storage), false);
  const restored = getEffectiveHiddenSidebarItems(readHiddenSidebarItems(storage), false);
  assert.deepEqual([...restored], ['manager']);
});

test('DIY module registry defines 5 core base modules, 17 optional modules in 4 groups, and 4 scene presets', () => {
  assert.equal(CORE_BASE_MODULES.length, 5);
  assert.equal(MODULE_GROUPS.length, 4);
  assert.equal(APP_MODULES.length, 17);
  assert.equal(MODULE_PRESETS.length, 4);
  assert.deepEqual(MODULE_PRESETS.map((p) => p.id), ['full', 'minimal_watch', 'downloader', 'desk_stealth']);

  for (const preset of MODULE_PRESETS) {
    assert.equal(resolvePresetFromDisabled(preset.disabled), preset.id);
    assert.deepEqual(normalizeDisabledModules(getPresetDisabledModules(preset.id)), [...preset.disabled]);
  }
  assert.equal(resolvePresetFromDisabled(['dlna_cast']), 'custom');
  assert.deepEqual(normalizeDisabledModules(['dlna_cast', 'core_settings', 'unknown', 'dlna_cast']), ['dlna_cast']);
});

test('module route guard blocks disabled pages but never locks out settings or core player playback', () => {
  const minimal = getPresetDisabledModules('minimal_watch');
  assert.equal(isPageBlockedByModules('account', minimal), true);
  assert.equal(isPageBlockedByModules('manager', minimal), true);
  assert.equal(isPageBlockedByModules('immersive', minimal), true);
  assert.equal(isPageBlockedByModules('browse', minimal), false);
  assert.equal(isPageBlockedByModules('settings', minimal), false);

  // Even if my_library_nav is disabled (hides sidebar link), core player page remains reachable for on-demand playback
  const allDisabled = APP_MODULES.map((m) => m.id);
  assert.equal(isPageBlockedByModules('player', allDisabled), false);
  assert.equal(isPageBlockedByModules('settings', allDisabled), false);
  const hidden = disabledModulesToHiddenSidebarItems(allDisabled);
  assert.equal(hidden.has('player'), true);
  assert.equal(resolveInitialPage(hidden), 'settings');
});

test('legacy localStorage hidden items and pure_watch_mode migrate cleanly to disabled_modules mirror', () => {
  const storage = memoryStorage();
  writeHiddenSidebarItems(['feed', 'manager', 'update'], storage);
  writePureWatchMode(true, storage);

  const migrated = migrateLegacyToDisabledModules({
    legacyHiddenSidebar: readHiddenSidebarItems(storage),
    pureWatchMode: readPureWatchMode(storage),
  });
  assert.ok(migrated.includes('hot_feed'));
  assert.ok(migrated.includes('download_suite'));
  assert.ok(migrated.includes('updates_announcements'));
  assert.ok(migrated.includes('immersive_feed'));
  assert.ok(migrated.includes('hongguo_account'));
  assert.ok(migrated.includes('danmaku_community'));

  // readDisabledModulesMirror reads migrated fallback before explicit write
  assert.deepEqual(readDisabledModulesMirror(storage), migrated);

  writeDisabledModulesMirror(['dlna_cast'], 'custom', storage);
  assert.deepEqual(readDisabledModulesMirror(storage), ['dlna_cast']);
});

test('sidebar quick tool item keeps playback-settings id for compatibility with Module Center label', () => {
  const quickItem = SIDEBAR_MODULE_ITEMS.find((item) => item.id === 'playback-settings');
  assert.ok(quickItem);
  assert.equal(quickItem.label, '模块中心');
  assert.equal(quickItem.group, 'tools');

  const hidden = disabledModulesToHiddenSidebarItems(['sidebar_quick_tools']);
  assert.equal(hidden.has('playback-settings'), true);
});
