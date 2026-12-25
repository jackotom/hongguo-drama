const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAuth, loadOrCreateSessionSecret, rotateSessionSecret, COOKIE_NAME, SESSION_TTL_MS } = require('./auth.cjs');
const { safeError } = require('./storage.cjs');

const VALID_TOKEN = 'test-only-'.repeat(6);
const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`, 'utf8').toString('base64')}`;

test('validates token, password length/format, and paired env configurations', () => {
  assert.throws(() => createAuth({}), /HONGGUO_USER.*HONGGUO_TOKEN/);
  assert.throws(() => createAuth({ token: '' }), /HONGGUO_USER.*HONGGUO_TOKEN/);
  assert.throws(() => createAuth({ token: 'short' }), /HONGGUO_TOKEN/);
  assert.throws(() => createAuth({ username: 'admin', password: '' }), /成对配置/);
  assert.throws(() => createAuth({ username: '', password: 'secret123' }), /成对配置/);
  assert.throws(() => createAuth({ username: 'ad:min', password: 'secret123' }), /HONGGUO_USER/);
  assert.throws(() => createAuth({ username: ' admin', password: 'secret123' }), /HONGGUO_USER/);
  assert.throws(() => createAuth({ username: 'admin', password: 'short77' }), /HONGGUO_PASSWORD.*8/);
  assert.throws(() => createAuth({ username: 'admin', password: 'secret123 ' }), /HONGGUO_PASSWORD/);
  assert.throws(() => createAuth({ username: 'admin', password: 'secret123', token: 'short' }), /HONGGUO_TOKEN/);

  const tokenOnly = createAuth({ token: VALID_TOKEN, username: '', password: '' });
  assert.equal(tokenOnly.hasToken, true);
  assert.equal(tokenOnly.hasPassword, false);

  const passOnly = createAuth({ token: '', username: 'admin', password: 'secret12' });
  assert.equal(passOnly.hasToken, false);
  assert.equal(passOnly.hasPassword, true);

  const dual = createAuth({ token: VALID_TOKEN, username: 'admin', password: 'secret12' });
  assert.equal(dual.hasToken, true);
  assert.equal(dual.hasPassword, true);
});

test('password mode prevents colon-split ambiguity, supports Basic/Cookie, rotates secret on logout, and invalidates on expiry or password change', () => {
  let clock = 100_000_000;
  let secret = '0123456789abcdef0123456789abcdef';
  const auth = createAuth({
    username: 'admin',
    password: 'foo:bar123',
    now: () => clock,
    sessionSecret: secret,
    onRotateSecret: () => {
      secret = 'fedcba9876543210fedcba9876543210';
      return secret;
    },
  });
  const peer = { remoteAddress: '127.0.0.1' };

  assert.equal(auth({ headers: { authorization: basic('admin', 'foo:bar123') }, socket: peer }), true);
  assert.equal(auth({ headers: { authorization: basic('admin', 'wrong123') }, socket: peer }), false);
  assert.equal(auth({ headers: { authorization: `Bearer ${VALID_TOKEN}` }, socket: peer }), false);

  // Colon in password must not allow split ambiguity on username
  assert.equal(auth.login({ headers: {}, socket: peer }, 'admin:foo', 'bar123'), null);
  assert.equal(auth.login({ headers: {}, socket: peer }, 'admin', 'wrong123'), null);
  const cookieToken1 = auth.login({ headers: {}, socket: peer }, 'admin', 'foo:bar123');
  const cookieToken2 = auth.login({ headers: {}, socket: peer }, 'admin', 'foo:bar123');
  assert.ok(cookieToken1 && cookieToken2);

  const req1 = { headers: { cookie: `${COOKIE_NAME}=${cookieToken1}` }, socket: peer };
  const req2 = { headers: { cookie: `${COOKIE_NAME}=${cookieToken2}` }, socket: peer };
  assert.equal(auth(req1), true);
  assert.equal(auth.hasCookieSession(req1), true);
  assert.equal(auth({ headers: { cookie: `${COOKIE_NAME}=${cookieToken1}x` }, socket: peer }), false);

  const httpCookie = auth.cookieHeader(cookieToken1, { headers: {}, socket: {} });
  assert.match(httpCookie, /HttpOnly/);
  assert.match(httpCookie, /SameSite=Strict/);
  assert.doesNotMatch(httpCookie, /Secure/);
  const httpsCookie = auth.cookieHeader(cookieToken1, { headers: { 'x-forwarded-proto': 'https' }, socket: {} });
  assert.match(httpsCookie, /Secure/);

  // Unauthenticated logout must not rotate secret
  assert.equal(auth.logout({ headers: {}, socket: peer }), false);
  assert.equal(auth(req1), true);

  // Same secret + same credentials survive restart
  const restarted = createAuth({ username: 'admin', password: 'foo:bar123', now: () => clock, sessionSecret: secret });
  assert.equal(restarted(req1), true);

  // Changing password immediately invalidates existing cookies
  const changedPass = createAuth({ username: 'admin', password: 'new-password', now: () => clock, sessionSecret: secret });
  assert.equal(changedPass(req1), false);

  // Authenticated logout rotates secret, invalidating all devices & surviving restart
  assert.equal(auth.logout(req1), true);
  assert.equal(auth(req1), false);
  assert.equal(auth(req2), false);
  const afterLogoutRestart = createAuth({ username: 'admin', password: 'foo:bar123', now: () => clock, sessionSecret: secret });
  assert.equal(afterLogoutRestart(req1), false);
  assert.equal(afterLogoutRestart(req2), false);

  // Expiry after 7 days
  const freshToken = auth.login({ headers: {}, socket: peer }, 'admin', 'foo:bar123');
  const freshReq = { headers: { cookie: `${COOKIE_NAME}=${freshToken}` }, socket: peer };
  clock += SESSION_TTL_MS - 1000;
  assert.equal(auth(freshReq), true);
  clock += 2000;
  assert.equal(auth(freshReq), false);
});

