/**
 * Safe batch clearing for finished merge history records (#257).
 * Safety red lines:
 * - Only clears finished records (completed / failed / stopped / cancelled).
 * - Never interrupts or removes active (running / queued / pending) merge tasks.
 * - Never touches or deletes any merged output video files on disk.
 */

const ACTIVE_MERGE_STATUSES = new Set(['running', 'queued', 'pending']);

function isActiveMergeTask(task) {
  return Boolean(task && ACTIVE_MERGE_STATUSES.has(String(task.status || '').toLowerCase()));
}

function partitionClearableMergeTasks(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const kept = [];
  let cleared = 0;
  for (const task of list) {
    if (isActiveMergeTask(task)) {
      kept.push(task);
    } else {
      cleared += 1;
    }
  }
  return { kept, cleared, remaining: kept.length };
}

module.exports = {
  ACTIVE_MERGE_STATUSES,
  isActiveMergeTask,
  partitionClearableMergeTasks,
};
