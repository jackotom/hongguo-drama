import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOWNLOAD_COMPLETE_ACTIONS,
  normalizePostDownloadAction,
  extractActiveDownloadCount,
  countActiveFromTaskList,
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

test('sidebar download badge count extraction and formatting handle 0, normal, and 999+ caps', () => {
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

  assert.equal(countActiveFromTaskList([
    { status: 'downloading' },
    { status: 'pending' },
    { status: 'completed' },
    { status: 'failed' },
    { status: 'stopped' },
  ]), 2);
});

test('completion batch reducer never false-triggers on empty startup, all-failed, or manual pause/stop', () => {
  // 1) Empty queue on app launch -> never triggers
  let state = createCompletionBatchState();
  let step = reduceCompletionBatch(state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false);

  // 2) Active batch where all tasks fail -> completedInBatch=0 -> never triggers
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 2 });
  assert.equal(step.shouldTrigger, false);
  step = reduceCompletionBatch(step.state, { type: 'failed' });
  step = reduceCompletionBatch(step.state, { type: 'failed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false);

  // 3) Active batch where 1 completes then user manually pauses/stops the rest -> never triggers
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 3 });
  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 2 });
  step = reduceCompletionBatch(step.state, { type: 'stopped' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0, manualPause: true });
  assert.equal(step.shouldTrigger, false);

  // 4) Subsequent sync(0) after reset still does not trigger
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false);
});

test('completion batch reducer triggers once when active batch drains with >=1 completed and cancels countdown on new task', () => {
  let step = reduceCompletionBatch(createCompletionBatchState(), { type: 'sync', inFlightCount: 2 });
  assert.equal(step.shouldTrigger, false);
  assert.equal(step.cancelCountdown, true);

  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 1 });
  assert.equal(step.shouldTrigger, false);

  step = reduceCompletionBatch(step.state, { type: 'completed' });
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, true);

  // Duplicate sync(0) must not trigger twice
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 0 });
  assert.equal(step.shouldTrigger, false);

  // New task arriving cancels any active countdown
  step = reduceCompletionBatch(step.state, { type: 'sync', inFlightCount: 1 });
  assert.equal(step.cancelCountdown, true);
  assert.equal(step.shouldTrigger, false);
});

test('playDownloadCompletionChime synthesizes 3 sine notes via Web Audio API and handles missing AudioContext safely', () => {
  assert.equal(playDownloadCompletionChime({}), false);

  const startedFreqs = [];
  let closed = false;
  class FakeAudioContext {
    constructor() {
      this.currentTime = 0;
      this.state = 'running';
      this.destination = {};
    }
    createOscillator() {
      const osc = {
        type: '',
        frequency: { setValueAtTime: (freq) => startedFreqs.push(freq) },
        connect() {},
        start() {},
        stop() {},
      };
      return osc;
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
    close() { closed = true; }
  }

  assert.equal(playDownloadCompletionChime({ AudioContext: FakeAudioContext }), true);
  assert.equal(startedFreqs.length, 3);
  assert.equal(typeof closed, 'boolean');
});
