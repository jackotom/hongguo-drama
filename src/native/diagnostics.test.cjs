const test = require('node:test');
const assert = require('node:assert/strict');
const {
  diagnoseLocalPlay,
  fixLoopbackProxy,
  openFirewallSettings,
  ensureNoProxyLoopback,
} = require('./diagnostics.js');

test('diagnoseLocalPlay detects unreachable loopback proxy and HEVC bad cache', async () => {
  const report = await diagnoseLocalPlay({
    env: { HTTP_PROXY: 'http://127.0.0.1:7890' },
    settings: { proxy_mode: 'custom', proxy_url: 'http://127.0.0.1:7890' },
    gpuStatus: { video_decode: 'enabled' },
    ffmpegInfo: { ffmpeg: '/usr/bin/ffmpeg', source: 'bundled' },
    hevcCache: { status: 'bad', reason: 'decode timeout' },
    streamStats: { cachedBytes: 2 * 1024 * 1024, hits: 8, misses: 2, lines: [{ host: 'cdn.example.com', avgMs: 42 }] },
    sqliteStatus: { healthy: true, pendingCount: 1 },
    probePort: async () => false,
  });

  assert.equal(report.overall, 'error');
  const proxyCheck = report.checks.find(c => c.id === 'proxy-loopback');
  assert.equal(proxyCheck.status, 'error');
  assert.equal(proxyCheck.action, 'fix-loopback-proxy');
  const hevcCheck = report.checks.find(c => c.id === 'hevc-decode');
  assert.equal(hevcCheck.status, 'warn');
});

test('fixLoopbackProxy cleans dead loopback env vars, sets NO_PROXY, and switches to direct', async () => {
  const env = { HTTP_PROXY: 'http://127.0.0.1:10809', NO_PROXY: '' };
  let saved = null;
  let applied = null;

  const res = await fixLoopbackProxy({
    env,
    settings: { proxy_mode: 'custom', proxy_url: 'http://127.0.0.1:10809', proxy_enabled: true },
    saveSettings: async (s) => { saved = s; },
    applyProxy: async (s) => { applied = s; },
    probePort: async () => false,
  });

  assert.equal(res.success, true);
  assert.equal(res.switchedToDirect, true);
  assert.equal(env.HTTP_PROXY, undefined);
  assert.ok(env.NO_PROXY.includes('127.0.0.1'));
  assert.ok(env.NO_PROXY.includes('localhost'));
  assert.equal(saved.proxy_mode, 'direct');
  assert.equal(applied.proxy_mode, 'direct');
});

test('openFirewallSettings dispatches macOS preferences URL', async () => {
  let opened = '';
  const res = await openFirewallSettings({
    platform: 'darwin',
    openExternal: async (url) => { opened = url; },
  });
  assert.equal(res.success, true);
  assert.ok(opened.includes('Firewall'));
});

test('ensureNoProxyLoopback is idempotent', () => {
  const env = { NO_PROXY: 'example.com' };
  const first = ensureNoProxyLoopback(env);
  assert.equal(first.changed, true);
  const second = ensureNoProxyLoopback(env);
  assert.equal(second.changed, false);
});
