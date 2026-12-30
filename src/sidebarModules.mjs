export const SIDEBAR_VISIBILITY_STORAGE_KEY = 'hongguo:hidden-sidebar-items:v1';
export const SIDEBAR_VISIBILITY_EVENT = 'hongguo-sidebar-visibility-changed';
export const PURE_WATCH_MODE_STORAGE_KEY = 'hongguo:pure-watch-mode:v1';
export const PURE_WATCH_HIDDEN_IDS = Object.freeze(['feed', 'immersive', 'account']);
const PURE_WATCH_HIDDEN_SET = new Set(PURE_WATCH_HIDDEN_IDS);

export const SIDEBAR_MODULE_ITEMS = [
  { id: 'browse', label: '发现短剧', group: 'main' },
  { id: 'feed', label: '热播推荐', group: 'main' },
  { id: 'new-dramas', label: '新剧查询', group: 'main' },
  { id: 'immersive', label: '沉浸刷剧', group: 'main' },
  { id: 'download', label: '搜索短剧', group: 'main' },
  { id: 'player', label: '我的剧库', group: 'main' },
  { id: 'history', label: '观看记录', group: 'main' },
  { id: 'manager', label: '下载管理', group: 'main' },
  { id: 'account', label: '红果账号', group: 'main' },
  { id: 'diagnostics', label: '播放诊断', group: 'main' },
  { id: 'collapse', label: '收起菜单', group: 'tools' },
  { id: 'playback-settings', label: '播放设置', group: 'tools' },
  { id: 'theme', label: '视觉风格', group: 'tools' },
  { id: 'update', label: '检查更新', group: 'tools' },
];

const VALID_IDS = new Set(SIDEBAR_MODULE_ITEMS.map((item) => item.id));
const MAIN_PAGE_IDS = SIDEBAR_MODULE_ITEMS.filter((item) => item.group === 'main').map((item) => item.id);

function getStorage(storage) {
  if (storage) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function sanitizeHiddenSidebarItems(value) {
  const result = new Set();
  if (!value) return result;
  const list = value instanceof Set ? [...value] : Array.isArray(value) ? value : [];
  for (const item of list) {
    if (typeof item === 'string' && VALID_IDS.has(item)) result.add(item);
  }
  return result;
}

export function readHiddenSidebarItems(storage) {
  const store = getStorage(storage);
  if (!store) return new Set();
  try {
    const raw = store.getItem(SIDEBAR_VISIBILITY_STORAGE_KEY);
    if (!raw) return new Set();
    return sanitizeHiddenSidebarItems(JSON.parse(raw));
  } catch {
    return new Set();
  }
}

export function writeHiddenSidebarItems(hiddenIds, storage) {
  const next = sanitizeHiddenSidebarItems(hiddenIds);
  const store = getStorage(storage);
  if (store) {
    try {
      if (next.size === 0) store.removeItem(SIDEBAR_VISIBILITY_STORAGE_KEY);
      else store.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, JSON.stringify([...next]));
    } catch {}
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SIDEBAR_VISIBILITY_EVENT, { detail: [...next] }));
    }
  } catch {}
  return next;
}

export function toggleSidebarItemVisibility(id, storage) {
  const next = readHiddenSidebarItems(storage);
  if (!VALID_IDS.has(id)) return next;
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return writeHiddenSidebarItems(next, storage);
}

export function resetHiddenSidebarItems(storage) {
  return writeHiddenSidebarItems([], storage);
}

export function readPureWatchMode(storage) {
  const store = getStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(PURE_WATCH_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writePureWatchMode(enabled, storage) {
  const next = enabled === true;
  const store = getStorage(storage);
  if (store) {
    try {
      if (next) store.setItem(PURE_WATCH_MODE_STORAGE_KEY, '1');
      else store.removeItem(PURE_WATCH_MODE_STORAGE_KEY);
    } catch {}
  }
  return next;
}

export function isPureWatchHiddenPage(id) {
  return typeof id === 'string' && PURE_WATCH_HIDDEN_SET.has(id);
}

export function getEffectiveHiddenSidebarItems(hiddenIds, pureWatchMode = false) {
  const effective = sanitizeHiddenSidebarItems(hiddenIds);
  if (pureWatchMode === true) {
    for (const id of PURE_WATCH_HIDDEN_IDS) effective.add(id);
  }
  return effective;
}

export function resolveInitialPage(hiddenIds) {
  const hidden = sanitizeHiddenSidebarItems(hiddenIds);
  for (const id of MAIN_PAGE_IDS) {
    if (!hidden.has(id)) return id;
  }
  return 'settings';
}
