'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');

const {
  DEFAULT_UPDATE_CONCURRENCY,
  normalizeUpdateConcurrency,
  normalizeBytesPerSecond,
  createSpeedTracker,
  parseContentRange,
  downloadUpdateParallel,
  createHttpExecutorRangeRequester,
  attachParallelUpdateDownload,
} = require('./update-parallel-download');

function makePayload(size) {
  const buf = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += 1) {
    buf[i] = (i * 31 + (i >> 8) * 17) & 0xff;
  }
  return buf;
}

function makeWebStream(buffer, chunkBytes = 16384, delayMs = 0) {
  let offset = 0;
  return {
    getReader() {
      return {
        async read() {
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          if (offset >= buffer.length) return { done: true, value: undefined };
          const end = Math.min(buffer.length, offset + chunkBytes);
          const slice = buffer.subarray(offset, end);
          offset = end;
          return { done: false, value: new Uint8Array(slice) };
        },
        async cancel() {
          offset = buffer.length;
        },
      };
    },
    async cancel() {
      offset = buffer.length;
    },
  };
}

test('normalizeUpdateConcurrency clamps to 1..8 and defaults to 4', () => {
  assert.equal(normalizeUpdateConcurrency(undefined), DEFAULT_UPDATE_CONCURRENCY);
  assert.equal(normalizeUpdateConcurrency(null), 4);
  assert.equal(normalizeUpdateConcurrency(0), 4);
  assert.equal(normalizeUpdateConcurrency(9), 4);
  assert.equal(normalizeUpdateConcurrency('abc'), 4);
  assert.equal(normalizeUpdateConcurrency('1'), 1);
  assert.equal(normalizeUpdateConcurrency(6), 6);
  assert.equal(normalizeUpdateConcurrency('8'), 8);
});

test('parseContentRange validates strict bytes ranges', () => {
  assert.deepEqual(parseContentRange('bytes 0-99/1000'), { start: 0, end: 99, total: 1000 });
  assert.equal(parseContentRange('bytes 0-1000/1000'), null);
  assert.equal(parseContentRange('bytes */1000'), null);
  assert.equal(parseContentRange('invalid'), null);
});

