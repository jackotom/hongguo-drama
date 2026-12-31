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

function parseChineseSeasonNumeral(raw) {
  const digits = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^[二三四五六七八九]$/.test(raw)) return digits[raw];
  if (raw === '十') return 10;
  const tens = raw.match(/^([二三])?十([一二三四五六七八九])?$/);
  if (!tens) return null;
  const num = (tens[1] ? digits[tens[1]] : 1) * 10 + (tens[2] ? digits[tens[2]] : 0);
  return num >= 2 && num <= 30 ? num : null;
}

function parseTrailingBareSeason(rawTitle) {
  const text = String(rawTitle || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const parsed = seasonTitle(text);
  if (parsed.invalid || parsed.explicit) return null;
  const arabic = text.match(/^(.*[^\da-z])(\d{1,2})$/i);
  if (arabic) {
    const prefixNorm = normalizeTitle(arabic[1]);
    const num = Number(arabic[2]);
    if (prefixNorm.length >= 2 && Number.isSafeInteger(num) && num >= 2 && num <= 30) {
      return { prefixNorm, num };
    }
  }
  const chinese = text.match(/^(.*?)([二三四五六七八九十]{1,3})$/);
  if (chinese) {
    const prefixNorm = normalizeTitle(chinese[1]);
    const num = parseChineseSeasonNumeral(chinese[2]);
    if (prefixNorm.length >= 2 && num !== null) {
      return { prefixNorm, num };
    }
  }
  return null;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTrailingSeparators(value) {
  return String(value || '').replace(/[\s:：\-—·/_、,，]+$/u, '').trim();
}

function extractRawExplicitBase(title) {
  const normalized = String(title || '').normalize('NFKC').trim();
  const match = normalized.match(/^(.*?)\s*(?:(?:第)?[一二三四五六七八九十百零两\d]+[季部]|[（(](?:第)?[一二三四五六七八九十百零两\d]+(?:[季部])?[）)]|season\s*\d+)$/i);
  return match ? stripTrailingSeparators(match[1]) : '';
}

function extractRawTrailingBase(title) {
  const normalized = String(title || '').normalize('NFKC').trim();
  const arabic = normalized.match(/^(.*[^\da-z])\d{1,2}$/i);
  if (arabic) return stripTrailingSeparators(arabic[1]);
  const chinese = normalized.match(/^(.*?)[二三四五六七八九十]{1,3}$/);
  if (chinese) return stripTrailingSeparators(chinese[1]);
  return '';
}

function deriveUnnumberedSeasonLabel(title, familyBaseRaw) {
  const raw = String(title || '').trim();
  if (!raw) return '';
  let label = raw;
  const baseNorm = String(familyBaseRaw || '').normalize('NFKC').trim();
  if (baseNorm) {
    const pattern = baseNorm.split(/\s+/).filter(Boolean).map(escapeRegex).join('\\s*');
    if (pattern) {
      const nfkcRaw = raw.normalize('NFKC');
      const match = nfkcRaw.match(new RegExp(`^${pattern}`, 'i'));
      if (match) {
        const remainder = nfkcRaw.slice(match[0].length).replace(/^[\s:：\-—·/_、,，]+/u, '').trim();
        const unwrapped = remainder.match(/^\(([^()]+)\)$|^（([^（）]+)）$|^【([^【】]+)】$/);
        label = (unwrapped ? (unwrapped[1] || unwrapped[2] || unwrapped[3]).trim() : remainder) || raw;
      }
    }
  }
  const chars = Array.from(label);
  return chars.length > 16 ? `${chars.slice(0, 14).join('')}…` : label;
}

function resolveFamilySeasonMap(items) {
  const parsedList = items.map(item => {
    const id = String(item?.series_id || '');
    const title = String(item?.series_title || '').trim();
    const parsed = seasonTitle(title);
    const normBase = parsed.base && !parsed.invalid ? normalizeTitle(parsed.base) : '';
    const trailing = !parsed.explicit && !parsed.invalid ? parseTrailingBareSeason(title) : null;
    return { id, title, parsed, normBase, trailing };
  });
  const explicitBases = new Set();
  const plainBases = new Set();
  const prefixCounts = new Map();
  for (const entry of parsedList) {
    if (entry.parsed.invalid || !entry.normBase) continue;
    if (entry.parsed.explicit) explicitBases.add(entry.normBase);
    else plainBases.add(entry.normBase);
    if (entry.trailing) {
      prefixCounts.set(entry.trailing.prefixNorm, (prefixCounts.get(entry.trailing.prefixNorm) || 0) + 1);
    }
  }
  const pairedTrailingPrefixes = new Set();
  for (const [prefixNorm, count] of prefixCounts.entries()) {
    if (plainBases.has(prefixNorm) || count >= 2) {
      pairedTrailingPrefixes.add(prefixNorm);
    }
  }
  const seasonById = new Map();
  const labelById = new Map();
  const resolved = new Set();
  const usedSeasons = new Set();
  let maxNumberedSeason = 0;
  let plainBaseRaw = '';
  let fallbackBaseRaw = '';
  let hasNumberedSeason = false;
  for (const entry of parsedList) {
    if (!entry.id || resolved.has(entry.id)) continue;
    let season = null;
    let explicitOrPaired = false;
    if (!entry.parsed.invalid && entry.parsed.explicit) {
      season = entry.parsed.season;
      explicitOrPaired = true;
      if (!fallbackBaseRaw) fallbackBaseRaw = extractRawExplicitBase(entry.title);
    } else if (!entry.parsed.invalid && entry.trailing && pairedTrailingPrefixes.has(entry.trailing.prefixNorm)) {
      season = entry.trailing.num;
      explicitOrPaired = true;
      if (!fallbackBaseRaw) fallbackBaseRaw = extractRawTrailingBase(entry.title);
    } else if (
      !entry.parsed.invalid
      && entry.normBase
      && (explicitBases.has(entry.normBase) || pairedTrailingPrefixes.has(entry.normBase))
    ) {
      season = 1;
      explicitOrPaired = true;
      if (!plainBaseRaw) plainBaseRaw = entry.title;
    }
    if (season !== null) {
      seasonById.set(entry.id, season);
      resolved.add(entry.id);
      usedSeasons.add(season);
      if (season > maxNumberedSeason) maxNumberedSeason = season;
      if (explicitOrPaired && season > 1) hasNumberedSeason = true;
    }
  }
  const familyBaseRaw = plainBaseRaw || fallbackBaseRaw;
  const unresolved = parsedList.filter(entry => entry.id && !resolved.has(entry.id));
  if (unresolved.length > 0) {
    unresolved.sort((a, b) => {
      if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) {
        const ai = BigInt(a.id);
        const bi = BigInt(b.id);
        return ai < bi ? -1 : ai > bi ? 1 : 0;
      }
      return 0;
    });
    if (usedSeasons.size === 0 && unresolved.length === 1) {
      seasonById.set(unresolved[0].id, 1);
    } else {
      for (const entry of unresolved) {
        if (resolved.has(entry.id)) continue;
        let s = usedSeasons.size === 0 ? 1 : maxNumberedSeason + 1;
        while (usedSeasons.has(s)) s += 1;
        seasonById.set(entry.id, s);
        resolved.add(entry.id);
        usedSeasons.add(s);
        if (s > maxNumberedSeason) maxNumberedSeason = s;
        const label = deriveUnnumberedSeasonLabel(entry.title, familyBaseRaw);
        if (label) labelById.set(entry.id, label);
      }
    }
  }
  return { seasonById, labelById, hasNumberedSeason };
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
      if (!existing.play_count && item.play_count) existing.play_count = item.play_count;
      if (!existing.favorite_count && item.favorite_count) existing.favorite_count = item.favorite_count;
      if (!existing.like_count && item.like_count) existing.like_count = item.like_count;
      if (!existing.description && item.description) existing.description = item.description;
      if ((!existing.tags || !existing.tags.length) && Array.isArray(item.tags) && item.tags.length) existing.tags = item.tags;
      if (item.same_series) existing.same_series = true;
      if (!existing.upcoming && item.upcoming && !(Number(existing.episode_count) > 0)) existing.upcoming = true;
      if (!existing.preview_badge && item.preview_badge) existing.preview_badge = item.preview_badge;
      if (!existing.schedule_text && item.schedule_text) existing.schedule_text = item.schedule_text;
      if (!existing.schedule_publish_time && item.schedule_publish_time) existing.schedule_publish_time = item.schedule_publish_time;
      continue;
    }
    const copy = { ...item, series_id: id };
    byId.set(id, copy);
    deduped.push(copy);
  }

  const familyStats = new Map();
  const familyMembers = new Map();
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
      const members = familyMembers.get(familyId) || [];
      members.push(item);
      familyMembers.set(familyId, members);
    }
  });
  const familySeasonMaps = new Map();
  for (const [familyId, members] of familyMembers.entries()) {
    if (members.length > 1) familySeasonMaps.set(familyId, resolveFamilySeasonMap(members).seasonById);
  }

  const decorated = deduped.map((item, index) => {
    const id = item.series_id;
    const itemScore = matchScore(item.series_title, keywordNorm, baseNorm);
    const familyId = familyById.get(id) || '';
    const stats = familyId ? familyStats.get(familyId) : null;
    const inMultiSeasonFamily = Boolean(stats && stats.count > 1);
    const groupScore = inMultiSeasonFamily ? stats.score : itemScore;
    const groupOrder = inMultiSeasonFamily ? stats.firstIndex : index;
    const seasonNum = inMultiSeasonFamily ? (familySeasonMaps.get(familyId)?.get(id) || 1) : 1;
    const enriched = inMultiSeasonFamily
      ? {
          ...item,
          same_series: true,
          series_family_id: familyId,
          season_number: seasonNum,
          season_count: stats.count,
          ...(groupScore <= 1 ? { series_group_relevance: groupScore } : {}),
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

function pickExpansionSeeds(results, keyword, limit = 3) {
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

  // Only expand title-relevant hits; never fan out unrelated results into multi-season families.
  const pool = scored.filter(entry => entry.score <= 1);
  const primary = [];
  const secondary = [];
  const seenIds = new Set();
  const seenBases = new Set();

  for (const entry of pool) {
    const id = String(entry.item.series_id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (!seenBases.has(entry.baseKey) && primary.length < 2) {
      seenBases.add(entry.baseKey);
      primary.push(entry.item);
    } else if (primary.length + secondary.length < limit) {
      secondary.push(entry.item);
    }
    if (primary.length + secondary.length >= limit) break;
  }
  return { primary, secondary };
}

function detectPrimarySeriesFamily(results, keyword) {
  const familyById = new Map();
  const completeBases = new Set();
  const parsedKeyword = seasonTitle(keyword);
  const queryBaseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  const byBase = new Map();
  for (const item of results || []) {
    if (!item?.series_id || !item.series_title || sourceOf(String(item.series_id)) !== 'hongguo') continue;
    const parsed = seasonTitle(item.series_title);
    const baseNorm = parsed.base && !parsed.invalid ? normalizeTitle(parsed.base) : '';
    if (!baseNorm || baseNorm.length < 2) continue;
    const list = byBase.get(baseNorm) || [];
    list.push({ item, parsed });
    byBase.set(baseNorm, list);
  }
  for (const [baseNorm, members] of byBase.entries()) {
    if (members.length < 2) continue;
    const resolved = resolveFamilySeasonMap(members.map(m => m.item));
    const seasons = new Set();
    let maxSeason = 0;
    let hasUpcoming = false;
    for (const m of members) {
      const id = String(m.item.series_id);
      const s = resolved.seasonById.get(id) || 1;
      seasons.add(s);
      if (s > maxSeason) maxSeason = s;
      if (m.item.upcoming === true) hasUpcoming = true;
    }
    // 只有当同系列条目自带官方 same_series 标记，或主搜已直接返回连续 1..N（N>=2）全季且含未上线预告季时，
    // 才归为同一家族，避免将不同制作方的同名剧误合并为同一家族。
    let contiguous = maxSeason >= 2;
    for (let s = 1; s <= maxSeason && contiguous; s += 1) {
      if (!seasons.has(s)) contiguous = false;
    }
    const coversExplicit = !parsedKeyword.explicit || baseNorm !== queryBaseNorm || seasons.has(parsedKeyword.season);
    const isCompleteFamily = resolved.hasNumberedSeason && contiguous && hasUpcoming && coversExplicit;
    const hasOfficialSameSeries = members.every(m => m.item.same_series === true);
    if (!isCompleteFamily && !hasOfficialSameSeries) continue;
    const familyId = String(members[0].item.series_id);
    for (const m of members) {
      familyById.set(String(m.item.series_id), familyId);
    }
    if (isCompleteFamily) {
      completeBases.add(baseNorm);
    }
  }
  return { familyById, completeBases };
}

async function expandResultSeasons(primaryResults, keyword, expandSeasons, deadline, { localFamilyById = null, skipBases = null } = {}) {
  const familyById = new Map(localFamilyById || []);
  const expandedItems = [];
  let expandedCount = 0;
  let expandedMatchesQuery = false;
  const parsedKeyword = seasonTitle(keyword);
  const keywordNorm = normalizeTitle(keyword);
  const queryBaseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  if (skipBases && queryBaseNorm && skipBases.has(queryBaseNorm)) {
    expandedMatchesQuery = true;
  }
  if (typeof expandSeasons !== 'function' || !primaryResults.length) {
    return { familyById, expandedItems, expandedCount, expandedMatchesQuery };
  }
  const { primary, secondary } = pickExpansionSeeds(primaryResults, keyword, 3);
  const allSeeds = [...primary, ...secondary];
  const seedsToExpand = allSeeds.filter(seed => {
    if (!skipBases || !skipBases.size) return true;
    const p = seasonTitle(seed.series_title);
    const bn = p.base && !p.invalid ? normalizeTitle(p.base) : normalizeTitle(seed.series_title);
    return !skipBases.has(bn);
  });
  if (!seedsToExpand.length) return { familyById, expandedItems, expandedCount, expandedMatchesQuery };

  const expandBudget = deadline ? Math.min(deadline, Date.now() + 2500) : Date.now() + 2500;
  if (expandBudget - Date.now() < 400) return { familyById, expandedItems, expandedCount, expandedMatchesQuery };

  const registerFamily = (seed, siblings) => {
    const seedId = String(seed.series_id);
    const otherSiblings = siblings.filter(item => String(item.series_id) !== seedId);
    if (!otherSiblings.length) return;
    const memberIds = [seedId, ...otherSiblings.map(item => String(item.series_id))];
    const existingFamilies = new Set(memberIds.map(id => familyById.get(id)).filter(Boolean));
    const targetFamily = existingFamilies.values().next().value || seedId;
    if (existingFamilies.size > 1) {
      for (const [id, fam] of familyById.entries()) {
        if (existingFamilies.has(fam)) familyById.set(id, targetFamily);
      }
    }
    for (const memberId of memberIds) {
      familyById.set(memberId, targetFamily);
    }
    expandedItems.push(...otherSiblings);
    expandedCount += 1;
    if ([seed, ...otherSiblings].some(item => {
      const titleNorm = normalizeTitle(item.series_title);
      if (titleNorm === keywordNorm) return true;
      const itemParsed = seasonTitle(item.series_title);
      const itemBaseNorm = normalizeTitle(itemParsed.base);
      if (!queryBaseNorm || itemBaseNorm !== queryBaseNorm) return false;
      // 明确搜特定季号（如「公路求生榜一第五季」）时，只有真正命中目标季号才跳过后续补搜。
      if (parsedKeyword.explicit) return itemParsed.season === parsedKeyword.season;
      return true;
    })) {
      expandedMatchesQuery = true;
    }
  };

  // 单批并发展开全部候选种子（至多 3 个），既保留不同制作方独立分组，又彻底消除两批串行等待。
  const settled = await Promise.allSettled(
    seedsToExpand.map(seed => expandSeasons(String(seed.series_id), { deadline: expandBudget }))
  );
  seedsToExpand.forEach((seed, idx) => {
    const outcome = settled[idx];
    if (outcome.status !== 'fulfilled') return;
    const response = outcome.value;
    const siblings = Array.isArray(response?.results) ? response.results.filter(item => item?.series_id && item.series_title) : [];
    if (siblings.length) registerFamily(seed, siblings);
  });
  return { familyById, expandedItems, expandedCount, expandedMatchesQuery };
}

// One primary search plus official series-season expansion (falling back to at most two season queries).
async function searchSeries(keyword, search, knownSeries = [], { afterSeason = 1, beforeSeason = 0, seasonUnit = '季', deadline = 0, expandSeasons = null, supplementUpcoming = null, onPrimaryResults = null } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw || kw.length > 200) return { success: false, results: [], error: '请输入 1 至 200 字的搜索词' };
  const parsed = seasonTitle(kw);
  const kwNorm = normalizeTitle(kw);
  // 与主搜同步启动未上线预告补搜，既放宽跨海往返预算又不增加主搜之后的串行等待。
  const upcomingTask = (typeof supplementUpcoming === 'function' && kwNorm.length >= 2)
    ? (() => {
        const upBudget = deadline ? Math.min(deadline, Date.now() + 3000) : Date.now() + 3000;
        if (upBudget - Date.now() < 400) return Promise.resolve([]);
        return Promise.resolve()
          .then(() => supplementUpcoming(kw, { deadline: upBudget }))
          .catch(() => []);
      })()
    : null;
  const primary = await search(kw, { fuzzy: true, deadline });
  if (!primary?.success) return primary || { success: false, results: [], error: '搜索暂不可用' };
  const results = [...(primary.results || [])];

  const { familyById: localFamilyById, completeBases } = detectPrimarySeriesFamily(results, kw);
  if (typeof onPrimaryResults === 'function' && results.length > 0) {
    try {
      onPrimaryResults({ ...primary, results: rankedUnique(results, kw, localFamilyById), stage: 'primary' });
    } catch {}
  }

  const { familyById, expandedItems, expandedMatchesQuery } = await expandResultSeasons(results, kw, expandSeasons, deadline, {
    localFamilyById,
    skipBases: completeBases,
  });
  if (expandedItems.length) results.push(...expandedItems);

  let queries = [];
  if (!expandedMatchesQuery && parsed.base && !parsed.invalid && parsed.season <= 99) {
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
  const addedFromFallback = [];
  if (queries.length > 0) {
    if (deadline && Date.now() >= deadline) {
      errors.push('搜索时间预算已用完');
    } else {
      const settledFallback = await Promise.allSettled(
        queries.map(query => search(query, { fuzzy: false, deadline }))
      );
      for (const entry of settledFallback) {
        if (entry.status !== 'fulfilled') {
          errors.push(entry.reason?.message || '来源未返回结果');
          continue;
        }
        const response = entry.value;
        if (!response?.success) {
          errors.push(response?.error || '来源未返回结果');
          continue;
        }
        const extraItems = response.results || [];
        results.push(...extraItems);
        addedFromFallback.push(...extraItems);
      }
    }
  }
  if (!expandedMatchesQuery && addedFromFallback.length && typeof expandSeasons === 'function') {
    const fallbackLocal = detectPrimarySeriesFamily(addedFromFallback, kw);
    const fallbackExpanded = await expandResultSeasons(addedFromFallback, kw, expandSeasons, deadline, {
      localFamilyById: fallbackLocal.familyById,
      skipBases: fallbackLocal.completeBases,
    });
    if (fallbackExpanded.expandedItems.length) results.push(...fallbackExpanded.expandedItems);
    for (const [id, fam] of fallbackExpanded.familyById.entries()) {
      if (!familyById.has(id)) familyById.set(id, fam);
    }
  }
  const hasExactHit = results.some(item => normalizeTitle(item?.series_title) === kwNorm);
  const hasUpcomingHit = results.some(item => item?.upcoming === true);
  if (upcomingTask && (!hasUpcomingHit || (parsed.explicit && !hasExactHit))) {
    try {
      const upcomingExtras = await upcomingTask;
      if (Array.isArray(upcomingExtras) && upcomingExtras.length) {
        const familyByBase = new Map();
        for (const item of results) {
          const fam = familyById.get(String(item?.series_id || ''));
          if (!fam) continue;
          const b = normalizeTitle(seasonTitle(item?.series_title).base);
          if (b && !familyByBase.has(b)) familyByBase.set(b, fam);
        }
        for (const extra of upcomingExtras) {
          if (!extra?.series_id || !extra.series_title) continue;
          results.push(extra);
          const extraId = String(extra.series_id);
          const extraBase = normalizeTitle(seasonTitle(extra.series_title).base);
          const matchedFamily = extraBase ? familyByBase.get(extraBase) : '';
          if (matchedFamily && !familyById.has(extraId)) {
            familyById.set(extraId, matchedFamily);
          }
        }
      }
    } catch {
      // 预约榜兜底失败不影响已有搜索结果。
    }
  }
  const supplementError = errors.length ? `补充搜索未完成：${[...new Set(errors)].join('；')}` : '';
  const partialErrors = [primary.error, supplementError].filter(Boolean);
  return { ...primary, results: rankedUnique(results, kw, familyById), ...(partialErrors.length ? { partial: true, error: partialErrors.join('；') } : {}) };
}

function buildOfficialSeasonResults(series, candidates, direction) {
  const currentId = String(series?.series_id || '');
  const seen = new Set();
  const deduped = [];
  for (const item of [series, ...(candidates || [])]) {
    const id = String(item?.series_id || '');
    const title = String(item?.series_title || '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    deduped.push({
      series_id: id,
      series_title: title,
      current: id === currentId,
      cover: item.cover || '',
      episode_count: Number(item.episode_count || item.total || 0) || 0,
      ...(item.upcoming ? { upcoming: true } : {}),
      ...(item.preview_badge ? { preview_badge: item.preview_badge } : {}),
      ...(item.schedule_text ? { schedule_text: item.schedule_text } : {}),
      ...(item.schedule_publish_time ? { schedule_publish_time: item.schedule_publish_time } : {}),
    });
  }
  const { seasonById, labelById, hasNumberedSeason } = resolveFamilySeasonMap(deduped);
  const merged = deduped.map(item => {
    const label = labelById.get(item.series_id) || '';
    return {
      ...item,
      season: seasonById.get(item.series_id) || 1,
      ...(label ? { season_label: label } : {}),
    };
  });
  const currentSeason = seasonById.get(currentId) || 1;
  if (direction === 'all') {
    return {
      results: merged
        .sort((left, right) => (left.season - right.season) || (left.current === right.current ? 0 : left.current ? -1 : 1))
        .slice(0, 50),
      currentSeason,
      hasNumberedSeason,
    };
  }
  if (direction === 'prev') {
    return {
      results: merged
        .filter(item => !item.current && item.season < currentSeason)
        .sort((left, right) => right.season - left.season)
        .slice(0, 10)
        .map(item => ({ series_id: item.series_id, series_title: item.series_title })),
      currentSeason,
      hasNumberedSeason,
    };
  }
  return {
    results: merged
      .filter(item => !item.current && item.season > currentSeason)
      .sort((left, right) => left.season - right.season)
      .slice(0, 10)
      .map(item => ({ series_id: item.series_id, series_title: item.series_title })),
    currentSeason,
    hasNumberedSeason,
  };
}

async function findSeriesSequels(series, localCandidates, search, { localOnly = false, direction = 'next', deadline = 0, expandSeasons = null } = {}) {
  const isAll = direction === 'all';
  const isPrev = direction === 'prev';
  const parsed = seasonTitle(series?.series_title), source = sourceOf(String(series?.series_id || ''));
  if (!source) return { success: false, results: [], error: `此来源暂不支持${isAll ? '查找同系列多季' : isPrev ? '查找上一季' : '查找下一季'}，请按完整剧名搜索。` };
  if (!parsed.base || parsed.invalid || parsed.season > 99) return { success: false, results: [], error: '剧名或季数无法识别，请按完整剧名搜索。' };
  const canTryOfficial = source === 'hongguo' && typeof expandSeasons === 'function';
  const hasTrailingSeasonHint = canTryOfficial && !parsed.explicit && Boolean(parseTrailingBareSeason(series?.series_title));
  const canCheckOfficialPrev = canTryOfficial && !parsed.explicit && !localOnly;
  if (isPrev && parsed.season <= 1 && !hasTrailingSeasonHint && !canCheckOfficialPrev) {
    return { success: true, results: [], candidates: [], atFirstSeason: true };
  }
  const match = candidates => (isAll ? findSeriesSeasons(series, candidates) : isPrev ? findPrequels(series, candidates) : findSequels(series, candidates));
  const local = match(localCandidates);
  if (localOnly) return { success: true, results: local, candidates: local };

  if (canTryOfficial) {
    try {
      const currentId = String(series.series_id);
      const expanded = await expandSeasons(currentId, { deadline });
      const otherSeasons = expanded?.success && Array.isArray(expanded.results)
        ? expanded.results.filter(item => item?.series_id && item.series_title && String(item.series_id) !== currentId)
        : [];
      if (otherSeasons.length) {
        const candidates = [...local, ...otherSeasons];
        const built = buildOfficialSeasonResults(series, candidates, direction);
        if (isPrev && built.currentSeason <= 1) {
          return { success: true, results: [], candidates, atFirstSeason: true };
        }
        if (isAll || built.results.length > 0 || built.hasNumberedSeason) {
          return { success: true, results: built.results, candidates };
        }
      }
    } catch (_) {
      // Fall back to keyword search below.
    }
  }

  if (isPrev && parsed.season <= 1) {
    return { success: true, results: [], candidates: local, atFirstSeason: true };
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
