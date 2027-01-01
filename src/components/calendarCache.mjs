export const CALENDAR_SWR_KEY = 'hongguo.new_dramas.calendar.swr.v1';
export const CALENDAR_SWR_VERSION = 1;
export const CALENDAR_SWR_TTL_MS = 6 * 60 * 60 * 1000;
export const MAX_CALENDAR_SNAPSHOT_CHARS = 900_000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

const SHANGHAI_DATE_FORMATTER = (() => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return null;
  }
})();

export function getShanghaiTodayKey(now = Date.now()) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  if (SHANGHAI_DATE_FORMATTER) {
    try {
      const parts = SHANGHAI_DATE_FORMATTER.formatToParts(new Date(ts));
      const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
      if (map.year && map.month && map.day) {
        return `${map.year}-${map.month}-${map.day}`;
      }
    } catch {
      // Fallback to UTC+8 arithmetic below
    }
  }
  const d = new Date(ts + 8 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeCalendarTotalLoaded(payload) {
  if (!payload || typeof payload !== 'object') return 0;
  const explicit = Number(payload.totalLoaded);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);
  const days = Array.isArray(payload.days) ? payload.days : [];
  const unscheduled = Array.isArray(payload.unscheduled) ? payload.unscheduled : [];
  const undatedReleased = Array.isArray(payload.undatedReleased) ? payload.undatedReleased : [];
  return days.reduce((sum, day) => {
    const count = Number(day?.count);
    const itemsLen = Array.isArray(day?.items) ? day.items.length : 0;
    return sum + (Number.isFinite(count) && count >= 0 ? count : itemsLen);
  }, 0) + unscheduled.length + undatedReleased.length;
}

function compactItem(item, { slim = false, ultraSlim = false } = {}) {
  if (!item || typeof item !== 'object') return null;
  const id = String(item.series_id ?? '').trim();
  const title = typeof item.series_title === 'string' ? item.series_title : '';
  if (!id || !title) return null;
  const out = {
    series_id: id,
    series_title: title,
    cover: typeof item.cover === 'string' ? item.cover : '',
    episode_count: Number(item.episode_count) || 0,
    upcoming: item.upcoming === true,
  };
  if (item.reservation_id && String(item.reservation_id) !== id) out.reservation_id = String(item.reservation_id);
  if (!slim && !ultraSlim) {
    if (Array.isArray(item.tags) && item.tags.length > 0) out.tags = item.tags.slice(0, 4);
    if (typeof item.description === 'string' && item.description) {
      out.description = item.description.length > 240 ? `${item.description.slice(0, 239)}…` : item.description;
    }
    if (typeof item.url === 'string' && item.url) out.url = item.url;
    if (typeof item.source === 'string' && item.source) out.source = item.source;
    if (typeof item.date_key === 'string' && item.date_key) out.date_key = item.date_key;
    if (item.content_type != null && item.content_type !== '') out.content_type = String(item.content_type);
  }
  if (item.rating != null && Number.isFinite(Number(item.rating)) && Number(item.rating) > 0) out.rating = Number(item.rating);
  if (typeof item.heat === 'string' && item.heat) out.heat = item.heat;
  if (Number(item.play_count) > 0) out.play_count = Number(item.play_count);
  if (typeof item.reservation_text === 'string' && item.reservation_text) out.reservation_text = item.reservation_text;
  if (typeof item.publish_time_text === 'string' && item.publish_time_text) out.publish_time_text = item.publish_time_text;
  if (item.reserved === true) out.reserved = true;
  if (item.released_today === true) out.released_today = true;
  if (!ultraSlim) {
    if (typeof item.expect_text === 'string' && item.expect_text) out.expect_text = item.expect_text;
    if (Number(item.favorite_count) > 0) out.favorite_count = Number(item.favorite_count);
    if (Number(item.like_count) > 0) out.like_count = Number(item.like_count);
    if (typeof item.schedule_text === 'string' && item.schedule_text) out.schedule_text = item.schedule_text;
    if (typeof item.season_badge === 'string' && item.season_badge) out.season_badge = item.season_badge;
    if (typeof item.preview_badge === 'string' && item.preview_badge) out.preview_badge = item.preview_badge;
    if (Number(item.publish_at) > 0) out.publish_at = Number(item.publish_at);
  }
  return out;
}

function isValidCalendarItem(item) {
  return Boolean(
    item
    && typeof item === 'object'
    && String(item.series_id ?? '').trim()
    && typeof item.series_title === 'string'
    && item.series_title,
  );
}

