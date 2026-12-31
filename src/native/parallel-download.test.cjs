const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const {
  downloadMediaToFile,
  createCdnLinePicker,
  createSemaphore,
  parseContentRangeTotal,
} = require('./parallel-download');

function makeTempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-pdl-'));
  return { dir, file: path.join(dir, name) };
}

test('parseContentRangeTotal validates range headers', () => {
  assert.deepEqual(parseContentRangeTotal('bytes 0-1023/4096'), { start: 0, end: 1023, total: 4096 });
  assert.equal(parseContentRangeTotal('bytes 0-1023/*'), null);
  assert.equal(parseContentRangeTotal('invalid'), null);
});

test('downloadMediaToFile downloads chunks in parallel and matches bytes exactly', async () => {
  const payload = crypto.randomBytes(900 * 1024); // 900 KiB
  const { dir, file } = makeTempFile('parallel.mp4');
  const rangeRequests = [];
  try {
    const res = await downloadMediaToFile({
      playInfo: { url: 'https://cdn1.fqnovelvod.com/video.mp4', codec: 'h264', contentKey: null },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      concurrency: 3,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (_info, opts) => {
        const range = opts.headers?.Range || '';
        rangeRequests.push(range);
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        assert.ok(m, `expected byte range, got ${range}`);
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: {
            'content-range': `bytes ${start}-${end}/${payload.length}`,
            'content-length': String(slice.length),
          },
          data: Readable.from([slice]),
        };
      },
    });

    assert.equal(res.parallel, true);
    assert.equal(res.receivedBytes, payload.length);
    assert.equal(res.totalBytes, payload.length);
    assert.ok(rangeRequests.length >= 3);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadMediaToFile falls back to single stream when server returns HTTP 200', async () => {
  const payload = crypto.randomBytes(600 * 1024);
  const { dir, file } = makeTempFile('single.mp4');
  try {
    const res = await downloadMediaToFile({
      playInfo: { url: 'https://cdn1.fqnovelvod.com/single.mp4', codec: 'h264', contentKey: null },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async () => ({
        status: 200,
        headers: { 'content-length': String(payload.length) },
        data: Readable.from([payload.subarray(0, 200 * 1024), payload.subarray(200 * 1024)]),
      }),
    });

    assert.equal(res.parallel, false);
    assert.equal(res.receivedBytes, payload.length);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadMediaToFile fails over to backup CDN variant on chunk error', async () => {
  const payload = crypto.randomBytes(800 * 1024);
  const { dir, file } = makeTempFile('failover.mp4');
  let primaryFails = 0;
  const usedHosts = new Set();
  try {
    const res = await downloadMediaToFile({
      playInfo: {
        url: 'https://cdn-bad.fqnovelvod.com/v.mp4',
        codec: 'h264',
        contentKey: null,
        variants: [
          { url: 'https://cdn-bad.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
          { url: 'https://cdn-good.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
        ],
      },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      concurrency: 2,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (info, opts) => {
        const host = new URL(info.url).hostname;
        usedHosts.add(host);
        const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        if (host === 'cdn-bad.fqnovelvod.com' && start > 0) {
          primaryFails += 1;
          throw new Error('CDN reset');
        }
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
          data: Readable.from([slice]),
        };
      },
    });

    assert.equal(res.parallel, true);
    assert.ok(primaryFails >= 1);
    assert.ok(usedHosts.has('cdn-good.fqnovelvod.com'));
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('global semaphore caps concurrent chunk fetches and abort settles cleanly without EBADF', async () => {
  const payload = crypto.randomBytes(1200 * 1024);
  const { dir, file } = makeTempFile('sem.mp4');
  const sem = createSemaphore(2);
  let inFlight = 0;
  let peakInFlight = 0;
  try {
    const res = await downloadMediaToFile({
      playInfo: { url: 'https://cdn-sem.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 512 * 1024,
      concurrency: 4,
      semaphore: sem,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (_info, opts) => {
        const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        if (start > 0) {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
        }
        await new Promise(r => setTimeout(r, 15));
        if (start > 0) inFlight -= 1;
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
          data: Readable.from([slice]),
        };
      },
    });
    assert.equal(res.parallel, true);
    assert.ok(peakInFlight <= 2, `peak chunk concurrency should be <= 2, got ${peakInFlight}`);
    assert.equal(sem.getActive(), 0);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Verify worker failure aborts siblings before closing fh (no EBADF).
  const { dir: dir2, file: file2 } = makeTempFile('fail-clean.mp4');
  let siblingAborted = false;
  try {
    await assert.rejects(
      downloadMediaToFile({
        playInfo: { url: 'https://cdn-err.fqnovelvod.com/v.mp4', codec: 'h264', contentKey: null },
        tmpPath: file2,
        chunkSize: 256 * 1024,
        minParallelBytes: 512 * 1024,
        concurrency: 2,
        maxRetries: 0,
        semaphore: createSemaphore(4),
        cdnPicker: createCdnLinePicker(),
        requestMedia: async (_info, opts) => {
          const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
          const start = Number(m[1]);
          const end = Math.min(payload.length - 1, Number(m[2]));
          if (start === 0) {
            return {
              status: 206,
              headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
              data: Readable.from([payload.subarray(start, end + 1)]),
            };
          }
          if (start === 256 * 1024) {
            throw new Error('fatal chunk fail');
          }
          return await new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => {
              siblingAborted = true;
              reject(new Error('aborted'));
            }, { once: true });
          });
        },
      }),
      /fatal chunk fail/,
    );
    assert.equal(siblingAborted, true);
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('small file remainder validates HTTP 206 + Content-Range and fails over on 200 or mismatched range', async () => {
  const payload = crypto.randomBytes(600 * 1024); // < minParallelBytes (1 MiB)
  const { dir, file } = makeTempFile('small-failover.mp4');
  let remainderAttempts = 0;
  try {
    const res = await downloadMediaToFile({
      playInfo: {
        url: 'https://cdn-flaky.fqnovelvod.com/s.mp4',
        codec: 'h264',
        contentKey: null,
        variants: [
          { url: 'https://cdn-flaky.fqnovelvod.com/s.mp4', codec: 'h264', contentKey: null },
          { url: 'https://cdn-ok.fqnovelvod.com/s.mp4', codec: 'h264', contentKey: null },
        ],
      },
      tmpPath: file,
      chunkSize: 256 * 1024,
      minParallelBytes: 1024 * 1024,
      concurrency: 3,
      maxRetries: 2,
      cdnPicker: createCdnLinePicker(),
      requestMedia: async (_info, opts) => {
        const m = /^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range || '');
        const start = Number(m[1]);
        const end = Math.min(payload.length - 1, Number(m[2]));
        if (start > 0) {
          remainderAttempts += 1;
          if (remainderAttempts === 1) {
            // Simulate broken CDN returning 200 full body on range request
            return { status: 200, headers: {}, data: Readable.from([payload]) };
          }
          if (remainderAttempts === 2) {
            // Simulate mismatched Content-Range offset
            return {
              status: 206,
              headers: { 'content-range': `bytes 0-${end - start}/${payload.length}` },
              data: Readable.from([payload.subarray(0, end - start + 1)]),
            };
          }
        }
        const slice = payload.subarray(start, end + 1);
        return {
          status: 206,
          headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
          data: Readable.from([slice]),
        };
      },
    });
    assert.equal(res.parallel, false);
    assert.equal(remainderAttempts, 3);
    assert.deepEqual(fs.readFileSync(file), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
