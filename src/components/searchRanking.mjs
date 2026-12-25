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
  return (Array.isArray(results) ? results : []).filter(item => {
    const key = `${item?.source}:${item?.series_id}`;
    if (!item?.series_id || !item?.series_title || seen.has(key)) return false;
    seen.add(key); return true;
  }).map(item => {
    const title = normalizeSearchText(item.series_title);
    const description = normalizeSearchText(item.series_intro || item.description || '');
    const titleMatch = !!query && title.includes(query);
    // App 上新补搜支持“用户多打了季数/后缀”的反向匹配；同系列展开的其他季同样算标题命中，
    // 不能因为搜了某一季或标题比搜索词短就被排到“其他结果”里。
    const reverseMatch = item.new_release === true && title.length >= 2 && !!query && query.includes(title);
    const sameSeriesMatch = item.same_series === true;
    const contentMatch = !!query && description.includes(query);
    const relevance = title === query ? 0 : titleMatch || reverseMatch || sameSeriesMatch ? 1 : contentMatch ? 2 : 3;
    const sortRank = typeof item.series_group_relevance === 'number' ? item.series_group_relevance : relevance;
    return { ...item, contentMatch, relevance, _sortRank: sortRank };
  }).sort((left, right) => left._sortRank - right._sortRank || (left.fuzzy === right.fuzzy ? 0 : left.fuzzy ? -1 : 1))
    .map(({ _sortRank, ...rest }) => rest);
}