function buildCompactSnapshot(payload, now, {
  slimNonToday = false,
  slimAll = false,
  ultraSlim = false,
  nonTodayItemLimit = Infinity,
  todayItemLimit = Infinity,
  extraListLimit = Infinity,
} = {}) {
  const days = (Array.isArray(payload.days) ? payload.days : [])
    .filter(day => day && typeof day === 'object' && typeof day.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day.dateKey))
    .map(day => {
      const validRaw = (Array.isArray(day.items) ? day.items : []).filter(isValidCalendarItem);
      const declaredCount = Number(day.count);
      const actualCount = Math.max(
        validRaw.length,
        Number.isFinite(declaredCount) && declaredCount >= 0 ? Math.round(declaredCount) : 0,
      );
      const limit = day.isToday ? todayItemLimit : nonTodayItemLimit;
      const keptRaw = Number.isFinite(limit) ? validRaw.slice(0, Math.max(0, limit)) : validRaw;
      const slim = slimAll || (slimNonToday && !day.isToday);
      const items = keptRaw
        .map((item, idx) => compactItem(item, {
          slim: slim || (slimNonToday && idx >= 48),
          ultraSlim: ultraSlim || (!day.isToday && slimAll && idx >= 48),
        }))
        .filter(Boolean);
      return {
        dateKey: day.dateKey,
        md: typeof day.md === 'string' ? day.md : day.dateKey.slice(5).replace('-', '/'),
        weekday: typeof day.weekday === 'string' ? day.weekday : '',
        isToday: Boolean(day.isToday),
        isTomorrow: Boolean(day.isTomorrow),
        isFuture: Boolean(day.isFuture),
        hasMore: Boolean(day.hasMore),
        loaded: true,
        synced: true,
        count: actualCount,
        items,
      };
    });

  const validUnscheduled = (Array.isArray(payload.unscheduled) ? payload.unscheduled : []).filter(isValidCalendarItem);
  const validUndated = (Array.isArray(payload.undatedReleased) ? payload.undatedReleased : []).filter(isValidCalendarItem);
  const keptUnscheduled = Number.isFinite(extraListLimit) ? validUnscheduled.slice(0, Math.max(0, extraListLimit)) : validUnscheduled;
  const keptUndated = Number.isFinite(extraListLimit) ? validUndated.slice(0, Math.max(0, extraListLimit)) : validUndated;

  const unscheduled = keptUnscheduled
    .map(item => compactItem(item, { slim: slimNonToday || slimAll, ultraSlim }))
    .filter(Boolean);
  const undatedReleased = keptUndated
    .map(item => compactItem(item, { slim: slimNonToday || slimAll, ultraSlim }))
    .filter(Boolean);

  const fullCountSum = days.reduce((sum, day) => sum + day.count, 0) + validUnscheduled.length + validUndated.length;
  const explicitTotal = Number(payload.totalLoaded);
  const totalLoaded = Math.max(
    fullCountSum,
    Number.isFinite(explicitTotal) && explicitTotal > 0 ? Math.round(explicitTotal) : 0,
  );

  return {
    v: CALENDAR_SWR_VERSION,
    savedAt: now,
    todayKey: typeof payload.todayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.todayKey)
      ? payload.todayKey
      : getShanghaiTodayKey(now),
    hasMore: Boolean(payload.hasMore),
    totalLoaded,
    days,
    unscheduled,
    undatedReleased,
  };
}

