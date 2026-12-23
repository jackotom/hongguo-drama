const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  sidecarPathsFor,
  hasOfflineExtras,
  saveOfflineExtras,
  loadOfflineExtras,
  relinkDownloadTasks,
  formatEpisodeRanges,
  summarizeMergeCoverage,
  mergeDanmakuSidecars,
} = require('./offline-extras.js');

test('saveOfflineExtras and loadOfflineExtras persist and read danmaku & comments sidecars', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-offline-extras-'));
  try {
    const videoPath = path.join(dir, '第001集.mp4');
    fs.writeFileSync(videoPath, 'fake-mp4');

    const saved = await saveOfflineExtras(videoPath, {
      danmaku: [{ id: '1', text: '前方高能', offsetMs: 1200 }],
      comments: [{ id: 'c1', text: '好看', user: '测试' }],
      meta: { vid: 'v1', seriesId: 's1' },
    });
    assert.deepEqual(saved, { hasDanmaku: true, hasComments: true });
    assert.deepEqual(hasOfflineExtras(videoPath), { hasDanmaku: true, hasComments: true });

    const { danmakuPath, commentsPath } = sidecarPathsFor(videoPath);
    assert.ok(fs.existsSync(danmakuPath));
    assert.ok(fs.existsSync(commentsPath));

    const loaded = await loadOfflineExtras(videoPath);
    assert.equal(loaded.danmaku.items[0].text, '前方高能');
    assert.equal(loaded.comments.items[0].text, '好看');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('relinkDownloadTasks repairs moved video files and refreshes sidecar flags', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-relink-'));
  try {
    const movedDir = path.join(root, '新目录', '逆袭短剧');
    fs.mkdirSync(movedDir, { recursive: true });
    const movedFile = path.join(movedDir, '第002集.mp4');
    fs.writeFileSync(movedFile, '0123456789');
    await saveOfflineExtras(movedFile, { danmaku: [{ text: '离线弹幕' }] });

    const tasks = [
      {
        id: 't1',
        status: 'completed',
        savePath: path.join(root, '旧目录', '逆袭短剧', '第002集.mp4'),
        filename: '第002集.mp4',
        totalBytes: 10,
        hongguoInfo: { series_title: '逆袭短剧', vid_index: 2 },
      },
      {
        id: 't2',
        status: 'completed',
        savePath: path.join(root, '旧目录', '不存在的剧', '第009集.mp4'),
        filename: '第009集.mp4',
        totalBytes: 99,
        hongguoInfo: { series_title: '不存在的剧', vid_index: 9 },
      },
    ];

    const summary = relinkDownloadTasks(tasks, [path.join(root, '新目录')]);
    assert.equal(summary.relinked, 1);
    assert.equal(summary.missing, 1);
    assert.equal(tasks[0].savePath, movedFile);
    assert.equal(tasks[0].hasDanmaku, true);
    assert.equal(tasks[0].hasComments, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('summarizeMergeCoverage detects missing episodes and counts available danmaku', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-merge-cov-'));
  try {
    const ep1 = path.join(dir, '剧_第001集.mp4');
    const ep2 = path.join(dir, '剧_第002集.mp4');
    const ep5 = path.join(dir, '剧_第005集.mp4');
    for (const p of [ep1, ep2, ep5]) fs.writeFileSync(p, 'mp4');
    await saveOfflineExtras(ep1, { danmaku: [{ time: 1.5, text: '开头' }] });

    assert.equal(formatEpisodeRanges([3, 4, 6, 7, 8, 10]), '第 3–4 集、第 6–8 集、第 10 集');
    const cov = summarizeMergeCoverage({
      ordered: [
        { vid_index: 1, path: ep1 },
        { vid_index: 2, path: ep2 },
        { vid_index: 5, path: ep5 },
      ],
      expectedTotal: 7,
      pendingCount: 2,
    });
    assert.equal(cov.downloadedCount, 3);
    assert.equal(cov.expectedTotal, 7);
    assert.deepEqual(cov.missingEpisodes, [3, 4, 6, 7]);
    assert.equal(cov.missingSummary, '第 3–4 集、第 6–7 集');
    assert.equal(cov.pendingCount, 2);
    assert.equal(cov.danmakuCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeDanmakuSidecars offsets timestamps by episode durations and preserves gaps for episodes without danmaku', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-merge-dm-'));
  try {
    const ep1 = path.join(dir, 'ep1.mp4');
    const ep2 = path.join(dir, 'ep2.mp4');
    const ep3 = path.join(dir, 'ep3.mp4');
    const out = path.join(dir, '测试剧_合集.mp4');
    for (const p of [ep1, ep2, ep3]) fs.writeFileSync(p, 'mp4');
    await saveOfflineExtras(ep1, {
      danmaku: [
        { time: 2.5, text: '第一集弹幕A' },
        { time: 10, text: '第一集弹幕B' },
      ],
    });
    // ep2 intentionally has no danmaku sidecar
    await saveOfflineExtras(ep3, {
      danmaku: [{ time: 3.25, text: '第三集弹幕' }],
    });

    const res = await mergeDanmakuSidecars({
      ordered: [
        { vid_index: 1, path: ep1 },
        { vid_index: 2, path: ep2 },
        { vid_index: 3, path: ep3 },
      ],
      durations: [60.5, 45.0, 50.0],
      outputVideoPath: out,
      seriesId: '123456',
      seriesTitle: '测试剧',
    });
    assert.equal(res.written, true);
    assert.equal(res.itemCount, 3);
    assert.equal(res.matchedEpisodes, 2);
    assert.equal(res.emptyEpisodes, 1);

    const loaded = await loadOfflineExtras(out, 'danmaku');
    assert.equal(loaded.danmaku.merged, true);
    assert.equal(loaded.danmaku.items.length, 3);
    assert.equal(loaded.danmaku.items[0].time, 2.5);
    assert.equal(loaded.danmaku.items[1].time, 10);
    // 60.5 + 45.0 + 3.25 = 108.75 (ep2 duration preserved as gap)
    assert.equal(loaded.danmaku.items[2].time, 108.75);
    assert.equal(loaded.danmaku.items[2].episode_index, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
