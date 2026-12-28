/**
 * 搜索结果的标题归一化与相关性排序。
 * 全角/半角、空格和标点不影响匹配（例如“言出法随，诸天万界”与“言出法随 诸天万界”）。
 */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function formatSearchRating(value) {
  if (value == null || value === '') return '';
  const match = String(value).trim().match(/^(\d+(?:\.\d+)?)\s*分?$/);
  if (!match) return '';
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0 || num > 10) return '';
  return `${num.toFixed(1)}分`;
}

export function formatSearchHeat(item) {
  if (!item || typeof item !== 'object') return '';
  const direct = typeof item.heat === 'string' ? item.heat.trim() : '';
  if (direct) return direct;
  const likes = Number(item.like_count);
  if (Number.isFinite(likes) && likes > 0) {
    if (likes >= 1e8) return `${(likes / 1e8).toFixed(1).replace(/\.0$/, '')}亿赞`;
    if (likes >= 1e4) return `${(likes / 1e4).toFixed(1).replace(/\.0$/, '')}万赞`;
    return `${Math.round(likes)}赞`;
  }
  const favs = Number(item.favorite_count);
  if (Number.isFinite(favs) && favs > 0) {
    if (favs >= 1e8) return `${(favs / 1e8).toFixed(1).replace(/\.0$/, '')}亿收藏`;
    if (favs >= 1e4) return `${(favs / 1e4).toFixed(1).replace(/\.0$/, '')}万收藏`;
    return `${Math.round(favs)}收藏`;
  }
  return '';
}

export function rankSearchResults(results, keyword) {
  const query = normalizeSearchText(keyword), seen = new Set();
  const unique = (Array.isArray(results) ? results : []).filter(item => {
    const key = `${item?.source}:${item?.series_id}`;
    if (!item?.series_id || !item?.series_title || seen.has(key)) return false;
    seen.add(key); return true;
  });

  const baseEntries = unique.map((item, index) => {
    const title = normalizeSearchText(item.series_title);
    const description = normalizeSearchText(item.series_intro || item.description || '');
    const titleMatch = !!query && title.includes(query);
    const reverseMatch = item.new_release === true && title.length >= 2 && !!query && query.includes(title);
    const contentMatch = !!query && description.includes(query);
    const baseRelevance = title === query ? 0 : titleMatch || reverseMatch ? 1 : contentMatch ? 2 : 3;
    const familyKey = item.series_family_id ? `${item.source}:${item.series_family_id}` : '';
    return { item, index, title, titleMatch, reverseMatch, contentMatch, baseRelevance, familyKey };
  });

  const titleMatchBySource = new Map();
  const familyStats = new Map();
  for (const entry of baseEntries) {
    if (entry.baseRelevance <= 1) titleMatchBySource.set(entry.item.source, true);
    if (!entry.familyKey) continue;
    const current = familyStats.get(entry.familyKey) || { bestRelevance: 3, firstIndex: entry.index, fuzzy: false };
    current.bestRelevance = Math.min(current.bestRelevance, entry.baseRelevance);
    if (typeof entry.item.series_group_relevance === 'number' && entry.item.series_group_relevance <= 1) {
      current.bestRelevance = Math.min(current.bestRelevance, entry.item.series_group_relevance);
    }
    current.firstIndex = Math.min(current.firstIndex, entry.index);
    if (entry.item.fuzzy === true) current.fuzzy = true;
    familyStats.set(entry.familyKey, current);
  }

  return baseEntries.map(({ item, index, title, titleMatch, reverseMatch, contentMatch, baseRelevance, familyKey }) => {
    const family = familyKey ? familyStats.get(familyKey) : null;
    const hasExplicitGroupRank = typeof item.series_group_relevance === 'number';
    const explicitGroupRank = hasExplicitGroupRank && item.series_group_relevance <= 1
      ? item.series_group_relevance : null;
    // App 上新补搜支持“用户多打了季数/后缀”的反向匹配；已命中同系列的其他季同样算标题命中，
    // 但不将完全无关的多季剧误抬为标题命中。
    const sameSeriesMatch = family
      ? family.bestRelevance <= 1
      : item.same_series === true && (hasExplicitGroupRank ? explicitGroupRank !== null : titleMatchBySource.get(item.source) === true);
    const relevance = title === query ? 0 : titleMatch || reverseMatch || sameSeriesMatch ? 1 : contentMatch ? 2 : 3;
    const sortRank = family ? family.bestRelevance : explicitGroupRank !== null ? explicitGroupRank : relevance;
    const groupFuzzy = family ? family.fuzzy : item.fuzzy === true;
    const groupOrder = family ? family.firstIndex : index;
    const seasonNum = Number.isFinite(Number(item.season_number)) ? Number(item.season_number) : 0;
    return {
      ...item,
      contentMatch,
      relevance,
      _sortRank: sortRank,
      _groupFuzzy: groupFuzzy,
      _familyKey: familyKey,
      _groupOrder: groupOrder,
      _seasonNum: seasonNum,
      _index: index,
    };
  }).sort((left, right) => {
    if (left._sortRank !== right._sortRank) return left._sortRank - right._sortRank;
    if (left._groupFuzzy !== right._groupFuzzy) return left._groupFuzzy ? -1 : 1;
    if (left._familyKey && left._familyKey === right._familyKey) {
      if (left._seasonNum !== right._seasonNum) return left._seasonNum - right._seasonNum;
      return left._index - right._index;
    }
    if (left._groupOrder !== right._groupOrder) return left._groupOrder - right._groupOrder;
    return left._index - right._index;
  }).map(({ _sortRank, _groupFuzzy, _familyKey, _groupOrder, _seasonNum, _index, ...rest }) => rest);
}
