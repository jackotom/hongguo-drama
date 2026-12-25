const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAuth, loadOrCreateSessionSecret, COOKIE_NAME, SESSION_TTL_MS } = require('./auth.cjs');

const VALID_TOKEN = 'test-only-'.repeat(6);
const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`, 'utf8').toString('base64')}`;

test('validates token, password, and paired env configurations', () => {
  assert.throws(() => createAuth({}), /HONGGUO_USER.*HONGGUO_TOKEN/);
  assert.throws(() => createAuth({ token: '' }), /HONGGUO_USER.*HONGGUO_TOKEN/);
  assert.throws(() => createAuth({ token: 'short' }), /HONGGUO_TOKEN/);
  assert.throws(() => createAuth({ username: 'admin', password: '' }), /成对配置/);
  assert.throws(() => createAuth({ username: '', password: 'secret' }), /成对配置/);
  assert.throws(() => createAuth({ username: 'ad:min', password: 'secret' }), /HONGGUO_USER/);
  assert.throws(() => createAuth({ username: ' admin', password: 'secret' }), /HONGGUO_USER/);
  assert.throws(() => createAuth({ username: 'admin', password: 'secret ' }), /HONGGUO_PASSWORD/);
  assert.throws(() => createAuth({ username: 'admin', password: 'secret', token: 'short' }), /HONGGUO_TOKEN/);

  const tokenOnly = createAuth({ token: VALID_TOKEN, username: '', password: '' });
  assert.equal(tokenOnly.hasToken, true);
  assert.equal(tokenOnly.hasPassword, false);

  const passOnly = createAuth({ token: '', username: 'admin', password: 'secret' });
  assert.equal(passOnly.hasToken, false);
  assert.equal(passOnly.hasPassword, true);

  const dual = createAuth({ token: VALID_TOKEN, username: 'admin', password: 'secret' });
  assert.equal(dual.hasToken, true);
  assert.equal(dual.hasPassword, true);
});

test('password mode supports Basic Auth, 7-day HttpOnly cookie, logout revocation, expiry, and credential change invalidation', () => {
  let clock = 100_000_000;
  const secret = '0123456789abcdef0123456789abcdef';
  const auth = createAuth({ username: 'admin', password: 'secret', now: () => clock, sessionSecret: secret });
  const peer = { remoteAddress: '127.0.0.1' };

  assert.equal(auth({ headers: { authorization: basic('admin', 'secret') }, socket: peer }), true);
  assert.equal(auth({ headers: { authorization: basic('admin', 'wrong') }, socket: peer }), false);
  assert.equal(auth({ headers: { authorization: `Bearer ${VALID_TOKEN}` }, socket: peer }), false);

  assert.equal(auth.login({ headers: {}, socket: peer }, 'admin', 'wrong'), null);
  const cookieToken = auth.login({ headers: {}, socket: peer }, 'admin', 'secret');
  assert.ok(cookieToken);

  const reqWithCookie = { headers: { cookie: `${COOKIE_NAME}=${cookieToken}` }, socket: peer };
  assert.equal(auth(reqWithCookie), true);
  assert.equal(auth.hasCookieSession(reqWithCookie), true);
  assert.equal(auth({ headers: { cookie: `${COOKIE_NAME}=${cookieToken}x` }, socket: peer }), false);

  const httpCookie = auth.cookieHeader(cookieToken, { headers: {}, socket: {} });
  assert.match(httpCookie, /HttpOnly/);
  assert.match(httpCookie, /SameSite=Strict/);
  assert.doesNotMatch(httpCookie, /Secure/);
  const httpsCookie = auth.cookieHeader(cookieToken, { headers: { 'x-forwarded-proto': 'https' }, socket: {} });
  assert.match(httpsCookie, /Secure/);

  // Same secret + same credentials survive restart
  const restarted = createAuth({ username: 'admin', password: 'secret', now: () => clock, sessionSecret: secret });
  assert.equal(restarted(reqWithCookie), true);

  // Changing password immediately invalidates existing cookies
  const changedPass = createAuth({ username: 'admin', password: 'new-password', now: () => clock, sessionSecret: secret });
  assert.equal(changedPass(reqWithCookie), false);

  // Logout revokes token
  auth.logout(reqWithCookie);
  assert.equal(auth(reqWithCookie), false);

  // Expiry after 7 days
  const freshToken = auth.login({ headers: {}, socket: peer }, 'admin', 'secret');
  const freshReq = { headers: { cookie: `${COOKIE_NAME}=${freshToken}` }, socket: peer };
  clock += SESSION_TTL_MS - 1000;
  assert.equal(auth(freshReq), true);
  clock += 2000;
  assert.equal(auth(freshReq), false);
});

test('dual mode accepts Bearer, Basic, and Cookie simultaneously; token-only rejects login', () => {
  const peer = { remoteAddress: '127.0.0.1' };
  const dual = createAuth({ token: VALID_TOKEN, username: 'admin', password: 'secret', sessionSecret: '0123456789abcdef0123456789abcdef' });
  const cookieToken = dual.login({ headers: {}, socket: peer }, 'admin', 'secret');
  assert.equal(dual({ headers: { authorization: `Bearer ${VALID_TOKEN}` }, socket: peer }), true);
  assert.equal(dual({ headers: { authorization: basic('admin', 'secret') }, socket: peer }), true);
  assert.equal(dual({ headers: { cookie: `${COOKIE_NAME}=${cookieToken}` }, socket: peer }), true);
  assert.equal(dual({ headers: {}, socket: peer }), false);

  const tokenOnly = createAuth({ token: VALID_TOKEN });
  assert.equal(tokenOnly({ headers: { authorization: `Bearer ${VALID_TOKEN}` }, socket: peer }), true);
  assert.equal(tokenOnly({ headers: { authorization: basic('admin', 'secret') }, socket: peer }), false);
  assert.throws(() => tokenOnly.login({ headers: {}, socket: peer }, 'admin', 'secret'), /未启用账号密码登录/);
});

test('rate limits repeated login failures per IP and resets after 5-minute window', () => {
  let clock = 1_000_000;
  const auth = createAuth({ username: 'admin', password: 'secret', now: () => clock });
  const peer = { remoteAddress: '192.168.1.99' };
  for (let i = 0; i < 8; i++) {
    assert.equal(auth.login({ headers: {}, socket: peer }, 'admin', 'bad'), null);
  }
  assert.throws(() => auth.login({ headers: {}, socket: peer }, 'admin', 'secret'), error => error.status === 429);
  clock += 5 * 60 * 1000 + 1;
  assert.ok(auth.login({ headers: {}, socket: peer }, 'admin', 'secret'));
});

test('loadOrCreateSessionSecret persists secret and rejects symlinks', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-auth-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = loadOrCreateSessionSecret(dir);
  assert.ok(first.length >= 64);
  const second = loadOrCreateSessionSecret(dir);
  assert.equal(second, first);

  const symDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-auth-sym-'));
  t.after(() => fs.rmSync(symDir, { recursive: true, force: true }));
  const target = path.join(dir, 'dummy');
  fs.writeFileSync(target, 'a'.repeat(64));
  fs.symlinkSync(target, path.join(symDir, '.session-secret'));
  assert.throws(() => loadOrCreateSessionSecret(symDir), /会话密钥文件异常/);
});
