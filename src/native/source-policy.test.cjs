const assert = require('node:assert/strict');
const { test } = require('node:test');
const policy = require('./source-policy');

test('source policy accepts bounded route changes and rejects unsafe expansion', () => {
  const normalized = policy.normalizePolicy({
    revision: 3,
    routes: [
      { id: 'video_tab', order: 1, auth: 'v5', values: { version_code: '75000' } },
      { id: 'preload_current', enabled: false, order: 2 },
    ],
  });
  assert.equal(normalized.revision, 3);
  assert.equal(normalized.routes[0].values.version_code, '75000');
  for (const bad of [
    { id: 'unknown' },
    { id: 'video_tab', auth: 'eval' },
    { id: 'video_tab', url: 'https://example.com/steal' },
    { id: 'video_tab', headers: { Cookie: 'secret' } },
    { id: 'video_tab', values: { device_id: 'attacker' } },
    { id: 'video_tab', body: { '__proto__.polluted': true } },
    { id: 'video_tab', url: 'https://api5-normal-sinfonlineb.fqnovel.com/path?device_id=evil' },
    { id: 'video_tab', headers: { 'user-agent': 'bad\r\nX-Injected: 1' } },
  ]) assert.throws(() => policy.normalizePolicy({ revision: 1, routes: [bad] }));
  assert.throws(() => policy.normalizePolicy({ revision: 1, routes: [{ id: 'video_tab' }, { id: 'video_tab' }] }));
});

test('active policy reorders and disables routes without changing the default set', () => {
  policy.setPolicy(policy.normalizePolicy({
    revision: 4,
    routes: [
      { id: 'legacy', order: 0 },
      { id: 'preload_current', enabled: false },
      { id: 'video_tab', order: 99 },
    ],
  }));
  const routes = policy.applyRoutes([
    { id: 'preload_current', order: 10 }, { id: 'video_tab', order: 20 }, { id: 'legacy', order: 30 },
  ]);
  assert.deepEqual(routes.map(route => route.id), ['legacy', 'video_tab']);
  policy.setPolicy(null);
});

test('v2 custom routes allow public HTTPS with auth=none + extract, block SSRF and third-party signing', () => {
  const normalized = policy.normalizePolicy({
    revision: 5,
    routes: [
      {
        id: 'custom_pub_1',
        order: 5,
        auth: 'none',
        method: 'GET',
        url: 'https://api.example.org/play',
        values: { vid: '{{vid}}', ct: '{{contentType}}' },
        headers: { referer: 'https://api.example.org/', 'x-client-ver': '2' },
        extract: {
          playUrlPath: 'data.list[0].url',
          playHeaders: { referer: 'https://cdn.example.org/' },
        },
      },
    ],
  });
  assert.equal(normalized.routes[0].id, 'custom_pub_1');
  assert.equal(normalized.routes[0].extract.playUrlPath, 'data.list[0].url');

  // applyRoutes includes custom_* routes in order
  const applied = policy.applyRoutes([{ id: 'video_tab', order: 20 }], normalized);
  assert.deepEqual(applied.map(r => r.id), ['custom_pub_1', 'video_tab']);

  // extractByPath handles templates and array indices safely
  const sample = { data: { 1004: { 9988: { list: [{ url: 'https://cdn.example.org/v.mp4' }] } } } };
  assert.equal(
    policy.extractByPath(sample, 'data.{{contentType}}.{{vid}}.list[0].url', { vid: '9988', contentType: '1004' }),
    'https://cdn.example.org/v.mp4',
  );
  assert.equal(policy.extractByPath(sample, '__proto__.polluted'), undefined);

  // Security rejections: SSRF, non-HTTPS, third-party signed, sensitive headers, bad extract path
  for (const bad of [
    { id: 'custom_no_url', auth: 'none' },
    { id: 'custom_ssrf_1', auth: 'none', url: 'https://127.0.0.1/internal' },
    { id: 'custom_ssrf_2', auth: 'none', url: 'https://169.254.169.254/latest/meta-data' },
    { id: 'custom_ssrf_3', auth: 'none', url: 'https://localhost/secret' },
    { id: 'custom_ssrf_4', auth: 'none', url: 'https://10.0.0.5/admin' },
    { id: 'custom_ssrf_5', auth: 'none', url: 'https://[::1]/secret' },
    { id: 'custom_ssrf_6', auth: 'none', url: 'https://service.local/api' },
    { id: 'custom_http', auth: 'none', url: 'http://api.example.org/play' },
    { id: 'custom_leak_sign', auth: 'v5', url: 'https://api.example.org/play' },
    { id: 'custom_bad_hdr', auth: 'none', url: 'https://api.example.org/play', headers: { Authorization: 'Bearer x' } },
    { id: 'custom_bad_ext', auth: 'none', url: 'https://api.example.org/play', extract: { playUrlPath: '__proto__.x' } },
  ]) {
    assert.throws(() => policy.normalizePolicy({ revision: 2, routes: [bad] }), `Expected rejection for ${bad.id}`);
  }
});

test('isPrivateOrReservedIp blocks IPv6 transition/reserved forms and upstream-probe hardens public requests', async () => {
  const upstreamProbe = require('./upstream-probe');

  for (const blockedIp of [
    '::',
    '::1',
    '::127.0.0.1',
    '::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:0:7f00:1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001:0::1',
    '2001:db8::1',
    '100::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
  ]) {
    assert.equal(policy.isPrivateOrReservedIp(blockedIp), true, `Expected ${blockedIp} to be blocked`);
  }
  for (const publicIp of ['1.1.1.1', '8.8.8.8', '::ffff:1.1.1.1', '2606:4700:4700::1111', '2400:da00::6666']) {
    assert.equal(policy.isPrivateOrReservedIp(publicIp), false, `Expected ${publicIp} to be allowed`);
  }

  // Non-80/443 HTTP ports must be rejected even when allowHttp=true
  assert.throws(
    () => upstreamProbe.validatePublicUrl('http://api.example.org:11434/api/tags', { allowHttp: true }),
    /仅支持标准 HTTP\(80\) \/ HTTPS\(443\) 端口/,
  );

  // Third-party public host requests must pass proxy:false, adapter:'http', and socket-level checked lookup
  let capturedReq = null;
  const rebindingLookup = async () => [{ address: '127.0.0.1', family: 4 }];
  await upstreamProbe.requestPublicJson(
    'https://api.example.org/play',
    { method: 'GET' },
    Date.now() + 5000,
    undefined,
    {
      lookup: rebindingLookup,
      httpClient: async (cfg) => {
        capturedReq = cfg;
        return { status: 200, data: '{"ok":true}', headers: {} };
      },
    },
  );
  assert.equal(capturedReq.proxy, false);
  assert.equal(capturedReq.adapter, 'http');
  assert.equal(typeof capturedReq.lookup, 'function');
  await new Promise((resolve) => {
    capturedReq.lookup('api.example.org', { all: true }, (err) => {
      assert.ok(err, 'socket-level lookup must reject rebinding to 127.0.0.1');
      assert.equal(err.code, 'SECURITY_BLOCKED');
      resolve();
    });
  });
});
