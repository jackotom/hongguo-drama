/**
 * 红果账号国际区号 + 手机号短信登录协议层（纯 JS，跨平台无 Python 依赖）。
 *
 * 仅封装官方 App Passport 接口（发码、短信登录、上行短信 MFA 二次验证、登录态校验与区号表），
 * 绝不持久化或打印手机号、验证码、上行短信口令或原始会话凭据。
 */
const crypto = require('node:crypto');
const { preserveLargeJsonIntegers } = require('./app-source');
const { signedPassportRequest, PASSPORT_HOSTS } = require('./app-source');

const SEND_CODE_PATH = '/passport/mobile/send_code/v1/';
const SMS_LOGIN_PATH = '/passport/mobile/sms_login/';
const UPSMS_VERIFY_PATH = '/passport/upsms/verify/';
const ACCOUNT_INFO_PATH = '/passport/account/info/v2/';
const REGIONS_SETTINGS_URL = 'https://is.snssdk.com/service/settings/v3/?app=1&device_platform=android&aid=8662&update_version_code=73932&version_code=73932&app_name=novelread&version_name=7.3.9.32&os=android&ssmix=a&language=zh&manifest_version_code=73932&resolution=1080*2190&host_abi=arm64-v8a';

const DEFAULT_LOGIN_REGIONS = Object.freeze([
  Object.freeze({ code: '86', name: '中国大陆', iso: 'cn', min: 11, max: 11 }),
  Object.freeze({ code: '852', name: '中国香港', iso: 'cn-hk', min: 8, max: 8 }),
  Object.freeze({ code: '853', name: '中国澳门', iso: 'cn-mo', min: 8, max: 8 }),
  Object.freeze({ code: '886', name: '中国台湾', iso: 'cn-tw', min: 9, max: 10 }),
  Object.freeze({ code: '60', name: '马来西亚', iso: 'my', min: 9, max: 10 }),
  Object.freeze({ code: '65', name: '新加坡', iso: 'sg', min: 8, max: 8 }),
  Object.freeze({ code: '62', name: '印度尼西亚', iso: 'id', min: 10, max: 13 }),
  Object.freeze({ code: '95', name: '缅甸', iso: 'mm', min: 9, max: 10 }),
  Object.freeze({ code: '63', name: '菲律宾', iso: 'ph', min: 7, max: 10 }),
  Object.freeze({ code: '84', name: '越南', iso: 'vn', min: 9, max: 10 }),
  Object.freeze({ code: '855', name: '柬埔寨', iso: 'kh', min: 8, max: 9 }),
  Object.freeze({ code: '81', name: '日本', iso: 'jp', min: 9, max: 11 }),
  Object.freeze({ code: '82', name: '韩国', iso: 'kr', min: 8, max: 11 }),
  Object.freeze({ code: '971', name: '阿拉伯联合酋长国', iso: 'ae', min: 9, max: 9 }),
]);

function xorEncode(value) {
  const bytes = Buffer.from(String(value ?? ''), 'utf8');
  const out = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ 0x05;
  return out.toString('hex');
}

function normalizeDialCode(value) {
  const digits = String(value ?? '').replace(/[^\d]/g, '');
  if (!digits || digits.length > 4) return '86';
  return digits;
}

function normalizePhoneDigits(value) {
  return String(value ?? '').replace(/[\s\-().]/g, '');
}

function groupSizesForMax(maxLength) {
  if (maxLength === 10) return [3, 4, 3];
  if (maxLength === 11) return [3, 4, 4];
  if (maxLength > 0 && maxLength % 4 === 0) return Array.from({ length: maxLength / 4 }, () => 4);
  const groups = [];
  let remaining = Math.max(3, maxLength || 9);
  while (remaining > 0) {
    groups.push(Math.min(3, remaining));
    remaining -= 3;
  }
  return groups;
}

function formatLocalNumber(digits, maxLength) {
  const groups = groupSizesForMax(maxLength);
  const parts = [];
  let offset = 0;
  for (const size of groups) {
    if (offset >= digits.length) break;
    parts.push(digits.slice(offset, offset + size));
    offset += size;
  }
  if (offset < digits.length) parts.push(digits.slice(offset));
  return parts.join(' ');
}

function findRegion(regions, regionCode) {
  const code = normalizeDialCode(regionCode);
  const list = Array.isArray(regions) && regions.length ? regions : DEFAULT_LOGIN_REGIONS;
  return list.find(item => item.code === code) || { code, name: `+${code}`, iso: '', min: 5, max: 15 };
}

function normalizePassportMobile(regionCode, rawPhone, regions = DEFAULT_LOGIN_REGIONS) {
  const region = findRegion(regions, regionCode);
  let digits = normalizePhoneDigits(rawPhone);
  if (digits.startsWith(`+${region.code}`)) digits = digits.slice(region.code.length + 1);
  else if (digits.startsWith('+')) digits = digits.slice(1);
  if (!/^\d+$/.test(digits)) throw new Error('请输入纯数字手机号');
  if (region.code === '86') {
    if (digits.length !== 11 || !digits.startsWith('1')) {
      throw new Error('请输入中国大陆 11 位手机号');
    }
    return { region, digits, formatted: `+86${digits}` };
  }
  if (digits.length < region.min || digits.length > region.max) {
    const range = region.min === region.max ? `${region.max}` : `${region.min}~${region.max}`;
    throw new Error(`请输入 ${range} 位手机号`);
  }
  return {
    region,
    digits,
    formatted: `+${region.code}${formatLocalNumber(digits, region.max)}`,
  };
}

