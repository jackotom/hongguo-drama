import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALENDAR_SWR_KEY,
  CALENDAR_SWR_TTL_MS,
  CALENDAR_SWR_VERSION,
  MAX_CALENDAR_SNAPSHOT_CHARS,
  applyPinnedDayOrder,
  clearCalendarSnapshot,
  getShanghaiTodayKey,
  readCalendarSnapshot,
  shouldAcceptCalendarPayload,
  stabilizeActiveDayOrder,
  writeCalendarSnapshot,
} from '../calendarCache.mjs';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, val) { map.set(String(key), String(val)); },
    removeItem(key) { map.delete(key); },
  };
}

function makeItem(id, title, overrides = {}) {
  return {
    series_id: String(id),
    series_title: title,
    cover: `https://example.com/${id}.jpg`,
    episode_count: overrides.upcoming ? 0 : 60,
    upcoming: false,
    description: '精彩短剧简介',
    tags: ['都市', '甜宠'],
    publish_time_text: '01/01 12:00',
    ...overrides,
  };
}

test('calendar SWR snapshot writes and reads valid same-day complete payload', () => {
  const now = Date.parse('2027-01-01T04:00:00Z'); // 2027-01-01 12:00 Asia/Shanghai
  const todayKey = getShanghaiTodayKey(now);
  assert.equal(todayKey, '2027-01-01');
  const storage = makeStorage();

  const payload = {
    success: true,
    todayKey,
    stage: 'complete',
    syncing: false,
    partial: false,
    hasMore: true,
    totalLoaded: 3,
    days: [
      {
        dateKey: '2027-01-01',
        md: '01/01',
        weekday: '周五',
        isToday: true,
        isTomorrow: false,
        isFuture: false,
        count: 2,
        hasMore: false,
        items: [
          makeItem('1001', '待上线剧A', { upcoming: true, reservation_text: '20万人预约' }),
          makeItem('1002', '已上线剧B', { upcoming: false, play_count: 88000 }),
        ],
      },
      {
        dateKey: '2027-01-02',
        md: '01/02',
        weekday: '周六',
        isToday: false,
        isTomorrow: true,
        isFuture: true,
        count: 1,
        hasMore: true,
        items: [makeItem('1003', '明日剧C', { upcoming: true })],
      },
    ],
    unscheduled: [],
    undatedReleased: [],
  };

  assert.equal(writeCalendarSnapshot(payload, storage, now), true);
  const restored = readCalendarSnapshot(storage, now + 30 * 60 * 1000);
  assert.ok(restored);
  assert.equal(restored.fromSnapshot, true);
  assert.equal(restored.syncing, false);
  assert.equal(restored.stage, 'complete');
  assert.equal(restored.todayKey, '2027-01-01');
  assert.equal(restored.totalLoaded, 3);
  assert.equal(restored.days.length, 2);
  assert.equal(restored.days[0].loaded, true);
  assert.equal(restored.days[0].synced, true);
  assert.equal(restored.days[0].items[0].series_title, '待上线剧A');
  assert.equal(restored.days[1].items[0].series_title, '明日剧C');

  clearCalendarSnapshot(storage);
  assert.equal(readCalendarSnapshot(storage, now), null);
});

test('calendar SWR snapshot refuses syncing, partial, failed, or empty payloads', () => {
  const now = Date.parse('2027-01-01T04:00:00Z');
  const storage = makeStorage();
  const base = {
    success: true,
    todayKey: '2027-01-01',
    days: [{ dateKey: '2027-01-01', md: '01/01', weekday: '周五', isToday: true, count: 1, items: [makeItem('1', '剧1')] }],
    unscheduled: [],
    undatedReleased: [],
    totalLoaded: 1,
  };

  assert.equal(writeCalendarSnapshot({ ...base, syncing: true }, storage, now), false);
  assert.equal(writeCalendarSnapshot({ ...base, partial: true }, storage, now), false);
  assert.equal(writeCalendarSnapshot({ ...base, success: false }, storage, now), false);
  assert.equal(writeCalendarSnapshot({ ...base, days: [], totalLoaded: 0 }, storage, now), false);
  assert.equal(storage.getItem(CALENDAR_SWR_KEY), null);
});

