const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isActiveMergeTask, partitionClearableMergeTasks } = require('./merge-records');

test('isActiveMergeTask identifies running, queued, and pending merges only', () => {
  assert.equal(isActiveMergeTask({ status: 'running' }), true);
  assert.equal(isActiveMergeTask({ status: 'queued' }), true);
  assert.equal(isActiveMergeTask({ status: 'pending' }), true);
  assert.equal(isActiveMergeTask({ status: 'completed' }), false);
  assert.equal(isActiveMergeTask({ status: 'failed' }), false);
  assert.equal(isActiveMergeTask({ status: 'stopped' }), false);
  assert.equal(isActiveMergeTask({ status: 'cancelled' }), false);
  assert.equal(isActiveMergeTask(null), false);
});

test('partitionClearableMergeTasks removes only finished records and never touches local video files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-merge-clear-'));
  const mergedFile = path.join(dir, 'sample-merged.mp4');
  fs.writeFileSync(mergedFile, 'fake-mp4-bytes');
  try {
    const tasks = [
      { id: 'm1', status: 'running', output: path.join(dir, 'running.mp4') },
      { id: 'm2', status: 'completed', output: mergedFile },
      { id: 'm3', status: 'failed', error: 'ffmpeg exited' },
      { id: 'm4', status: 'stopped', error: '已取消' },
      { id: 'm5', status: 'queued', output: path.join(dir, 'queued.mp4') },
    ];
    const result = partitionClearableMergeTasks(tasks);
    assert.equal(result.cleared, 3);
    assert.equal(result.remaining, 2);
    assert.deepEqual(result.kept.map(t => t.id), ['m1', 'm5']);
    // Local merged video file must remain intact on disk.
    assert.equal(fs.existsSync(mergedFile), true);
    assert.equal(fs.readFileSync(mergedFile, 'utf8'), 'fake-mp4-bytes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('partitionClearableMergeTasks handles empty or all-active lists safely', () => {
  assert.deepEqual(partitionClearableMergeTasks([]), { kept: [], cleared: 0, remaining: 0 });
  const onlyRunning = [{ id: 'r1', status: 'running' }];
  const res = partitionClearableMergeTasks(onlyRunning);
  assert.equal(res.cleared, 0);
  assert.equal(res.remaining, 1);
  assert.deepEqual(res.kept, onlyRunning);
});