test('dual mode accepts Bearer, Basic, and Cookie simultaneously; token-only rejects login', () => {
  const peer = { remoteAddress: '127.0.0.1' };
  const dual = createAuth({ token: VALID_TOKEN, username: 'admin', password: 'secret123', sessionSecret: '0123456789abcdef0123456789abcdef' });
  const cookieToken = dual.login({ headers: {}, socket: peer }, 'admin', 'secret123');
  assert.equal(dual({ headers: { authorization: `Bearer ${VALID_TOKEN}` }, socket: peer }), true);
  assert.equal(dual({ headers: { authorization: basic('admin', 'secret123') }, socket: peer }), true);
  assert.equal(dual({ headers: { cookie: `${COOKIE_NAME}=${cookieToken}` }, socket: peer }), true);
  assert.equal(dual({ headers: {}, socket: peer }), false);

  const tokenOnly = createAuth({ token: VALID_TOKEN });
  assert.equal(tokenOnly({ headers: { authorization: `Bearer ${VALID_TOKEN}` }, socket: peer }), true);
  assert.equal(tokenOnly({ headers: { authorization: basic('admin', 'secret123') }, socket: peer }), false);
  assert.throws(() => tokenOnly.login({ headers: {}, socket: peer }, 'admin', 'secret123'), /未启用账号密码登录/);
});

test('rate limits repeated login failures per IP and resets after 5-minute window', () => {
  let clock = 1_000_000;
  const auth = createAuth({ username: 'admin', password: 'secret123', now: () => clock });
  const peer = { remoteAddress: '192.168.1.99' };
  for (let i = 0; i < 8; i++) {
    assert.equal(auth.login({ headers: {}, socket: peer }, 'admin', 'badpass1'), null);
  }
  assert.throws(() => auth.login({ headers: {}, socket: peer }, 'admin', 'secret123'), error => error.status === 429);
  clock += 5 * 60 * 1000 + 1;
  assert.ok(auth.login({ headers: {}, socket: peer }, 'admin', 'secret123'));
});

test('loadOrCreateSessionSecret / rotateSessionSecret atomically persist secrets, reject symlinks, and safeError redacts Basic auth', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-auth-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = loadOrCreateSessionSecret(dir);
  assert.ok(first.length >= 64);
  assert.equal(loadOrCreateSessionSecret(dir), first);

  const rotated = rotateSessionSecret(dir);
  assert.ok(rotated.length >= 64);
  assert.notEqual(rotated, first);
  assert.equal(loadOrCreateSessionSecret(dir), rotated);

  // Short/corrupt secret file is replaced atomically without leftover tmp files
  fs.writeFileSync(path.join(dir, '.session-secret'), 'short');
  const rebuilt = loadOrCreateSessionSecret(dir);
  assert.ok(rebuilt.length >= 64);
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.tmp')), []);

  const symDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-auth-sym-'));
  t.after(() => fs.rmSync(symDir, { recursive: true, force: true }));
  const target = path.join(dir, 'dummy');
  fs.writeFileSync(target, 'a'.repeat(64));
  fs.symlinkSync(target, path.join(symDir, '.session-secret'));
  assert.throws(() => loadOrCreateSessionSecret(symDir), /会话密钥文件异常/);

  assert.equal(safeError(new Error('failed with Basic dXNlcjpwYXNz and Bearer tok123')), 'failed with [已隐藏] and [已隐藏]');
});
