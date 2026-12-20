import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIDEBAR_MODULE_ITEMS,
  SIDEBAR_VISIBILITY_STORAGE_KEY,
  PURE_WATCH_HIDDEN_IDS,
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
