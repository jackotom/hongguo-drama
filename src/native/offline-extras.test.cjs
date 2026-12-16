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