test('calendar SWR snapshot discards corrupted, wrong-version, expired, and previous-day data safely', () => {
  const now = Date.parse('2027-01-01T04:00:00Z');

  // Corrupted JSON
  const corrupt = makeStorage({ [CALENDAR_SWR_KEY]: '{broken-json' });
  assert.equal(readCalendarSnapshot(corrupt, now), null);
  assert.equal(corrupt.getItem(CALENDAR_SWR_KEY), null, 'corrupted snapshot must be self-cleaned');

  // Wrong schema version
  const badVersion = makeStorage({
    [CALENDAR_SWR_KEY]: JSON.stringify({
      v: CALENDAR_SWR_VERSION + 1,
      savedAt: now,
      todayKey: '2027-01-01',
      days: [{ dateKey: '2027-01-01', items: [makeItem('1', '剧1')] }],
    }),
  });
  assert.equal(readCalendarSnapshot(badVersion, now), null);

  // Expired (> 6h)
  const expired = makeStorage({
    [CALENDAR_SWR_KEY]: JSON.stringify({
      v: CALENDAR_SWR_VERSION,
      savedAt: now - CALENDAR_SWR_TTL_MS - 1000,
      todayKey: '2027-01-01',
      days: [{ dateKey: '2027-01-01', items: [makeItem('1', '剧1')] }],
    }),
  });
  assert.equal(readCalendarSnapshot(expired, now), null);

  // Cross-midnight Beijing date mismatch (saved 10 minutes ago on previous Beijing day)
  const crossDay = makeStorage({
    [CALENDAR_SWR_KEY]: JSON.stringify({
      v: CALENDAR_SWR_VERSION,
      savedAt: Date.parse('2026-12-31T15:55:00Z'), // 2026-12-31 23:55 Asia/Shanghai
      todayKey: '2026-12-31',
      days: [{ dateKey: '2026-12-31', items: [makeItem('1', '昨日剧')] }],
    }),
  });
  assert.equal(readCalendarSnapshot(crossDay, Date.parse('2026-12-31T16:05:00Z')), null, 'snapshot from previous Beijing day must expire');

  // Storage throwing QuotaExceededError or read error must not throw
  const failingStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('denied'); },
  };
  assert.equal(readCalendarSnapshot(failingStorage, now), null);
  assert.equal(writeCalendarSnapshot({
    success: true,
    todayKey: '2027-01-01',
    days: [{ dateKey: '2027-01-01', items: [makeItem('1', '剧1')] }],
    totalLoaded: 1,
  }, failingStorage, now), false);
});

test('calendar SWR snapshot compacts large payloads within size budget', () => {
  const now = Date.parse('2027-01-01T04:00:00Z');
  const storage = makeStorage();
  const longDesc = '很长的简介内容'.repeat(80);
  const items = Array.from({ length: 650 }, (_, idx) => makeItem(10000 + idx, `短剧${idx}`, { description: longDesc }));
  const payload = {
    success: true,
    todayKey: '2027-01-01',
    days: [
      { dateKey: '2027-01-01', md: '01/01', weekday: '周五', isToday: true, count: items.length, items },
    ],
    unscheduled: [],
    undatedReleased: [],
    totalLoaded: items.length,
  };
  assert.equal(writeCalendarSnapshot(payload, storage, now), true);
  const raw = storage.getItem(CALENDAR_SWR_KEY);
  assert.ok(raw && raw.length <= MAX_CALENDAR_SNAPSHOT_CHARS);
  const restored = readCalendarSnapshot(storage, now);
  assert.equal(restored.days[0].items.length, 650);
  assert.ok(restored.days[0].items[0].description.length <= 240);
});

