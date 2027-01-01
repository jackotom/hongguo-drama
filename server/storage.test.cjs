const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Storage } = require('./storage.cjs');

for (const method of ['writeFileSync', 'fsyncSync', 'renameSync']) {
  test(`Storage.save cleans up temporary file when ${method} fails`, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-storage-save-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'data');
    const downloadRoot = path.join(root, 'downloads');
    fs.mkdirSync(dataRoot);
    fs.mkdirSync(downloadRoot);
    const store = new Storage(dataRoot, downloadRoot);

    const original = fs[method];
    fs[method] = () => { throw Object.assign(new Error(`simulated ${method}`), { code: 'ENOSPC' }); };
    try {
      assert.throws(() => store.save(), new RegExp(`simulated ${method}`));
    } finally {
      fs[method] = original;
    }

    const leftover = fs.readdirSync(dataRoot).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftover, [], 'failed atomic save must not leave orphan .tmp files');
  });
}
