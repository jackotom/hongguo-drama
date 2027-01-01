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

test('diagnoseLocalPlay and fixLoopbackProxy work with real proxy_host/proxy_port settings and createProxyConfig', async () => {
  const { createProxyConfig } = require('./proxy-config.js');

  // Case 1: Dead custom loopback proxy configured via proxy_host/proxy_port
  const env1 = { HTTP_PROXY: 'http://127.0.0.1:7890', HTTPS_PROXY: 'http://127.0.0.1:7890' };
  const proxyCfg1 = createProxyConfig({ env: env1 });
  const deadSettings = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: '7890' };
  const beforeReport = await diagnoseLocalPlay({ env: env1, settings: deadSettings, probePort: async () => false });
  assert.equal(beforeReport.checks.find(c => c.id === 'proxy-loopback').status, 'error');

  let saved1 = null;
  const fix1 = await fixLoopbackProxy({
    env: env1,
    settings: deadSettings,
    saveSettings: async (s) => { saved1 = s; },
    applyProxy: async (s) => { proxyCfg1.applyToEnv(proxyCfg1.resolve(s), env1); },
    probePort: async () => false,
  });
  assert.equal(fix1.switchedToDirect, true);
  assert.equal(saved1.proxy_enabled, false);
  assert.equal(saved1.proxy_mode, 'direct');
  assert.equal(env1.HTTP_PROXY, undefined);
  assert.equal(env1.HTTPS_PROXY, undefined);
  assert.ok(env1.NO_PROXY.includes('127.0.0.1'));
  const afterReport1 = await diagnoseLocalPlay({ env: env1, settings: saved1, probePort: async () => false });
  assert.equal(afterReport1.checks.find(c => c.id === 'proxy-loopback').status, 'ok');

  // Case 2: Live custom loopback proxy keeps NO_PROXY loopback bypass after applyToEnv
  const env2 = {};
  const proxyCfg2 = createProxyConfig({ env: env2 });
  const liveSettings = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: '7890' };
  proxyCfg2.applyToEnv(proxyCfg2.resolve(liveSettings), env2);
  assert.ok(env2.NO_PROXY.includes('127.0.0.1'));
  assert.ok(env2.NO_PROXY.includes('localhost'));
  const fix2 = await fixLoopbackProxy({
    env: env2,
    settings: liveSettings,
    applyProxy: async (s) => { proxyCfg2.applyToEnv(proxyCfg2.resolve(s), env2); },
    probePort: async () => true,
  });
  assert.equal(fix2.switchedToDirect, false);
  assert.equal(env2.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.ok(env2.NO_PROXY.includes('127.0.0.1'));
  const afterReport2 = await diagnoseLocalPlay({ env: env2, settings: liveSettings, probePort: async () => true });
  assert.equal(afterReport2.checks.find(c => c.id === 'proxy-loopback').status, 'ok');
});
