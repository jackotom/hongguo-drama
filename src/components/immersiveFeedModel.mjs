export const IMMERSIVE_TABS = [
  ['follow', '关注'],
  ['ranking', '排行榜'],
  ['hot-drama', '推荐'],
  ['new-drama', '新剧'],
  ['comic-drama', '漫剧'],
  ['real-drama', '真人剧'],
  ['guess', '猜你喜欢'],
];

export function normalizeImmersiveItems(items) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).filter(item => {
    const id = String(item?.series_id || '');
    if (!/^\d{6,30}$/.test(id) || typeof item.series_title !== 'string'
      || !item.series_title.trim() || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).map(item => ({ ...item, series_id: String(item.series_id), series_title: item.series_title.trim() }));
}

export function filterHiddenItems(items, hiddenIds) {
  const hidden = hiddenIds instanceof Set ? hiddenIds : new Set(hiddenIds || []);
  return (Array.isArray(items) ? items : []).filter(item => !hidden.has(String(item?.series_id || '')));
}

export function stepFeedIndex(index, length, delta) {
  if (!Number.isSafeInteger(length) || length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, Number(index || 0) + Number(delta || 0)));
}

export function wheelFeedAction({ now, deltaY, lastEventAt = 0, lastNavigationAt = 0, locked = false }) {
  const lockedAfterGap = now - lastEventAt >= 180 ? false : locked;
  if (Math.abs(deltaY) < 12) {
    return { navigate: false, preventDefault: false, lastEventAt: now, lastNavigationAt, locked: lockedAfterGap };
  }
  if (lockedAfterGap || now - lastNavigationAt < 550) {
    return { navigate: false, preventDefault: true, lastEventAt: now, lastNavigationAt, locked: lockedAfterGap };
  }
  return { navigate: true, preventDefault: true, lastEventAt: now, lastNavigationAt: now, locked: true };
}

export function randomFeedIndex(length, current = 0, random = Math.random) {
  if (!Number.isSafeInteger(length) || length <= 0) return -1;
  if (length === 1) return 0;
  const offset = 1 + Math.min(length - 2, Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * (length - 1)));
  return (Number(current || 0) + offset) % length;
}

export function selectFeedBatch(items, { size = 25, previousIds = [], random = Math.random } = {}) {
  const source = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Math.min(source.length, Number(size) || 1));
  const previous = new Set(previousIds.map(value => String(value)));
  const shuffled = source.map(item => ({ item, order: random() })).sort((a, b) => a.order - b.order).map(entry => entry.item);
  const fresh = shuffled.filter(item => !previous.has(String(item?.series_id || '')));
  const selected = fresh.slice(0, limit);
  if (selected.length < limit) {
    const selectedIds = new Set(selected.map(item => String(item?.series_id || '')));
    selected.push(...shuffled.filter(item => !selectedIds.has(String(item?.series_id || ''))).slice(0, limit - selected.length));
  }
  return selected;
}

export function officialShareUrl(seriesId) {
  return `https://hongguoduanju.com/detail?series_id=${encodeURIComponent(String(seriesId || ''))}`;
}
