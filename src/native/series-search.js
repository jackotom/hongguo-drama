const { seasonTitle, sourceOf, findSequels, findPrequels, findSeriesSeasons } = require('./watch-history');

const normalizeTitle = title => String(title || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

function matchScore(title, keywordNorm, baseNorm) {
  if (!keywordNorm) return 2;
  const titleNorm = normalizeTitle(title);
  if (!titleNorm) return 2;
  if (titleNorm === keywordNorm) return 0;
  if (titleNorm.includes(keywordNorm)) return 1;
  if (baseNorm && baseNorm.length >= 2) {
    const parsed = seasonTitle(title);
    const titleBaseNorm = normalizeTitle(parsed.base);
    if (titleBaseNorm === baseNorm || titleNorm.includes(baseNorm)
      || (titleBaseNorm && baseNorm.includes(titleBaseNorm) && titleBaseNorm.length >= 2)) {
      return 1;
    }
  }
  return 2;
}

function seasonNumberOf(item) {
  const title = String(item?.series_title || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const parsed = seasonTitle(title);
  if (parsed.invalid) return 1;
  if (parsed.explicit) return parsed.season;
  const trailing = title.match(/^(.*[^\da-z])(\d{1,2})$/i);
  if (trailing && trailing[1].length >= 2) {
    const num = Number(trailing[2]);
    if (Number.isSafeInteger(num) && num >= 2 && num <= 30) return num;
  }
  return parsed.season;
}

function rankedUnique(results, keyword, familyById = new Map()) {
  const keywordNorm = normalizeTitle(keyword);
  const parsedKeyword = seasonTitle(keyword);
  const baseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  const deduped = [];
  const byId = new Map();
  for (const item of results) {
    if (!item?.series_id || !item.series_title) continue;
    const id = String(item.series_id);
    const existing = byId.get(id);
    if (existing) {
      if (!existing.cover && item.cover) existing.cover = item.cover;
      if (!existing.episode_count && item.episode_count) existing.episode_count = item.episode_count;
      if (!existing.rating && item.rating) existing.rating = item.rating;
      if (!existing.heat && item.heat) existing.heat = item.heat;
      if (!existing.description && item.description) existing.description = item.description;
      if ((!existing.tags || !existing.tags.length) && Array.isArray(item.tags) && item.tags.length) existing.tags = item.tags;
      if (item.same_series) existing.same_series = true;
      continue;
    }
    const copy = { ...item, series_id: id };
    byId.set(id, copy);
    deduped.push(copy);
  }

  const familyStats = new Map();
  deduped.forEach((item, index) => {
    const id = item.series_id;
    const itemScore = matchScore(item.series_title, keywordNorm, baseNorm);
    const familyId = familyById.get(id) || '';
    if (familyId) {
      const current = familyStats.get(familyId) || { score: 2, firstIndex: index, count: 0 };
      current.score = Math.min(current.score, itemScore);
      current.firstIndex = Math.min(current.firstIndex, index);
      current.count += 1;
      familyStats.set(familyId, current);
    }
  });

  const decorated = deduped.map((item, index) => {
    const id = item.series_id;
    const itemScore = matchScore(item.series_title, keywordNorm, baseNorm);
    const familyId = familyById.get(id) || '';
    const stats = familyId ? familyStats.get(familyId) : null;
    const inMultiSeasonFamily = Boolean(stats && stats.count > 1);
    const groupScore = inMultiSeasonFamily ? stats.score : itemScore;
    const groupOrder = inMultiSeasonFamily ? stats.firstIndex : index;
    const seasonNum = seasonNumberOf(item);
    const enriched = inMultiSeasonFamily
      ? {
          ...item,
          same_series: true,
          series_family_id: familyId,
          season_number: seasonNum,
          season_count: stats.count,
          series_group_relevance: groupScore,
        }
      : item;
    return {
      item: enriched,
      index,
      familyId: inMultiSeasonFamily ? familyId : `single:${id}`,
      groupScore,
      groupOrder,
      seasonNum,
    };
  });

  decorated.sort((left, right) => {
    if (left.groupScore !== right.groupScore) return left.groupScore - right.groupScore;
    if (left.familyId === right.familyId) {
      if (left.seasonNum !== right.seasonNum) return left.seasonNum - right.seasonNum;
      return left.index - right.index;
    }
    if (left.groupOrder !== right.groupOrder) return left.groupOrder - right.groupOrder;
    return left.index - right.index;
  });

  return decorated.map(entry => entry.item);
}

function seasonQueries(base, season, unit = '季') {
  if (!base || !Number.isInteger(season) || season < 1 || season > 99) return [];
  const digits = '零一二三四五六七八九';
  const chinese = season < 10 ? digits[season] : `${season < 20 ? '' : digits[Math.floor(season / 10)]}十${season % 10 ? digits[season % 10] : ''}`;
  const suffix = unit === '部' ? '部' : '季';
  return [`${base}第${chinese}${suffix}`, `${base}第${season}${suffix}`];
}

function pickExpansionSeeds(results, keyword, limit = 5) {
  const keywordNorm = normalizeTitle(keyword);
  const parsedKeyword = seasonTitle(keyword);
  const baseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  const scored = results
    .filter(item => item?.series_id && item.series_title && sourceOf(String(item.series_id)) === 'hongguo')
    .map((item, index) => ({
      item,
      index,
      score: matchScore(item.series_title, keywordNorm, baseNorm),
      baseKey: seasonTitle(item.series_title).base || normalizeTitle(item.series_title),
    }))
    .sort((left, right) => (left.score - right.score) || (left.index - right.index));

  const relevant = scored.filter(entry => entry.score <= 1);
  const pool = relevant.length ? relevant : scored.slice(0, 1);
  const primary = [];
  const secondary = [];
  const seenIds = new Set();
  const seenBases = new Set();

  for (const entry of pool) {
    const id = String(entry.item.series_id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (!seenBases.has(entry.baseKey) && primary.length < 3) {
      seenBases.add(entry.baseKey);
      primary.push(entry.item);
    } else if (primary.length + secondary.length < limit) {
      secondary.push(entry.item);
    }
    if (primary.length + secondary.length >= limit) break;
  }
  return { primary, secondary };
}

async function expandResultSeasons(primaryResults, keyword, expandSeasons, deadline) {
  const familyById = new Map();
  const expandedItems = [];
  let expandedCount = 0;
  if (typeof expandSeasons !== 'function' || !primaryResults.length) {
    return { familyById, expandedItems, expandedCount };
  }
  const { primary, secondary } = pickExpansionSeeds(primaryResults, keyword, 5);
  if (!primary.length) return { familyById, expandedItems, expandedCount };

  const expandBudget = deadline ? Math.min(deadline, Date.now() + 5000) : Date.now() + 5000;
  if (expandBudget - Date.now() < 400) return { familyById, expandedItems, expandedCount };

  const coveredIds = new Set();
  const registerFamily = (seedId, siblings) => {
    if (!siblings.length) return;
    const memberIds = [seedId, ...siblings.map(item => String(item.series_id))];
    const existingFamily = memberIds.map(id => familyById.get(id)).find(Boolean) || seedId;
    for (const memberId of memberIds) {
      familyById.set(memberId, existingFamily);
      coveredIds.add(memberId);
    }
    expandedItems.push(...siblings);
    expandedCount += 1;
  };

  const runBatch = async batch => {
    const settled = await Promise.allSettled(
      batch.map(seed => expandSeasons(String(seed.series_id), { deadline: expandBudget }))
    );
    batch.forEach((seed, idx) => {
      const outcome = settled[idx];
      if (outcome.status !== 'fulfilled') return;
      const response = outcome.value;
      const siblings = Array.isArray(response?.results) ? response.results.filter(item => item?.series_id && item.series_title) : [];
      if (siblings.length) registerFamily(String(seed.series_id), siblings);
    });
  };

  await runBatch(primary);
  const remaining = secondary.filter(seed => !coveredIds.has(String(seed.series_id)));
  if (remaining.length && expandBudget - Date.now() >= 400) {
    await runBatch(remaining);
  }
  return { familyById, expandedItems, expandedCount };
}

// One primary search plus official series-season expansion (falling back to at most two season queries).
async function searchSeries(keyword, search, knownSeries = [], { afterSeason = 1, beforeSeason = 0, seasonUnit = '季', deadline = 0, expandSeasons = null } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw || kw.length > 200) return { success: false, results: [], error: '请输入 1 至 200 字的搜索词' };
  const primary = await search(kw, { fuzzy: true, deadline });
  if (!primary?.success) return primary || { success: false, results: [], error: '搜索暂不可用' };
  const results = [...(primary.results || [])], parsed = seasonTitle(kw);
  const { familyById, expandedItems, expandedCount } = await expandResultSeasons(results, kw, expandSeasons, deadline);
  if (expandedItems.length) results.push(...expandedItems);

  let queries = [];
  if (expandedCount === 0 && parsed.base && !parsed.invalid && parsed.season <= 99) {
    if (parsed.explicit) {
      if (!results.some(item => normalizeTitle(item.series_title) === normalizeTitle(kw))) queries = [parsed.base];
    } else {
      const seasons = [...results, ...knownSeries].map(item => seasonTitle(item.series_title)).filter(item => item.base === parsed.base && !item.invalid);
      if (seasons.length) {
        const knownSeasons = new Set(seasons.map(item => item.season));
        if (beforeSeason > 1) {
          let prevSeason = Math.min(99, beforeSeason - 1);
          while (prevSeason >= 1 && knownSeasons.has(prevSeason)) prevSeason--;
          queries = seasonQueries(parsed.base, prevSeason, seasonUnit);
        } else {
          let nextSeason = afterSeason + 1;
          while (nextSeason <= 99 && knownSeasons.has(nextSeason)) nextSeason++;
          queries = nextSeason >= 2 ? seasonQueries(parsed.base, nextSeason, seasonUnit) : [];
        }
      }
    }
  }
  const errors = [];
  for (const query of queries) {
    if (deadline && Date.now() >= deadline) { errors.push('搜索时间预算已用完'); break; }
    try {
      const response = await search(query, { fuzzy: false, deadline });
      if (!response?.success) throw new Error(response?.error || '来源未返回结果');
      results.push(...(response.results || []));
    } catch (error) { errors.push(error.message); }
  }
  const supplementError = errors.length ? `补充搜索未完成：${[...new Set(errors)].join('；')}` : '';
  const partialErrors = [primary.error, supplementError].filter(Boolean);
  return { ...primary, results: rankedUnique(results, kw, familyById), ...(partialErrors.length ? { partial: true, error: partialErrors.join('；') } : {}) };
}

function buildOfficialSeasonResults(series, candidates, direction) {
  const currentId = String(series?.series_id || '');
  const currentSeason = seasonNumberOf(series);
  const seen = new Set();
  const merged = [];
  for (const item of [series, ...(candidates || [])]) {
    const id = String(item?.series_id || '');
    const title = String(item?.series_title || '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const season = seasonNumberOf({ series_title: title });
    merged.push({
      series_id: id,
      series_title: title,
      season,
      current: id === currentId,
      cover: item.cover || '',
      episode_count: Number(item.episode_count || item.total || 0) || 0,
    });
  }
  if (direction === 'all') {
    return merged
      .sort((left, right) => (left.season - right.season) || (left.current === right.current ? 0 : left.current ? -1 : 1))
      .slice(0, 50);
  }
  if (direction === 'prev') {
    return merged
      .filter(item => !item.current && item.season < currentSeason)
      .sort((left, right) => right.season - left.season)
      .slice(0, 10)
      .map(item => ({ series_id: item.series_id, series_title: item.series_title }));
  }
  return merged
    .filter(item => !item.current && item.season > currentSeason)
    .sort((left, right) => left.season - right.season)
    .slice(0, 10)
    .map(item => ({ series_id: item.series_id, series_title: item.series_title }));
}

async function findSeriesSequels(series, localCandidates, search, { localOnly = false, direction = 'next', deadline = 0, expandSeasons = null } = {}) {
  const isAll = direction === 'all';
  const isPrev = direction === 'prev';
  const parsed = seasonTitle(series?.series_title), source = sourceOf(String(series?.series_id || ''));
  if (!source) return { success: false, results: [], error: `此来源暂不支持${isAll ? '查找同系列多季' : isPrev ? '查找上一季' : '查找下一季'}，请按完整剧名搜索。` };
  if (!parsed.base || parsed.invalid || parsed.season > 99) return { success: false, results: [], error: '剧名或季数无法识别，请按完整剧名搜索。' };
  const effectiveSeason = typeof expandSeasons === 'function' ? seasonNumberOf(series) : parsed.season;
  if (isPrev && effectiveSeason <= 1) return { success: true, results: [], candidates: [], atFirstSeason: true };
  const match = candidates => (isAll ? findSeriesSeasons(series, candidates) : isPrev ? findPrequels(series, candidates) : findSequels(series, candidates));
  const local = match(localCandidates);
  if (localOnly) return { success: true, results: local, candidates: local };

  if (source === 'hongguo' && typeof expandSeasons === 'function') {
    try {
      const expanded = await expandSeasons(String(series.series_id), { deadline });
      if (expanded?.success && Array.isArray(expanded.results) && expanded.results.length) {
        const candidates = [...local, ...expanded.results];
        const results = buildOfficialSeasonResults(series, candidates, direction);
        return { success: true, results, candidates };
      }
    } catch (_) {
      // Fall back to keyword search below.
    }
  }

  const seasonUnit = /部[）)]?$/.test(String(series?.series_title || '').trim()) ? '部' : '季';
  try {
    const searchOptions = isPrev
      ? { beforeSeason: parsed.season, seasonUnit, deadline }
      : { afterSeason: parsed.season, seasonUnit, deadline };
    const response = await searchSeries(parsed.base, search, [series, ...local], searchOptions);
    if (!response?.success) throw new Error(response?.error || '来源搜索失败');
    // Keep the unfiltered candidates so lower seasons in the same family can reuse one search.
    const candidates = [...local, ...(response.results || [])];
    return { success: true, results: match(candidates), candidates, ...(response.partial ? { partial: true, error: response.error } : {}) };
  } catch (error) {
    return { success: local.length > 0, results: local, candidates: local, partial: true, error: `联网查找未完成：${error.message}${local.length ? '；已保留本机候选。' : '；可稍后重试。'}` };
  }
}

module.exports = { searchSeries, findSeriesSequels };
