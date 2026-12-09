'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompatQueue } = require('./compat-queue');

test('compat queue enforces single concurrency and lets foreground jump ahead of background', async () => {
  const queue = createCompatQueue();
  const order = [];

  const releaseFirst = await queue.acquire({ getPriority: () => 1 });
  order.push('first-started');
  assert.equal(queue.isRunning(), true);
  assert.equal(queue.isBusy(), true);

  let bgPriority = 1;
  const bgPromise = queue.acquire({ getPriority: () => bgPriority }).then(release => {
    order.push('bg-started');
    return release;
  });

  const fgPromise = queue.acquire({ getPriority: () => 2 }).then(release => {
    order.push('fg-started');
    return release;
  });

  assert.equal(queue.pendingCount(), 2);
  releaseFirst();

  const releaseFg = await fgPromise;
  assert.deepEqual(order, ['first-started', 'fg-started']);

  releaseFg();
  const releaseBg = await bgPromise;
  assert.deepEqual(order, ['first-started', 'fg-started', 'bg-started']);
  releaseBg();
  assert.equal(queue.isBusy(), false);
});

test('compat queue cancels queued task cleanly on abort without blocking remaining tasks', async () => {
  const queue = createCompatQueue();
  const releaseFirst = await queue.acquire({ getPriority: () => 2 });

  const controller = new AbortController();
  const cancelled = queue.acquire({ signal: controller.signal, getPriority: () => 1 });
  const next = queue.acquire({ getPriority: () => 1 });

  controller.abort();
  await assert.rejects(cancelled, err => err && err.code === 'ERR_CANCELED' && err.cancelled === true);
  assert.equal(queue.pendingCount(), 1);

  releaseFirst();
  const releaseNext = await next;
  releaseNext();
  assert.equal(queue.isBusy(), false);
});
