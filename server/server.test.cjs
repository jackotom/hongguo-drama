const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp, makeTask } = require('./index.cjs');
const { Storage } = require('./storage.cjs');
const { mediaGuard } = require('./media.cjs');
const TOKEN = 'test-only-'.repeat(6);
const AUTH = `Bearer ${TOKEN}`;
const detail = { series_id: '123', series_title: '安全/剧名', total: 2, episodes: [{ vid: '456', vid_index: 1, title: '第一集' }, { vid: '789', vid_index: 2, title: '第二集' }] };
async function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-server-test-'));
  const app = createApp({ token: TOKEN, dataRoot: path.join(root, 'data'), downloadRoot: path.join(root, 'downloads'), autoStart: false, media: { series: async () => detail }, ...options });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const api = async (route, payload, headers = {}) => {
    const response = await fetch(base + route, { method: payload === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${TOKEN}`, ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
    return { status: response.status, body: await response.json() };
  };
  t.after(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { app, root, api, base };
}
test('requires a strong token and rejects unauthorized/cross-origin writes', async t => {
  assert.throws(() => createApp({ token: 'short' }), /HONGGUO_TOKEN/);
  const { api } = await setup(t);
  assert.equal((await api('/api/tasks', undefined, { Authorization: '' })).status, 401);
  assert.equal((await api('/api/status', undefined, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await api('/api/downloads', {}, { Authorization: '' })).status, 401);
  assert.equal((await api('/api/files/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', undefined, { Authorization: '' })).status, 401);
  assert.equal((await api('/api/tasks')).status, 200);
  assert.equal((await api('/api/downloads', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await api('/health', undefined, { Authorization: '' })).status, 200);
});
test('delete defaults to keeping video and optionally deletes only verified completed artifact', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const [first, second] = added.body.tasks.map(item => app.store.get(item.id));
  const file1 = app.store.output(first), file2 = app.store.output(second);
  fs.writeFileSync(file1, 'first'); fs.writeFileSync(file2, 'second');
  app.store.complete(first); app.store.complete(second);
  assert.equal((await api(`/api/tasks/${first.id}/delete`, { deleteFile: false })).status, 200);
  assert.ok(fs.existsSync(file1));
  assert.equal((await api(`/api/tasks/${second.id}/delete`, { deleteFile: true })).body.fileDeleted, true);
  assert.equal(fs.existsSync(file2), false);
  assert.equal(app.store.tasks.length, 1);
  assert.equal(app.store.get(first.id).archived, true);
  const again = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(again.body.tasks[0].id, first.id);
  assert.equal(first.archived, false);
  assert.equal(fs.readFileSync(file1, 'utf8'), 'first');
  await api(`/api/tasks/${first.id}/delete`, { deleteFile: false });
  assert.equal((await api(`/api/tasks/${first.id}/restore`, {})).status, 200);
});
test('delete blocks active tasks, changed artifacts and inputs of unfinished merge tasks', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const [first, second] = added.body.tasks.map(item => app.store.get(item.id));
  assert.equal((await api(`/api/tasks/${first.id}/delete`, { deleteFile: false })).status, 409);
  for (const task of [first, second]) { fs.writeFileSync(app.store.output(task), 'video'); app.store.complete(task); }
  fs.appendFileSync(app.store.output(first), 'changed');
  assert.equal((await api(`/api/tasks/${first.id}/delete`, { deleteFile: true })).status, 409);
  assert.ok(fs.existsSync(app.store.output(first)));
  delete first.artifact; app.store.complete(first);
  assert.equal((await api('/api/merge', { taskIds: [first.id, second.id] })).status, 202);
  assert.equal((await api(`/api/tasks/${first.id}/delete`, { deleteFile: true })).status, 409);
  assert.ok(fs.existsSync(app.store.output(first)));
  assert.equal((await api(`/api/tasks/${first.id}/delete`, { deleteFile: false })).status, 200);
  assert.equal((await api(`/api/tasks/${first.id}/restore`, {})).status, 200);
});
test('pause all persists and aborts active work; resume and cancel cover the whole queue', async t => {
  let started, aborted;
  const running = new Promise(resolve => { started = resolve; });
  const stopped = new Promise(resolve => { aborted = resolve; });
  const media = { series: async () => detail, download: async (_task, _store, signal) => {
    started();
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted(); reject(new Error('aborted')); }, { once: true }));
  } };
  const { app, api, root } = await setup(t, { media });
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  app.drain(); await running;
  assert.equal((await api('/api/tasks/pause-all', {})).body.count, 2);
  await stopped;
  assert.deepEqual(app.store.tasks.map(task => task.status), ['paused', 'paused']);
  const restored = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.deepEqual(restored.tasks.map(task => task.status), ['paused', 'paused']);
  const repeated = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(repeated.body.tasks[0].id, added.body.tasks[0].id);
  assert.equal((await api('/api/tasks/resume-all', {})).body.count, 2);
  assert.equal((await api('/api/tasks/cancel-all', {})).body.count, 2);
  assert.deepEqual(app.store.tasks.map(task => task.status), ['cancelled', 'cancelled']);
});
test('queue pause survives restart and holds newly submitted tasks until resume', async t => {
  let starts = 0;
  const { app, api, root } = await setup(t, { media: { series: async () => detail, download: async () => { starts++; } } });
  assert.equal((await api('/api/tasks/pause-all', {})).status, 200);
  await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  app.drain(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(starts, 0); assert.equal(app.store.tasks[0].status, 'queued');
  const restored = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.equal(restored.queuePaused, true); assert.equal(restored.tasks[0].status, 'queued');
  assert.equal((await api('/api/tasks/resume-all', {})).status, 200);
  assert.equal(app.store.queuePaused, false);
});
test('immediate resume waits for the aborted worker to release before restarting', async t => {
  let starts = 0, signalStopped, release;
  const stopped = new Promise(resolve => { signalStopped = resolve; });
  const media = { series: async () => detail, download: async (_task, _store, signal) => {
    starts++;
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => {
      if (starts === 1) { release = () => reject(Object.assign(new Error('late source rejection'), { code: 'BUSINESS_REJECTED' })); signalStopped(); }
      else reject(new Error('aborted'));
    }, { once: true }));
  } };
  const { app, api } = await setup(t, { media });
  await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  app.drain();
  await api('/api/tasks/pause-all', {}); await stopped;
  await api('/api/tasks/resume-all', {});
  assert.equal(starts, 1); release();
  for (let i = 0; i < 100 && starts < 2; i++) await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(starts, 2);
});
test('pause and archive roll back in memory if persistence fails', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const task = app.store.get(added.body.tasks[0].id);
  const original = app.store.save.bind(app.store);
  app.store.save = () => { throw new Error('storage failure'); };
  assert.throws(() => app.store.bulkStatus([task], 'paused', '已暂停', true), /storage failure/);
  assert.equal(app.store.queuePaused, false); assert.equal(task.status, 'queued');
  assert.throws(() => app.store.archiveMany([task], true), /storage failure/);
  assert.notEqual(task.archived, true);
  const newTask = makeTask({ type: 'merge', seriesId: '123', seriesTitle: '测试', taskIds: [] });
  task.archived = true;
  assert.throws(() => app.store.addAndRestore([newTask], [task]), /storage failure/);
  assert.equal(task.archived, true); assert.ok(!app.store.tasks.includes(newTask));
  app.store.save = original;
});
test('legacy state without queue flag preserves task IDs and file bytes', async t => {
  const { app, api, root } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const task = app.store.get(added.body.tasks[0].id), file = app.store.output(task);
  fs.writeFileSync(file, 'existing file bytes'); app.store.complete(task);
  const legacy = JSON.parse(fs.readFileSync(app.store.stateFile, 'utf8')); delete legacy.queuePaused;
  fs.writeFileSync(app.store.stateFile, JSON.stringify(legacy));
  const restored = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.equal(restored.queuePaused, false); assert.equal(restored.tasks[0].id, task.id);
  assert.equal(restored.tasks[0].status, 'completed'); assert.equal(fs.readFileSync(file, 'utf8'), 'existing file bytes');
});
test('batch retry filters selected statuses, skips duplicates and leaves other series intact', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const [first, second] = added.body.tasks.map(item => app.store.get(item.id));
  app.store.update(first, { status: 'failed' }); app.store.update(second, { status: 'interrupted' });
  const duplicate = makeTask({ type: 'download', seriesId: '123', seriesTitle: '测试', vid: first.vid, episodeIndex: 1, quality: 'auto' });
  duplicate.status = 'cancelled'; app.store.add([duplicate]);
  const retried = await api('/api/tasks/retry-batch', { seriesId: '123', statuses: ['failed', 'interrupted', 'cancelled'] });
  assert.equal(retried.body.count, 2); assert.equal(retried.body.skipped.length, 1);
  assert.equal(first.status, 'queued'); assert.equal(second.status, 'queued'); assert.equal(duplicate.status, 'cancelled');
});
test('merge preview reports gaps and atomic batch prevents duplicate active jobs', async t => {
  const { app, api } = await setup(t);
  const items = [
    ['123', '甲', '456', 1, 3], ['123', '甲', '987', 3, 3],
    ['124', '乙', '555', 1, 2], ['124', '乙', '556', 2, 2],
  ].map(([seriesId, seriesTitle, vid, episodeIndex, episodeTotal]) => makeTask({ type: 'download', seriesId, seriesTitle, vid, episodeIndex, episodeTotal, quality: 'auto' }));
  app.store.add(items);
  for (const task of items) { fs.writeFileSync(app.store.output(task), 'metadata'); app.store.complete(task); }
  const ids = items.map(task => task.id);
  const preview = await api('/api/merge/preview', { taskIds: ids });
  assert.deepEqual(preview.body.groups[0].missing, [2]);
  assert.equal(preview.body.groups[0].total, 3); assert.deepEqual(preview.body.groups[1].missing, []);
  assert.equal((await api('/api/merge', { taskIds: ids.slice(0, 2) })).status, 409);
  const single = await api('/api/merge', { taskIds: ids.slice(0, 2), confirmIncomplete: true });
  assert.equal(single.status, 202);
  const repeatedSingle = await api('/api/merge', { taskIds: ids.slice(0, 2), confirmIncomplete: true });
  assert.equal(repeatedSingle.body.task.id, single.body.task.id);
  await api(`/api/tasks/${single.body.task.id}/cancel`, {});
  const first = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false });
  assert.equal(first.body.added, 2);
  const second = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false });
  assert.equal(second.body.added, 0); assert.equal(second.body.reused.length, 2);
  assert.equal(app.store.tasks.filter(task => task.type === 'merge' && task.status === 'queued').length, 2);
  const completed = app.store.tasks.find(task => task.type === 'merge' && task.seriesId === '123' && task.status === 'queued');
  fs.writeFileSync(app.store.output(completed), 'merged'); app.store.complete(completed);
  const repeat = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: true });
  assert.equal(repeat.body.added, 1);
  const simultaneous = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: true });
  assert.equal(simultaneous.body.added, 0); assert.equal(simultaneous.body.reused.length, 2);
});
test('reusing an archived completed merge restores its record without creating a duplicate', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const tasks = added.body.tasks.map(item => app.store.get(item.id));
  for (const task of tasks) { fs.writeFileSync(app.store.output(task), 'input'); app.store.complete(task); }
  const ids = tasks.map(task => task.id);
  await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false });
  const merged = app.store.tasks.find(task => task.type === 'merge');
  fs.writeFileSync(app.store.output(merged), 'merged'); app.store.complete(merged);
  await api(`/api/tasks/${merged.id}/delete`, { deleteFile: false });
  assert.equal(merged.archived, true);
  const again = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false });
  assert.equal(again.body.added, 0); assert.equal(again.body.reused.length, 1);
  assert.equal(merged.archived, false); assert.equal(app.store.tasks.filter(task => task.type === 'merge').length, 1);
});
test('batch archive and restore preserve legacy task files', async t => {
  const { app, api, root } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const tasks = added.body.tasks.map(item => app.store.get(item.id));
  for (const task of tasks) { fs.writeFileSync(app.store.output(task), 'file'); app.store.complete(task); }
  const files = tasks.map(task => app.store.output(task));
  const archived = await api('/api/tasks/archive-batch', { taskIds: tasks.map(task => task.id) });
  assert.equal(archived.body.count, 2); assert.ok(files.every(file => fs.existsSync(file)));
  const restored = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.ok(restored.tasks.every(task => task.archived));
  assert.equal((await api('/api/tasks/restore-batch', { taskIds: tasks.map(task => task.id) })).body.count, 2);
  assert.equal(tasks[0].archived, false); assert.equal(fs.readFileSync(files[0], 'utf8'), 'file');
  await api(`/api/tasks/${tasks[0].id}/delete`, { deleteFile: false });
  assert.equal((await api(`/api/tasks/${tasks[0].id}/purge`, {})).status, 200);
  assert.equal(fs.readFileSync(files[0], 'utf8'), 'file');
});
test('recovery scans only application filenames and restores records without changing files', async t => {
  const { app, api, root } = await setup(t);
  const lost = makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '456', episodeIndex: 1, quality: 'auto' });
  const merged = makeTask({ type: 'merge', seriesId: '123', seriesTitle: detail.series_title, taskIds: [] });
  const file = app.store.output(lost), mergedFile = app.store.output(merged);
  fs.writeFileSync(file, 'existing episode'); fs.writeFileSync(mergedFile, 'existing merge');
  const outside = path.join(root, 'outside'); fs.writeFileSync(outside, 'do not alter');
  const symlinkTask = makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '789', episodeIndex: 2, quality: 'auto' });
  fs.symlinkSync(outside, app.store.artifactPath(symlinkTask));
  assert.equal((await api('/api/tasks/recover-files', { seriesId: null })).status, 202);
  let state;
  for (let i = 0; i < 100; i++) { state = (await api('/api/tasks')).body; if (!state.recovery.running) break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(state.recovery.added, 2);
  assert.equal(app.store.get(lost.id).vid, '456'); assert.equal(app.store.get(merged.id).recoveredWithoutInputs, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing episode');
  assert.equal(fs.readFileSync(mergedFile, 'utf8'), 'existing merge');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'do not alter');
  assert.ok(!app.store.tasks.some(task => task.id === symlinkTask.id));
  assert.equal((await api('/api/tasks/recover-files', { seriesId: null })).status, 202);
  for (let i = 0; i < 100; i++) { state = (await api('/api/tasks')).body; if (!state.recovery.running) break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(state.recovery.added, 0); assert.equal(app.store.tasks.length, 2);
});
test('recovery leaves orphan files untouched when source catalog is unavailable', async t => {
  const { app, api } = await setup(t, { media: { series: async () => { throw new Error('offline'); } } });
  const lost = makeTask({ type: 'download', seriesId: '123', seriesTitle: '测试', vid: '456', episodeIndex: 1, quality: 'auto' });
  const file = app.store.output(lost); fs.writeFileSync(file, 'preserved');
  await api('/api/tasks/recover-files', { seriesId: null });
  let state;
  for (let i = 0; i < 100; i++) { state = (await api('/api/tasks')).body; if (!state.recovery.running) break; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(state.recovery.added, 0); assert.equal(state.recovery.errors.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'preserved');
});
test('recovery does not register files after service shutdown', async t => {
  let release, started;
  const called = new Promise(resolve => { started = resolve; });
  const media = { series: async () => { started(); return new Promise(resolve => { release = () => resolve(detail); }); } };
  const { app, api } = await setup(t, { media });
  const lost = makeTask({ type: 'download', seriesId: '123', seriesTitle: '测试', vid: '456', episodeIndex: 1, quality: 'auto' });
  const file = app.store.output(lost); fs.writeFileSync(file, 'preserved');
  await api('/api/tasks/recover-files', { seriesId: null });
  await called; await app.close(); release();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(app.store.tasks.length, 0); assert.equal(fs.readFileSync(file, 'utf8'), 'preserved');
});
test('accepts only catalogue episode IDs and does not accept URLs or paths', async t => {
  const { api } = await setup(t);
  for (const payload of [{ seriesId: '../123', episodeIds: ['456'] }, { seriesId: '123', episodeIds: ['999'] }, { seriesId: '123', episodeIds: ['456'], url: 'http://127.0.0.1' }, { seriesId: '123', episodeIds: ['456'], directory: '/tmp' }, { seriesId: '123', episodeIds: ['456', '456'] }]) assert.equal((await api('/api/downloads', payload)).status, 400);
  const first = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const second = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(first.status, 202); assert.equal(first.body.tasks[0].id, second.body.tasks[0].id);
});
test('search exposes the source episode count as the result total', async t => {
  const { api } = await setup(t, {
    search: async () => ({
      success: true,
      results: [{ series_id: '1234567', series_title: '搜索剧', cover: '', episode_count: 77 }],
      hasMore: false,
    }),
  });
  const result = await api('/api/search?q=搜索剧');
  assert.equal(result.status, 200);
  assert.equal(result.body.results[0].total, 77);
});
test('a disconnected client aborts the in-flight search signal', async t => {
  let markStarted, markAborted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const aborted = new Promise(resolve => { markAborted = resolve; });
  const { base } = await setup(t, {
    search: async (_keyword, options) => {
      markStarted();
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          markAborted();
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    },
  });
  const request = http.get(`${base}/api/search?q=${encodeURIComponent('断连')}`, { headers: { Authorization: AUTH } });
  request.on('response', response => response.destroy());
  request.on('error', () => {});
  request.end();
  await started;
  request.destroy();
  await Promise.race([
    aborted,
    new Promise((_, reject) => setTimeout(() => reject(new Error('search signal was not aborted')), 1000)),
  ]);
});
test('persistent queue survives restart; running tasks require explicit retry', async t => {
  const { app, api, root } = await setup(t);
  const { body } = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  app.store.update(app.store.get(body.tasks[0].id), { status: 'running' });
  const loaded = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.equal(loaded.tasks[0].status, 'interrupted'); assert.equal(loaded.tasks[1].status, 'queued');
});
test('download quality uses the shared desktop and Android tiers', async t => {
  const { api, root } = await setup(t);
  const result = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'], quality: '540p' });
  assert.equal(result.status, 202);
  assert.equal(result.body.tasks[0].quality, '540p');
  const loaded = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.equal(loaded.tasks[0].quality, '540p');
});
test('task listing reuses each reconciled artifact path', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const task = app.store.get(added.body.tasks[0].id);
  fs.writeFileSync(app.store.output(task), Buffer.alloc(2048));
  app.store.complete(task);
  const artifact = app.store.artifact.bind(app.store);
  let checks = 0;
  app.store.artifact = task => { checks++; return artifact(task); };
  const listed = await api('/api/tasks');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.tasks[0].file, path.relative(app.store.root, app.store.artifactPath(task)));
  assert.equal(checks, 1, 'completed artifacts must be checked once per task-list request');
});
test('downloads wait one second after completion and shutdown cancels queued wakeups', async t => {
  let calls = 0;
  const { app, api } = await setup(t, { media: { series: async () => detail, download: async () => { calls++; } } });
  await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  try {
    app.drain(); await turn(); await turn();
    assert.equal(calls, 1, 'the next download must not start immediately');
    t.mock.timers.tick(999); await turn(); assert.equal(calls, 1);
    t.mock.timers.tick(1); await turn(); await turn(); assert.equal(calls, 2);
    app.store.add([makeTask({ type: 'download', seriesId: '123', vid: '999', episodeIndex: 3, quality: 'auto' })]);
    app.drain(); await app.close();
    t.mock.timers.tick(1000); await turn(); assert.equal(calls, 2, 'shutdown must not start another download');
  } finally { t.mock.timers.reset(); }
});
test('rejects destination symlinks and never overwrites a conflicting file', async t => {
  const { app, api, root } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const task = app.store.get(added.body.tasks[0].id), file = app.store.output(task), outside = path.join(root, 'outside');
  fs.writeFileSync(outside, 'keep'); fs.symlinkSync(outside, file);
  assert.throws(() => app.store.output(task), /普通文件/); assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  fs.unlinkSync(file); fs.rmdirSync(path.dirname(file)); fs.symlinkSync(root, path.dirname(file));
  assert.throws(() => app.store.output(task), /符号链接/);
});
test('CDN guard blocks arbitrary destinations and redirect escapes', () => {
  for (const url of ['http://v.qznovelvod.com/a.mp4', 'https://127.0.0.1/a', 'https://example.org/a', 'https://qznovelvod.com.evil.org/a', 'https://v.bdcgslb.com.evil.org/a', 'http://v.bdcgslb.com/a', 'https://user:pass@v.qznovelvod.com/a']) assert.throws(() => mediaGuard(url));
  const guard = mediaGuard('https://v.qznovelvod.com/a');
  assert.equal(guard.proxy, false);
  assert.doesNotThrow(() => guard.beforeRedirect({}, { headers: { location: 'https://v.bdcgslb.com/video.mp4' } }, { url: 'https://v.qznovelvod.com/a' }));
  const redirected = mediaGuard('https://v.bdcgslb.com/video.mp4');
  assert.throws(() => redirected.beforeRedirect({}, { headers: { location: 'https://127.0.0.1/' } }, { url: 'https://v.bdcgslb.com/video.mp4' }));
  assert.throws(() => guard.beforeRedirect({}, { headers: { location: 'https://127.0.0.1/' } }, { url: 'https://v.qznovelvod.com/a' }));
});
test('cancel state is persisted before abort and late completion cannot revive it', async t => {
  let abortedStatus, release;
  const { app, api } = await setup(t, { media: { series: async () => detail, download: async (task, store, signal) => new Promise(resolve => { release = resolve; signal.addEventListener('abort', () => { abortedStatus = JSON.parse(fs.readFileSync(store.stateFile)).tasks[0].status; resolve(); }); }) } });
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  app.drain();
  const cancelled = await api(`/api/tasks/${added.body.tasks[0].id}/cancel`, {});
  assert.equal(cancelled.status, 200); assert.equal(abortedStatus, 'cancelled'); release();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(app.store.tasks[0].status, 'cancelled');
});
test('merge rejects unrelated, duplicate or missing files and sorts by episode', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const ids = added.body.tasks.map(task => task.id);
  assert.equal((await api('/api/merge', { taskIds: ids })).status, 400);
  for (const task of app.store.tasks) { fs.writeFileSync(app.store.output(task), 'metadata-only fixture, never a playback video'); app.store.update(task, { status: 'completed' }); }
  assert.equal((await api('/api/merge', { taskIds: [ids[0], ids[0]] })).status, 400);
  const merged = await api('/api/merge', { taskIds: [...ids].reverse() });
  assert.equal(merged.status, 202); assert.deepEqual(app.store.get(merged.body.task.id).taskIds, ids);
});
test('failed persistence rolls status back before cancellation occurs', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const oldSave = app.store.save; app.store.save = () => { throw new Error('write failed'); };
  assert.equal((await api(`/api/tasks/${added.body.tasks[0].id}/cancel`, {})).status, 500);
  assert.equal(app.store.tasks[0].status, 'queued'); app.store.save = oldSave;
});
test('progress persistence failure aborts work safely and stops queue', async t => {
  let updateProgress, aborted = false;
  const { app, api } = await setup(t, { media: { series: async () => detail, download: async (task, store, signal, update) => new Promise(resolve => { updateProgress = update; signal.addEventListener('abort', () => { aborted = true; resolve(); }); }) } });
  await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  app.drain(); const save = app.store.save; app.store.save = () => { throw new Error('disk full'); };
  assert.doesNotThrow(() => updateProgress(10));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(aborted, true); assert.equal(app.store.tasks[1].status, 'queued'); assert.equal((await api('/health')).status, 503);
  await app.close(); app.store.save = save;
});
test('explicit source rejection pauses pending episodes without another request', async t => {
  let calls = 0;
  const { app, api } = await setup(t, { media: { series: async () => detail, download: async () => { calls++; throw Object.assign(new Error('没有完整片源'), { code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'app', code: 'HTTP_403' }] }); } } });
  await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] }); app.drain();
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1); assert.equal(app.store.tasks[0].status, 'failed'); assert.equal(app.store.tasks[1].status, 'interrupted');
});
for (const status of [403, 429]) {
  test(`CDN HTTP ${status} pauses pending downloads without another request`, async t => {
    let calls = 0;
    const { app, api } = await setup(t, { media: { series: async () => detail, download: async () => { calls++; throw Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } }); } } });
    await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] }); app.drain();
    await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1); assert.equal(app.store.tasks[0].status, 'failed'); assert.equal(app.store.tasks[1].status, 'interrupted');
  });
}
test('replaced task mount stops persistence without creating a new state file', async t => {
  const { app } = await setup(t);
  const dir = app.store.dataRoot; fs.renameSync(dir, dir + '-old'); fs.mkdirSync(dir);
  assert.throws(() => app.store.save(), /挂载已变化/); assert.equal(fs.existsSync(path.join(dir, 'tasks.json')), false);
});
test('retry cannot duplicate another active task for the same episode and quality', async t => {
  const { api } = await setup(t);
  const first = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  await api(`/api/tasks/${first.body.tasks[0].id}/cancel`, {});
  const second = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.notEqual(first.body.tasks[0].id, second.body.tasks[0].id);
  assert.equal((await api(`/api/tasks/${first.body.tasks[0].id}/retry`, {})).status, 409);
});
test('completed task with a deleted artifact is requeued instead of reused', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const id = added.body.tasks[0].id, task = app.store.get(id), file = app.store.output(task);
  fs.writeFileSync(file, 'stub completed artifact'); app.store.update(task, { status: 'completed', progress: 100 });
  const reuse = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(reuse.status, 202); assert.equal(reuse.body.tasks[0].id, id); assert.equal(app.store.get(id).status, 'completed');
  fs.rmSync(file);
  const redownload = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(redownload.status, 202); assert.equal(redownload.body.tasks[0].id, id);
  assert.equal(app.store.tasks.filter(item => item.type === 'download' && item.vid === '456').length, 1);
  assert.equal(app.store.get(id).status, 'queued');
});
test('missing download mount returns safe 409 and interrupts queued downloads', async t => {
  const { app, api, root } = await setup(t);
  await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  fs.rmSync(path.join(root, 'downloads'), { recursive: true, force: true });
  const result = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(result.status, 409); assert.equal(result.body.code, 'MOUNT_CHANGED');
  assert.equal(result.body.error.includes(root), false);
  assert.deepEqual(app.store.tasks.map(task => task.status), ['interrupted', 'interrupted']);
});
test('changed completed artifact is requeued by repeated submission', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  const id = added.body.tasks[0].id, task = app.store.get(id), file = app.store.output(task);
  fs.writeFileSync(file, 'verified fixture'); app.store.complete(task);
  fs.appendFileSync(file, ' changed');
  const repeated = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(repeated.status, 202); assert.equal(repeated.body.tasks[0].id, id);
  assert.equal(app.store.get(id).status, 'queued');
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readdirSync(path.dirname(file)).some(name => name.startsWith(`.invalid-${id}-`)), true);
});
test('missing, zero-size and non-regular completed artifacts become interrupted', async t => {
  const { app, api } = await setup(t);
  const tasks = [1, 2, 3].map(index => makeTask({ type: 'download', seriesId: '123', seriesTitle: '测试', vid: String(100 + index), episodeIndex: index, quality: 'auto' }));
  app.store.add(tasks);
  for (const task of tasks) { fs.writeFileSync(app.store.output(task), 'verified fixture'); app.store.complete(task); }
  fs.rmSync(app.store.output(tasks[0]));
  fs.truncateSync(app.store.output(tasks[1]), 0);
  fs.rmSync(app.store.output(tasks[2])); fs.mkdirSync(app.store.output(tasks[2]));
  const listed = await api('/api/tasks');
  assert.equal(listed.status, 200);
  for (const task of tasks) {
    assert.equal(app.store.get(task.id).status, 'interrupted');
    assert.equal(listed.body.tasks.find(item => item.id === task.id).file, undefined);
  }
});
test('startup removes stale download staging directories only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-server-cleanup-'));
  const data = path.join(root, 'data'), downloads = path.join(root, 'downloads'), series = path.join(downloads, '测试_123');
  fs.mkdirSync(data); fs.mkdirSync(series, { recursive: true });
  const stale = path.join(series, '.download-A1B2C3'); fs.mkdirSync(stale); fs.writeFileSync(path.join(stale, 'input.mp4'), 'partial');
  const userDir = path.join(series, '.download-notes'); fs.mkdirSync(userDir);
  const keep = path.join(series, '.download-note'); fs.writeFileSync(keep, 'keep');
  new Storage(data, downloads);
  assert.equal(fs.existsSync(stale), false); assert.equal(fs.readFileSync(keep, 'utf8'), 'keep');
  assert.equal(fs.existsSync(userDir), true);
  fs.rmSync(root, { recursive: true, force: true });
});
test('merge defaults to fast lossless mode and keeps compatible mode separate from fast merge reuse', async t => {
  const { app, api } = await setup(t);
  const status = await api('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.mergeCompatibleDefault, false);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const tasks = added.body.tasks.map(item => app.store.get(item.id));
  for (const task of tasks) { fs.writeFileSync(app.store.output(task), 'episode'); app.store.complete(task); }
  const ids = tasks.map(task => task.id);
  const fast = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false });
  assert.equal(fast.status, 202);
  assert.equal(fast.body.added, 1);
  assert.equal(fast.body.tasks[0].compatible, false);
  const compatPreview = await api('/api/merge/preview', { taskIds: ids, compatible: true });
  assert.equal(compatPreview.body.groups[0].existing, null);
  const compat = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false, compatible: true });
  assert.equal(compat.status, 202);
  assert.equal(compat.body.added, 1);
  assert.equal(compat.body.tasks[0].compatible, true);
  const compatAgain = await api('/api/merge/batch', { taskIds: ids, repeatCompleted: false, compatible: true });
  assert.equal(compatAgain.body.added, 0);
  assert.equal(compatAgain.body.reused.length, 1);
});
test('batch delete removes records and NAS files safely while skipping merge-referenced inputs, and purge-batch clears archived records', async t => {
  const { app, api } = await setup(t);
  const items = [
    ['123', '剧A', '456', 1], ['123', '剧A', '789', 2],
    ['124', '剧B', '555', 1], ['124', '剧B', '556', 2],
  ].map(([seriesId, seriesTitle, vid, episodeIndex]) => makeTask({ type: 'download', seriesId, seriesTitle, vid, episodeIndex, quality: 'auto' }));
  app.store.add(items);
  for (const task of items) { fs.writeFileSync(app.store.output(task), 'video-bytes'); app.store.complete(task); }
  // Reference 剧A episodes in an unfinished merge task
  assert.equal((await api('/api/merge', { taskIds: [items[0].id, items[1].id] })).status, 202);
  // Batch delete with deleteFile=true: 剧A skipped, 剧B deleted with files!
  const del = await api('/api/tasks/delete-batch', { taskIds: items.map(t => t.id), deleteFile: true });
  assert.equal(del.status, 200);
  assert.equal(del.body.count, 2);
  assert.equal(del.body.filesDeleted, 2);
  assert.equal(del.body.skipped.length, 2);
  assert.equal(fs.existsSync(app.store.output(items[0])), true);
  assert.equal(fs.existsSync(app.store.output(items[2])), false);
  assert.equal(fs.existsSync(app.store.output(items[3])), false);
  // Batch archive (deleteFile=false) then purge-batch
  const mergeTask = app.store.tasks.find(task => task.type === 'merge');
  fs.writeFileSync(app.store.output(mergeTask), 'merged'); app.store.complete(mergeTask);
  const arch = await api('/api/tasks/delete-batch', { taskIds: [items[0].id, items[1].id], deleteFile: false });
  assert.equal(arch.status, 200);
  assert.equal(arch.body.count, 2);
  assert.equal(fs.existsSync(app.store.output(items[0])), true);
  const purged = await api('/api/tasks/purge-batch', { taskIds: [items[0].id, items[1].id] });
  assert.equal(purged.status, 200);
  assert.equal(purged.body.count, 2);
  assert.equal(fs.existsSync(app.store.output(items[0])), true);
  const mergeFile = app.store.output(mergeTask);
  assert.equal(fs.existsSync(mergeFile), true);
  const delMerge = await api('/api/tasks/delete-batch', { taskIds: [mergeTask.id], deleteFile: true });
  assert.equal(delMerge.status, 200);
  assert.equal(delMerge.body.count, 1);
  assert.equal(delMerge.body.filesDeleted, 1);
  assert.equal(fs.existsSync(mergeFile), false);
});
test('file deletion and recover-files are mutually exclusive, and storage deduplicates by task id across restarts', async t => {
  let releaseSeries, startedSeries;
  const seriesCalled = new Promise(resolve => { startedSeries = resolve; });
  const media = {
    series: async () => {
      startedSeries();
      return new Promise(resolve => { releaseSeries = () => resolve(detail); });
    },
  };
  const { app, api, root } = await setup(t, { media });
  const items = [
    makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '456', episodeIndex: 1, quality: 'auto' }),
    makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '789', episodeIndex: 2, quality: 'auto' }),
  ];
  app.store.add(items);
  for (const task of items) { fs.writeFileSync(app.store.output(task), 'video'); app.store.complete(task); }
  const orphan = makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '456', episodeIndex: 1, quality: 'auto' });
  fs.writeFileSync(app.store.output(orphan), 'orphan');

  // While recover-files is running, both single and batch deleteFile=true must return 409.
  assert.equal((await api('/api/tasks/recover-files', { seriesId: null })).status, 202);
  await seriesCalled;
  assert.equal((await api('/api/tasks/delete-batch', { taskIds: [items[0].id], deleteFile: true })).status, 409);
  assert.equal((await api(`/api/tasks/${items[0].id}/delete`, { deleteFile: true })).status, 409);
  releaseSeries();
  for (let i = 0; i < 100; i++) {
    if (!(await api('/api/tasks')).body.recovery.running) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  // While delete-batch (deleteFile=true) is unlinking, recover-files must return 409.
  let releaseUnlink, startedUnlink;
  const unlinkCalled = new Promise(resolve => { startedUnlink = resolve; });
  const origUnlink = fs.promises.unlink;
  t.mock.method(fs.promises, 'unlink', async (target) => {
    startedUnlink();
    await new Promise(resolve => { releaseUnlink = resolve; });
    return origUnlink(target);
  });
  const deleting = api('/api/tasks/delete-batch', { taskIds: [items[0].id], deleteFile: true });
  await unlinkCalled;
  assert.equal((await api('/api/tasks/recover-files', { seriesId: null })).status, 409);
  releaseUnlink();
  assert.equal((await deleting).status, 200);

  // Storage deduplicates by task.id on restoreMany / restore / add so restart never fails with duplicate IDs.
  const cloned = { ...items[1] };
  app.store.restoreMany([cloned, { ...items[1] }]);
  app.store.restore({ ...items[1] }, 0);
  app.store.add([{ ...items[1] }]);
  assert.equal(app.store.tasks.filter(item => item.id === items[1].id).length, 1);
  const reloaded = new Storage(path.join(root, 'data'), path.join(root, 'downloads'));
  assert.equal(reloaded.tasks.filter(item => item.id === items[1].id).length, 1);
});
test('/api/merge/preview enforces upstream reading concurrency limit', async t => {
  const releases = [];
  let calls = 0;
  let twoStarted;
  const bothRunning = new Promise(resolve => { twoStarted = resolve; });
  const media = {
    series: async () => {
      calls++;
      if (calls > 2) return detail;
      if (calls === 2) twoStarted();
      return new Promise(resolve => releases.push(() => resolve(detail)));
    },
  };
  const { app, api } = await setup(t, { media });
  const items = [
    makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '456', episodeIndex: 1, quality: 'auto' }),
    makeTask({ type: 'download', seriesId: '123', seriesTitle: detail.series_title, vid: '789', episodeIndex: 2, quality: 'auto' }),
  ];
  app.store.add(items);
  for (const task of items) { fs.writeFileSync(app.store.output(task), 'video'); app.store.complete(task); }
  const first = api('/api/series/123');
  const second = api('/api/series/123');
  await bothRunning;
  const blocked = await api('/api/merge/preview', { taskIds: items.map(item => item.id) });
  assert.equal(blocked.status, 429);
  for (const release of releases) release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  const allowed = await api('/api/merge/preview', { taskIds: items.map(item => item.id) });
  assert.equal(allowed.status, 200);
});
test('paused tasks cannot be deleted/archived, and cancelled merges do not block deleting episode files', async t => {
  const { app, api } = await setup(t);
  const added = await api('/api/downloads', { seriesId: '123', episodeIds: ['456', '789'] });
  const [ep1, ep2] = added.body.tasks.map(item => app.store.get(item.id));
  await api('/api/tasks/pause-all', {});
  assert.equal(ep1.status, 'paused');
  assert.equal((await api(`/api/tasks/${ep1.id}/delete`, { deleteFile: false })).status, 409);
  const batchDel = await api('/api/tasks/delete-batch', { taskIds: [ep1.id], deleteFile: false });
  assert.equal(batchDel.body.count, 0);
  assert.deepEqual(batchDel.body.skipped, [ep1.id]);

  // If queue is resumed while a legacy paused task somehow exists, re-downloading requeues it.
  await api('/api/tasks/resume-all', {});
  app.store.update(ep1, { status: 'paused', archived: true });
  const redownload = await api('/api/downloads', { seriesId: '123', episodeIds: ['456'] });
  assert.equal(redownload.status, 202);
  assert.equal(ep1.archived, false);
  assert.equal(ep1.status, 'queued');

  // Active queued merge blocks deleting input files, but cancelled merge releases inputs and rejects retry once inputs are gone.
  for (const task of [ep1, ep2]) { fs.writeFileSync(app.store.output(task), 'video'); app.store.complete(task); }
  const merged = await api('/api/merge', { taskIds: [ep1.id, ep2.id] });
  const mergeId = merged.body.task.id;
  assert.equal((await api(`/api/tasks/${ep1.id}/delete`, { deleteFile: true })).status, 409);
  assert.equal((await api(`/api/tasks/${mergeId}/cancel`, {})).status, 200);
  assert.equal((await api(`/api/tasks/${ep1.id}/delete`, { deleteFile: true })).status, 200);
  assert.equal(fs.existsSync(app.store.output(ep1)), false);
  const retryMerge = await api(`/api/tasks/${mergeId}/retry`, {});
  assert.equal(retryMerge.status, 409);
  assert.match(retryMerge.body.error, /原分集/);
});

test('password mode supports cookie login, restart persistence, password change invalidation, logout revocation, and Basic Auth', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-pass-auth-'));
  const dataRoot = path.join(root, 'data');
  const downloadRoot = path.join(root, 'downloads');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const start = async (opts) => {
    const app = createApp({ dataRoot, downloadRoot, autoStart: false, media: { series: async () => detail }, ...opts });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    return { app, base: `http://127.0.0.1:${app.server.address().port}` };
  };

  let { app, base } = await start({ username: 'admin', password: 'my-secret-password' });
  t.after(async () => { await app.close(); });

  // Mode endpoint exposes only enabled modes and current cookie session status
  const modeBefore = await (await fetch(`${base}/api/auth/mode`)).json();
  assert.deepEqual(modeBefore, { success: true, passwordLogin: true, tokenLogin: false, authenticated: false });

  // Cross-origin login is rejected
  const crossOrigin = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ username: 'admin', password: 'my-secret-password' }),
  });
  assert.equal(crossOrigin.status, 403);

  // Wrong password fails with 401
  const badLogin = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);

  // Valid login issues HttpOnly SameSite=Strict cookie
  const loginRes = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'my-secret-password' }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /^hongguo_session=[^;]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
  const cookiePair = setCookie.split(';')[0];

  const modeAfter = await (await fetch(`${base}/api/auth/mode`, { headers: { Cookie: cookiePair } })).json();
  assert.equal(modeAfter.authenticated, true);

  const statusCookie = await fetch(`${base}/api/status`, { headers: { Cookie: cookiePair } });
  assert.equal(statusCookie.status, 200);
  const statusJson = await statusCookie.json();
  assert.deepEqual(statusJson.authModes, { password: true, token: false });

  // Basic Auth also works for scripts
  const basicAuth = `Basic ${Buffer.from('admin:my-secret-password', 'utf8').toString('base64')}`;
  assert.equal((await fetch(`${base}/api/tasks`, { headers: { Authorization: basicAuth } })).status, 200);
  // Bearer is rejected in password-only mode
  assert.equal((await fetch(`${base}/api/tasks`, { headers: { Authorization: AUTH } })).status, 401);

  // Cookie survives container restart with persisted /data/.session-secret
  await app.close();
  ({ app, base } = await start({ username: 'admin', password: 'my-secret-password' }));
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: cookiePair } })).status, 200);

  // Second device cookie + unauthenticated logout must not rotate secret
  const loginOther = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'my-secret-password' }),
  });
  const otherCookie = (loginOther.headers.get('set-cookie') || '').split(';')[0];
  assert.equal((await fetch(`${base}/api/logout`, { method: 'POST' })).status, 200);
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: cookiePair } })).status, 200);
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: otherCookie } })).status, 200);

  // Authenticated logout rotates /data/.session-secret: invalidates all devices and does not resurrect after restart
  const logoutRes = await fetch(`${base}/api/logout`, { method: 'POST', headers: { Cookie: cookiePair } });
  assert.equal(logoutRes.status, 200);
  assert.match(logoutRes.headers.get('set-cookie') || '', /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: cookiePair } })).status, 401);
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: otherCookie } })).status, 401);
  await app.close();
  ({ app, base } = await start({ username: 'admin', password: 'my-secret-password' }));
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: cookiePair } })).status, 401);
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: otherCookie } })).status, 401);

  // New login cookie is invalidated when password changes on restart
  const login2 = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'my-secret-password' }),
  });
  const cookie2 = (login2.headers.get('set-cookie') || '').split(';')[0];
  await app.close();
  ({ app, base } = await start({ username: 'admin', password: 'rotated-password' }));
  assert.equal((await fetch(`${base}/api/status`, { headers: { Cookie: cookie2 } })).status, 401);
});

