const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./storage.cjs');

const COOKIE_NAME = 'hongguo_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isPresent(value) {
  return value !== undefined && value !== null && value !== '';
}

function parseCookie(header, name) {
  if (!header) return '';
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return '';
}

function isHttpsRequest(request) {
  if (request?.socket?.encrypted) return true;
  const forwarded = String(request?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwarded === 'https';
}

function validateAuthOptions({ token, username, password } = {}) {
  const hasTokenInput = isPresent(token);
  const hasUserInput = isPresent(username);
  const hasPassInput = isPresent(password);

  if (hasUserInput !== hasPassInput) {
    throw fail('HONGGUO_USER 与 HONGGUO_PASSWORD 必须成对配置');
  }
  if (!hasTokenInput && !hasUserInput) {
    throw fail('请配置 HONGGUO_USER 与 HONGGUO_PASSWORD，或配置 32 至 256 字符的 HONGGUO_TOKEN');
  }
  if (hasTokenInput) {
    if (typeof token !== 'string' || token.length < 32 || token.length > 256 || /\s/.test(token)) {
      throw fail('必须配置 32 至 256 字符的 HONGGUO_TOKEN，不得含空白');
    }
  }
  if (hasUserInput) {
    if (typeof username !== 'string' || username.length > 128 || /[:\x00-\x1f\x7f]/.test(username) || username.trim() !== username) {
      throw fail('请设置有效的 HONGGUO_USER，账号不能含冒号、控制字符或首尾空白');
    }
    if (typeof password !== 'string' || password.length > 256 || /[\x00-\x1f\x7f]/.test(password) || password.trim() !== password) {
      throw fail('请设置有效的 HONGGUO_PASSWORD，密码不能为空、含控制字符或首尾空白');
    }
  }
  return { hasToken: hasTokenInput, hasPassword: hasUserInput };
}

function loadOrCreateSessionSecret(dataRoot) {
  const secretPath = path.join(dataRoot, '.session-secret');
  const readExisting = () => {
    const stat = fs.lstatSync(secretPath);
    if (stat.isSymbolicLink() || !stat.isFile()) throw fail('会话密钥文件异常，请检查数据目录', 500);
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    return existing.length >= 32 ? existing : '';
  };
  if (fs.existsSync(secretPath)) {
    const existing = readExisting();
    if (existing) return existing;
    const secret = crypto.randomBytes(32).toString('hex');
    const tempPath = path.join(dataRoot, `.session-secret.${crypto.randomBytes(6).toString('hex')}.tmp`);
    fs.writeFileSync(tempPath, secret, { mode: 0o600 });
    fs.renameSync(tempPath, secretPath);
    return secret;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretPath, secret, { mode: 0o600, flag: 'wx' });
    return secret;
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      const existing = readExisting();
      if (existing) return existing;
    }
    throw error;
  }
}