function sanitizeRegionRow(item) {
  if (!item || typeof item !== 'object') return null;
  const code = String(item.phone_code ?? item.code ?? '').replace(/[^\d]/g, '');
  const name = String(item.country_name ?? item.name ?? '').trim().slice(0, 40);
  if (!code || code.length > 4 || !name) return null;
  const iso = String(item.country_code_iso3 ?? item.iso ?? '').trim().toLowerCase().slice(0, 12);
  const minRaw = Number(item.min_phone_number_count ?? item.min);
  const maxRaw = Number(item.max_phone_number_count ?? item.max);
  const min = Number.isInteger(minRaw) && minRaw >= 4 && minRaw <= 15 ? minRaw : (code === '86' ? 11 : 6);
  const max = Number.isInteger(maxRaw) && maxRaw >= min && maxRaw <= 15 ? maxRaw : Math.max(min, code === '86' ? 11 : 12);
  return { code, name, iso, min, max };
}

function findRegionArray(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) {
    const parsed = node.map(sanitizeRegionRow).filter(Boolean);
    if (parsed.length >= 3) return parsed;
    return null;
  }
  if (typeof node !== 'object') return null;
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') {
      const found = findRegionArray(value, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function parseLoginRegions(payload) {
  const candidates = findRegionArray(payload?.data?.settings ?? payload?.settings ?? payload?.data ?? payload);
  if (!candidates || !candidates.length) return DEFAULT_LOGIN_REGIONS.map(item => ({ ...item }));
  const seen = new Set();
  const merged = [];
  const push = row => {
    if (!row || seen.has(row.code)) return;
    seen.add(row.code);
    merged.push({ ...row });
  };
  const cn = candidates.find(item => item.code === '86') || DEFAULT_LOGIN_REGIONS[0];
  push(cn);
  for (const row of candidates) push(row);
  for (const fallback of DEFAULT_LOGIN_REGIONS) push(fallback);
  return merged;
}

function extractRegionHeaders(cookieMap) {
  const region = cookieMap?.get?.('store-region');
  if (typeof region !== 'string' || !/^[a-z]{2}(?:-[a-z0-9]{1,10})?$/i.test(region)) return {};
  const result = { 'x-tt-store-region': region };
  const source = cookieMap?.get?.('store-region-src');
  if (source === 'did' || source === 'uid') result['x-tt-store-region-src'] = source;
  return result;
}

function shortText(value, maxLength = 4096) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : '';
}

function extractBusinessCode(root) {
  const data = root?.data;
  const candidates = [
    data && typeof data === 'object' ? data.error_code : undefined,
    root?.error_code,
    root?.code,
  ].filter(value => value !== undefined && value !== null);
  const nonZero = candidates.find(value => String(value) !== '0');
  const picked = nonZero !== undefined ? nonZero : candidates[0];
  if (picked === undefined || picked === null) return null;
  const text = String(picked).trim();
  return /^-?\d{1,6}$/.test(text) ? text : null;
}

function parseUpsmsChallenge(root, nowMs = Date.now()) {
  if (!root || typeof root !== 'object' || !root.data || typeof root.data !== 'object') return null;
  const data = root.data;
  const encryptUid = shortText(data.encrypt_uid);
  const smsCodeKey = shortText(data.sms_code_key);
  if (!encryptUid || !smsCodeKey) return null;
  const ways = data.verify_ways;
  if (!Array.isArray(ways) || !ways.length || ways.length > 10) {
    throw Object.assign(new Error('红果要求额外验证，但未提供可用的验证方式'), { code: 'MFA_UNSUPPORTED' });
  }
  for (const way of ways) {
    if (!way || typeof way !== 'object') continue;
    let destination = way.channel_mobile;
    if (Array.isArray(destination)) destination = destination[0];
    const content = shortText(way.sms_content, 500);
    if (typeof destination === 'string' && /^\+?\d{3,20}$/.test(destination.trim()) && content) {
      let eventParams = data.event_params;
      if (typeof eventParams === 'string' && eventParams.length <= 8192) {
        try { eventParams = JSON.parse(eventParams); } catch { eventParams = {}; }
      }
      const logId = eventParams && typeof eventParams === 'object' ? shortText(eventParams.log_id) : '';
      return {
        encryptUid,
        smsCodeKey,
        mobileTicket: shortText(data.mobile_ticket),
        logId,
        destination: destination.trim(),
        content,
        expiresAt: nowMs + 300_000,
      };
    }
  }
  throw Object.assign(new Error('红果要求的其他二次验证方式暂不支持，请在手机红果 App 检查账号状态'), { code: 'MFA_UNSUPPORTED' });
}

