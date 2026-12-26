const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  writeJsonAtomic,
  writeJsonAtomicAsync,
  isRetryableRenameError,
} = require('./atomic-json');

function makeTempDir(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hongguo-atomic-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('writeJsonAtomicAsync retries Windows rename lock errors non-blockingly and succeeds once unlocked', async t => {
  const dir = makeTempDir(t, 'win-retry-ok');
  const file = path.join(dir, 'data.json');
  writeJsonAtomic(file, { tasks: [{ id: 'old' }] });

  const originalRename = fs.promises.rename;
  const delaysSeen = [];
  let renameAttempts = 0;
  let eventLoopTicked = false;
  fs.promises.rename = async (src, dest) => {
    renameAttempts++;
    if (renameAttempts <= 2) {
      const code = renameAttempts === 1 ? 'EPERM' : 'EBUSY';
      throw Object.assign(new Error(`${code}: operation not permitted, rename '${src}' -> '${dest}'`), {
        code,
        syscall: 'rename',
      });
    }
    return originalRename(src, dest);
  };
  t.after(() => { fs.promises.rename = originalRename; });

  const writePromise = writeJsonAtomicAsync(file, { tasks: [{ id: 'new' }] }, {
    platform: 'win32',
    retryDelaysMs: [5, 10, 20],
    sleep: async (ms) => {
      delaysSeen.push(ms);
      await new Promise(resolve => setTimeout(resolve, ms));
    },
  });
  setImmediate(() => { eventLoopTicked = true; });
  await writePromise;

  assert.equal(eventLoopTicked, true, 'retry delays must not block the event loop');
  assert.equal(renameAttempts, 3);
  assert.deepEqual(delaysSeen, [5, 10]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { tasks: [{ id: 'new' }] });
  assert.deepEqual(fs.readdirSync(dir), ['data.json']);
});

test('writeJsonAtomicAsync stops at retry cap, preserves original file and cleans temporary file', async t => {
  const dir = makeTempDir(t, 'win-retry-exhaust');
  const file = path.join(dir, 'data.json');
  writeJsonAtomic(file, { tasks: [{ id: 'old' }] });
  const before = fs.readFileSync(file, 'utf8');

  const originalRename = fs.promises.rename;
  let renameAttempts = 0;
  fs.promises.rename = async (src, dest) => {
    renameAttempts++;
    throw Object.assign(new Error(`EPERM: operation not permitted, rename '${src}' -> '${dest}'`), {
      code: 'EPERM',
      syscall: 'rename',
    });
  };
  t.after(() => { fs.promises.rename = originalRename; });

  await assert.rejects(
    writeJsonAtomicAsync(file, { tasks: [{ id: 'new' }] }, {
      platform: 'win32',
      retryDelaysMs: [1, 2, 3],
      sleep: async () => {},
    }),
    error => error.code === 'EPERM' && isRetryableRenameError(error, 'win32'),
  );

  assert.equal(renameAttempts, 4, '1 initial attempt + 3 bounded retries');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'original file must remain untouched');
  assert.deepEqual(fs.readdirSync(dir), ['data.json'], 'temporary file must be cleaned up');
});

test('writeJsonAtomicAsync does not retry on non-Windows platforms or non-lock errors', async t => {
  const dir = makeTempDir(t, 'no-retry');
  const file = path.join(dir, 'data.json');
  writeJsonAtomic(file, { tasks: [{ id: 'old' }] });

  const originalRename = fs.promises.rename;
  let attempts = 0;
  fs.promises.rename = async () => {
    attempts++;
    throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
  };
  t.after(() => { fs.promises.rename = originalRename; });

  await assert.rejects(
    writeJsonAtomicAsync(file, { tasks: [{ id: 'new' }] }, {
      platform: 'linux',
      retryDelaysMs: [1, 2, 3],
      sleep: async () => {},
    }),
    { code: 'EPERM' },
  );
  assert.equal(attempts, 1);

  attempts = 0;
  fs.promises.rename = async () => {
    attempts++;
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC', syscall: 'rename' });
  };
  await assert.rejects(
    writeJsonAtomicAsync(file, { tasks: [{ id: 'new' }] }, {
      platform: 'win32',
      retryDelaysMs: [1, 2, 3],
      sleep: async () => {},
    }),
    { code: 'ENOSPC' },
  );
  assert.equal(attempts, 1);
  assert.deepEqual(fs.readdirSync(dir), ['data.json']);
});

test('writeJsonAtomicAsync cancels stale snapshot via shouldAbort or AbortSignal without renaming', async t => {
  const dir = makeTempDir(t, 'abort');
  const file = path.join(dir, 'data.json');
  writeJsonAtomic(file, { tasks: [{ id: 'old' }] });

  const originalRename = fs.promises.rename;
  let superseded = false;
  let attempts = 0;
  fs.promises.rename = async () => {
    attempts++;
    throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
  };
  t.after(() => { fs.promises.rename = originalRename; });

  await assert.rejects(
    writeJsonAtomicAsync(file, { tasks: [{ id: 'stale' }] }, {
      platform: 'win32',
      retryDelaysMs: [10, 20],
      shouldAbort: () => superseded,
      sleep: async () => { superseded = true; },
    }),
    { code: 'ATOMIC_WRITE_ABORTED' },
  );

  assert.equal(attempts, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { tasks: [{ id: 'old' }] });
  assert.deepEqual(fs.readdirSync(dir), ['data.json']);
});

test('writeJsonAtomic tags rename failures and cleans temporary file synchronously', t => {
  const dir = makeTempDir(t, 'sync-stage');
  const file = path.join(dir, 'data.json');
  writeJsonAtomic(file, { tasks: [{ id: 'old' }] });

  const originalRename = fs.renameSync;
  fs.renameSync = () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
  };
  t.after(() => { fs.renameSync = originalRename; });

  assert.throws(
    () => writeJsonAtomic(file, { tasks: [{ id: 'new' }] }),
    error => error.code === 'EPERM' && error.atomicStage === 'rename' && isRetryableRenameError(error, 'win32'),
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { tasks: [{ id: 'old' }] });
  assert.deepEqual(fs.readdirSync(dir), ['data.json']);
});