test('downloadUpdateParallel downloads concurrent Range chunks with Web streams, monotonic progress, and SHA-256 verification', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upd-par-'));
  try {
    const payload = makePayload(600 * 1024); // 600 KiB
    const expectedSha256 = crypto.createHash('sha256').update(payload).digest('hex');
    const dest = path.join(dir, 'update.bin');

    let inFlight = 0;
    let peakInFlight = 0;
    const progressPercents = [];
    const rangeRequests = [];

    const result = await downloadUpdateParallel({
      url: 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.6/pkg.exe',
      destination: dest,
      concurrency: 4,
      chunkSize: 64 * 1024,
      minParallelBytes: 128 * 1024,
      probeSize: 64 * 1024,
      hashAlgorithm: 'sha256',
      hashEncoding: 'hex',
      expectedHash: expectedSha256,
      onProgress: (p) => progressPercents.push(p.percent),
      requestRange: async (url, { rangeHeader }) => {
        rangeRequests.push(rangeHeader);
        const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        assert.ok(match, `expected Range header, got ${rangeHeader}`);
        const start = Number(match[1]);
        const end = Math.min(payload.length - 1, Number(match[2]));
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        const slice = payload.subarray(start, end + 1);
        const stream = makeWebStream(slice, 16384, 3);
        const origGetReader = stream.getReader.bind(stream);
        stream.getReader = () => {
          const reader = origGetReader();
          const origRead = reader.read.bind(reader);
          let released = false;
          const release = () => {
            if (!released) {
              released = true;
              inFlight = Math.max(0, inFlight - 1);
            }
          };
          return {
            async read() {
              const item = await origRead();
              if (item.done) release();
              return item;
            },
            async cancel() {
              release();
              return reader.cancel();
            },
          };
        };
        return {
          status: 206,
          finalUrl: url,
          headers: new Headers({
            'content-range': `bytes ${start}-${end}/${payload.length}`,
            'content-length': String(slice.length),
            etag: '"v10.6-etag"',
          }),
          body: stream,
        };
      },
    });

    assert.equal(result.parallel, true);
    assert.equal(result.concurrency, 4);
    assert.equal(result.hash, expectedSha256);
    assert.ok(peakInFlight >= 2, `expected concurrent chunks, peakInFlight=${peakInFlight}`);
    assert.ok(rangeRequests.length >= 6);
    assert.deepEqual(fs.readFileSync(dest), payload);
    for (let i = 1; i < progressPercents.length; i += 1) {
      assert.ok(progressPercents[i] >= progressPercents[i - 1], 'progress must be monotonic');
    }
    assert.equal(progressPercents.at(-1), 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadUpdateParallel falls back to single stream when server returns 200 or concurrency is 1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upd-fallback-'));
  try {
    const payload = makePayload(256 * 1024);
    const expectedSha256 = crypto.createHash('sha256').update(payload).digest('hex');

    // Case 1: server ignores Range and returns 200 on probe -> zero extra requests
    let calls = 0;
    const dest200 = path.join(dir, 'full200.bin');
    const res200 = await downloadUpdateParallel({
      url: 'https://example.invalid/pkg.zip',
      destination: dest200,
      concurrency: 4,
      chunkSize: 64 * 1024,
      minParallelBytes: 64 * 1024,
      probeSize: 64 * 1024,
      hashAlgorithm: 'sha256',
      expectedHash: expectedSha256,
      requestRange: async (url) => {
        calls += 1;
        return {
          status: 200,
          finalUrl: url,
          headers: { 'content-length': String(payload.length) },
          body: Readable.from([payload]),
        };
      },
    });
    assert.equal(calls, 1);
    assert.equal(res200.parallel, false);
    assert.deepEqual(fs.readFileSync(dest200), payload);

    // Case 2: concurrency = 1 -> no Range header sent
    const seenHeaders = [];
    const destSingle = path.join(dir, 'single.bin');
    const resSingle = await downloadUpdateParallel({
      url: 'https://example.invalid/pkg.zip',
      destination: destSingle,
      concurrency: 1,
      hashAlgorithm: 'sha256',
      expectedHash: expectedSha256,
      requestRange: async (url, { rangeHeader }) => {
        seenHeaders.push(rangeHeader);
        return {
          status: 200,
          finalUrl: url,
          headers: { 'content-length': String(payload.length) },
          body: Readable.from([payload]),
        };
      },
    });
    assert.deepEqual(seenHeaders, ['']);
    assert.equal(resSingle.parallel, false);
    assert.deepEqual(fs.readFileSync(destSingle), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadUpdateParallel retries transient chunk error, refreshes expired redirect URL, rejects ETag drift & checksum mismatch, and handles abort cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upd-guard-'));
  try {
    const payload = makePayload(320 * 1024);
    const expectedSha256 = crypto.createHash('sha256').update(payload).digest('hex');

    // 1) Expired redirected signed URL (403) falls back to original URL to refresh redirect and subsequent chunks use new URL
    const destRetry = path.join(dir, 'retry.bin');
    const largerPayload = makePayload(512 * 1024);
    const largerSha256 = crypto.createHash('sha256').update(largerPayload).digest('hex');
    let signed1Expired = false;
    const hitUrls = [];
    await downloadUpdateParallel({
      url: 'https://github.com/jackotom/hongguo-drama/releases/download/v10.6/pkg.zip',
      destination: destRetry,
      concurrency: 2,
      chunkSize: 64 * 1024,
      minParallelBytes: 128 * 1024,
      probeSize: 64 * 1024,
      maxRetries: 2,
      hashAlgorithm: 'sha256',
      expectedHash: largerSha256,
      requestRange: async (url, { rangeHeader }) => {
        hitUrls.push(url);
        const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
        const start = Number(s);
        const end = Math.min(largerPayload.length - 1, Number(e));
        if (url.includes('signed-1')) {
          signed1Expired = true;
          return { status: 403, finalUrl: url, headers: {}, body: Readable.from([]) };
        }
        const finalUrl = url.includes('github.com')
          ? (signed1Expired ? 'https://release-assets.githubusercontent.com/signed-2' : 'https://release-assets.githubusercontent.com/signed-1')
          : url;
        return {
          status: 206,
          finalUrl,
          headers: { 'content-range': `bytes ${start}-${end}/${largerPayload.length}`, etag: '"same-etag"' },
          body: Readable.from([largerPayload.subarray(start, end + 1)]),
        };
      },
    });
    assert.deepEqual(fs.readFileSync(destRetry), largerPayload);
    assert.ok(hitUrls.includes('https://release-assets.githubusercontent.com/signed-2'), 'expired signed URL must refresh via original URL');

    // 2) ETag mismatch aborts and cleans up destination file
    const destEtag = path.join(dir, 'etag.bin');
    await assert.rejects(
      downloadUpdateParallel({
        url: 'https://example.invalid/pkg.zip',
        destination: destEtag,
        concurrency: 2,
        chunkSize: 64 * 1024,
        minParallelBytes: 128 * 1024,
        probeSize: 64 * 1024,
        requestRange: async (url, { rangeHeader }) => {
          const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
          const start = Number(s);
          const end = Math.min(payload.length - 1, Number(e));
          return {
            status: 206,
            finalUrl: url,
            headers: {
              'content-range': `bytes ${start}-${end}/${payload.length}`,
              etag: start === 0 ? '"etag-a"' : '"etag-b"',
            },
            body: Readable.from([payload.subarray(start, end + 1)]),
          };
        },
      }),
      (err) => err.code === 'ERR_ETAG_MISMATCH',
    );
    assert.equal(fs.existsSync(destEtag), false, 'partial file must be removed on ETag mismatch');

    // 3) 1-byte checksum mismatch aborts and cleans up destination file
    const destBadHash = path.join(dir, 'badhash.bin');
    await assert.rejects(
      downloadUpdateParallel({
        url: 'https://example.invalid/pkg.zip',
        destination: destBadHash,
        concurrency: 3,
        chunkSize: 64 * 1024,
        minParallelBytes: 128 * 1024,
        probeSize: 64 * 1024,
        hashAlgorithm: 'sha256',
        expectedHash: expectedSha256,
        requestRange: async (url, { rangeHeader }) => {
          const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
          const start = Number(s);
          const end = Math.min(payload.length - 1, Number(e));
          const slice = Buffer.from(payload.subarray(start, end + 1));
          if (start > 0) slice[0] ^= 0xff;
          return {
            status: 206,
            finalUrl: url,
            headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
            body: Readable.from([slice]),
          };
        },
      }),
      (err) => err.code === 'ERR_CHECKSUM_MISMATCH',
    );
    assert.equal(fs.existsSync(destBadHash), false, 'corrupted file must be removed on checksum mismatch');

    // 4) Mid-flight abort leaves no file and does not throw EBADF
    const destAbort = path.join(dir, 'abort.bin');
    const abortCtrl = new AbortController();
    let chunkHits = 0;
    await assert.rejects(
      downloadUpdateParallel({
        url: 'https://example.invalid/pkg.zip',
        destination: destAbort,
        concurrency: 3,
        chunkSize: 64 * 1024,
        minParallelBytes: 128 * 1024,
        probeSize: 64 * 1024,
        signal: abortCtrl.signal,
        requestRange: async (url, { rangeHeader, signal }) => {
          chunkHits += 1;
          const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
          const start = Number(s);
          const end = Math.min(payload.length - 1, Number(e));
          if (chunkHits === 2) abortCtrl.abort();
          if (signal.aborted) throw Object.assign(new Error('aborted'), { code: 'ERR_CANCELED' });
          await new Promise((r) => setTimeout(r, 15));
          return {
            status: 206,
            finalUrl: url,
            headers: { 'content-range': `bytes ${start}-${end}/${payload.length}` },
            body: Readable.from([payload.subarray(start, end + 1)]),
          };
        },
      }),
      (err) => err.code === 'ERR_CANCELED',
    );
    assert.equal(fs.existsSync(destAbort), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('attachParallelUpdateDownload integrates with electron-updater httpExecutor over real HTTP 302 + 206 and SHA-512 base64', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-upd-exec-'));
  const payload = makePayload(384 * 1024);
  const expectedSha512 = crypto.createHash('sha512').update(payload).digest('base64');
  let redirectCount = 0;
  let rangeHitCount = 0;

  const server = http.createServer((req, res) => {
    if (req.url === '/download/latest.zip') {
      redirectCount += 1;
      res.writeHead(302, { Location: '/cdn/latest.zip' });
      res.end();
      return;
    }
    if (req.url === '/cdn/latest.zip') {
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (match) {
          rangeHitCount += 1;
          const start = Number(match[1]);
          const end = Math.min(payload.length - 1, Number(match[2]));
          const slice = payload.subarray(start, end + 1);
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Content-Length': String(slice.length),
            ETag: '"mac-zip-etag"',
          });
          res.end(slice);
          return;
        }
      }
      res.writeHead(200, { 'Content-Length': String(payload.length) });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    let originalCalls = 0;
    let currentConcurrency = 4;
    const httpExecutor = {
      async download(_url, destination) {
        originalCalls += 1;
        fs.writeFileSync(destination, Buffer.from('original-single'));
        return destination;
      },
      createRequest(options, callback) {
        return http.request({
          hostname: options.hostname,
          port: options.port,
          path: options.path,
          method: options.method || 'GET',
          headers: options.headers,
        }, callback);
      },
    };
    const updater = Object.assign(new EventEmitter(), { httpExecutor });
    const attached = attachParallelUpdateDownload(updater, {
      getConcurrency: () => currentConcurrency,
      chunkSize: 64 * 1024,
      minParallelBytes: 128 * 1024,
      probeSize: 64 * 1024,
    });
    assert.equal(attached, true);

    const destParallel = path.join(dir, 'mac-update.zip');
    const percents = [];
    const fakeToken = {
      createPromise(executor) {
        return new Promise((resolve, reject) => executor(resolve, reject, () => {}));
      },
    };
    const returnedPath = await updater.httpExecutor.download(
      new URL(`http://127.0.0.1:${port}/download/latest.zip`),
      destParallel,
      {
        sha512: expectedSha512,
        cancellationToken: fakeToken,
        onProgress: (p) => percents.push(p.percent),
      },
    );

    assert.equal(returnedPath, destParallel);
    assert.equal(originalCalls, 0);
    assert.equal(redirectCount, 1, 'subsequent chunks should reuse resolved redirect URL');
    assert.ok(rangeHitCount >= 6, `expected chunked 206 downloads, got ${rangeHitCount}`);
    assert.deepEqual(fs.readFileSync(destParallel), payload);
    assert.equal(percents.at(-1), 100);

    // Setting concurrency to 1 delegates straight to original download
    currentConcurrency = 1;
    const destFallback = path.join(dir, 'single.zip');
    await updater.httpExecutor.download(
      new URL(`http://127.0.0.1:${port}/download/latest.zip`),
      destFallback,
      { cancellationToken: fakeToken },
    );
    assert.equal(originalCalls, 1);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createHttpExecutorRangeRequester ignores ERR_ABORTED from old Electron redirect hop and blocks HTTPS->HTTP downgrade', async () => {
  // 1) Electron net.request emits redirect, then req.abort() emits ERR_ABORTED on old hop while next hop succeeds
  const requester = createHttpExecutorRangeRequester({
    createRequest(options, callback) {
      const req = new EventEmitter();
      req.abort = () => {
        setImmediate(() => req.emit('error', new Error('net::ERR_ABORTED')));
      };
      req.end = () => {
        if (options.hostname === 'github.com') {
          setImmediate(() => req.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/pkg.zip'));
        } else {
          setImmediate(() => {
            const body = Readable.from([Buffer.from('ok')]);
            body.statusCode = 206;
            body.headers = { 'content-range': 'bytes 0-1/2' };
            callback(body);
          });
        }
      };
      return req;
    },
  });
  const res = await requester('https://github.com/jackotom/hongguo-drama/releases/download/v10.6/pkg.zip', {
    rangeHeader: 'bytes=0-1',
  });
  assert.equal(res.status, 206);
  assert.equal(res.finalUrl, 'https://release-assets.githubusercontent.com/pkg.zip');
  res.cancel();

  // 2) HTTPS -> HTTP downgrade redirect is rejected
  const downgradeRequester = createHttpExecutorRangeRequester({
    createRequest(_options) {
      const req = new EventEmitter();
      req.abort = () => {};
      req.end = () => {
        setImmediate(() => req.emit('redirect', 302, 'GET', 'http://insecure.example.com/pkg.zip'));
      };
      return req;
    },
  });
  await assert.rejects(
    downgradeRequester('https://github.com/jackotom/hongguo-drama/releases/download/v10.6/pkg.zip', {
      rangeHeader: 'bytes=0-1',
    }),
    (err) => err.code === 'ERR_UNTRUSTED_REDIRECT',
  );
});

test('normalizeBytesPerSecond and createSpeedTracker smooth speed safely without NaN/Infinity spikes', () => {
  assert.equal(normalizeBytesPerSecond(undefined), 0);
  assert.equal(normalizeBytesPerSecond(NaN), 0);
  assert.equal(normalizeBytesPerSecond(Infinity), 0);
  assert.equal(normalizeBytesPerSecond(-1024), 0);
  assert.equal(normalizeBytesPerSecond(12345.6), 12346);

  let clock = 1000;
  const tracker = createSpeedTracker({
    windowMs: 2000,
    minElapsedMs: 200,
    stallDecayMs: 1500,
    now: () => clock,
  });

  // Initial tiny burst before minElapsedMs returns 0 instead of an absurd spike
  clock = 1010;
  assert.equal(tracker.sample(1024 * 1024), 0);

  // Steady 2 MiB/s over 1 second
  clock = 2000;
  const first = tracker.sample(2 * 1024 * 1024);
  assert.ok(first > 1.8 * 1024 * 1024 && first < 2.2 * 1024 * 1024, `expected ~2 MiB/s, got ${first}`);

  // Steady 4 MiB/s in next second -> EMA smoothly moves upward
  clock = 3000;
  const second = tracker.sample(6 * 1024 * 1024);
  assert.ok(second > first && second <= 4.1 * 1024 * 1024, `expected smoothed climb, got ${second}`);

  // Prolonged stall drops to 0
  clock = 5500;
  assert.equal(tracker.sample(6 * 1024 * 1024), 0);
});

test('createHttpExecutorRangeRequester skips Cache-Control no-cache on R2 mirror host while keeping it for other hosts', async () => {
  const seen = [];
  const requester = createHttpExecutorRangeRequester({
    createRequest(options, callback) {
      seen.push({ hostname: options.hostname, headers: { ...options.headers } });
      const req = new EventEmitter();
      req.abort = () => {};
      req.end = () => {
        setImmediate(() => {
          const body = Readable.from([Buffer.from('ok')]);
          body.statusCode = 206;
          body.headers = { 'content-range': 'bytes 0-1/2' };
          callback(body);
        });
      };
      return req;
    },
  });

  const r2Res = await requester('https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev/v10.8.1/pkg.zip', {
    rangeHeader: 'bytes=0-1',
  });
  r2Res.cancel();
  const ghRes = await requester('https://release-assets.githubusercontent.com/pkg.zip', {
    rangeHeader: 'bytes=0-1',
  });
  ghRes.cancel();

  assert.equal(seen[0].hostname, 'pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev');
  assert.equal(seen[0].headers['Cache-Control'], undefined);
  assert.equal(seen[1].hostname, 'release-assets.githubusercontent.com');
  assert.equal(seen[1].headers['Cache-Control'], 'no-cache');
});