function checkedPassportResponse(root, stage = 'account') {
  if (!root || typeof root !== 'object') throw new Error('红果账号响应格式异常');
  const data = root.data;
  const code = extractBusinessCode(root);
  const message = String(root.message || '').trim().toLowerCase();
  const hasError = message === 'error' || (code !== null && code !== '0' && !(code === null && message === 'success'));
  if (hasError) {
    const hasCaptcha = Boolean(data && typeof data === 'object' && (data.verify_center_decision_conf || data.captcha || code === '1105' || code === '1104'));
    const fixedMessages = {
      7: '红果暂时拒绝此次请求，请稍后再试',
      14: '客户端参数未被红果接受，请稍后重试',
      1009: '账号会话已过期，请重新登录',
      1045: '红果尚未确认上行短信，如已发送请稍等片刻再重试',
      1104: '本次发码触发了红果人机校验，请在手机红果 App 获取验证码后填回此处登录',
      1105: '本次发码触发了红果人机校验，请在手机红果 App 获取验证码后填回此处登录',
      2003: '验证码无效或已过期，请核对后重试',
      2004: '验证码已过期，请重新获取',
      2006: '短信发送过于频繁，请稍后再试',
    };
    const stageLabels = {
      send: '获取验证码',
      login: '短信登录',
      verify: '上行短信验证',
      resume: '验证后登录',
      profile: '核对登录账号',
    };
    const baseMessage = hasCaptcha
      ? '本次发码触发了红果安全验证，请在手机红果 App 获取验证码后直接填回此处登录'
      : (fixedMessages[code] || '红果未接受此次账号操作');
    const detail = `${stageLabels[stage] || '账号操作'}${code !== null ? `；错误码 ${code}` : ''}`;
    throw Object.assign(new Error(`${baseMessage}（${detail}）`), {
      businessCode: code,
      captchaRequired: hasCaptcha,
      suggestAppCode: stage === 'send',
    });
  }
  if (!data || typeof data !== 'object') throw new Error('红果账号响应缺少资料');
  return data;
}

function normalizePassportUserId(data) {
  const raw = data?.user_id_str ?? data?.user_id;
  const text = raw === undefined || raw === null ? '' : String(raw).trim();
  return /^\d{1,30}$/.test(text) && /[1-9]/.test(text) ? text : '';
}

function buildPassportRequestEnvelope({
  apiPath,
  form = null,
  session,
  identity,
  host = PASSPORT_HOSTS[0],
  jar,
  token = '',
  nowMs = Date.now(),
}) {
  let csrf = jar.values.get('passport_csrf_token') || '';
  if (!csrf) {
    csrf = crypto.randomBytes(16).toString('hex');
    jar.values.set('passport_csrf_token', csrf);
    jar.values.set('passport_csrf_token_default', csrf);
  }
  return signedPassportRequest(apiPath, {
    form,
    session,
    identity,
    host,
    regionHeaders: extractRegionHeaders(jar.values),
    csrfToken: csrf,
    token,
    cookie: jar.header(),
    nowMs,
  });
}

async function defaultPassportHttpRequest(url, options = {}) {
  const axios = require('axios');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443')
      || !['fqnovel.com', 'snssdk.com'].some(domain => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`))) {
    throw new Error('红果账号登录地址不受支持');
  }
  const response = await axios({
    url: parsed.href,
    method: options.method || 'GET',
    headers: options.headers || {},
    ...(options.body !== undefined && options.body !== null ? { data: options.body } : {}),
    timeout: options.timeout || 15000,
    maxRedirects: 0,
    responseType: 'text',
    transformResponse: [data => data],
    maxContentLength: 2 * 1024 * 1024,
    maxBodyLength: 1024 * 1024,
    validateStatus: () => true,
  });
  return { status: response.status, headers: response.headers || {}, data: response.data || '' };
}

function parseJsonResponse(response, fallbackError = '红果账号服务暂不可用，请稍后重试') {
  if (!response || response.status !== 200) {
    throw Object.assign(new Error(`${fallbackError}（HTTP ${response?.status || '未知'}）`), { status: response?.status || 0 });
  }
  const raw = typeof response.data === 'string' ? response.data : JSON.stringify(response.data || {});
  if (!raw.trim() || raw.length > 2 * 1024 * 1024) throw new Error('红果账号响应异常');
  try {
    return JSON.parse(preserveLargeJsonIntegers(raw, ['user_id']));
  } catch {
    throw new Error('红果账号响应格式异常');
  }
}

module.exports = {
  SEND_CODE_PATH,
  SMS_LOGIN_PATH,
  UPSMS_VERIFY_PATH,
  ACCOUNT_INFO_PATH,
  REGIONS_SETTINGS_URL,
  DEFAULT_LOGIN_REGIONS,
  PASSPORT_HOSTS,
  xorEncode,
  normalizeDialCode,
  normalizePhoneDigits,
  formatLocalNumber,
  findRegion,
  normalizePassportMobile,
  parseLoginRegions,
  extractRegionHeaders,
  parseUpsmsChallenge,
  checkedPassportResponse,
  normalizePassportUserId,
  buildPassportRequestEnvelope,
  defaultPassportHttpRequest,
  parseJsonResponse,
};