test('dual mode accepts Cookie, Basic Auth, and Bearer HONGGUO_TOKEN simultaneously; token-only creates no session secret', async t => {
  const { root: tokenRoot, base: tokenBase } = await setup(t);
  assert.equal(fs.existsSync(path.join(tokenRoot, 'data', '.session-secret')), false);
  const tokenMode = await (await fetch(`${tokenBase}/api/auth/mode`)).json();
  assert.deepEqual(tokenMode, { success: true, passwordLogin: false, tokenLogin: true, authenticated: false });
  const tokenLoginAttempt = await fetch(`${tokenBase}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'secret' }),
  });
  assert.equal(tokenLoginAttempt.status, 400);

  const { base: dualBase } = await setup(t, { token: TOKEN, username: 'admin', password: 'dual-password' });
  const dualMode = await (await fetch(`${dualBase}/api/auth/mode`)).json();
  assert.deepEqual(dualMode, { success: true, passwordLogin: true, tokenLogin: true, authenticated: false });

  const loginRes = await fetch(`${dualBase}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'dual-password' }),
  });
  assert.equal(loginRes.status, 200);
  const cookiePair = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  const basicAuth = `Basic ${Buffer.from('admin:dual-password', 'utf8').toString('base64')}`;

  assert.equal((await fetch(`${dualBase}/api/status`, { headers: { Cookie: cookiePair } })).status, 200);
  assert.equal((await fetch(`${dualBase}/api/status`, { headers: { Authorization: basicAuth } })).status, 200);
  assert.equal((await fetch(`${dualBase}/api/status`, { headers: { Authorization: AUTH } })).status, 200);
});
