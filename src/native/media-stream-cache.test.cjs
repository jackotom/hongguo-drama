const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const {
  parseContentRange,
  parseByteRange,
  createMediaStreamCache,
} = require('./media-stream-cache.js');

function makePayload(size) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = i % 251;
  return buf;
}

function makeMockFetcher(payload, { url = 'https://cdn-a.example.com/video.mp4', onFetch } = {}) {
  return async ({ start, end }) => {
    onFetch?.(start, end);
    const slice = payload.subarray(start, Math.min(payload.length, end + 1));
    return {
      status: 206,
      url,
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes ${start}-${start + slice.length - 1}/${payload.length}`,
        'accept-ranges': 'bytes',
      },
      data: Readable.from([slice]),
    };
  };
}

test('parseContentRange and parseByteRange handle valid and invalid headers', () => {
  assert.deepEqual(parseContentRange('bytes 0-1023/4096'), { start: 0, end: 1023, total: 4096 });
  assert.equal(parseContentRange('invalid'), null);
  assert.deepEqual(parseByteRange('bytes=100-199', 1000), { start: 100, end: 199, partial: true });
  assert.deepEqual(parseByteRange('bytes=-100', 1000), { start: 900, end: 999, partial: true });
  assert.deepEqual(parseByteRange('bytes=1500-', 1000), { invalid: true });
});

test('block cache serves concurrent Range stream and reuses cached blocks', async () => {
  const payload = makePayload(128 * 1024);
  let fetchCount = 0;
  const fetcher = makeMockFetcher(payload, { onFetch: () => { fetchCount += 1; } });
  const cache = createMediaStreamCache({ blockSize: 32 * 1024, maxBytes: 256 * 1024, maxConcurrency: 2 });

  const meta = await cache.probe('ep1', fetcher);
  assert.equal(meta.totalSize, payload.length);
  assert.equal(fetchCount, 1); // Block 0 cached during probe

  const readRange = async (start, end) => {
    const stream = cache.createRangeStream({
      streamKey: 'ep1',
      totalSize: payload.length,
      start,
      end,
      fetchRange: fetcher,
    });
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
  };

  const full = await readRange(0, payload.length - 1);
  assert.equal(Buffer.compare(full, payload), 0);
  assert.equal(fetchCount, 4); // 4 blocks total, block 0 reused

  // Reading a sub-range across block boundaries should be 100% cache hit
  const sub = await readRange(10000, 70000);
  assert.equal(Buffer.compare(sub, payload.subarray(10000, 70001)), 0);
  assert.equal(fetchCount, 4);
  assert.ok(cache.getStats().hits >= 3);
});

test('LRU eviction respects maxBytes cap', async () => {
  const payload = makePayload(128 * 1024);
  const fetcher = makeMockFetcher(payload);
  const cache = createMediaStreamCache({ blockSize: 32 * 1024, maxBytes: 64 * 1024 });

  await cache.warmAhead({ streamKey: 'ep2', fetchRange: fetcher, blockCount: 4 });
  assert.ok(cache.getStats().cachedBytes <= 64 * 1024);
  assert.equal(cache.getStats().cachedBlocks, 2);
});

test('raceCandidates picks fastest healthy line and aborts slower losers', async () => {
  const cache = createMediaStreamCache({ raceTimeoutMs: 2000 });
  let slowAborted = false;

  const candidates = [
    { url: 'https://slow.example.com/v.mp4', label: 'slow' },
    { url: 'https://fast.example.com/v.mp4', label: 'fast' },
  ];

  const winner = await cache.raceCandidates(candidates, (cand, signal) => new Promise((resolve, reject) => {
    if (cand.label === 'fast') {
      setTimeout(() => resolve({ ok: true, label: 'fast' }), 15);
    } else {
      const timer = setTimeout(() => resolve({ ok: true, label: 'slow' }), 300);
      signal.addEventListener('abort', () => {
        slowAborted = true;
        clearTimeout(timer);
        reject(new Error('aborted'));
      }, { once: true });
    }
  }));

  assert.equal(winner.candidate.label, 'fast');
  assert.equal(slowAborted, true);
  assert.ok(cache.getStats().lines.some(l => l.host === 'fast.example.com' && l.ok === 1));
});

test('aborting one reader sharing an inflight block does not cancel remaining readers', async () => {
  const payload = makePayload(64 * 1024);
  const cache = createMediaStreamCache({ blockSize: 32 * 1024, maxBytes: 256 * 1024, maxConcurrency: 2 });
  let upstreamAborted = 0;
  let releaseBlock1;
  const block1Gate = new Promise((resolve) => { releaseBlock1 = resolve; });

  const fetcher = async ({ start, end, signal }) => {
    const slice = payload.subarray(start, Math.min(payload.length, end + 1));
    if (start === 32 * 1024) {
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          upstreamAborted += 1;
          reject(Object.assign(new Error('aborted'), { code: 'ERR_CANCELED' }));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        block1Gate.then(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
    return {
      status: 206,
      url: 'https://cdn-a.example.com/v.mp4',
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes ${start}-${start + slice.length - 1}/${payload.length}`,
      },
      data: Readable.from([slice]),
    };
  };

  const c1 = new AbortController();
  const c2 = new AbortController();
  const s1 = cache.createRangeStream({ streamKey: 'shared', totalSize: payload.length, start: 0, end: payload.length - 1, fetchRange: fetcher, signal: c1.signal });
  const s2 = cache.createRangeStream({ streamKey: 'shared', totalSize: payload.length, start: 32 * 1024, end: payload.length - 1, fetchRange: fetcher, signal: c2.signal });

  const readAll = async (stream) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  };

  const p1 = readAll(s1).catch(err => err);
  const p2 = readAll(s2);
  await new Promise(r => setTimeout(r, 20));
  // Abort first stream while both share inflight block 1
  c1.abort();
  await new Promise(r => setTimeout(r, 10));
  releaseBlock1();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(upstreamAborted, 0, 'upstream must stay alive while stream 2 is still waiting');
  assert.ok(r1 instanceof Error || r1.length < payload.length);
  assert.equal(Buffer.compare(r2, payload.subarray(32 * 1024)), 0);
});

test('probe does not cache a short truncated block 0 returned by a range-capped CDN', async () => {
  const payload = makePayload(64 * 1024);
  const cache = createMediaStreamCache({ blockSize: 32 * 1024, maxBytes: 256 * 1024, maxConcurrency: 1 });
  let probeCalled = false;

  const fetcher = async ({ start, end }) => {
    // First probe returns only 16 KB instead of requested 32 KB
    const effectiveEnd = (!probeCalled && start === 0)
      ? Math.min(end, 16 * 1024 - 1)
      : Math.min(payload.length - 1, end);
    if (!probeCalled && start === 0) probeCalled = true;
    const slice = payload.subarray(start, effectiveEnd + 1);
    return {
      status: 206,
      url: 'https://cdn-capped.example.com/v.mp4',
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes ${start}-${effectiveEnd}/${payload.length}`,
      },
      data: Readable.from([slice]),
    };
  };

  const meta = await cache.probe('capped', fetcher);
  assert.equal(meta.totalSize, payload.length);
  assert.equal(cache.getStats().cachedBlocks, 0, 'truncated block 0 must not be cached');

  const stream = cache.createRangeStream({
    streamKey: 'capped',
    totalSize: payload.length,
    start: 0,
    end: payload.length - 1,
    fetchRange: fetcher,
  });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const full = Buffer.concat(chunks);
  assert.equal(full.length, payload.length);
  assert.equal(Buffer.compare(full, payload), 0);
});
