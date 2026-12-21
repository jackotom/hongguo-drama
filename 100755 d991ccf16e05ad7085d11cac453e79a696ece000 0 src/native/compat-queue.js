'use strict';

// Single-slot priority queue for HEVC compatibility transcoding.
// Foreground playback requests (higher priority) always jump ahead of background prefetch tasks,
// and an active conversion is never restarted or duplicated.

function createCompatQueue() {
  const waiting = [];
  let running = false;

  function drain() {
    if (running || !waiting.length) return;
    waiting.sort((a, b) => b.getPriority() - a.getPriority());
    const next = waiting.shift();
    running = true;
    next.cleanup();
    next.resolve(() => {
      running = false;
      drain();
    });
  }

  function acquire({ signal, getPriority = () => 0 } = {}) {
    return new Promise((resolve, reject) => {
      const abortError = () => Object.assign(new Error('已取消转码'), { code: 'ERR_CANCELED', cancelled: true });
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const onAbort = () => {
        const index = waiting.indexOf(entry);
        if (index === -1) return;
        waiting.splice(index, 1);
        entry.cleanup();
        reject(abortError());
      };
      const entry = {
        resolve,
        getPriority,
        cleanup: () => {
          signal?.removeEventListener('abort', onAbort);
        },
      };
      waiting.push(entry);
      signal?.addEventListener('abort', onAbort, { once: true });
      drain();
    });
  }

  return {
    acquire,
    isBusy: () => running || waiting.length > 0,
    pendingCount: () => waiting.length,
    isRunning: () => running,
  };
}

module.exports = { createCompatQueue };
