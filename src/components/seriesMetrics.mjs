/**
 * 剧集指标（集数、评分、热度、收藏数、播放次数）统一格式化与安全合并工具。
 * 供发现短剧、新剧、搜索、热播推荐、摇一摇、详情抽屉与各类列表复用。
 */

function parsePositiveNumber(value) {
  if (value === null || value === undefined || value === '') return 0;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function formatCompactCountZh(value) {
  const num = parsePositiveNumber(value);
  if (!num) return '';
  if (num >= 1e8) return `${(num / 1e8).toFixed(1).replace(/\.0$/, '')}亿`;
  if (num >= 1e4) return `${(num / 1e4).toFixed(1).replace(/\.0$/, '')}万`;
  return String(Math.round(num));
}

export function formatRatingText(rating) {
  if (rating === null || rating === undefined || rating === '') return '';
  const match = String(rating).trim().match(/^(\d+(?:\.\d+)?)\s*分?$/);
  if (!match) return '';
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0 || num > 10) return '';
  return `${num.toFixed(1)}分`;
}

export function formatRatingCountText(count) {
  const compact = formatCompactCountZh(count);
  return compact ? `${compact}人评分` : '';
}

export function formatHeatText(item) {
  if (!item || typeof item !== 'object') return '';
  const direct = typeof item.heat === 'string' ? item.heat.trim() : '';
  return direct || '';
}

export function formatFavoriteText(count) {
  const compact = formatCompactCountZh(count);
  return compact ? `${compact}收藏` : '';
}

export function formatPlayCountText(count) {
  const compact = formatCompactCountZh(count);
  return compact ? `${compact}播放` : '';
}

export function formatLikeCountText(count) {
  const compact = formatCompactCountZh(count);
  return compact ? `${compact}赞` : '';
}

export function formatEpisodeText(item) {
  if (!item || typeof item !== 'object') return '';
  const label = typeof item.episode_label === 'string' ? item.episode_label.trim() : '';
  if (label) return label;
  const count = parsePositiveNumber(item.episode_count || item.total);
  return count ? `共${Math.round(count)}集` : '';
}

export function mergeSeriesMetrics(base = {}, incoming = {}) {
  const left = base && typeof base === 'object' ? base : {};
  const right = incoming && typeof incoming === 'object' ? incoming : {};
  const merged = { ...left, ...right };

  const numericKeys = ['rating', 'rating_count', 'favorite_count', 'play_count', 'like_count', 'episode_count'];
  for (const key of numericKeys) {
    const nextVal = parsePositiveNumber(right[key]);
    const prevVal = parsePositiveNumber(left[key]);
    if (key === 'rating') {
      if (nextVal > 0 && nextVal <= 10) merged[key] = Math.round(nextVal * 10) / 10;
      else if (prevVal > 0 && prevVal <= 10) merged[key] = Math.round(prevVal * 10) / 10;
    } else if (nextVal > 0) {
      merged[key] = Math.round(nextVal);
    } else if (prevVal > 0) {
      merged[key] = Math.round(prevVal);
    }
  }

  for (const key of ['heat', 'episode_label', 'description', 'rank_label', 'reservation_text', 'schedule_text', 'expect_text', 'season_badge']) {
    const nextText = typeof right[key] === 'string' ? right[key].trim() : '';
    const prevText = typeof left[key] === 'string' ? left[key].trim() : '';
    if (nextText) merged[key] = nextText;
    else if (prevText) merged[key] = prevText;
  }

  const nextTags = Array.isArray(right.tags) ? right.tags.filter(item => typeof item === 'string' && item.trim()) : [];
  const prevTags = Array.isArray(left.tags) ? left.tags.filter(item => typeof item === 'string' && item.trim()) : [];
  if (nextTags.length) merged.tags = nextTags;
  else if (prevTags.length) merged.tags = prevTags;

  return merged;
}

/**
 * 将详情弹窗获取到的公开指标（评分、评分人数、热度、收藏/播放/点赞/集数）回填到列表卡片，
 * 保证列表卡片与详情弹窗展示一致，且不改动卡片标题、封面等结构字段。
 */
export function patchCardPublicMetrics(card, pub) {
  if (!card || typeof card !== 'object' || !pub || typeof pub !== 'object') return card;
  const patch = {};
  const rating = parsePositiveNumber(pub.rating);
  if (rating > 0 && rating <= 10) {
    const rounded = Math.round(rating * 10) / 10;
    if (card.rating !== rounded) patch.rating = rounded;
  }
  for (const key of ['rating_count', 'favorite_count', 'play_count', 'like_count', 'episode_count']) {
    const nextVal = parsePositiveNumber(pub[key]);
    if (nextVal > 0) {
      const rounded = Math.round(nextVal);
      if (card[key] !== rounded) patch[key] = rounded;
    }
  }
  const heat = typeof pub.heat === 'string' ? pub.heat.trim() : '';
  if (heat && card.heat !== heat) patch.heat = heat;
  return Object.keys(patch).length ? { ...card, ...patch } : card;
}
