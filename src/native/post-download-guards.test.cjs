const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { isActiveMergeTask } = require('./merge-records');

function loadMainGuardsFixture() {
  const main = fs.readFileSync(path.resolve(__dirname, '../../main.js'), 'utf8');
  const handlers = {};
  const sent = [];
  const timers = [];
  let quitCalls = 0;

  const startQueue = main.indexOf('// ===== 下载队列调度 =====');
  const endQueue = main.indexOf('let downloadQueueTimer', startQueue);
  const startQuit = main.indexOf('let postDownloadQuitTimer = null;');
  const endQuit = main.indexOf("ipcMain.handle('open-folder'", startQuit);

  const context = vm.createContext({
    downloadTasks: [],
    downloadQueue: [],
    sourceRetryTimers: new Map(),
    batchMergeState: { running: false },
    mergeTasks: [],
    isActiveMergeTask,
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    sendToRenderer: (ch, payload) => sent.push([ch, payload]),
    app: { quit: () => { quitCalls += 1; } },
    setTimeout: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      timers.push(entry);
      return entry;
    },
    clearTimeout: (entry) => { if (entry) entry.cleared = true; },
  });

  vm.runInContext(main.slice(startQueue, endQueue), context);
  vm.runInContext(main.slice(startQuit, endQuit), context);
  return {
    context,
    handlers,
    sent,
    quitCalls: () => quitCalls,
    runTimers: () => {
      for (const t of [...timers]) {
        if (!t.cleared) {
          t.cleared = true;
          t.fn();
        }
      }
    },
  };
}

test('quit-app-after-downloads blocks on active downloads, scheduled retries, batchMergeState.running, active mergeTasks, and re-checks inside delay window (P1-1)', async () => {
  const h = loadMainGuardsFixture();

  // 1) Active download blocks quit
  h.context.downloadTasks = [{ id: 'd1', status: 'pending' }];
  let res = await h.handlers['quit-app-after-downloads']();
  assert.equal(res.success, false);
  h.runTimers();
  assert.equal(h.quitCalls(), 0);

  // 2) Scheduled automatic retry blocks quit
  h.context.downloadTasks = [];
  h.context.sourceRetryTimers.set('d2', {});
  res = await h.handlers['quit-app-after-downloads']();
  assert.equal(res.success, false);
  h.runTimers();
  assert.equal(h.quitCalls(), 0);

  // 3) batchMergeState.running gap blocks quit even when mergeTasks has no running entry
  h.context.sourceRetryTimers.clear();
  h.context.batchMergeState.running = true;
  h.context.mergeTasks = [{ id: 'm1', status: 'completed' }];
  res = await h.handlers['quit-app-after-downloads']();
  assert.equal(res.success, false);
  h.runTimers();
  assert.equal(h.quitCalls(), 0);

  // 4) Running merge task blocks quit
  h.context.batchMergeState.running = false;
  h.context.mergeTasks = [{ id: 'm2', status: 'running' }];
  res = await h.handlers['quit-app-after-downloads']();
  assert.equal(res.success, false);

  // 5) Re-check inside 50ms delay cancels quit if a new task arrives during the delay window
  h.context.mergeTasks = [];
  res = await h.handlers['quit-app-after-downloads']();
  assert.equal(res.success, true);
  // Duplicate call while timer is pending is deduplicated
  const resDup = await h.handlers['quit-app-after-downloads']();
  assert.equal(resDup.success, true);
  h.context.downloadTasks = [{ id: 'late', status: 'downloading' }];
  h.runTimers();
  assert.equal(h.quitCalls(), 0, 'new task arriving inside 50ms delay must abort app.quit()');

  // 6) Truly idle -> calls app.quit() once
  h.context.downloadTasks = [];
  res = await h.handlers['quit-app-after-downloads']();
  assert.equal(res.success, true);
  h.runTimers();
  assert.equal(h.quitCalls(), 1);
});

test('main.js saveDownloadTasks, stop-download, pauseAllTasks, and deleteTaskRecords forward manualPause and retryingCount (P0-1 / P1-1)', () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../../main.js'), 'utf8');
  assert.match(main, /const \{ notify = true, queueOnly = false, manualPause = false \} = options;/);
  assert.match(main, /retryingCount: countRetryingDownloadTasks\(\)/);
  assert.match(main, /ipcMain\.handle\('stop-download'[\s\S]*?saveDownloadTasks\(\{ manualPause: true \}\)/);
  assert.match(main, /function dropTaskRecords\(ids, keepFiles = false, options = \{\}\)[\s\S]*?saveDownloadTasks\(\{ manualPause: Boolean\(options\?\.manualPause\) \}\)/);
  assert.match(main, /const manualPause = stoppedActive \|\| cancelledRetries;/);
  assert.match(main, /function removeFinishedRecords[\s\S]*?dropTaskRecords\(ids, false, \{ manualPause: Boolean\(saveChanges\) \}\);/);
  assert.match(main, /getWindow: \(\) => \(stealth\?\.enabled \? undefined : mainWindow\)/);
});