function safeRemove(storage) {
  try {
    storage?.removeItem?.(CALENDAR_SWR_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function clearCalendarSnapshot(storage = globalThis?.localStorage) {
  safeRemove(storage);
}

export function readCalendarSnapshot(storage = globalThis?.localStorage, now = Date.now()) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  let raw;
  try {
    raw = storage.getItem(CALENDAR_SWR_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || !raw.trim()) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    safeRemove(storage);
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || parsed.v !== CALENDAR_SWR_VERSION) {
    safeRemove(storage);
    return null;
  }

  const savedAt = Number(parsed.savedAt);
  const age = now - savedAt;
  if (!Number.isFinite(savedAt) || savedAt <= 0 || age > CALENDAR_SWR_TTL_MS || savedAt > now + MAX_CLOCK_SKEW_MS) {
    safeRemove(storage);
    return null;
  }

  const expectedTodayKey = getShanghaiTodayKey(now);
  if (typeof parsed.todayKey !== 'string' || parsed.todayKey !== expectedTodayKey) {
    safeRemove(storage);
    return null;
  }

  if (!Array.isArray(parsed.days) || parsed.days.length === 0) {
    safeRemove(storage);
    return null;
  }

  const validDays = [];
  let itemTotal = 0;
  let countTotal = 0;
  for (const day of parsed.days) {
    if (!day || typeof day !== 'object' || typeof day.dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.dateKey) || !Array.isArray(day.items)) {
      safeRemove(storage);
      return null;
    }
    const items = day.items.filter(item => item && typeof item === 'object' && item.series_id && item.series_title);
    itemTotal += items.length;
    const rawCount = Number(day.count);
    const count = Number.isFinite(rawCount) && rawCount >= items.length ? Math.round(rawCount) : items.length;
    countTotal += count;
    validDays.push({
      dateKey: day.dateKey,
      md: typeof day.md === 'string' ? day.md : day.dateKey.slice(5).replace('-', '/'),
      weekday: typeof day.weekday === 'string' ? day.weekday : '',
      isToday: day.dateKey === expectedTodayKey,
      isTomorrow: Boolean(day.isTomorrow),
      isFuture: day.dateKey > expectedTodayKey,
      hasMore: Boolean(day.hasMore),
      loaded: true,
      synced: true,
      count,
      items,
    });
  }

  const unscheduled = Array.isArray(parsed.unscheduled)
    ? parsed.unscheduled.filter(item => item && typeof item === 'object' && item.series_id && item.series_title)
    : [];
  const undatedReleased = Array.isArray(parsed.undatedReleased)
    ? parsed.undatedReleased.filter(item => item && typeof item === 'object' && item.series_id && item.series_title)
    : [];
  const visibleTotal = itemTotal + unscheduled.length + undatedReleased.length;
  const computedTotal = countTotal + unscheduled.length + undatedReleased.length;
  const parsedTotal = Number(parsed.totalLoaded);
  const totalLoaded = Number.isFinite(parsedTotal) && parsedTotal >= computedTotal
    ? Math.round(parsedTotal)
    : computedTotal;
  if (visibleTotal <= 0 || totalLoaded <= 0) {
    safeRemove(storage);
    return null;
  }

  return {
    success: true,
    todayKey: parsed.todayKey,
    days: validDays,
    unscheduled,
    undatedReleased,
    hasMore: Boolean(parsed.hasMore),
    partial: false,
    partialError: '',
    totalLoaded,
    stage: 'complete',
    syncing: false,
    fromSnapshot: true,
    savedAt,
  };
}

export function writeCalendarSnapshot(payload, storage = globalThis?.localStorage, now = Date.now()) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  if (!payload || typeof payload !== 'object' || !payload.success || payload.syncing || payload.partial) return false;
  if (!Array.isArray(payload.days) || payload.days.length === 0) return false;

  const modes = [
    { slimNonToday: false, slimAll: false, ultraSlim: false, nonTodayItemLimit: Infinity, todayItemLimit: Infinity, extraListLimit: Infinity },
    { slimNonToday: true, slimAll: false, ultraSlim: false, nonTodayItemLimit: Infinity, todayItemLimit: Infinity, extraListLimit: Infinity },
    { slimNonToday: true, slimAll: true, ultraSlim: false, nonTodayItemLimit: Infinity, todayItemLimit: Infinity, extraListLimit: Infinity },
    { slimNonToday: true, slimAll: true, ultraSlim: true, nonTodayItemLimit: 80, todayItemLimit: Infinity, extraListLimit: 48 },
    { slimNonToday: true, slimAll: true, ultraSlim: true, nonTodayItemLimit: 48, todayItemLimit: Infinity, extraListLimit: 32 },
    { slimNonToday: true, slimAll: true, ultraSlim: true, nonTodayItemLimit: 24, todayItemLimit: Infinity, extraListLimit: 16 },
    { slimNonToday: true, slimAll: true, ultraSlim: true, nonTodayItemLimit: 12, todayItemLimit: 400, extraListLimit: 8 },
    { slimNonToday: true, slimAll: true, ultraSlim: true, nonTodayItemLimit: 6, todayItemLimit: 180, extraListLimit: 0 },
  ];

  for (let i = 0; i < modes.length; i += 1) {
    const mode = modes[i];
    const snapshot = buildCompactSnapshot(payload, now, mode);
    if (!snapshot.days.length || snapshot.totalLoaded <= 0) return false;
    let serialized;
    try {
      serialized = JSON.stringify(snapshot);
    } catch {
      return false;
    }
    if (serialized.length <= MAX_CALENDAR_SNAPSHOT_CHARS) {
      try {
        storage.setItem(CALENDAR_SWR_KEY, serialized);
        return true;
      } catch {
        // QuotaExceededError or disabled storage -> try slimmer or give up silently
        if (i === modes.length - 1) return false;
      }
    }
  }
  return false;
}

