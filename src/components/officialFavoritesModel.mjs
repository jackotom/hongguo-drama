const CHINESE_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function englishTitle(value) {
  return String(value || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export function favoriteSeasonTitle(title) {
  const text = englishTitle(title);
  const match = text.match(/^(.*?)(?:(?:第)?([一二三四五六七八九十百零两\d]+)[季部]|[（(](?:第)?([一二三四五六七八九十百零两\d]+)(?:[季部])?[）)]|season(\d+))$/i);
  if (!match) return { base: text, season: 1, explicit: false };
  const value = match[2] || match[3] || match[4];
  let season = Number(value);
  if (!Number.isFinite(season)) {
    let total = 0;
    let digit = 0;
    for (const char of value) {
      if (char === '十' || char === '百') {
        total += (digit || 1) * (char === '十' ? 10 : 100);
        digit = 0;
      } else digit = CHINESE_DIGITS[char] || 0;
    }
    season = /[十百]/.test(value) ? total + digit : Number([...value].map(char => CHINESE_DIGITS[char]).join(''));
  }
  if (match[3] && season > 99) return { base: text, season: 1, explicit: false };
  if (!Number.isSafeInteger(season) || season < 1) return { base: text, season: 1, explicit: false, invalid: true };
  return { base: match[1], season, explicit: true };
}

export function favoriteFolderNames(row) {
  const names = Array.isArray(row?.folderNames) ? row.folderNames : [];
  return names.length ? names : (row?.folderName ? [row.folderName] : []);
}

export function filterOfficialFavorites(rows, { folder = 'all', query = '', matcher = null } = {}) {
  const rawQuery = String(query || '').trim();
  const needle = rawQuery.toLowerCase();
  const folderId = String(folder || '').startsWith('folder:') ? String(folder).slice(7) : '';
  return (rows || []).filter(row => {
    const folderNames = favoriteFolderNames(row);
    const folderOk = folder === 'all'
      || (folder === 'unfiled'
        ? !folderNames.length
        : folderId
          ? (Array.isArray(row?.folderIds) ? row.folderIds : []).some(id => String(id) === folderId)
          : folderNames.includes(folder));
    if (!folderOk) return false;
    if (!rawQuery) return true;
    const hay = `${row.series_title || ''} ${row.intro || ''}`;
    return typeof matcher === 'function' ? Boolean(matcher(hay, rawQuery)) : hay.toLowerCase().includes(needle);
  });
}

export function sortOfficialFavorites(rows, mode = 'recent') {
  const byTitle = (a, b) => String(a.series_title || '').localeCompare(String(b.series_title || ''), 'zh-CN');
  const copy = [...(rows || [])];
  if (mode === 'title') return copy.sort(byTitle);
  if (mode === 'folder') {
    return copy.sort((a, b) => {
      const left = favoriteFolderNames(a)[0] || '~';
      const right = favoriteFolderNames(b)[0] || '~';
      return left.localeCompare(right, 'zh-CN') || byTitle(a, b);
    });
  }
  if (mode === 'episodes') return copy.sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0) || byTitle(a, b));
  return copy.sort((a, b) => (Number(b.collectedAt) || 0) - (Number(a.collectedAt) || 0) || byTitle(a, b));
}

export function groupFavoriteSeasons(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const parsed = favoriteSeasonTitle(row.series_title);
    const key = parsed.invalid ? String(row.series_id) : parsed.base || String(row.series_id);
    const group = groups.get(key) || { key, title: parsed.base || row.series_title, items: [] };
    group.items.push({ ...row, season: parsed.season, seasonExplicit: parsed.explicit });
    groups.set(key, group);
  }
  return [...groups.values()].map(group => ({
    ...group,
    items: group.items.sort((a, b) => b.season - a.season || (Number(b.collectedAt) || 0) - (Number(a.collectedAt) || 0)),
  }));
}

/**
 * 将单个收藏夹按需补拉回来的条目合并进当前官方收藏列表。
 * 若该收藏夹已完整拉取（complete=true），先移除该收藏夹的旧成员归属，再按 series_id 合并去重。
 */
export function mergeFolderFavorites(existingRows, incomingRows, folder, { complete = true } = {}) {
  const targetFolderId = String(folder?.folder_id || '');
  const targetFolderName = String(folder?.folder_name || '');
  const merged = [];
  const byId = new Map();

  const cloneRow = row => ({
    ...row,
    folderMemberships: Array.isArray(row.folderMemberships) ? row.folderMemberships.map(item => ({ ...item })) : [],
    folderIds: Array.isArray(row.folderIds) ? [...row.folderIds] : (row.folderId ? [String(row.folderId)] : []),
    folderNames: Array.isArray(row.folderNames) ? [...row.folderNames] : (row.folderName ? [String(row.folderName)] : []),
  });

  for (const rawRow of existingRows || []) {
    const row = cloneRow(rawRow);
    if (complete && targetFolderId) {
      row.folderMemberships = row.folderMemberships.filter(item => String(item.folderId) !== targetFolderId);
      const removedIdx = row.folderIds.map(String).indexOf(targetFolderId);
      if (removedIdx >= 0) {
        row.folderIds = row.folderIds.filter(id => String(id) !== targetFolderId);
        if (row.folderMemberships.length) {
          row.folderNames = [...new Set(row.folderMemberships.map(item => item.folderName).filter(Boolean))];
        } else if (targetFolderName) {
          row.folderNames = row.folderNames.filter(name => name !== targetFolderName);
        } else {
          row.folderNames = row.folderNames.filter((_, index) => index !== removedIdx);
        }
      }
      row.folderId = row.folderIds[0] || '';
      row.folderName = row.folderNames[0] || '';
      if (!row.onShelf && row.folderIds.length === 0) continue;
    }
    byId.set(String(row.series_id), row);
    merged.push(row);
  }

  for (const rawRow of incomingRows || []) {
    const row = cloneRow(rawRow);
    const key = String(row.series_id || '');
    if (!key) continue;
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, row);
      merged.push(row);
      continue;
    }
    if (!existing.folderName && row.folderName) {
      existing.folderName = row.folderName;
      existing.folderId = row.folderId;
    }
    for (const id of row.folderIds) if (id && !existing.folderIds.includes(id)) existing.folderIds.push(id);
    for (const name of row.folderNames) if (name && !existing.folderNames.includes(name)) existing.folderNames.push(name);
    for (const membership of row.folderMemberships) {
      if (!existing.folderMemberships.some(item => (
        String(item.folderId) === String(membership.folderId) && String(item.itemId) === String(membership.itemId)
      ))) existing.folderMemberships.push({ ...membership });
    }
    if (!existing.itemId && row.itemId) existing.itemId = row.itemId;
    if (!existing.cover && row.cover) existing.cover = row.cover;
    if (!existing.intro && row.intro) existing.intro = row.intro;
    if (!existing.total && row.total) existing.total = row.total;
    if (!existing.collectedAt && row.collectedAt) existing.collectedAt = row.collectedAt;
    if (row.onShelf) existing.onShelf = true;
  }

  return merged;
}
