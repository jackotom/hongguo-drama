const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { cleanupMergeTemps, createMergeTemporary, MERGE_OWNER_FILE } = require('./merge-runner');

test('merge temporary directories are created with an owner marker', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-merge-create-'));
  try {
    const temporary = await createMergeTemporary(root, 'merge_fixture');
    assert.match(fs.readFileSync(path.join(temporary, MERGE_OWNER_FILE), 'utf8'), /^hongguo-merge-v1:merge_fixture\n$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('merge temp cleanup only removes directories with an owner marker', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-merge-owner-'));
  try {
    const owned = path.join(root, '.merge-Ab1234');
    const unmarked = path.join(root, '.merge-Cd5678');
    const mixed = path.join(root, '.merge-Ef9012');
    fs.mkdirSync(owned);
    fs.mkdirSync(unmarked);
    fs.mkdirSync(mixed);
    fs.writeFileSync(path.join(owned, MERGE_OWNER_FILE), 'hongguo-merge-v1:fixture\n');
    fs.writeFileSync(path.join(owned, '0.mp4'), 'owned');
    fs.writeFileSync(path.join(unmarked, '0.mp4'), 'unmarked');
    fs.writeFileSync(path.join(mixed, MERGE_OWNER_FILE), 'hongguo-merge-v1:fixture\n');
    fs.writeFileSync(path.join(mixed, 'notes.txt'), 'foreign');

    await cleanupMergeTemps([root]);

    assert.equal(fs.existsSync(owned), false);
    assert.equal(fs.existsSync(path.join(unmarked, '0.mp4')), true);
    assert.equal(fs.existsSync(path.join(mixed, 'notes.txt')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