/**
 * 防倒退保护：当界面已展示有效完整数据（SWR 快照或已完成全量加载）时，
 * 绝不用 Phase 1 局部结果（syncing=true / stage=initial|today）或异常降级的残缺包覆盖回来。
 */
export function shouldAcceptCalendarPayload({
  incoming,
  hasCompleteData = false,
  isLoadMore = false,
  currentTotal = 0,
} = {}) {
  if (!incoming || !incoming.success) {
    return { accept: false, keepExisting: Boolean(hasCompleteData), reason: 'unsuccessful' };
  }
  if (isLoadMore) {
    return { accept: true, reason: 'load-more' };
  }
  const isIntermediateStage = incoming.syncing === true || incoming.stage === 'initial' || incoming.stage === 'today';
  if (hasCompleteData && isIntermediateStage) {
    return { accept: false, keepExisting: true, reason: 'ignore-partial-stage' };
  }
  const incomingTotal = computeCalendarTotalLoaded(incoming);
  const incomingDays = Array.isArray(incoming.days) ? incoming.days : [];
  if (hasCompleteData && incoming.partial && currentTotal > 0 && (incomingDays.length === 0 || (incomingTotal < currentTotal && incomingTotal <= 30))) {
    return { accept: false, keepExisting: true, reason: 'ignore-degraded-partial' };
  }
  if (hasCompleteData && incomingDays.length === 0 && incomingTotal === 0 && currentTotal > 0) {
    return { accept: false, keepExisting: true, reason: 'ignore-empty-regression' };
  }
  return { accept: true, reason: 'ok' };
}

/**
 * 当用户停留在当前日期列表顶部时，若后台/Phase 2 补齐导致原本排在第一条的剧集被新插入的
 * 待上线/新剧顶到后面，则锁定已可见列表的顶部顺序并报告顶部新增数量，避免阅读内容凭空瞬移。
 */
export function stabilizeActiveDayOrder(prevItems, nextItems, existingPinnedIds = null) {
  if (!Array.isArray(nextItems) || nextItems.length === 0) {
    return { pinnedIds: null, pendingTopCount: 0 };
  }
  const baselineIds = Array.isArray(existingPinnedIds) && existingPinnedIds.length > 0
    ? existingPinnedIds.map(id => String(id)).filter(Boolean)
    : (Array.isArray(prevItems) ? prevItems.map(item => String(item?.series_id ?? '')).filter(Boolean) : []);

  if (baselineIds.length === 0) {
    return { pinnedIds: null, pendingTopCount: 0 };
  }

  const nextIndexById = new Map();
  for (let i = 0; i < nextItems.length; i += 1) {
    const id = String(nextItems[i]?.series_id ?? '');
    if (id && !nextIndexById.has(id)) nextIndexById.set(id, i);
  }

  const pinnedIds = [];
  let firstAnchorNextIndex = -1;
  for (const id of baselineIds) {
    if (!nextIndexById.has(id)) continue;
    if (firstAnchorNextIndex === -1) firstAnchorNextIndex = nextIndexById.get(id);
    pinnedIds.push(id);
  }

  if (firstAnchorNextIndex <= 0 || pinnedIds.length === 0) {
    return { pinnedIds: null, pendingTopCount: 0 };
  }

  return { pinnedIds, pendingTopCount: firstAnchorNextIndex };
}

export function applyPinnedDayOrder(items, pinnedIds) {
  if (!Array.isArray(items) || items.length === 0 || !Array.isArray(pinnedIds) || pinnedIds.length === 0) {
    return Array.isArray(items) ? items : [];
  }
  const byId = new Map();
  for (const item of items) {
    const id = String(item?.series_id ?? '');
    if (id && !byId.has(id)) byId.set(id, item);
  }
  const pinnedSet = new Set();
  const front = [];
  for (const rawId of pinnedIds) {
    const id = String(rawId);
    if (pinnedSet.has(id)) continue;
    const found = byId.get(id);
    if (!found) continue;
    pinnedSet.add(id);
    front.push(found);
  }
  if (front.length === 0) return items;
  const tail = items.filter(item => !pinnedSet.has(String(item?.series_id ?? '')));
  return [...front, ...tail];
}
