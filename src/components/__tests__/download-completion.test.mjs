import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOWNLOAD_COMPLETE_ACTIONS,
  normalizePostDownloadAction,
  extractActiveDownloadCount,
  extractRetryingDownloadCount,
  countActiveFromTaskList,
  countRetryingFromTaskList,
  formatDownloadBadgeCount,
  createCompletionBatchState,
  reduceCompletionBatch,
  playDownloadCompletionChime,
} from '../downloadCompletionModel.mjs';

test('post-download action list strictly allows only none / chime / quit / chime_quit (no sleep/shutdown)', () => {
  assert.deepEqual(DOWNLOAD_COMPLETE_ACTIONS, ['none', 'chime', 'quit', 'chime_quit']);
  assert.equal(normalizePostDownloadAction('chime'), 'chime');
  assert.equal(normalizePostDownloadAction('quit'), 'quit');
  assert.equal(normalizePostDownloadAction('chime_quit'), 'chime_quit');
  assert.equal(normalizePostDownloadAction('sleep'), 'none');
  assert.equal(normalizePostDownloadAction('shutdown'), 'none');
  assert.equal(normalizePostDownloadAction('hibernate'), 'none');
});

test('sidebar download badge count and retry extraction handle 0, normal, and 999+ caps', () => {
  assert.equal(formatDownloadBadgeCount(0), '');
  assert.equal(formatDownloadBadgeCount(-3), '');
  assert.equal(formatDownloadBadgeCount(1), '1');
  assert.equal(formatDownloadBadgeCount(100), '100');
  assert.equal(formatDownloadBadgeCount(999), '999');
  assert.equal(formatDownloadBadgeCount(1000), '999+');
  assert.equal(formatDownloadBadgeCount(4321), '999+');

  assert.equal(extractActiveDownloadCount({ activeTasksCount: 7, active: 2, queued: 1 }), 7);
  assert.equal(extractActiveDownloadCount({ active: 2, queued: 3, postProcessing: 1 }), 6);
  assert.equal(extractActiveDownloadCount({}), null);
  assert.equal(extractRetryingDownloadCount({ retryingCount: 3 }), 3);
  assert.equal(extractRetryingDownloadCount({}), 0);

  const sampleTasks = [
    { status: 'downloading' },
    { status: 'pending' },
    { status: 'completed' },
    { status: 'failed', retryAt: Date.now() + 15000 },
    { status: 'failed' },
    { status: 'stopped' },
  ];
  assert.equal(countActiveFromTaskList(sampleTasks), 2);
  assert.equal(countRetryingFromTaskList(sampleTasks), 1);
});

test('completion batch reducer never false-triggers on empty startup, all-failed, single-item stop, or deleting pending task (P0-1)', () => {
  // 1) Empty queue on app launch -> never triggers
  let step = reduceCompletionBatch(createCompletionBatchState(), { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false);

  // 2) Active batch where all tasks fail -> completedInBatch=0 -> never triggers
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 2 });
  step = reduceCompletionBatch(step.state, { type: 'failed' });
  step = reduceCompletionBatch(step.state, { type: 'failed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false);

  // 3) P0-1a: T1 completes, then user manually stops T2:
  //    download-queue-changed(0, manualPause: true) arrives BEFORE download-stopped
  step = reduceCompletionBatch(createCompletionBatchState(), { type: 'sync', inFlightCount: 2 });
  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 1 });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0, manualPause: true });
  assert.equal(step.shouldTrigger, false, 'single-item stop emitting queue-changed(0, manualPause: true) before download-stopped must never trigger');
  step = reduceCompletionBatch(step.state, { type: 'stopped' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false, 'late sync(0) after stop must not trigger');

  // 4) P0-1b: T1 completes, T2 is pending and deleted by user (no download-stopped emitted, only queue-changed(0, manualPause: true))
  step = reduceCompletionBatch(createCompletionBatchState(), { type: 'sync', inFlightCount: 2 });
  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 1 });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0, manualPause: true });
  assert.equal(step.shouldTrigger, false, 'deleting pending task must never trigger completion action');
});

test('completion batch reducer holds back while tasks await automatic retry and triggers once retries settle (P1-1)', () => {
  let step = reduceCompletionBatch(createCompletionBatchState(), { type: 'sync', inFlightCount: 2, retryingCount: 0 });
  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 1, retryingCount: 0 });

  // T2 fails with automatic retry scheduled -> active drops to 0, retryingCount=1
  step = reduceCompletionBatch(step.state, { type: 'failed', willRetry: true });
  assert.equal(step.cancelCountdown, true);
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0, retryingCount: 1 });
  assert.equal(step.shouldTrigger, false, 'must NOT trigger while retryingCount > 0');
  assert.equal(step.cancelCountdown, true);
  assert.equal(step.state.batchActive, true);
  assert.equal(step.state.completedInBatch, 1);

  // Retry resumes T2 (inFlightCount=1, retryingCount=0) and completes
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 1, retryingCount: 0 });
  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0, retryingCount: 0 });
  assert.equal(step.shouldTrigger, true, 'must trigger once active and retrying counts both reach 0');

  // Duplicate sync(0) must not trigger twice
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0, retryingCount: 0 });
  assert.equal(step.shouldTrigger, false);
});

test('playDownloadCompletionChime resumes suspended AudioContext, closes after delay even if close rejects, and closes on mid-synthesis error (P2-1)', async () => {
  assert.equal(playDownloadCompletionChime({}), false);

  const startedFreqs = [];
  let resumeCalls = 0;
  let closeCalls = 0;
  class SuspendedAudioContext {
    constructor() {
      this.currentTime = 0;
      this.state = 'suspended';
      this.destination = {};
    }
    resume() {
      resumeCalls += 1;
      return Promise.resolve();
    }
    createOscillator() {
      return {
        type: '',
        frequency: { setValueAtTime: (freq) => startedFreqs.push(freq) },
        connect() {},
        start() {},
        stop() {},
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    }
    close() {
      closeCalls += 1;
      return Promise.reject(new Error('device already closed'));
    }
  }

  assert.equal(playDownloadCompletionChime({ AudioContext: SuspendedAudioContext }, { closeDelayMs: 15 }), true);
  assert.equal(resumeCalls, 1, 'must resume suspended AudioContext');
  assert.equal(startedFreqs.length, 3);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(closeCalls, 1, 'must close AudioContext after playback delay without unhandled rejection');

  // Mid-synthesis failure must still close and release the created AudioContext
  let failedCloseCalls = 0;
  class BrokenAudioContext {
    constructor() { this.state = 'running'; this.currentTime = 0; }
    createOscillator() { throw new Error('oscillator unavailable'); }
    close() { failedCloseCalls += 1; return Promise.resolve(); }
  }
  assert.equal(playDownloadCompletionChime({ AudioContext: BrokenAudioContext }), false);
  assert.equal(failedCloseCalls, 1, 'must close AudioContext when node creation throws');
});
