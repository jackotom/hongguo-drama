const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createAnime4KDisposer, createAnime4KSession } = require('../videoEnhancement.js');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function setupDevice(timeoutMs = 1000) {
  const submitted = deferred();
  const lost = deferred();
  const events = [];
  const dispose = createAnime4KDisposer({
    lost: lost.promise,
    queue: { onSubmittedWorkDone: () => { events.push('wait'); return submitted.promise; } },
    destroy: () => events.push('destroy'),
  }, () => events.push('detach'), timeoutMs);
  return { dispose, events, submitted, lost };
}

test('disposal drains the GPU queue before detaching and destroys once', async () => {
  const { dispose, events, submitted } = setupDevice();
  const release = dispose();
  assert.equal(dispose(), release);
  assert.deepEqual(events, ['wait']);
  submitted.resolve();
  assert.equal(await release, true);
  assert.deepEqual(events, ['wait', 'detach', 'destroy']);
});

test('device loss and queue timeout both leave backing resources alone', async () => {
  const lostDevice = setupDevice();
  const lostRelease = lostDevice.dispose();
  lostDevice.lost.resolve();
  assert.equal(await lostRelease, false);
  lostDevice.submitted.resolve();
  assert.deepEqual(lostDevice.events, ['wait']);

  const stalledDevice = setupDevice(5);
  assert.equal(await stalledDevice.dispose(), false);
  stalledDevice.submitted.resolve();
  assert.deepEqual(stalledDevice.events, ['wait']);
});

test('a new source waits for cleanup and a superseded source cannot initialize', async () => {
  const session = createAnime4KSession();
  const first = setupDevice();
  const obsolete = new AbortController();
  let initialized = false;
  session.retire(first);
  const obsoleteStart = session.ready(obsolete.signal);
  const cancelled = assert.rejects(obsoleteStart, { name: 'AbortError' });
  obsolete.abort();
  session.retire(null, obsoleteStart.catch(error => {
    if (error.name !== 'AbortError') throw error;
  }));
  const newSource = session.ready(new AbortController().signal).then(ready => {
    initialized = true;
    return ready;
  });
  await Promise.resolve();
  assert.equal(initialized, false);
  first.submitted.resolve();
  await cancelled;
  assert.equal(await newSource, true);
  assert.deepEqual(first.events, ['wait', 'detach', 'destroy']);
});

test('the session falls back after unsafe cleanup, including stale initialization', async () => {
  const session = createAnime4KSession();
  const snapshots = [];
  const unsubscribe = session.subscribe(() => snapshots.push(session.isBlocked()));
  const stale = setupDevice(5);
  const pendingInit = deferred();
  session.retire(null, pendingInit.promise.then(() => stale.dispose()));
  const newSource = session.ready(new AbortController().signal);
  pendingInit.resolve();
  assert.equal(await newSource, false);
  assert.equal(await session.ready(new AbortController().signal), false);
  assert.deepEqual(stale.events, ['wait']);
  session.block();
  assert.deepEqual(snapshots, [true]);
  unsubscribe();
});
