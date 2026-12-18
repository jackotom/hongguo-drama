import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIDEBAR_MODULE_ITEMS,
  SIDEBAR_VISIBILITY_STORAGE_KEY,
  readHiddenSidebarItems,
  writeHiddenSidebarItems,
  toggleSidebarItemVisibility,
  resetHiddenSidebarItems,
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
