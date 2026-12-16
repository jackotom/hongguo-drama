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

export function filterOfficialFavorites(rows, { folder = 'all', query = '' } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  const folderId = String(folder || '').startsWith('folder:') ? String(folder).slice(7) : '';
  return (rows || []).filter(row => {
    const folderNames = favoriteFolderNames(row);
    const folderOk = folder === 'all'
      || (folder === 'unfiled'
        ? !folderNames.length
        : folderId
          ? (Array.isArray(row?.folderIds) ? row.folderIds : []).some(id => String(id) === folderId)
          : folderNames.includes(folder));
    return folderOk && (!needle || `${row.series_title || ''} ${row.intro || ''}`.toLowerCase().includes(needle));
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
