const assert = require('node:assert/strict');
const { mount } = require('./check-player-resume.cjs');
const key = 'hongguo:episode-group:A';
const start = async (options = {}) => {
  const ui = mount({ episodeCount: 11, storage: new Map([[key, '3']]),
    props: { target: { seriesId: 'A', vidIndex: 1, ts: 1 } }, ...options });
  await ui.flush();
  ui.metadata();
  await ui.flush();
  return ui;
};
const video = ui => ui.find(n => n.type === 'video').props;
const controls = ui => ui.find(n => n.props?.onGroupSeek).props;
const end = async ui => { await video(ui).onEnded(); await ui.flush(); ui.metadata(); await ui.flush(); };
const tick = ui => video(ui).onTimeUpdate({ currentTarget: ui.media });
(async () => {
  const { episodeGroups } = await import('../src/components/playerHelpers.mjs');
  const longSeries = Array.from({ length: 1003 }, (_, i) => ({ vid_index: i + 1 }));
  const middle = episodeGroups(longSeries, 10, 457);
  assert.equal(middle.groups.length, 101);
  assert.equal(middle.active.range, '451–460');
  assert.equal(middle.next.vid_index, 461);
  assert.equal(middle.window.at(-1).vid_index, 480);
  const tail = episodeGroups(longSeries, 10, 1003);
  assert.equal(tail.active.range, '1001–1003');
  assert.equal(tail.window.length, 3);
  assert.equal(tail.next, undefined);
  assert.deepEqual(tail.groups.flatMap(g => g.members), longSeries);

  const cleaned = [];
  const ui = await start({ local: true, settings: { auto_delete_watched: true },
    apiOverrides: { cleanupWatchedEpisode: async (sid, i) => { cleaned.push(i); return { success: true, count: 1, freed: 10 }; } } });
  assert.equal(controls(ui).grouping.groups.at(-1).range, '10–11');
  await end(ui);
  assert.equal(video(ui).src, 'file:///mock-2.mp4');
  assert.deepEqual(cleaned, []);
  controls(ui).onGroupSeek(controls(ui).grouping.active.members[2], 0.6);
  await ui.flush(); ui.metadata(); await ui.flush();
  assert.equal(ui.media.currentTime, 60);
  await end(ui);
  assert.equal(video(ui).src, 'file:///mock-4.mp4');
  assert.deepEqual(cleaned, [1, 3]);
  ui.unmount();

  const off = await start({ local: true, lockedIndexes: [2] });
  off.button('跨组连播').props.onClick(); await off.flush();
  await end(off);
  assert.equal(video(off).src, 'file:///mock-3.mp4');
  await end(off);
  assert.equal(controls(off).currentIndex, 3);
  off.unmount();

  const online = await start({ settings: { background_compat_transcode: true },
    prepare: async p => ({ success: true, url: 'hongguo-stream://mock-' + p.vidIndex, codec: p.prefetch ? 'h265' : 'h264' }) });
  const fetches = () => online.prepares.filter(p => p.prefetch);
  assert.equal(fetches().length, 2);
  tick(online); tick(online); tick(online); await online.flush();
  assert.equal(fetches().length, 4);
  for (let i = 0; i < 6; i++) { tick(online); await online.flush(); }
  const wanted = [2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(fetches().map(p => p.vidIndex), wanted);
  assert.ok(fetches().every(p => p.groupPrefetch));
  assert.deepEqual(online.transcodes.filter(p => p.prefetch).map(p => p.vidIndex), wanted);
  await end(online); await end(online); await end(online);
  assert.equal(controls(online).currentIndex, 4);
  tick(online); await online.flush();
  assert.deepEqual(fetches().map(p => p.vidIndex), [...wanted, 10, 11]);
  online.unmount();

  const mixed = await start({ localIndexes: [2, 3], settings: { background_compat_transcode: true } });
  assert.deepEqual(mixed.transcodes.filter(p => p.prefetch).map(p => p.vidIndex), [2, 3]);
  assert.equal(mixed.prepares.filter(p => p.prefetch).length, 0);
  tick(mixed); await mixed.flush();
  assert.deepEqual(mixed.prepares.filter(p => p.prefetch).map(p => p.vidIndex), [4, 5]);
  mixed.unmount();

  const storage = new Map();
  const toggle = await start({ storage, local: true, episodeCount: 132 });
  assert.equal(controls(toggle).grouping, null);
  toggle.button('多集合一').props.onClick(); await toggle.flush();
  assert.equal(storage.get(key), '10');
  assert.equal(controls(toggle).grouping.groups.at(-1).range, '131–132');
  toggle.button('多集合一').props.onClick(); await toggle.flush();
  assert.equal(controls(toggle).grouping, null);
  toggle.unmount();
  // Simulate two complete continuous movies with unequal chapter durations.
  // Seeking over a chapter must not release it or reload the element.
  const releases = [], deleted = [], sid = '777';
  const joined = await start({ seriesId: sid, storage: new Map([['hongguo:episode-group:' + sid, '3']]),
    props: { target: { seriesId: sid, vidIndex: 1, ts: 1 } },
    settings: { background_compat_transcode: true, auto_delete_watched: true },
    apiOverrides: {
      getSeriesEpisodes: async () => ({ success: true, data: { series_id: sid, total: 6, series_title: 'test',
        episodes: Array.from({ length: 6 }, (_, i) => ({ vid_index: i + 1, vid: String(1001 + i), status: 'missing' })) } }),
      checkCompatCache: async p => ({ success: true, ready: true, url: 'file:///part-' + p.vidIndex + '.mp4' }),
      prepareGroupMovie: async ({ parts }) => ({ success: true, url: 'file:///movie-' + parts[0].index + '.mp4',
        clips: [{ start: 0, duration: 20 }, { start: 20, duration: 30 }, { start: 50, duration: 50 }] }),
      releaseGroupMovie: async id => { releases.push(id); return { freed: 2097152 }; },
      cleanupWatchedEpisode: async (_, i) => { deleted.push(i); return { success: true, count: 1, freed: 1048576 }; },
    } });
  assert.equal(video(joined).src, 'file:///movie-1.mp4');
  joined.media.currentTime = 20.05;
  tick(joined); await joined.flush();
  assert.equal(controls(joined).currentIndex, 2);
  assert.equal(video(joined).src, 'file:///movie-1.mp4');
  assert.ok(joined.saves.some(([, n, time, meta]) => n === 1 && time === 20 && meta.duration === 20 && meta.ended));
  assert.deepEqual(deleted, []);
  const bar = controls(joined);
  bar.onGroupSeek(bar.grouping.active.members[2], .5);
  assert.equal(joined.media.currentTime, 75);
  video(joined).onSeeked({ currentTarget: joined.media });
  await joined.flush();
  assert.equal(controls(joined).currentIndex, 3);
  joined.media.currentTime = 100;
  await end(joined);
  assert.deepEqual(deleted, [1, 3]);
  assert.equal(releases.length, 1);
  assert.ok(joined.find(n => n.props?.className === 'group-cleanup-notice'));
  joined.unmount();
  console.log('PASS grouped seek, watched-only cleanup, tail, locks, continuous playback, bounded prefetch, conversion, toggle');
})().catch(e => { console.error(e); process.exitCode = 1; });