test('shouldAcceptCalendarPayload blocks Phase 1 and degraded partial regression when complete data is displayed', () => {
  // Phase 1 (15 items, syncing=true) must NOT overwrite complete 620-item SWR snapshot
  const phase1Decision = shouldAcceptCalendarPayload({
    incoming: { success: true, stage: 'initial', syncing: true, totalLoaded: 15, days: [{ dateKey: '2027-01-01', count: 15, items: [] }] },
    hasCompleteData: true,
    isLoadMore: false,
    currentTotal: 620,
  });
  assert.equal(phase1Decision.accept, false);
  assert.equal(phase1Decision.reason, 'ignore-partial-stage');

  // Early mid-stage ('today') must also be blocked when complete data is on screen
  const midDecision = shouldAcceptCalendarPayload({
    incoming: { success: true, stage: 'today', syncing: true, totalLoaded: 120, days: [{ dateKey: '2027-01-01', count: 120, items: [] }] },
    hasCompleteData: true,
    isLoadMore: false,
    currentTotal: 620,
  });
  assert.equal(midDecision.accept, false);

  // Degraded partial fallback back to 15 items must not wipe 620 items
  const degradedDecision = shouldAcceptCalendarPayload({
    incoming: { success: true, stage: 'complete', syncing: false, partial: true, totalLoaded: 15, days: [{ dateKey: '2027-01-01', count: 15, items: [] }] },
    hasCompleteData: true,
    isLoadMore: false,
    currentTotal: 620,
  });
  assert.equal(degradedDecision.accept, false);
  assert.equal(degradedDecision.reason, 'ignore-degraded-partial');

  // Complete Phase 2 update IS accepted
  const completeDecision = shouldAcceptCalendarPayload({
    incoming: { success: true, stage: 'complete', syncing: false, partial: false, totalLoaded: 625, days: [{ dateKey: '2027-01-01', count: 480, items: [] }] },
    hasCompleteData: true,
    isLoadMore: false,
    currentTotal: 620,
  });
  assert.equal(completeDecision.accept, true);

  // Cold start without complete data DOES accept Phase 1
  const coldPhase1 = shouldAcceptCalendarPayload({
    incoming: { success: true, stage: 'initial', syncing: true, totalLoaded: 15, days: [{ dateKey: '2027-01-01', count: 15, items: [] }] },
    hasCompleteData: false,
    isLoadMore: false,
    currentTotal: 0,
  });
  assert.equal(coldPhase1.accept, true);
});

test('stabilizeActiveDayOrder prevents top-jump when Phase 2 prepends upcoming dramas above visible released dramas', () => {
  const prevItems = [
    makeItem('R1', '红蔷薇：寒晴', { upcoming: false, play_count: 100 }),
    makeItem('R2', '已上线剧2', { upcoming: false, play_count: 80 }),
  ];
  const nextItems = [
    makeItem('U1', '待上线剧1', { upcoming: true }),
    makeItem('U2', '待上线剧2', { upcoming: true }),
    makeItem('U3', '待上线剧3', { upcoming: true }),
    makeItem('R1', '红蔷薇：寒晴', { upcoming: false, play_count: 50000 }),
    makeItem('R2', '已上线剧2', { upcoming: false, play_count: 30000 }),
    makeItem('R3', '已上线剧3', { upcoming: false, play_count: 10000 }),
  ];

  const { pinnedIds, pendingTopCount } = stabilizeActiveDayOrder(prevItems, nextItems);
  assert.deepEqual(pinnedIds, ['R1', 'R2']);
  assert.equal(pendingTopCount, 3);

  const display = applyPinnedDayOrder(nextItems, pinnedIds);
  assert.deepEqual(display.map(i => i.series_id), ['R1', 'R2', 'U1', 'U2', 'U3', 'R3']);
  assert.equal(display[0].play_count, 50000, 'pinned items must carry refreshed Phase 2 metadata');

  // If prevItems[0] is still at index 0, no pinning needed
  const unchanged = stabilizeActiveDayOrder(prevItems, [
    makeItem('R1', '红蔷薇：寒晴', { upcoming: false }),
    makeItem('R2', '已上线剧2', { upcoming: false }),
    makeItem('R3', '已上线剧3', { upcoming: false }),
  ]);
  assert.equal(unchanged.pinnedIds, null);
  assert.equal(unchanged.pendingTopCount, 0);

  // Disjoint IDs do not pin
  const disjoint = stabilizeActiveDayOrder(prevItems, [makeItem('X1', '其他剧')]);
  assert.equal(disjoint.pinnedIds, null);
  assert.equal(disjoint.pendingTopCount, 0);
});