function createAuth({ token, username, password, now = Date.now, sessionSecret } = {}) {
  const { hasToken, hasPassword } = validateAuthOptions({ token, username, password });
  const bearerDigest = hasToken ? crypto.createHash('sha256').update(`Bearer ${token}`).digest() : null;
  const basicDigest = hasPassword
    ? crypto.createHash('sha256').update(`Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`).digest()
    : null;

  let signingKey = null;
  if (hasPassword) {
    const secretBytes = Buffer.isBuffer(sessionSecret) && sessionSecret.length >= 16
      ? sessionSecret
      : typeof sessionSecret === 'string' && sessionSecret.length >= 16
        ? Buffer.from(sessionSecret, 'utf8')
        : crypto.randomBytes(32);
    signingKey = crypto.createHash('sha256').update(secretBytes).update('\0').update(username).update('\0').update(password).digest();
  }

  const failures = new Map();
  const revoked = new Map();
  const windowMs = 5 * 60 * 1000;
  const maxFailures = 8;

  function checkRateLimit(request) {
    const peer = request?.socket?.remoteAddress || 'unknown';
    const time = now();
    let entry = failures.get(peer);
    if (entry && time >= entry.until) {
      failures.delete(peer);
      entry = null;
    }
    if (entry && entry.count >= maxFailures) {
      throw fail('登录尝试过多，请 5 分钟后再试', 429);
    }
    return { peer, time, entry };
  }

  function recordFailure(peer, time, entry) {
    if (!entry) {
      if (failures.size >= 1024) failures.delete(failures.keys().next().value);
      entry = { count: 0, until: time + windowMs };
      failures.set(peer, entry);
    }
    entry.count += 1;
  }

  function checkDigest(request, header, expectedDigest) {
    const { peer, time, entry } = checkRateLimit(request);
    const actual = crypto.createHash('sha256').update(header).digest();
    if (crypto.timingSafeEqual(expectedDigest, actual)) {
      failures.delete(peer);
      return true;
    }
    recordFailure(peer, time, entry);
    return false;
  }

  function pruneRevoked(time) {
    for (const [jti, exp] of revoked) {
      if (exp <= time) revoked.delete(jti);
    }
  }

  function verifySessionToken(cookieToken) {
    if (!hasPassword || !cookieToken || typeof cookieToken !== 'string' || cookieToken.length > 256) return null;
    const parts = cookieToken.split('.');
    if (parts.length !== 3) return null;
    const [jti, expRaw, sig] = parts;
    if (!/^[a-f0-9]{32}$/.test(jti) || !/^\d{1,16}$/.test(expRaw) || !/^[A-Za-z0-9_-]{32,64}$/.test(sig)) return null;
    const exp = Number(expRaw);
    const time = now();
    if (!Number.isFinite(exp) || exp <= time) return null;
    if (revoked.has(jti)) return null;
    const expectedSig = crypto.createHmac('sha256', signingKey).update(`${jti}.${expRaw}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return { jti, exp };
  }

  function authorize(request) {
    const header = String(request?.headers?.authorization || '');
    if (header) {
      if (hasToken && header.startsWith('Bearer ')) return checkDigest(request, header, bearerDigest);
      if (hasPassword && header.startsWith('Basic ')) return checkDigest(request, header, basicDigest);
      const { peer, time, entry } = checkRateLimit(request);
      recordFailure(peer, time, entry);
      return false;
    }
    if (hasPassword) {
      const cookieToken = parseCookie(request?.headers?.cookie, COOKIE_NAME);
      return Boolean(verifySessionToken(cookieToken));
    }
    return false;
  }

  authorize.hasToken = hasToken;
  authorize.hasPassword = hasPassword;
  authorize.unauthorizedMessage = hasPassword && hasToken
    ? '未登录或凭据无效'
    : hasPassword
      ? '未登录或账号密码无效'
      : '访问令牌无效';

  authorize.hasCookieSession = (request) => {
    if (!hasPassword) return false;
    const cookieToken = parseCookie(request?.headers?.cookie, COOKIE_NAME);
    return Boolean(verifySessionToken(cookieToken));
  };

  authorize.login = (request, inputUser, inputPass) => {
    if (!hasPassword) throw fail('未启用账号密码登录，请使用访问令牌', 400);
    const userStr = typeof inputUser === 'string' ? inputUser : '';
    const passStr = typeof inputPass === 'string' ? inputPass : '';
    const candidate = `Basic ${Buffer.from(`${userStr}:${passStr}`, 'utf8').toString('base64')}`;
    if (!checkDigest(request, candidate, basicDigest)) return null;
    const jti = crypto.randomBytes(16).toString('hex');
    const exp = now() + SESSION_TTL_MS;
    const payload = `${jti}.${exp}`;
    const sig = crypto.createHmac('sha256', signingKey).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  };

  authorize.logout = (request) => {
    if (!hasPassword) return;
    const cookieToken = parseCookie(request?.headers?.cookie, COOKIE_NAME);
    const parsed = verifySessionToken(cookieToken);
    if (parsed) {
      pruneRevoked(now());
      if (revoked.size >= 4096) revoked.delete(revoked.keys().next().value);
      revoked.set(parsed.jti, parsed.exp);
    }
  };

  authorize.cookieHeader = (cookieValue, request, maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000)) => {
    const attrs = [`${COOKIE_NAME}=${cookieValue}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAgeSeconds}`];
    if (isHttpsRequest(request)) attrs.push('Secure');
    return attrs.join('; ');
  };

  return authorize;
}

module.exports = {
  createAuth,
  validateAuthOptions,
  loadOrCreateSessionSecret,
  COOKIE_NAME,
  SESSION_TTL_MS,
};
