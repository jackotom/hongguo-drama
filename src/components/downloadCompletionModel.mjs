/**
 * Download sidebar badge formatting & post-download lightweight completion state machine (#257).
 * Strictly limited to: none / chime / quit / chime_quit (NO sleep/hibernate/shutdown commands).
 */

export const DOWNLOAD_COMPLETE_ACTIONS = Object.freeze([
  'none',
  'chime',
  'quit',
  'chime_quit',
]);

export const POST_DOWNLOAD_COUNTDOWN_SECONDS = 10;

export function normalizePostDownloadAction(value) {
  return DOWNLOAD_COMPLETE_ACTIONS.includes(value) ? value : 'none';
}

export function extractActiveDownloadCount(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.activeTasksCount === 'number' && Number.isFinite(payload.activeTasksCount)) {
    return Math.max(0, Math.floor(payload.activeTasksCount));
  }
  const hasLegacyFields = typeof payload.active === 'number'
    || typeof payload.queued === 'number'
    || typeof payload.postProcessing === 'number';
  if (hasLegacyFields) {
    const active = Math.max(0, Math.floor(Number(payload.active) || 0));
    const queued = Math.max(0, Math.floor(Number(payload.queued) || 0));
    const post = Math.max(0, Math.floor(Number(payload.postProcessing) || 0));
    return active + queued + post;
  }
  return null;
}

export function extractRetryingDownloadCount(payload) {
  if (!payload || typeof payload !== 'object') return 0;
  if (typeof payload.retryingCount === 'number' && Number.isFinite(payload.retryingCount)) {
    return Math.max(0, Math.floor(payload.retryingCount));
  }
  return 0;
}

export function countActiveFromTaskList(tasks) {
  if (!Array.isArray(tasks)) return 0;
  let count = 0;
  for (const task of tasks) {
    if (task && (task.status === 'downloading' || task.status === 'pending')) count += 1;
  }
  return count;
}

export function countRetryingFromTaskList(tasks) {
  if (!Array.isArray(tasks)) return 0;
  let count = 0;
  for (const task of tasks) {
    if (task && task.status === 'failed' && task.retryAt) count += 1;
  }
  return count;
}

export function formatDownloadBadgeCount(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 0) return '';
  if (n > 999) return '999+';
  return String(n);
}

export function createCompletionBatchState() {
  return {
    batchActive: false,
    completedInBatch: 0,
    inFlightCount: 0,
    retryingCount: 0,
    lastEndedByStop: false,
  };
}

/**
 * Pure state transition for detecting when an active download batch finishes cleanly.
 * Returns { state, shouldTrigger, cancelCountdown }.
 */
export function reduceCompletionBatch(state, event) {
  const current = state || createCompletionBatchState();
  if (!event || typeof event !== 'object') {
    return { state: current, shouldTrigger: false, cancelCountdown: false };
  }

  if (event.type === 'manual_reset') {
    return {
      state: { batchActive: false, completedInBatch: 0, inFlightCount: 0, retryingCount: 0, lastEndedByStop: true },
      shouldTrigger: false,
      cancelCountdown: false,
    };
  }

  if (event.type === 'completed') {
    return {
      state: {
        batchActive: true,
        completedInBatch: current.completedInBatch + 1,
        inFlightCount: current.inFlightCount,
        retryingCount: current.retryingCount || 0,
        lastEndedByStop: false,
      },
      shouldTrigger: false,
      cancelCountdown: false,
    };
  }

  if (event.type === 'stopped') {
    return {
      state: {
        ...current,
        lastEndedByStop: true,
      },
      shouldTrigger: false,
      cancelCountdown: false,
    };
  }

  if (event.type === 'failed') {
    const retrying = Math.max(0, Math.floor(Number(event.retryingCount) || 0));
    const hasRetry = Boolean(event.willRetry) || retrying > 0;
    return {
      state: {
        ...current,
        batchActive: current.batchActive || hasRetry,
        retryingCount: hasRetry ? Math.max(current.retryingCount || 0, retrying || 1) : (current.retryingCount || 0),
        lastEndedByStop: false,
      },
      shouldTrigger: false,
      cancelCountdown: hasRetry,
    };
  }

  if (event.type === 'sync') {
    const count = Math.max(0, Math.floor(Number(event.inFlightCount) || 0));
    const retrying = Math.max(0, Math.floor(Number(event.retryingCount) || 0));
    if (count > 0 || retrying > 0) {
      return {
        state: {
          batchActive: true,
          completedInBatch: current.completedInBatch,
          inFlightCount: count,
          retryingCount: retrying,
          lastEndedByStop: false,
        },
        shouldTrigger: false,
        cancelCountdown: true,
      };
    }
    const shouldTrigger = Boolean(
      current.batchActive
      && current.completedInBatch > 0
      && !current.lastEndedByStop
      && !event.manualPause,
    );
    return {
      state: createCompletionBatchState(),
      shouldTrigger,
      cancelCountdown: false,
    };
  }

  return { state: current, shouldTrigger: false, cancelCountdown: false };
}

/**
 * Synthesizes a soft, pleasant offline bell chime using Web Audio API.
 * Zero external assets or network requests.
 */
export function playDownloadCompletionChime(
  win = typeof window !== 'undefined' ? window : null,
  { closeDelayMs = 950 } = {},
) {
  let ctx = null;
  try {
    const AudioCtx = win?.AudioContext || win?.webkitAudioContext;
    if (typeof AudioCtx !== 'function') return false;
    ctx = new AudioCtx();
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      Promise.resolve(ctx.resume()).catch(() => {});
    }
    const now = ctx.currentTime || 0;
    const notes = [
      { freq: 523.25, start: 0, duration: 0.24, gain: 0.14 },     // C5
      { freq: 659.25, start: 0.14, duration: 0.26, gain: 0.15 },  // E5
      { freq: 783.99, start: 0.28, duration: 0.42, gain: 0.16 },  // G5
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      amp.gain.setValueAtTime(0.0001, now + note.start);
      amp.gain.linearRampToValueAtTime(note.gain, now + note.start + 0.02);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);
      osc.connect(amp);
      amp.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.duration + 0.03);
    }
    if (typeof setTimeout === 'function') {
      const timer = setTimeout(() => {
        Promise.resolve(ctx?.close?.()).catch(() => {});
      }, closeDelayMs);
      timer?.unref?.();
    }
    return true;
  } catch {
    if (ctx) {
      Promise.resolve(ctx.close?.()).catch(() => {});
    }
    return false;
  }
}
