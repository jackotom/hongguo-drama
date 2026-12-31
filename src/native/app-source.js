// 6.7 unified release.
// SPDX-License-Identifier: GPL-3.0-only
// Signing and Spade algorithms adapted from woshishiq1/drpys
// commit 22261adfa31435e3b3ef5a730b8a2a75bcaf1715, spider/js/红果果[短].js,
// via N3urda/hongguoTV eea73e6a45569a2cbbb9440f7cd5290c459b0b70.
// Changes: registered in-memory playback identity; pure JS SM3;
// bounded HTTPS transport; exact episode matching; supported codec selection.
// Crypto tables and SDK protocol constants below are not user credentials.
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const playbackDevice = require('./playback-device');
const sdkPlayback = require('./sdk-playback');
const sourcePolicy = require('./source-policy');
const upstreamProbe = require('./upstream-probe');
const { signPlayer } = require('./playback-signature');
const { signPlaybackV5 } = require('./playback-v5');
const { abortError, throwIfAborted, boundedSignal, networkFailure } = require('./request-signal');
const sm3 = require('./sm3');
const { normalizeDownloadQuality, meetsDownloadQuality } = require('./download-quality');
const { normalizeCoverUrl } = require('./cover-url');
const localId = () => String(1000000000000000n + BigInt('0x' + crypto.randomBytes(6).toString('hex')));
const PROCESS_NONCE = crypto.randomBytes(18).toString('base64url');
const PROCESS_STARTED = Date.now();
let playbackQueue = Promise.resolve();
let playbackReadyAt = 0;
let playbackRejection = null;
let playbackEmptyRounds = 0;
let playbackIdentityResetAt = 0;
let preferredPlaybackRoute = '';
let preferredPlaybackPolicyRevision = 0;
let playbackV8CooldownUntil = 0;
let playbackV8Probe = null;
const V8_EMPTY_COOLDOWN_MS = 60 * 1000;
const VIDEO_API = 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/v1/';
const VIDEO_DETAIL_API = 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/video_detail/v1/';
const SINGLE_TAB_API = 'https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/video_tab/video_model/v1/';
const VIDEO_TAB_API = 'https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/';
const PLAYER_API = 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1';
const PRELOAD_API = 'https://reading.snssdk.com/novel/player/multi_video_model/preload/v1';
const MODEL_APIS = [
    'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/',
    'https://api5-normal-sinfonlinec.fqnovel.com/novel/player/video_model/v1/',
];
const SEARCH_API = 'https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v';
const SEARCH_API_HOSTS = [
    'api5-normal-lq.fqnovel.com',
    'api5-normal-sinfonlinea.fqnovel.com',
    'api5-normal-sinfonlineb.fqnovel.com',
];
function normalizeStoreRegion(value) {
    const region = String(value ?? '').trim();
    return /^[a-z0-9_-]{2,16}$/i.test(region) ? region : 'cn';
}
function extractCookieStoreRegion(cookie) {
    const match = /(?:^|;\s*)store-region=([^;]+)/i.exec(String(cookie || ''));
    return normalizeStoreRegion(match?.[1]);
}
const VIDEO_UA = 'com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
const SEARCH_UA = 'com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)';
const DEVICE = {
    ac: 'wifi', channel: 'update_64', aid: '8662', app_name: 'novelread',
    version_code: '71332', version_name: '7.1.3.32', device_platform: 'android', os: 'android',
    ssmix: 'a', device_type: '25053RT47C', device_brand: 'Redmi', language: 'zh', os_api: '36',
    os_version: '16', manifest_version_code: '71332', resolution: '1280*2772', dpi: '520',
    update_version_code: '71332', host_abi: 'arm64-v8a', dragon_device_type: 'phone', pv_player: '71332',
    compliance_status: '0', need_personal_recommend: '1', player_so_load: '1', is_android_pad_screen: '0',
};
const PLAYBACK_DEVICE = { ...DEVICE, version_code: '74332', version_name: '7.4.3.32',
    manifest_version_code: '74332', update_version_code: '74332', pv_player: '74332' };
const PLAYBACK_UA = VIDEO_UA.replace(DEVICE.version_code, PLAYBACK_DEVICE.version_code);

function resetPlaybackState() {
    playbackReadyAt = 0;
    playbackRejection = null;
    playbackEmptyRounds = 0;
    playbackIdentityResetAt = 0;
    playbackV8CooldownUntil = 0;
}

function identityProfileParams(identity) {
    const profile = playbackDevice.getDeviceProfileForIdentity?.(identity);
    if (!profile) {
        return {
            device_type: DEVICE.device_type,
            device_brand: DEVICE.device_brand,
            os_version: DEVICE.os_version,
            os_api: DEVICE.os_api,
            resolution: DEVICE.resolution,
            dpi: DEVICE.dpi,
        };
    }
    return {
        device_type: profile.device_model,
        device_brand: profile.device_brand,
        os_version: String(profile.os_version),
        os_api: String(profile.os_api),
        resolution: String(profile.resolution || '').replace('x', '*'),
        dpi: String(profile.density_dpi),
    };
}

function buildProfileUserAgent(identity, versionCode = '71332') {
    const profile = playbackDevice.getDeviceProfileForIdentity?.(identity);
    if (!profile) return VIDEO_UA.replace('71332', String(versionCode));
    return `com.phoenix.read/${versionCode} (Linux; U; Android ${profile.os_version}; zh_CN; ${profile.device_model}; Build/${profile.build_id}; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)`;
}

function beginPlaybackV8Probe() {
    if (Date.now() < playbackV8CooldownUntil) return { skip: true };
    if (playbackV8Probe) return { waiting: playbackV8Probe };
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    playbackV8Probe = promise;
    return {
        leader: true,
        settle(state) {
            if (playbackV8Probe === promise) playbackV8Probe = null;
            resolve(state);
        },
    };
}

function waitForPlaybackV8Probe(promise, signal) {
    if (!signal) return promise;
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
        const abort = () => {
            cleanup();
            reject(abortError(signal));
        };
        const cleanup = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
        if (signal.aborted) abort();
    });
}

function str(value, fallback = '') { return String(value == null ? fallback : value).trim(); }
function cleanUrl(value) { return str(value).replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/&amp;/g, '&'); }
function jsonBody(value) { try { return JSON.parse(value); } catch { return null; } }
// 签名对 query 字节级敏感：python urllib.parse.quote 的 ['!'*'()'] 兜底编码行为须保持一致
function pythonUrlEncode(values) {
    return Object.entries(values).map(([key, value]) => {
        const encode = (item) => encodeURIComponent(String(item == null ? '' : item))
            .replace(/[!'()]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
        return `${encode(key)}=${encode(value)}`;
    }).join('&');
}
function mergeObject(base, extra) {
    return { ...(base || {}), ...(extra || {}) };
}
function applyBodyOverrides(base, extra) {
    const result = JSON.parse(JSON.stringify(base || {}));
    for (const [path, value] of Object.entries(extra || {})) {
        const parts = path.split('.');
        let target = result;
        for (let i = 0; i < parts.length - 1; i += 1) {
            if (!target[parts[i]] || typeof target[parts[i]] !== 'object' || Array.isArray(target[parts[i]])) {
                target[parts[i]] = {};
            }
            target = target[parts[i]];
        }
        target[parts.at(-1)] = value;
    }
    return result;
}
function signedRoute(base, values, body, route = {}, { field21, method = 'POST', userAgent = '' } = {}) {
    const profile = mergeObject(values, route.values);
    const headers = mergeObject({}, route.headers);
    const extraSafeHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
        const lower = k.toLowerCase();
        if (lower === 'user-agent' || lower === 'accept') continue;
        if (sourcePolicy.isAllowedHeaderName(lower)) extraSafeHeaders[lower] = String(v);
    }
    const fallbackUa = userAgent || VIDEO_UA;
    if ((route.auth || 'v5') === 'player') {
        const requestTicket = Date.now(), khronos = Math.floor(requestTicket / 1000);
        const query = pythonUrlEncode({ ...profile, ts: String(khronos), _rticket: String(requestTicket) });
        const signature = signPlayer({ query, body, ts: khronos });
        return {
            url: `${route.url || base}?${query}`, body, method,
            headers: {
                ...extraSafeHeaders,
                'User-Agent': headers['user-agent'] || fallbackUa, Accept: headers.accept || 'application/json; charset=utf-8,application/x-protobuf',
                'x-ss-req-ticket': signature['x-ss-req-ticket'], 'sdk-version': '2', 'x-xs-from-web': '0',
                'passport-sdk-version': '5051452', 'x-ss-dp': String(profile.aid || '8662'),
                'x-khronos': signature['x-khronos'], 'x-ladon': signature['x-ladon'], 'x-argus': signature['x-argus'],
                'x-ss-stub': signature['x-ss-stub'], 'Content-Type': 'application/json; charset=UTF-8',
                ...(body ? { 'Content-Encoding': 'gzip' } : {}),
            },
        };
    }
    if (route.auth === 'none') {
        const requestTicket = Date.now(), khronos = Math.floor(requestTicket / 1000);
        const query = pythonUrlEncode({ ...profile, ts: String(khronos), _rticket: String(requestTicket) });
        return {
            url: `${route.url || base}${query ? `?${query}` : ''}`, body, method,
            headers: { ...extraSafeHeaders, 'User-Agent': headers['user-agent'] || fallbackUa, Accept: headers.accept || 'application/json',
                ...(body ? { 'Content-Type': 'application/json; charset=UTF-8', 'Content-Encoding': 'gzip' } : {}) },
        };
    }
    const signed = signPlaybackV5({
        base: route.url || base, values: profile, body, now: Date.now(),
        ...(field21 != null ? { field21 } : {}), ...(route.field21 != null ? { field21: route.field21 } : {}),
    });
    return {
        ...signed, body, method, headers: { ...extraSafeHeaders, ...signed.headers,
            'User-Agent': headers['user-agent'] || 'okhttp/4.12.0',
            Accept: headers.accept || 'application/json',
            ...(body ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip' } : {}) },
    };
}
function md5(value) { return crypto.createHash('md5').update(value).digest('hex').toUpperCase(); }
function preserveLargeJsonIntegers(raw, fields) {
    const names = fields.map(field => String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const pattern = new RegExp(`("(?:${names})"\\s*:\\s*)(-?\\d{16,})(?=\\s*[,}\\]])`, 'g');
    return raw.replace(pattern, '$1"$2"');
}

function u32(value) { return Number(value) >>> 0; }
function rol32(value, count) { const n = count & 31; const x = u32(value); return u32((x << n) | (x >>> (32 - n))); }
function ror32(value, count) { const n = count & 31; const x = u32(value); return u32((x >>> n) | (x << (32 - n))); }
function ror64(value, count) { const n = BigInt(count) & 63n; const x = BigInt.asUintN(64, BigInt(value)); return BigInt.asUintN(64, (x >> n) | (x << (64n - n))); }
function le32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(u32(value)); return b; }
function be32(value) { const b = Buffer.alloc(4); b.writeUInt32BE(u32(value)); return b; }
function zigzag(value) { const n = BigInt(value); return n < 0n ? ((-n) * 2n - 1n) : n * 2n; }
function varint(value) { let n = BigInt(value); const out = []; while (n > 127n) { out.push(Number((n & 127n) | 128n)); n >>= 7n; } out.push(Number(n)); return Buffer.from(out); }
function protoField(tag, value, type = 'string') {
    if (value === undefined || value === null || value === '') return Buffer.alloc(0);
    if (type === 'bytes' || type === 'string' || type === 'message') {
        const body = type === 'bytes' ? Buffer.from(value) : type === 'message' ? value : Buffer.from(String(value));
        return Buffer.concat([varint((BigInt(tag) << 3n) | 2n), varint(body.length), body]);
    }
    if (type === 'float') { const body = Buffer.alloc(4); body.writeFloatLE(Number(value)); return Buffer.concat([varint((BigInt(tag) << 3n) | 5n), body]); }
    return Buffer.concat([varint(BigInt(tag) << 3n), varint(type === 'sint' ? zigzag(value) : value)]);
}
function proto(fields) { return Buffer.concat(fields.map(([tag, value, type]) => protoField(tag, value, type))); }
function getIv(iv, data) { let value = u32(iv); for (let i = 0; i < data.length; i += 1) { if ((i & 1) === 0) value = u32((value >>> 4) ^ value ^ (value << 6) ^ data[i]); else value = u32(~((value >>> 7) ^ value ^ (data[i] | (value << 12)))); } return value; }
function sumMd5(data) { let check = 0x20220420; for (let i = 0; i < 12; i += 1) { const temp = (i & 1) === 0 ? (check >>> 3) ^ check : (check >>> 5) ^ check; check = (i & 1) === 0 ? data[i] ^ (check << 7) : data[i] | (check << 11); if ((i & 1) !== 0) check = ~check; check = u32(check ^ temp); } return u32((check | 4) ^ 0x1000000); }
const BRANCH2_SV = [0xa7aefe20,0x7149f1d6,0x47e4ca07,0xe9b58f67,0x93b924de,0xc614d0f5,0x38afe0ef,0xb2bbad73,0xe24444c3,0x9d3aec9b,0xdf7b37e4,0xd8b16d40,0xf8ac31b8,0x76b9a90b,0x31d833ee,0x953fce64,0x353595a4,0x4609c13b,0x36925008,0x8c6d0925,0x5df5c177,0x1cfbf52b,0x8a4fa7f0,0x114ca35e,0x8193f984,0x7a7a8733,0x316ab4d5,0x3c20cfc9,0xa6d84453,0x3a18500c,0x798ec47a,0x97a76b28,0x66c4ff96,0x51716443,0xdd2fc3b,0xb5696da7,0xbbeb3ac5,0x5c53d204,0xd32608ce,0x7279b9ec,0xf4188ecf,0xf7d793db,0x332cc491,0xab76ae15,0x9bebe727,0x18a01384,0x5be9f8a7,0x5f90a754,0x39b663c0,0x36673c83,0x7c92f514,0x9d7d94d7,0xe2e8d9aa,0x5f7e9ea9,0x7abd4551,0x569e05da,0x40a25632,0x3df5a9a5,0xbab37d80,0x454286dc,0x3f5d4e78,0x3d7b75d,0xb1fe4af7,0xa5ab26a3];
const BRANCH2_ORDERS = Buffer.from('0f0704000908030a060b050d0e010c020f05080c0009020103070e060b0a0d04060500070c000a04080f010b0d09020e060b02050403080101070a000d0c090e0d070e0f0b0208030c0509010004060a0d0902060f0b0a040807000c0503010e0c090f07060f030e020d0405010b0a000c050a090e0802040407030f01060b000b0f0408020a0700090d06010e03050c0b060a0508020c03070f0e090d0001040906080f050800040a0b030d01020c0e090d0c0604070a03030f00080105020e01000d0f090a0b0e0402080703060c0501080a0c0f0905060b000304020e070d04080f000c0f0e0d0a01060207090503040205080d0b0a0606000e0f070c09030a08040f000b01060d0c0709030e05020a070b050f00020e0108030d0c0609040d070f08050f06040b0a0e0c090002030d0c020704010b0e0e08060f09050003','hex');
function md5V3Step(kind, a, b, c, d, m, shift, constant) { let f; if (kind === 0) f = (b & c) | ((~b) & d); else if (kind === 1) f = (b & d) | (c & (~d)); else if (kind === 2) f = b ^ c ^ d; else f = c ^ (b | (~d)); return u32(b + rol32(u32(a + f + m + constant), shift)); }
function md5SumV3(message, countV2, orders, countV1) {
    const sv = BRANCH2_SV.map((value) => ror32(value, countV1)); const start = [ror32(0x79e0f2fb, countV2), ror32(0xc8b52570, countV2), ror32(0xebc2f8cd, countV2), ror32(0x7c104d93, countV2)]; const endCount = (countV2 + 6) & 255; const end = [ror32(0x19be4866, endCount), ror32(0xe85986b4, endCount), ror32(0xe19b326e, endCount), ror32(0x71d1d7d4, endCount)]; const m = []; for (let i = 0; i < 16; i += 1) m.push(message.readUInt32LE(i * 4)); let [a,b,c,d] = start;
    const run = (kind, order, shifts, offset) => { for (let i = 0; i < 16; i += 1) { const phase = i & 3; const next = phase === 0 ? md5V3Step(kind,a,b,c,d,m[orders[offset + i]],shifts[i],sv[offset + i]) : phase === 1 ? md5V3Step(kind,d,a,b,c,m[orders[offset + i]],shifts[i],sv[offset + i]) : phase === 2 ? md5V3Step(kind,c,d,a,b,m[orders[offset + i]],shifts[i],sv[offset + i]) : md5V3Step(kind,b,c,d,a,m[orders[offset + i]],shifts[i],sv[offset + i]); if (phase === 0) a = next; else if (phase === 1) d = next; else if (phase === 2) c = next; else b = next; } };
    run(0, orders, [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22], 0);
    run(1, orders, [5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20], 16);
    run(2, orders, [4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23], 32);
    run(3, orders, [6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21], 48);
    const ret = Buffer.alloc(16); ret.writeUInt32LE(u32((start[0] + a) ^ end[0]), 0); ret.writeUInt32LE(u32((start[1] + b) ^ end[1]), 4); ret.writeUInt32LE(u32((start[2] + c) ^ end[2]), 8); ret.writeUInt32LE(u32((start[3] + d) ^ end[3]), 12); return Buffer.concat([ret, le32(sumMd5(ret))]);
}
function branch2F13(iv, querySm3, bodyMd5, tsBytes, khronos) { const v = (iv & 13) * 86; const ivV0 = ((v >>> 15) & 255) + ((v >>> 8) & 255); const n1 = [0x8980f29b,0xeb549c7f,0xb08726db,0xd40cb5e6,0xe8f559e4][ivV0]; const countV1 = (n1 + khronos + 1) & 255; const countV2 = u32(n1 + khronos); const shift = (countV2 + 5) & 7; const seed = [0x84,0x96,0x77,0x9d,0xd4,0x15,0x0b,0xf8]; const pad = Buffer.from(seed.map((value) => ((value | (value << 8)) >> shift) & 255)); const input = Buffer.concat([querySm3,bodyMd5,tsBytes,pad,Buffer.from('a0010000','hex')]); return md5SumV3(input,countV2,BRANCH2_ORDERS.subarray(ivV0 << 6,(ivV0 + 1) << 6),countV1); }
function bxor(a, b) { const out = Buffer.alloc(Math.min(a.length, b.length)); for (let i = 0; i < out.length; i += 1) out[i] = a[i] ^ b[i]; return out; }
function hashF13(querySm3, bodyMd5, tsBytes, khronos) {
    const iv = getIv(getIv(getIv(0x20230928, querySm3), bodyMd5), tsBytes); const low = iv & 15; const ivV0 = (low * 171) >> 9; const branch = low - ivV0 * 3;
    if (branch === 2) return branch2F13(iv, querySm3, bodyMd5, tsBytes, khronos);
    if (branch !== 0) return Buffer.concat([querySm3.subarray(0, 16), bodyMd5, le32(sumMd5(Buffer.concat([querySm3, bodyMd5]))) ]);
    const ivV1List = [0xc4a78580, 0xb3c0fd39, 0xc58c5686, 0xc9aa3ba7, 0xf5a7adf2, 0x963c2ed1]; const ivV1 = ivV1List[ivV0]; const countV1 = (ivV1 + khronos + 1) & 255; const countV2 = u32(ivV1 + khronos);
    const tt02 = [0xebb64faf,0x7aadcc2,0xcf3187bf,0xe01138ff,0x6d0bfcff,0x5a30a3be,0xb41ad638,0x34180eb8,0xf233eb6f,0xb1a584cc,0xccc30dc7,0x47d1db51,0xd55653de,0x70a84fa1,0x57473c12,0xf76f0288,0x2c077f0a,0xda0dcad0,0xfbb86f6c,0xfdc4cf00,0x688a020d,0xe676c6a6,0x8cd6338b,0x1a3c8d0e,0xcce8b06b,0x6ad0ed0b,0xa0522717,0xdc71ac83,0x2285db71,0xd5b4dda6,0x736f8650,0x6560306c,0x617ce2a6,0xe423417e,0xa40e143,0x544e4032,0x88dffb2a,0x716c1ae0,0x4c467a88,0x5b23bb3,0xe1d0b866,0xbaa3dcb8,0xae3374d3,0xc3381a50,0x1702f75b,0xfe6da368,0xf0b4cf48,0x4e0ffbb8,0x72aad10d,0x26c53a3d,0xf2bce0f6,0xb4557581,0x4a257fdd,0x8c3182a2,0xab0b3b86,0x3d5dfb14,0x4f103634,0xd37b52d7,0x444eff16,0xeb0a33d1,0x6ca86f6e,0x284ba7,0x8387cfa,0x5fb37586];
    const tt = tt02.map((value) => ror32(value, countV1)); const n0 = (countV2 + 2) & 7; const seed = [0xfa,0x45,0x61,0xd7]; const pad = Buffer.from(seed.map((value) => ((value | (value << 8)) >> n0) & 255));
    const data = Buffer.concat([querySm3, bodyMd5, tsBytes, pad, Buffer.from('00000000000001a0','hex')]); const di = []; for (let i = 0; i < data.length; i += 4) di.push(data.readUInt32BE(i)); let di0 = di[0]; for (let i = 0; i < 112; i += 1) { const di1 = di[i + 1]; const di14 = di[i + 14]; const r1 = rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3); const r2 = rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10); di.push(u32(di0 + di[i + 9] + r1 + r2)); di0 = di1; }
    const init = [0x7aba4fc8,0x67166507,0x6403fa00,0x340f512f,984304912,3005047866,2874125293,2152413264].map((v) => ror32(v, countV2 & 31)); const chosen = [[101,5,7,6,3,2,1,0,5,4,3],[96,0,6,7,5,3,2,1,5,4,4],[96,7,6,2,1,4,0,5,4,3,5],[99,3,6,2,4,5,1,0,0,7,6],[96,0,5,6,7,3,1,2,5,4,4],[100,2,0,3,5,4,6,7,2,1,5]][ivV0]; let d = init.slice(); for (let i = 0; i < chosen[0]; i += 1) { const base = ivV1 + i; const n0v = di[base & 127]; const n1 = ((d[chosen[3]] ^ d[chosen[4]]) & d[chosen[1]]) ^ d[chosen[3]]; const n2 = rol32(d[chosen[1]],26)^rol32(d[chosen[1]],21)^rol32(d[chosen[1]],7); const n4 = u32(n0v+n1+n2+tt[base&63]+d[chosen[5]]); const n5=rol32(d[chosen[2]],30)^rol32(d[chosen[2]],19)^rol32(d[chosen[2]],10); const n6=(d[chosen[2]]&d[chosen[6]])|((d[chosen[2]]|d[chosen[6]])&d[chosen[7]]); const n7=u32(n5+n6); const old=d[chosen[9]]; d.unshift(d.pop()); d[chosen[10]]=u32(n7+n4); d[chosen[8]]=u32(old+n4); }
    const ret = Buffer.alloc(32); for (let i = 0; i < 8; i += 1) ret.writeUInt32BE(u32(d[i]+init[i]), i*4); const folded = bxor(ret.subarray(0,16), ret.subarray(16)); folded.copy(ret,0); return Buffer.concat([ret.subarray(0,16), le32(sumMd5(ret.subarray(0,16)))]);
}
function reverseBits(value) { let result = 0; for (let i = 0; i < 8; i += 1) result = (result << 1) | ((value >> i) & 1); return result; }
function rc4Gorgon(data, key) {
    const s = Array.from({ length: 256 }, (_v, i) => i); let j = 0;
    for (let i = 0; i < 256; i += 1) { j = (j + s[i] + key[i % key.length]) & 255; s[i] = s[j]; }
    let i = 0; j = 0;
    return Buffer.from(data.map((value) => { i += 1; const x = s[i]; j += x; const y = s[j & 255]; s[i] = y; return value ^ s[(y + y) & 255]; }));
}
function xGorgon(query, body, timestamp, random) {
    const sdk = Buffer.alloc(4); sdk.writeUInt32LE(67503104);
    const input = Buffer.concat([crypto.createHash('md5').update(query).digest().subarray(0, 4), body ? crypto.createHash('md5').update(body).digest().subarray(0, 4) : Buffer.alloc(4), Buffer.alloc(4), sdk, be32(timestamp)]);
    const key = [0x4a, 0x40, 0x16, (random >> 8) & 255, 0x47, 0x6c, 0x01, random & 255]; const out = rc4Gorgon([...input], key);
    for (let i = 0; i < out.length; i += 1) { let value = out[i]; value = ((value >> 4) | (value << 4)) & 255; const next = i + 1 < out.length ? out[i + 1] : out[0]; out[i] = (~(reverseBits((next ^ value) & 255) ^ 20)) & 255; }
    return Buffer.concat([Buffer.from('8404', 'hex'), Buffer.from([random & 255, (random >> 8) & 255, 0x40, 0x01]), out]).toString('hex');
}
function deviceProto(deviceId, profile = null) {
    const model = profile?.device_model || '25053RT47C';
    const brand = profile?.device_brand || 'Redmi';
    const manufacturer = profile?.device_manufacturer || brand || 'Redmi';
    const osVersion = String(profile?.os_version || '16');
    const osApi = Number(profile?.os_api) || 36;
    return proto([[1,1,'sint'],[2,2,'sint'],[3,'8662'],[4,deviceId],[5,PROCESS_NONCE],[6,'!noperm!'],[7,-888888,'sint'],[8,-888888,'sint'],[9,3,'sint'],[10,-888888,'sint'],[11,'!notset!'],[12,'Asia/Shanghai,8'],[13,'zh_CN'],[14,4,'sint'],[16,0,'float'],[17,0,'float'],[18,0,'float'],[19,0,'float'],[20,0,'float'],[21,0,'float'],[22,osVersion],[23,41,'sint'],[24,osApi,'sint'],[25,PROCESS_STARTED,'sint'],[26,PROCESS_STARTED,'sint'],[27,PROCESS_STARTED,'sint'],[28,PROCESS_STARTED,'sint'],[29,-1,'sint'],[30,model],[31,brand],[32,model],[33,model],[34,manufacturer],[35,brand],[36,brand],[38,31,'sint']]);
}
const SBOX = Buffer.from('+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==','base64');
function xorBytes(a, b) { const out = Buffer.from(a); for (let i = 0; i < out.length; i += 1) out[i] ^= b[i % b.length]; return out; }
function matrix(bytes) { return Array.from({ length: 4 }, (_v, i) => Array.from(bytes.subarray(i * 4, i * 4 + 4))); }
function flat(rows) { return Buffer.from(rows.flat()); }
function aesMix(rows) { for (let i = 0; i < 4; i += 1) { const t=rows[0][i]^rows[1][i]^rows[2][i]^rows[3][i]; const u=rows[0][i]; const xt=(x)=>((x<<1)^((x&128)?0x1b:0))&255; rows[0][i]^=t^xt(rows[0][i]^rows[1][i]); rows[1][i]^=t^xt(rows[1][i]^rows[2][i]); rows[2][i]^=t^xt(rows[2][i]^rows[3][i]); rows[3][i]^=t^xt(rows[3][i]^u); } }
class AesV3 {
    constructor(key, khronos) { this.wordSize=khronos&3; this.box=SBOX.subarray(this.wordSize*256,(this.wordSize+1)*256); this.con=[[1,0,2,3],[1,3,0,2],[0,1,3,2],[1,0,2,3]][this.wordSize]; this.con2=[[1,0,2,3],[2,0,3,1],[0,1,3,2],[1,0,2,3]][this.wordSize]; this.order=[[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3],[0,9,14,15,4,13,2,7,8,1,6,3,12,5,10,11],[0,9,14,7,4,13,2,11,8,1,6,3,12,5,10,15],[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3]][this.wordSize]; const init=[0xca025ddc,0x823dc546,0xc9420583,0xc298225f][this.wordSize]; const initial=Buffer.alloc(16); for(let i=0;i<4;i+=1)initial.writeUInt32LE(init,i*4); const mk=xorBytes(initial,key); const expanded=Buffer.concat([mk,Buffer.alloc(32)]); let rounds=8; for(let i=4;i<12;i+=1){let at=4*(i-1);let a=expanded[at],b=expanded[at+1],c=expanded[at+2],d=expanded[at+3];if((i&3)===0){const t=(u32(init>>((rounds&24)))^this.box[b])&255;b=this.box[c];c=this.box[d];d=this.box[a];a=t;}rounds+=2;expanded[at+4]=a^expanded[at-12];expanded[at+5]=b^expanded[at-11];expanded[at+6]=c^expanded[at-10];expanded[at+7]=d^expanded[at-9];} this.keys=Array.from({length:12},(_v,i)=>Array.from(expanded.subarray(i*4,i*4+4))); }
    add(rows,key) { for(let i=0;i<4;i+=1) for(let j=0;j<4;j+=1) rows[i][j]^=key[i][j]; }
    addCon(rows, keys) { for(let i=0;i<4;i+=1) for(let j=0;j<4;j+=1) rows[i][j]^=keys[i][this.con2[j]]; }
    sub(rows) { for(let i=0;i<4;i+=1) for(let j=0;j<4;j+=1) rows[i][j]=this.box[rows[i][j]]; const old=rows.map((x)=>x.slice()); for(let i=0;i<4;i+=1) rows[i]=old[this.con2[i]]; }
    shift(rows) { const b=flat(rows); for(let i=0;i<16;i+=1) rows[Math.floor(i/4)][i%4]=b[this.order[i]]; }
    shiftCon(rows) { const old=rows.map((x)=>x.slice()); for(let i=0;i<4;i+=1) rows[i]=this.con2.map((x)=>old[i][x]); }
    block(value) { const rows=matrix(value); this.addCon(rows,this.keys.slice(0,4)); for(let i=1;i<3;i+=1){this.sub(rows);this.shift(rows);if(i===1){this.shiftCon(rows);aesMix(rows);}this.addCon(rows,this.keys.slice(i*4));}this.add(rows,this.keys.slice(4));return flat(rows); }
    encrypt(data, iv) { const source=Buffer.from(data); const plaintext=Buffer.alloc(32); for(let i=0;i<31;i+=1){const at=i*8;const n0=(source[at]>>4)&2;const n1=n0|(source[at+1]&64);const n2=n1|((source[at+2]>>2)&1);const n3=n2|((source[at+3]<<3)&128);const n4=n3|((source[at+4]>>1)&4);const n5=n4|((source[at+5]<<3)&16);const n6=n5|((source[at+6]<<5)&32);plaintext[i]=n6|((source[at+7]>>4)&8);} plaintext[31]=1; const blocks=[]; let previous=Buffer.from(iv); for(let i=0;i<plaintext.length;i+=16){const value=this.block(xorBytes(plaintext.subarray(i,i+16),previous));blocks.push(value);previous=value;} const key=Buffer.concat(blocks); const out=Buffer.from(source); for(let i=0;i<31;i+=1){const at=i*8; const k=key[i]; out[at]&=0xdf;out[at]|=(k<<4)&32;out[at+1]&=0xbf;out[at+1]|=k&64;out[at+2]&=0xfb;out[at+2]|=(k<<2)&4;out[at+3]&=0xef;out[at+3]|=(k>>3)&16;out[at+4]&=0xf7;out[at+4]|=(k+k)&8;out[at+5]&=0xfd;out[at+5]|=(k>>3)&2;out[at+6]&=0xfe;out[at+6]|=(k>>5)&1;out[at+7]&=0x7f;out[at+7]|=(k<<4)&128;} return Buffer.concat([key.subarray(-1),out]); }
}
function xmxor(data, key) { const encoded=Buffer.alloc(data.length); for(let i=0;i<data.length;i+=1){const at=(i*4)&28;const d0=key[at],d1=key[at+1];let d2=((((data[i]<<4)|(data[i]>>>4))&255)+d0);d2=(~d2)^d1;d2=((((d2&255)<<3)|((d2&255)>>>5))&255);d2=(d2+d1)&255;d2=(d2^d0)&255;encoded[data.length-i-1]=(~d2)&255;} let last=encoded[encoded.length-1]^encoded[encoded.length-2];const first=encoded[0];encoded[0]=(~last+first)&255;encoded[1]=((encoded[0]^encoded[encoded.length-1]^254)+encoded[1])&255;encoded[2]=(encoded[2]+((last-first)^(((encoded[1]<<3)|(encoded[1]>>>5))&255)^2))&255;for(let i=0;i<encoded.length-4;i+=1){const temp=(((encoded[i+2]<<3)|(encoded[i+2]>>>5))&255)^encoded[i+1]^(i+3);encoded[i+3]=(~temp+encoded[i+3])&255;}encoded[encoded.length-1]^=encoded[encoded.length-2];let sum=0;for(let i=0;i<encoded.length-1;i+=1)sum+=encoded[i+1];encoded[0]=((encoded[0]^encoded[1])+sum)&255;return encoded; }
function keyHash(signKey, random) { const input=Buffer.concat([signKey,le32(random),signKey]); const hash=sm3(input); const d1=(random>>16)&255; let d2=((d1<<11)|(random>>>24))^(d1>>5)^d1; d2=(~d2)>>>0; return [hash,le32(d2)]; }
function buildMedusa(url, body, khronos, device) {
    const bodyMd5=body?crypto.createHash('md5').update(body).digest():Buffer.alloc(16); const querySm3=sm3(url.split('?')[1]); const ts=le32(khronos); const queryBodyTs=hashF13(querySm3,bodyMd5,ts,khronos); const nested=proto([[1,111,'sint'],[2,10,'sint'],[3,694367,'sint'],[5,586952199,'sint']]); const messageRand=Math.floor(Math.random()*0x100000000); const envLaunch=Math.floor(Math.random()*21)+100; const envPid=Math.floor(Math.random()*2000)+10001; const env=proto([[1,envLaunch,'sint'],[2,146331399,'sint'],[3,146331396,'sint'],[5,7,'sint'],[6,'v04.06.04.03-bugfix'],[7,envPid,'sint'],[12,deviceProto(device.device_id, playbackDevice.getDeviceProfileForIdentity?.(device)),'message'],[13,proto([[1,Math.floor(Date.now()/1000),'sint'],[2,-2,'sint'],[4,200,'sint']]),'message'],[14,device.version_name]]); const queryHash=sm3(Buffer.concat([Buffer.from(url.split('?')[1]),bodyMd5,Buffer.from('none')])); const message=proto([[1,Buffer.from('f7e85ffad7d7dc3bd62ac87057cf6118','hex'),'bytes'],[2,3,'sint'],[3,messageRand,'sint'],[4,'8662'],[5,device.device_id],[6,'1588093228'],[7,device.version_name],[8,'v04.06.04-ml-android'],[9,67503104,'sint'],[10,Buffer.from('4001000000000000','hex'),'bytes'],[12,khronos,'sint'],[13,queryBodyTs,'bytes'],[14,querySm3.subarray(0,6),'bytes'],[15,nested,'message'],[16,PROCESS_NONCE],[17,khronos,'sint'],[19,queryHash,'bytes'],[20,'none'],[21,312,'sint'],[23,env,'message'],[24,'{\"cmr\":16777216,\"cmr2\":16777216,\"un_h\":1879194040,\"vpn\":0,\"kd\":0,\"fkd\":3672518972,\"pd\":-1872573247,\"dyn\":\"\",\"do\":0,\"tk\":true}']]); const random=Math.floor(Math.random()*0x100000000); const [hash,seed]=keyHash(Buffer.from('8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eae f71cb691f7aa8aa2f5'.replace(/ /g,''),'hex'),random); let transformed=xmxor(message,hash); transformed=Buffer.concat([Buffer.from('4001000000000000','hex'),transformed]).reverse(); for(let i=0;i<transformed.length;i+=1)transformed[i]^=seed[(~i)&3]; const check=((querySm3[0]&63)<<14)|0x18000001|((queryBodyTs[0]&63)<<8); const xmRand=Math.floor(Math.random()*0x100000000); const packed=Buffer.concat([Buffer.from([0x35]),le32(xmRand),le32(check),transformed,Buffer.from([random>>16,random>>24])]); const encrypted=new AesV3(Buffer.from('f1593376766ea98d34f31b057a9d5be4','hex'),khronos).encrypt(packed,Buffer.from('1fe109a4125283f418de9e051a969e12','hex')); const version=Buffer.from('03000000f7e85ffad7d7dc3bd62ac87057cf6118','hex'); const prefix=Buffer.alloc(20); for(let i=0;i<20;i+=4) prefix.writeUInt32LE(u32(version.readUInt32LE(i)^khronos),i); return Buffer.concat([prefix,Buffer.from([random&255,(random>>8)&255,0,1]),encrypted]).toString('base64');
}
function helios(khronos) {
    const random = Math.floor(Math.random() * 0x100000000); const data = Buffer.concat([le32(random), Buffer.from('8662')]); const digest = crypto.createHash('md5').update(data).digest(); const ascii = Buffer.from(digest.toString('hex'), 'ascii'); const words = [];
    for (let i = 0; i < 4; i += 1) words.push(ascii.readBigUInt64LE(i * 8)); const table = [words[0]]; let b0 = words[0]; let b8 = words[1]; words.splice(0, 2);
    for (let i = 0; i < 34; i += 1) { let x8 = BigInt.asUintN(64, ror64(b8, 8) + b0); x8 = BigInt.asUintN(64, x8 ^ BigInt(i)); words.push(x8); x8 = BigInt.asUintN(64, x8 ^ ror64(b0, 61)); table.push(x8); b0 = x8; b8 = words.shift(); }
    const text = Buffer.from(`${khronos}-1588093228-8662`); const pad = Buffer.alloc(Math.ceil((text.length + 1) / 16) * 16, 16 - (text.length % 16)); text.copy(pad); const output = [];
    for (let at = 0; at < pad.length; at += 16) { let a = pad.readBigUInt64LE(at); let b = pad.readBigUInt64LE(at + 8); for (let i = 0; i < 34; i += 1) { b = BigInt.asUintN(64, table[i] ^ (a + ror64(b, 8))); a = BigInt.asUintN(64, b ^ ror64(a, 61)); } const block = Buffer.alloc(16); block.writeBigUInt64LE(a); block.writeBigUInt64LE(b, 8); output.push(block); }
    return Buffer.concat([le32(random), ...output]).toString('base64');
}

function branchOf(url, body, khronos) { const bodyMd5 = body ? crypto.createHash('md5').update(body).digest() : Buffer.alloc(16); const q = sm3(url.split('?')[1]); const iv = getIv(getIv(getIv(0x20230928, q), bodyMd5), le32(khronos)); const low = iv & 15; return low - (((low * 171) >> 9) * 3); }
function playbackRequest(payload, identity, videoId = '', routeId = 'legacy') {
    const route = { ...(routeId === 'legacy' ? { auth: 'player' } : {}), ...(sourcePolicy.route(routeId) || {}) };
    const body = gzipSync(Buffer.from(payload));
    const values = videoId
        ? { aid: '8662', app_name: 'novelread', version_code: '74332', version_name: '7.4.3.32',
            channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10', os_version: '12',
            update_version_code: '74332', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id }
        : { ...PLAYBACK_DEVICE, ...identityProfileParams(identity), iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id };
    const base = videoId
        ? (routeId === 'player_a' ? PLAYER_API.replace('sinfonlineb.', 'sinfonlinea.') : PLAYER_API)
        : VIDEO_API;
    return signedRoute(base, values, body, route, { userAgent: buildProfileUserAgent(identity, '74332') });
}

function playbackModelRequest(identity, videoId, base, contentType = '1004', routeId = 'model_0') {
    const route = sourcePolicy.route(routeId) || {};
    const payload = JSON.stringify(applyBodyOverrides({
        biz_param: { detail_page_version: 0, device_level: 3, disable_digg_stat: false, from_video_id: '',
            need_all_video_definition: true, need_mp4_align: false, source: 9, use_os_player: false,
            use_server_dns: false, video_platform: 3 },
        content_type: Number(contentType),
        video_id: String(videoId),
    }, route.body));
    const body = gzipSync(Buffer.from(payload));
    return signedRoute(base, { aid: '8662', app_name: 'novelread', version_code: '74332', version_name: '7.4.3.32',
        channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10', os_version: '12',
        update_version_code: '74332', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id }, body, route, { userAgent: buildProfileUserAgent(identity, '74332') });
}

function preloadRequest(identity, videoId, contentType = '1004', routeId = 'preload_current') {
    // Current-app profile from N3urda/hongguoTV ef328f3a: V5 preload + device_level=2.
    const route = sourcePolicy.route(routeId) || {};
    const payload = JSON.stringify(applyBodyOverrides({
        biz_param: { detail_page_version: 0, device_level: 2, disable_digg_stat: false,
            disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false,
            use_os_player: false, use_server_dns: false, video_platform: 1024 },
        mixed_video_id_map: { [contentType]: [String(videoId)] },
        dr_scene: 'preload',
    }, route.body));
    const body = gzipSync(Buffer.from(payload));
    const fp = identityProfileParams(identity);
    return signedRoute(PRELOAD_API, {
            aid: '8662', app_name: 'novelread', version_code: '74532', version_name: '7.4.5.32',
            update_version_code: '74532', manifest_version_code: '74532', os: 'android', ssmix: 'a',
            channel: 'update_64', device_platform: 'android', device_type: fp.device_type,
            device_brand: fp.device_brand, os_version: fp.os_version, os_api: fp.os_api, ac: 'wifi', language: 'zh',
            host_abi: 'arm64-v8a', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
        }, body, { ...route, headers: { 'User-Agent': buildProfileUserAgent(identity, '74532'), ...(route.headers || {}) } });
}

function videoTabRequest(identity, videoId, routeId = 'video_tab', defaultAuth = 'player', host = '') {
    // video_tab belongs to the player family; offline V5/Medusa signing is rejected with an empty body.
    const policy = sourcePolicy.getPolicy();
    const policyRoute = sourcePolicy.route(routeId);
    const sanitizedPolicyRoute = policyRoute && policy.revision <= 1 && policyRoute.auth === 'v5'
        ? { ...policyRoute, auth: defaultAuth }
        : policyRoute;
    const route = { auth: defaultAuth, ...(sanitizedPolicyRoute || {}) };
    let apiUrl = VIDEO_TAB_API;
    const cleanHost = str(host).toLowerCase();
    if (cleanHost && !route.url) {
        const parsed = new URL(VIDEO_TAB_API);
        parsed.hostname = cleanHost;
        apiUrl = checkedUrl(parsed.href, ['fqnovel.com', 'snssdk.com']);
    }
    return tabRequest(identity, videoId, apiUrl, route);
}

function tabRequest(identity, videoId, apiUrl, route) {
    const single = apiUrl === SINGLE_TAB_API;
    const signed = signedRoute(apiUrl, {
            aid: '8662', app_name: 'novelread', version_code: '74332', version_name: '7.4.3.32',
            channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10',
            os_version: '12', update_version_code: '74332',
            iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
            video_id: String(videoId), video_id_type: '0', device_level: '1',
            need_all_video_definition: single ? 'true' : '1',
            need_mp4_align: single ? 'false' : '0', use_os_player: single ? 'false' : '0',
            video_platform: '1024', source: '0', from_video_id: '',
        }, null, route, { method: 'GET', userAgent: buildProfileUserAgent(identity, '74332') });
    return { ...signed, body: null, method: 'GET' };
}

// Only extend the built-in policy. A custom endpoint or a newer policy owns its route order.
function canTrySingleEpisode() {
    const tab = sourcePolicy.route('video_tab');
    return sourcePolicy.getPolicy().revision <= 1 && tab?.enabled !== false
        && (!tab?.url || tab.url === VIDEO_TAB_API) && tab?.auth !== 'none';
}

// Android v0.9.3 returns data.video_model for a single episode (object, JSON or Base64 JSON).
async function fetchSingleEpisodeModel(identity, vid, deadline, signal, request = requestJson) {
    throwIfAborted(signal);
    const route = tabRequest(identity, vid, SINGLE_TAB_API, { auth: 'player' });
    const fields = ['vid', 'episode_id', 'video_id'];
    const response = await request(route.url, {
        method: route.method, headers: route.headers, preserveLargeIntegerFields: fields,
    }, deadline, signal);
    throwIfAborted(signal);
    const data = response?.data;
    let model = data?.video_model;
    if (typeof model === 'string') {
        const text = model.trim();
        const json = text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8');
        model = jsonBody(preserveLargeJsonIntegers(json, fields));
    }
    for (const row of [response, data, model]) {
        const businessCode = Number(row?.code || row?.Code || 0);
        if (businessCode !== 0) {
            throw Object.assign(new Error('App 接口暂未提供本集播放信息'), {
                code: 'BUSINESS_REJECTED',
                businessCode,
            });
        }
        if ([row?.can_play, row?.has_permission].some(flag => /^(false|0)$/i.test(String(flag)))) {
            throw Object.assign(new Error('App 接口暂未提供本集播放信息'), { code: 'BUSINESS_REJECTED' });
        }
        // Non-numeric video_id is a media identifier, not an episode ID.
        const rawVideoId = row?.video_id == null ? '' : String(row.video_id).trim();
        const numericVideoId = /^[1-9]\d*$/.test(rawVideoId) ? rawVideoId : null;
        if ([row?.vid, row?.episode_id, numericVideoId].some(id => {
            const text = id == null ? '' : String(id).trim();
            return text && text !== '0' && text !== vid;
        })) {
            throw Object.assign(new Error('返回的分集编号与请求不符'), { code: 'INVALID_RESPONSE' });
        }
    }
    if (!model || typeof model !== 'object' || Array.isArray(model)) {
        throw Object.assign(new Error('单集播放信息无效'), { code: data?.video_model ? 'INVALID_RESPONSE' : 'MISSING_MODEL' });
    }
    return model;
}

function parseSearchInteger(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
function signedSearchRequest({ keyword, page = 1, cursor = null, identity, host = '', storeRegion = '' } = {}) {
    const pg = parseSearchInteger(page);
    if (pg === null || pg < 1 || pg > 50) throw Object.assign(new Error('App 搜索页码需为 1 至 50 的整数'), { code: 'APP_INPUT' });
    if (![identity?.device_id, identity?.iid].every(value => typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value))
        || typeof identity?.cdid !== 'string' || !/^[a-f0-9-]{36}$/i.test(identity.cdid)) {
        throw Object.assign(new Error('App 搜索设备身份无效'), { code: 'APP_INPUT' });
    }
    const endpoint = host && SEARCH_API_HOSTS.includes(host)
        ? `https://${host}/reading/bookapi/search/tab/v`
        : SEARCH_API;
    // Search uses the hongguoTV 7.2.2.32 profile and only hash branch 0.
    const device = { ...DEVICE, version_code: '72232', version_name: '7.2.2.32', manifest_version_code: '72232',
        update_version_code: '72232', pv_player: '72232', iid: identity.iid, device_id: identity.device_id, cdid: identity.cdid };
    const khronos = Math.floor(Date.now() / 1000), ticketBase = Date.now();
    const base = { ...device, query: String(keyword || '').slice(0, 80), count: '20', tab_type: '11',
        bookshelf_search_plan: '4', use_correct: 'true', user_is_login: '0' };
    if (cursor?.search_id) base.search_id = cursor.search_id;
    if (cursor?.passback) base.passback = cursor.passback;
    const offset = parseSearchInteger(cursor?.next_offset) ?? (pg - 1) * 20;
    base.offset = String(offset);
    let requestTicket = ticketBase, query = '', url = '';
    for (let n = 0; n < 128; n += 1) {
        requestTicket = ticketBase + n;
        query = pythonUrlEncode({ ...base, ts: String(khronos), _rticket: String(requestTicket) });
        url = `${endpoint}?${query}`;
        if (branchOf(url, null, khronos) === 0) break;
        if (n === 127) throw new Error('无法生成搜索请求签名');
    }
    const random = Math.floor(Math.random() * 65536);
    const headers = {
        'User-Agent': SEARCH_UA, Accept: 'application/json; charset=utf-8,application/x-protobuf',
        'x-ss-req-ticket': String(requestTicket), 'x-tt-request-tag': 't=0;n=0', 'sdk-version': '2',
        'passport-sdk-version': '6031190', 'x-xs-from-web': '0', 'x-ss-dp': '8662',
        'x-tt-store-region': normalizeStoreRegion(storeRegion), 'x-tt-store-region-src': 'did', 'x-khronos': String(khronos),
        'x-ladon': be32(khronos).toString('base64'), 'x-argus': le32(khronos).toString('base64'),
        'x-gorgon': xGorgon(query, null, khronos, random), 'x-helios': helios(khronos),
        'x-medusa': buildMedusa(url, null, khronos, device), 'x-tt-dt': '',
    };
    return { url, headers };
}

// Catalogue cursors belong to one anonymous identity; keep it in memory for this process only.
const metadataDevice = { ...DEVICE, version_code: '73532', version_name: '7.3.5.32', manifest_version_code: '73532',
    update_version_code: '73532', pv_player: '73532', iid: localId(), device_id: localId() };
const METADATA_API_HOSTS = [
    'api5-normal-sinfonlineb.fqnovel.com',
    'api5-normal-sinfonlinea.fqnovel.com',
    'api5-normal-lq.fqnovel.com',
];
function signedMetadataRequest(apiPath, values = {}, payload = null, { host, identity } = {}) {
    if (!['/reading/distribution/category/landpage/v/', '/reading/bookapi/bookmall/cell/change/v',
        '/novel/player/album_detail/v1/', '/reading/bookapi/plan/v'].includes(apiPath)) {
        throw new Error('不支持的 App 目录接口');
    }
    const targetHost = host && METADATA_API_HOSTS.includes(host) ? host : 'api5-normal-sinfonlineb.fqnovel.com';
    const hasValidIdentity = identity
        && [identity.device_id, identity.iid].every(value => typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value))
        && typeof identity.cdid === 'string' && /^[a-f0-9-]{36}$/i.test(identity.cdid);
    const device = hasValidIdentity
        ? { ...metadataDevice, iid: identity.iid, device_id: identity.device_id, cdid: identity.cdid }
        : (apiPath === '/novel/player/album_detail/v1/'
            ? { ...metadataDevice, iid: localId(), device_id: localId() } : metadataDevice);
    const body = payload === null ? null : Buffer.from(JSON.stringify(payload));
    const khronos = Math.floor(Date.now() / 1000), ticketBase = Date.now();
    let query, url, requestTicket;
    for (let n = 0; n < 128; n += 1) {
        requestTicket = ticketBase + n;
        query = pythonUrlEncode({ ...values, ...device, ts: String(khronos), _rticket: String(requestTicket) });
        url = `https://${targetHost}${apiPath}?${query}`;
        if (branchOf(url, body, khronos) === 0) break;
        if (n === 127) throw new Error('无法生成 App 目录请求签名');
    }
    const headers = {
        'User-Agent': VIDEO_UA.replace('71332', '73532'), Accept: 'application/json', 'Accept-Encoding': 'identity',
        'x-xs-from-web': '0', 'sdk-version': '2', 'passport-sdk-version': '6031190', 'x-ss-dp': '8662',
        'x-tt-store-region': 'cn', 'x-tt-store-region-src': 'did',
        'x-ss-req-ticket': String(requestTicket), 'x-khronos': String(khronos),
        'x-gorgon': xGorgon(query, body, khronos, Math.floor(Math.random() * 65536)),
        'x-ladon': be32(khronos).toString('base64'), 'x-argus': le32(khronos).toString('base64'),
        'x-helios': helios(khronos), 'x-medusa': buildMedusa(url, body, khronos, device), 'x-tt-dt': '',
    };
    if (body) { headers['Content-Type'] = 'application/json; charset=utf-8'; headers['x-ss-stub'] = md5(body); }
    return { url, headers, body };
}

// Account reads/writes use the registered device identity plus the website login cookie.
// Reads are GET; some collections (official favorites folders) are JSON POST, which need the
// body folded into the signature and an x-ss-stub digest. `payload` enables that POST shape.
const ACCOUNT_API_ALLOWLIST = [
    '/reading/user/info/v1/',
    '/reading/bookapi/read_history/list/v1/',
    '/reading/bookapi/read_history/update/v1/',
    '/reading/bookapi/read_progress/list/v1/',
    '/reading/bookapi/read_progress/upload/v1/',
    '/reading/bookapi/multi-detail/v1/',
    '/reading/bookapi/bookmall/cell/change/v',
    '/reading/bookapi/bookshelf/video/info/v1/',
    '/reading/bookapi/bookshelf/video/info/v',
    '/reading/bookapi/bookshelf/video/list/v1/',
    '/reading/bookapi/bookshelf/video/update/v1/',
    '/reading/distribution/bookshelf_folder/list/v1/',
    '/reading/distribution/bookshelf_folder/detail/v1/',
    '/reading/distribution/bookshelf_folder/update/v1/',
    '/reading/distribution/bookshelf_folder/item/update/v1/',
    '/reading/ugc/action/mget/v',
    '/reading/user/subscribe/list/v1/',
    '/reading/user/subscribe/delete/v',
    '/reading/bookapi/search/uncover_subscribe/v',
    '/reading/bookapi/search/suggest/v',
    '/reading/bookapi/search/tab/v',
    '/reading/bookapi/plan/v',
    '/reading/user/share/short_url/',
    '/reading/user/profile/get/v',
    '/reading/msgapi/getnewmsggroupcount/v',
    '/reading/msgapi/get_ugc_message/v',
    '/novel/articleapi/do_action/v1/',
    '/novel/commentapi/comment/add/v1/',
    '/novel/commentapi/reply/add/v1/',
    '/novel/commentapi/comment/do_action/v1/',
    '/novel/commentapi/comment/del/v1/',
    '/novel/commentapi/user/profile/v1/',
];
function signedAccountRequest(apiPath, values = {}, identity, { payload = null, gzip = false, host = 'api5-normal-sinfonlinea.fqnovel.com', extraHeaders = null, storeRegion = '' } = {}) {
    if (!ACCOUNT_API_ALLOWLIST.includes(apiPath)) throw new Error('不支持的账号接口');
    if (![identity?.device_id, identity?.iid].every(value => typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value))
        || typeof identity?.cdid !== 'string' || !/^[a-f0-9-]{36}$/i.test(identity.cdid)) {
        throw new Error('账号设备身份无效');
    }
    // POST collection endpoints are served under the newer app profile; plain reads keep the older one.
    const write = payload !== null;
    const versionCode = write ? '73932' : '72232';
    const versionName = write ? '7.3.9.32' : '7.2.2.32';
    const device = { ...DEVICE, version_code: versionCode, version_name: versionName, manifest_version_code: versionCode,
        update_version_code: versionCode, pv_player: versionCode, iid: identity.iid, device_id: identity.device_id, cdid: identity.cdid };
    // payload 允许传原始 JSON 文本：19 位大整数用 Number 序列化会丢精度。
    const rawBody = write ? Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)) : null;
    const body = rawBody ? (gzip ? gzipSync(rawBody) : rawBody) : null;
    const khronos = Math.floor(Date.now() / 1000), ticketBase = Date.now();
    let query, url, requestTicket;
    for (let n = 0; n < 128; n += 1) {
        requestTicket = ticketBase + n;
        query = pythonUrlEncode({ ...values, ...device, ts: String(khronos), _rticket: String(requestTicket) });
        url = `https://${host}${apiPath}?${query}`;
        if (branchOf(url, body, khronos) === 0) break;
        if (n === 127) throw new Error('无法生成账号请求签名');
    }
    const headers = {
        'User-Agent': SEARCH_UA.replace('72232', versionCode), Accept: 'application/json; charset=utf-8,application/x-protobuf',
        'x-ss-req-ticket': String(requestTicket), 'x-tt-request-tag': 't=0;n=0', 'sdk-version': '2',
        'passport-sdk-version': '6031190', 'x-xs-from-web': '0', 'x-ss-dp': '8662',
        'x-tt-store-region': normalizeStoreRegion(storeRegion), 'x-tt-store-region-src': 'did', 'x-khronos': String(khronos),
        'x-ladon': be32(khronos).toString('base64'), 'x-argus': le32(khronos).toString('base64'),
        'x-gorgon': xGorgon(query, body, khronos, Math.floor(Math.random() * 65536)),
        'x-helios': helios(khronos),
        'x-medusa': buildMedusa(url, body, khronos, device), 'x-tt-dt': '',
    };
    if (body) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['x-ss-stub'] = md5(body);
        if (gzip) headers['Content-Encoding'] = 'gzip';
    }
    if (extraHeaders && typeof extraHeaders === 'object') {
        for (const [k, v] of Object.entries(extraHeaders)) {
            if (v !== undefined && v !== null && String(v)) headers[k] = String(v);
        }
    }
    return { url, headers, body };
}

const V5_READ_API_ALLOWLIST = [
    '/reading/bookapi/bookmall/cell/change/v',
    '/reading/bookapi/plan/v',
    '/reading/bookapi/search/tab/v',
    '/reading/bookapi/multi-detail/v1/',
    '/reading/bookapi/search/suggest/v',
    '/reading/user/subscribe/list/v1/',
];
const V5_READ_HOSTS = [
    'api5-normal-lq.fqnovel.com',
    'api5-normal-sinfonlineb.fqnovel.com',
    'api5-normal-sinfonlinea.fqnovel.com',
    'api5-normal-lf.fqnovel.com',
    'api5-normal-hl.fqnovel.com',
];
function signedV5ReadRequest(apiPath, values = {}, identity, {
    host = 'api5-normal-lq.fqnovel.com',
    extraHeaders = null,
    channel = '',
    versionCode = '74532',
    versionName = '7.4.5.32',
    includeRegionHeaders = true,
    storeRegion = '',
    userAgent = '',
} = {}) {
    if (!V5_READ_API_ALLOWLIST.includes(apiPath)) throw new Error('不支持的 App V5 读取接口');
    if (![identity?.device_id, identity?.iid].every(value => typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value))
        || typeof identity?.cdid !== 'string' || !/^[a-f0-9-]{36}$/i.test(identity.cdid)) {
        throw new Error('App 设备身份无效');
    }
    const targetHost = host && V5_READ_HOSTS.includes(host) ? host : V5_READ_HOSTS[0];
    const fp = identityProfileParams(identity);
    const verCode = String(versionCode || '74532');
    const verName = String(versionName || '7.4.5.32');
    const device = {
        ...DEVICE,
        ...(channel ? { channel: String(channel) } : {}),
        version_code: verCode,
        version_name: verName,
        manifest_version_code: verCode,
        update_version_code: verCode,
        pv_player: verCode,
        device_type: fp.device_type,
        device_brand: fp.device_brand,
        os_version: fp.os_version,
        os_api: fp.os_api,
        resolution: fp.resolution,
        dpi: fp.dpi,
        iid: identity.iid,
        device_id: identity.device_id,
        cdid: identity.cdid,
    };
    const signed = signPlaybackV5({
        base: `https://${targetHost}${apiPath}`,
        values: { ...values, ...device },
        body: null,
        now: Date.now(),
    });
    const headers = {
        ...signed.headers,
        'User-Agent': userAgent || buildProfileUserAgent(identity, verCode),
        Accept: 'application/json; charset=utf-8,application/x-protobuf',
        'x-xs-from-web': '0',
        'sdk-version': '2',
        'passport-sdk-version': '6031190',
        'x-ss-dp': '8662',
        ...(includeRegionHeaders ? { 'x-tt-store-region': normalizeStoreRegion(storeRegion), 'x-tt-store-region-src': 'did' } : {}),
    };
    if (extraHeaders && typeof extraHeaders === 'object') {
        for (const [k, v] of Object.entries(extraHeaders)) {
            if (v !== undefined && v !== null && String(v)) headers[k] = String(v);
        }
    }
    return { url: signed.url, headers, body: null };
}

const PASSPORT_API_ALLOWLIST = [
    '/passport/mobile/send_code/v1/',
    '/passport/mobile/sms_login/',
    '/passport/upsms/verify/',
    '/passport/account/info/v2/',
];
const PASSPORT_SDK_QUERY = {
    'passport-sdk-version': '5051452',
    use_new_token_expire_rule: 'true',
    cronet_version: '8d40f833_2026-03-03',
    ttnet_version: '4.2.243.31-douyin',
    use_store_region_cookie: '1',
};
const PASSPORT_HOSTS = [
    'api5-normal-sinfonlineb.fqnovel.com',
    'api5-normal-lq.fqnovel.com',
    'api5-normal-sinfonlinea.fqnovel.com',
];

function sortedEntriesObject(source) {
    const out = {};
    for (const key of Object.keys(source || {}).sort()) {
        if (source[key] !== undefined && source[key] !== null) out[key] = String(source[key]);
    }
    return out;
}

function signedPassportRequest(apiPath, {
    form = null,
    session = null,
    identity,
    host = PASSPORT_HOSTS[0],
    regionHeaders = {},
    csrfToken = '',
    token = '',
    cookie = '',
    nowMs = Date.now(),
} = {}) {
    if (!PASSPORT_API_ALLOWLIST.includes(apiPath)) throw new Error('不支持的红果账号登录接口');
    const isPost = apiPath !== '/passport/account/info/v2/';
    if (isPost !== (form !== null)) throw new Error('红果账号登录请求方式无效');
    if (![identity?.device_id, identity?.iid].every(value => typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value))
        || typeof identity?.cdid !== 'string' || !/^[a-f0-9-]{36}$/i.test(identity.cdid)) {
        throw new Error('账号设备身份无效');
    }
    const versionCode = '73932';
    const versionName = '7.3.9.32';
    const appDevice = {
        ...DEVICE,
        version_code: versionCode,
        version_name: versionName,
        manifest_version_code: versionCode,
        update_version_code: versionCode,
        pv_player: versionCode,
        rom_version: 'W528JS release-keys',
        iid: identity.iid,
        device_id: identity.device_id,
        cdid: identity.cdid,
    };
    const khronos = Math.floor(nowMs / 1000);
    const includeAppInForm = apiPath === '/passport/mobile/send_code/v1/' || apiPath === '/passport/mobile/sms_login/';
    let query = '';
    let url = '';
    let body = null;
    let requestTicket = nowMs;
    for (let n = 0; n < 256; n += 1) {
        requestTicket = nowMs + n;
        const appWithTicket = { ...appDevice, _rticket: String(requestTicket), ts: String(khronos) };
        const queryObj = sortedEntriesObject({ ...appWithTicket, ...PASSPORT_SDK_QUERY });
        query = pythonUrlEncode(queryObj);
        url = `https://${host}${apiPath}?${query}`;
        if (isPost) {
            const formObj = sortedEntriesObject(includeAppInForm ? { ...appWithTicket, ...(session || {}), ...form } : form);
            body = Buffer.from(pythonUrlEncode(formObj), 'utf8');
        } else {
            body = null;
        }
        if (branchOf(url, body, khronos) === 0) break;
        if (n === 255) throw new Error('无法生成账号登录签名');
    }
    const headers = {
        'User-Agent': SEARCH_UA.replace('72232', versionCode),
        Accept: 'application/json; charset=utf-8,application/x-protobuf',
        'x-ss-dp': '8662',
        'x-ss-req-ticket': String(requestTicket),
        'x-tt-request-tag': 't=0;n=1',
        'x-tt-trace-id': `00-${crypto.randomBytes(16).toString('hex')}-${crypto.randomBytes(8).toString('hex')}-01`,
        'passport-sdk-version': '5051452',
        'sdk-version': '2',
        'x-xs-from-web': '0',
        'x-vc-bdturing-sdk-version': '4.0.3.cn',
        lc: '101',
        'x-tt-store-region': regionHeaders['x-tt-store-region'] || 'cn',
        'x-tt-store-region-src': regionHeaders['x-tt-store-region-src'] || 'did',
        'x-khronos': String(khronos),
        'x-ladon': be32(khronos).toString('base64'),
        'x-argus': le32(khronos).toString('base64'),
        'x-gorgon': xGorgon(query, body, khronos, Math.floor(Math.random() * 65536)),
        'x-helios': helios(khronos),
        'x-medusa': buildMedusa(url, body, khronos, appDevice),
        'x-tt-dt': '',
    };
    if (body) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        headers['x-ss-stub'] = md5(body);
    }
    if (csrfToken) headers['x-tt-passport-csrf-token'] = csrfToken;
    if (token) headers['x-tt-token'] = token;
    if (cookie) headers.Cookie = cookie;
    return { url, headers, body, method: isPost ? 'POST' : 'GET' };
}

function parseFallback(value) {
    if (typeof value === 'string') { const parsed = jsonBody(value); return parsed?.fallback_api || value; }
    if (Array.isArray(value)) return str(value[0]);
    return str(value?.fallback_api);
}
function deriveContentKey(value) {
    const raw = Buffer.from(str(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (raw.length < 3) throw new Error('spade_a too short');
    let v8 = raw.length - (raw[0] ^ raw[1] ^ raw[2]) + 47;
    v8 = Math.min(v8, raw.length - 1);
    if (v8 < 33) throw new Error('spade_a key length invalid');
    const work = Buffer.from(raw.subarray(1, 1 + v8)); let a = 85; let b = 246;
    for (let i = 0; i < v8; i += 1) {
        const old = work[i]; const previous = i & 1 ? a : b;
        if (i & 1) a = old; else b = old;
        const pop = i.toString(2).split('1').length - 1;
        work[i] = (-21 - pop + (previous ^ old)) & 255;
    }
    const hex = work.subarray(1, 33).toString('ascii');
    if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error('App 视频密钥格式无效');
    return Buffer.from(hex, 'hex');
}

function decryptSpadeUrl(value, seed) {
    const encoded = str(value); if (!encoded) return '';
    const raw = Buffer.from(encoded, 'base64');
    if (raw.length < 5) throw new Error('spade URL ciphertext too short');
    if (raw[0] !== 0xa8 || raw[2] !== 0x01 || raw[3] !== 0x00) throw new Error('spade URL header format error');
    const cipherLength = Math.floor((raw.length - 4) / 16) * 16;
    if (!cipherLength) throw new Error('spade URL ciphertext has no complete block');
    const constants = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');
    const h1 = crypto.createHash('sha512').update(seed).digest(); const h2 = crypto.createHash('sha512').update(Buffer.concat([h1, constants])).digest();
    const decipher = crypto.createDecipheriv('aes-128-cbc', h2.subarray(0, 16), h2.subarray(16, 32));
    decipher.setAutoPadding(false);
    let plaintext = Buffer.concat([decipher.update(raw.subarray(4, 4 + cipherLength)), decipher.final()]);
    if (plaintext.length) {
        const padding = plaintext[plaintext.length - 1];
        if (padding >= 1 && padding <= 16 && padding <= plaintext.length) plaintext = plaintext.subarray(0, plaintext.length - padding);
    }
    while (plaintext.length && plaintext[plaintext.length - 1] === 0) plaintext = plaintext.subarray(0, plaintext.length - 1);
    return plaintext.toString('utf8');
}

function checkedUrl(value, domains) {
    let url;
    try { url = new URL(value); } catch (_) { throw Object.assign(new Error('App 片源地址格式无效'), { code: 'INVALID_RESPONSE' }); }
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
        !domains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) {
        throw Object.assign(new Error('App 片源返回了不受支持的服务地址'), { code: 'SECURITY_BLOCKED' });
    }
    return url.href;
}

async function requestJson(url, options, deadline, signal) {
    const axios = require('axios');
    const preserveFields = Array.isArray(options?.preserveLargeIntegerFields)
        ? options.preserveLargeIntegerFields : null;
    const requestOptions = { ...options };
    delete requestOptions.preserveLargeIntegerFields;
    for (let redirects = 0; redirects < 4; redirects++) {
        throwIfAborted(signal);
        url = checkedUrl(url, sourcePolicy.SAFE_HOSTS);
        const timeout = deadline - Date.now();
        if (timeout <= 0) throw Object.assign(new Error('App 片源请求超时'), { code: 'ETIMEDOUT' });
        let response;
        const maxContentLength = Math.min(16 * 1024 * 1024, Math.max(1024 * 1024, Number(requestOptions.maxContentLength) || 2 * 1024 * 1024));
        try {
            response = await axios({
                ...requestOptions, url, timeout, signal, maxRedirects: 0,
                responseType: 'text', transformResponse: [(data) => data],
                maxContentLength, maxBodyLength: 1024 * 1024,
                validateStatus: () => true,
            });
        } catch (error) {
            if (signal?.aborted) throw abortError(signal);
            if (error?.code === 'ERR_CANCELED') throw abortError();
            const detail = networkFailure(error?.code);
            const code = detail || ['ECONNABORTED', 'ETIMEDOUT'].includes(error?.code) ? error.code : 'ERR_NETWORK';
            throw Object.assign(new Error(['ECONNABORTED', 'ETIMEDOUT'].includes(code)
                ? 'App 片源请求超时' : 'App 片源网络请求失败，请稍后重试'), { code,
                ...(detail && code !== 'ECONNABORTED' ? { networkFailure: detail } : {}),
            });
        }
        throwIfAborted(signal);
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            // Signatures/session headers bind the final URL and must not follow a redirect.
            const bound = Object.keys(requestOptions.headers || {}).some(name => /^(?:x-argus|x-ladon|x-gorgon|x-medusa|cookie|authorization)$/i.test(name));
            if (requestOptions.method === 'POST' || bound || !response.headers.location) throw Object.assign(new Error('App 接口发生不支持的跳转'), { code: 'SECURITY_BLOCKED' });
            url = checkedUrl(new URL(response.headers.location, url).href, sourcePolicy.SAFE_HOSTS);
            continue;
        }
        if (response.status !== 200) throw Object.assign(new Error(`App 片源请求失败（HTTP ${response.status}）`), { status: response.status });
        const raw = typeof response.data === 'string' ? response.data : '';
        if (!raw.trim()) {
            throw Object.assign(new Error('App 接口返回空响应（HTTP 200），原因尚未确认'), {
                code: 'EMPTY_RESPONSE',
                status: response.status,
            });
        }
        const normalized = preserveFields?.length ? preserveLargeJsonIntegers(raw, preserveFields) : raw;
        const parsed = typeof response.data === 'string' ? jsonBody(normalized) : response.data;
        if (!parsed || typeof parsed !== 'object') throw Object.assign(new Error('App 接口未返回有效数据'), { code: 'INVALID_RESPONSE' });
        return parsed;
    }
    throw Object.assign(new Error('App 片源跳转次数过多'), { code: 'SECURITY_BLOCKED' });
}

async function fetchAppPlayUrl(vid, options = {}) {
    throwIfAborted(options.signal);
    normalizeDownloadQuality(options.quality); // Validate before registration or network I/O.
    vid = String(vid || '');
    if (!/^\d{1,30}$/.test(vid)) throw new Error('分集编号无效');
    options = { ...options, contentType: ['1001', '1004'].includes(String(options.contentType)) ? String(options.contentType) : '1004' };
    const allowV8 = options.allowV8 !== false;
    const allowSdk = options.allowSdk !== false;
    let sdkFailure = null;
    const trySdk = async () => allowSdk
      ? resolveSdkAppPlayUrl(vid, options, error => { sdkFailure = error; })
      : null;
    if (!allowV8) {
        const preferred = await trySdk();
        if (preferred) return preferred;
        throw sdkFailure || Object.assign(new Error('SDK 取源不可用'), { code: 'SDK_UNAVAILABLE' });
    }
    const parallelSdk = allowSdk && options.preferSdk && options.parallelSdk === true;
    if (parallelSdk) {
        const preferred = await trySdk();
        if (preferred) return preferred;
    }
    const previousRejection = playbackRejection;
    // When SDK is orchestrated outside app-source (allowSdk=false), skip V8-to-SDK circuit-break probing
    // and run the dynamic route list directly in one pass without double-probing route #1.
    const v8Probe = (options.preferSdk || !allowSdk) ? null : beginPlaybackV8Probe();
    let v8ProbeSettled = false;
    const settleV8Probe = state => {
        if (v8ProbeSettled || !v8Probe?.settle) return;
        v8ProbeSettled = true;
        v8Probe.settle(state);
    };
    let skipV8 = v8Probe?.skip === true;
    if (v8Probe?.waiting) {
        skipV8 = await waitForPlaybackV8Probe(v8Probe.waiting, options.signal) === 'skip';
    }
    if (skipV8) {
        const preferred = await trySdk();
        if (preferred) return preferred;
    }
    const v8Options = allowSdk ? options : { ...options, v8Fallback: true };
    // Playback, prefetch and downloads share one paced turn, including registration.
    const pending = playbackQueue.then(async () => {
        throwIfAborted(options.signal);
        if (playbackRejection !== previousRejection) throw playbackRejection;
        const wait = playbackReadyAt - Date.now();
        if (wait > 0) {
            try { await delay(wait, undefined, { signal: options.signal }); }
            catch (error) { throwIfAborted(options.signal); throw error; }
        }
        throwIfAborted(options.signal);
        let identityRotated = false;
        try {
            // Downloads may run SDK-first in parallel; online playback takes a paced queue slot first.
            if (options.preferSdk && !parallelSdk) {
                const preferred = await trySdk();
                if (preferred) return preferred;
            }
            for (;;) {
                try {
                    const result = await fetchAppPlayUrlFresh(vid, v8Options);
                    if (sdkFailure) result.sdkFailure = sdkFailure;
                    return result;
                }
                catch (error) {
                    throwIfAborted(options.signal);
                    const empty = error.code === 'EMPTY_RESPONSE';
                    const rejected = error.code === 'BUSINESS_REJECTED' && Number(error.businessCode) === 110001;
                    if (error.v8CircuitBreak) {
                        settleV8Probe('skip');
                        throw error;
                    }
                    if (empty && !allowSdk) throw error;
                    if (identityRotated || (!empty && !rejected)) throw error;
                    if (empty && Date.now() - playbackIdentityResetAt < 30000) throw error;
                    playbackDevice.resetPlaybackDevice?.();
                    playbackIdentityResetAt = Date.now();
                    playbackEmptyRounds = 0;
                    identityRotated = true;
                }
            }
        }
        catch (error) {
            throwIfAborted(options.signal);
            const retryIdentity = ['EMPTY_RESPONSE', 'ETIMEDOUT', 'ECONNABORTED'].includes(error.code)
                || error.code === 'BUSINESS_REJECTED' && Number(error.businessCode) === 110001;
            if (retryIdentity) {
                playbackEmptyRounds++;
                const now = Date.now();
                if (error.code === 'BUSINESS_REJECTED' && Number(error.businessCode) === 110001
                    || playbackEmptyRounds >= 2 && now - playbackIdentityResetAt >= 30000) {
                    playbackDevice.resetPlaybackDevice?.();
                    playbackIdentityResetAt = now;
                    playbackEmptyRounds = 0;
                }
            }
            if (!options.preferSdk && allowSdk) {
                const preferred = await trySdk();
                if (preferred) return preferred;
            }
            const sdkCannotRun = !sdkFailure
                || ['SDK_UNAVAILABLE', 'SDK_INIT_FAILED', 'SDK_SPAWN_FAILED'].includes(sdkFailure.code);
            if (error.v8CircuitBreak && !options.v8Fallback && sdkCannotRun && allowV8) {
                const result = await fetchAppPlayUrlFresh(vid, { ...options, v8Fallback: true });
                if (sdkFailure) result.sdkFailure = sdkFailure;
                return result;
            }
            if (sdkFailure) error.sdkFailure = sdkFailure;
            // An explicit refusal also stops work queued before it was received.
            if ([403, 429].includes(error.status) || error.code === 'BUSINESS_REJECTED' && Number(error.businessCode) !== 110001
                || (error.code === 'DEVICE_REGISTRATION_FAILED'
                  && ['BUSINESS_REJECTED', 'HTTP_403', 'HTTP_429'].includes(error.registrationFailure))) playbackRejection = error;
            throw error;
        }
        finally { playbackReadyAt = Math.max(playbackReadyAt, Date.now() + 1000); }
    }).finally(() => settleV8Probe('ok'));
    playbackQueue = pending.catch(() => {});
    if (!options.signal) return pending;
    let cancel;
    try {
        return await Promise.race([pending, new Promise((resolve, reject) => {
            cancel = () => reject(abortError(options.signal));
            options.signal.addEventListener('abort', cancel, { once: true });
            if (options.signal.aborted) cancel();
        })]);
    } finally { options.signal.removeEventListener('abort', cancel); }
}

async function fetchAppPlayUrlFresh(vid, options) {
    const contentType = options.contentType || '1004';
    const payload = JSON.stringify({
        biz_param: { detail_page_version: 0, device_level: 1, disable_digg_stat: false, disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
        mixed_video_id_map: { [contentType]: [vid] },
        dr_scene: 'player',
    });
    // Reusing one identity avoids turning a transient upstream refusal into an
    // identity-registration storm. Rotation is paced by fetchAppPlayUrl.
    const getIdentity = playbackDevice.getPlaybackDevice || playbackDevice.registerPlaybackDevice;
    let identity = null;
    const ensureIdentity = async () => {
        if (identity) return identity;
        identity = await getIdentity(requestJson, { signal: options.signal });
        throwIfAborted(options.signal);
        return identity;
    };
    const policyRevision = sourcePolicy.getPolicy().revision;
    if (policyRevision !== preferredPlaybackPolicyRevision) {
        preferredPlaybackRoute = '';
        preferredPlaybackPolicyRevision = policyRevision;
    }
    let candidates = sourcePolicy.applyRoutes([
        { id: 'video_tab', order: 5, auth: 'player', create: (id) => videoTabRequest(id, vid, 'video_tab', 'player') },
        { id: 'preload_current', order: 10, auth: 'v5', create: (id) => preloadRequest(id, vid, contentType, 'preload_current') },
        { id: 'player_b', order: 30, auth: 'v5', create: (id) => playbackRequest(payload, id, vid, 'player_b') },
        { id: 'player_a', order: 40, auth: 'v5', create: (id) => playbackRequest(payload, id, vid, 'player_a') },
        ...MODEL_APIS.map((base, index) => ({
            id: `model_${index}`, order: 50 + index * 10, auth: 'v5',
            create: (id) => playbackModelRequest(id, vid, base, contentType, `model_${index}`),
        })),
        { id: 'legacy', order: 70, auth: 'player', create: (id) => {
            const legacy = playbackRequest(payload, id, '', 'legacy');
            legacy.headers.Connection = 'close';
            return legacy;
        } },
    ]);
    // Legacy revision 1 policy packs ranked offline V5 preload_current ahead of video_tab;
    // keep video_tab first until a newer policy revision explicitly supersedes it.
    if (policyRevision === 1) {
        const tabIndex = candidates.findIndex(route => route.id === 'video_tab');
        if (tabIndex > 0) {
            candidates = [candidates[tabIndex], ...candidates.slice(0, tabIndex), ...candidates.slice(tabIndex + 1)];
        }
    }
    const preferred = candidates.find(route => route.id === preferredPlaybackRoute);
    const routes = preferred ? [preferred, ...candidates.filter(route => route !== preferred)] : candidates;
    // If the first route needs Hongguo identity, register before starting the 12s model budget.
    if (routes.length > 0 && (!sourcePolicy.isCustomRouteId(routes[0].id) || routes[0].auth !== 'none')) {
        await ensureIdentity();
    }
    // Registration has its own 8s budget; it must not consume the model request budget.
    const deadline = Date.now() + 12000;
    const request = boundedSignal(options.signal, 12000);
    const { signal } = request;
    try {
        let response, lastError, successfulRoute = '', model = null;
        const rememberPreferredRoute = () => Promise.resolve().then(() => {
            if (!signal.aborted && successfulRoute) preferredPlaybackRoute = successfulRoute;
        });
        for (const routeCandidate of routes) {
            throwIfAborted(signal);
            const isCustomRoute = sourcePolicy.isCustomRouteId(routeCandidate.id);
            const routeNeedsIdentity = !isCustomRoute || routeCandidate.auth !== 'none';
            const routeIdentity = routeNeedsIdentity ? await ensureIdentity() : null;
            const createReq = typeof routeCandidate.create === 'function'
                ? () => routeCandidate.create(routeIdentity)
                : () => upstreamProbe.buildCustomRouteRequest(routeCandidate, {
                    identity: routeIdentity,
                    vid,
                    contentType,
                    signedRoute,
                    playbackDeviceParams: routeIdentity ? { ...PLAYBACK_DEVICE, ...identityProfileParams(routeIdentity) } : PLAYBACK_DEVICE,
                    defaultUserAgent: routeIdentity ? buildProfileUserAgent(routeIdentity, '74332') : PLAYBACK_UA,
                });
            for (let attempt = 0; attempt < 2; attempt++) {
                const route = createReq(attempt);
                try {
                    response = route.allowPublicHost
                        ? await upstreamProbe.requestPublicJson(route.url, { method: route.method, headers: route.headers, data: route.body }, deadline, signal)
                        : await requestJson(route.url, { method: route.method, headers: route.headers, data: route.body }, deadline, signal);
                    lastError = undefined;
                    break;
                } catch (error) {
                    throwIfAborted(signal);
                    lastError = error;
                    if (isCustomRoute) break;
                    if (error.code !== 'EMPTY_RESPONSE') throw error;
                    if (!options.v8Fallback) {
                        playbackV8CooldownUntil = Date.now() + V8_EMPTY_COOLDOWN_MS;
                        error.v8CircuitBreak = true;
                        throw error;
                    }
                    if (attempt || deadline - Date.now() < 1000) break;
                    try { await delay(250, undefined, { signal }); }
                    catch (waitError) { throwIfAborted(signal); throw waitError; }
                }
            }
            if (!response) continue;
            if (isCustomRoute || routeCandidate.extract) {
                try {
                    const extracted = await upstreamProbe.extractPlayResultFromResponse(response, {
                        vid,
                        contentType,
                        routeCfg: routeCandidate,
                        options,
                        deadline,
                        signal,
                        resolveModelFn: resolveAppPlayModel,
                    });
                    if (extracted?.url) {
                        successfulRoute = routeCandidate.id;
                        playbackV8CooldownUntil = 0;
                        playbackEmptyRounds = 0;
                        rememberPreferredRoute();
                        return extracted;
                    }
                } catch (extractError) {
                    throwIfAborted(signal);
                    lastError = extractError;
                    response = null;
                    continue;
                }
            }
            const businessCode = Number(response.Code || response.code || 0);
            if (businessCode !== 0) {
                lastError = Object.assign(new Error('App 接口暂未提供本集播放信息'), {
                    code: 'BUSINESS_REJECTED', businessCode,
                });
                throw lastError;
            }
            const entries = response.data?.[contentType] ?? response.data?.video_model_data ?? response.data;
            const entry = entries?.[vid];
            const candidate = typeof entry?.video_model === 'string' ? jsonBody(entry.video_model) : entry?.video_model;
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
                throw Object.assign(new Error('App 接口未返回所选分集，已停止取址'), {
                    code: entry?.video_model ? 'INVALID_RESPONSE' : 'MISSING_MODEL',
                });
            }
            model = candidate;
            successfulRoute = routeCandidate.id;
            break;
        }
        if (!model && lastError?.code === 'EMPTY_RESPONSE' && canTrySingleEpisode() && Date.now() < deadline) {
            model = await fetchSingleEpisodeModel(identity, vid, deadline, signal);
        }
        if (!model) {
            throw lastError || Object.assign(new Error('App 接口返回空响应（HTTP 200），原因尚未确认'), {
                code: 'EMPTY_RESPONSE', status: 200, emptyResponse: true,
            });
        }
        playbackV8CooldownUntil = 0;
        playbackEmptyRounds = 0;
        const resolved = await resolveAppPlayModel(model, vid, options, deadline, signal);
        rememberPreferredRoute();
        return resolved;
    } finally {
        request.dispose();
    }
}

async function resolveSdkAppPlayUrl(vid, options, onFailure) {
    const sdkResult = await sdkPlayback.resolveSdkPlayback(vid, {
        signal: options.signal, contentType: options.contentType, onError: onFailure,
        priority: options.sdkPriority === true,
        batchVids: options.sdkBatchVids,
        fresh: options.sdkFresh === true,
    });
    throwIfAborted(options.signal);
    if (!sdkResult) return null;
    try {
        const parsed = parseAppPlayModel(sdkResult.model, vid, { ...options, sourceProvider: 'sdk' }, false);
        parsed.userAgent = sdkResult.userAgent;
        for (const variant of parsed.variants || []) variant.userAgent = sdkResult.userAgent;
        return parsed;
    } catch (error) {
        onFailure?.({ code: error.code || 'SDK_INVALID_RESPONSE', message: error.message });
        return null;
    }
}

function parseAppPlayModel(info, vid, options, inline, requireEncryptionMetadata = inline, minimumPixels = 0) {
    const requestedQuality = normalizeDownloadQuality(options.quality);
    const allowLowerQuality = options.allowLowerQuality === true && requestedQuality !== 'auto';
    const preferH264 = options.preferH264 === true;
    const preferHevc = !preferH264 && options.preferCodec === 'hevc';
    const avoidBytevc2 = options.avoidBytevc2 === true;
    if (!info) throw Object.assign(new Error('App 接口未返回本集片源模型'), { code: 'MISSING_MODEL' });
    const compatibleRows = Object.values(info?.video_list || {}).filter(item => item && (item.main_url || item.backup_url || Array.isArray(item.backup_url_list))).map(item => {
        const codec = str(item.codec_type || item.video_meta?.codec_type).toLowerCase();
        const isH264 = ['h264', 'avc', 'avc1'].includes(codec);
        const isHevc = ['hevc', 'h265', 'hvc1', 'hev1', 'bytevc1'].includes(codec);
        const codecRank = isH264 ? (preferHevc ? 1 : 0) : isHevc ? (preferHevc ? 0 : 1) : codec === 'bytevc2' ? 2 : 3;
        const quality = str(item.quality_desc || item.definition || item.video_meta?.definition || item.height || item.vheight);
        const meta = item.video_meta || {};
        const [width, height] = [[item.vwidth, item.vheight], [item.width, item.height], [meta.vwidth, meta.vheight], [meta.width, meta.height]]
            .map(pair => pair.map(Number)).find(pair => pair.every(value => Number.isFinite(value) && value > 0)) || [0, 0];
        const pixels = width && height ? Math.min(width, height) : Number(quality.match(/\d+/)?.[0] || 0);
        const defPixels = Number(quality.match(/(\d+)\s*p/i)?.[1] || 0);
        const bitrate = Number(item.bitrate || item.real_bitrate || meta.bitrate || meta.real_bitrate || 0) || 0;
        return { item, codec, codecRank, quality, pixels, defPixels, bitrate, width, height };
    }).filter(row => row.codecRank < (avoidBytevc2 ? 2 : 3) && (!minimumPixels || Math.min(row.width, row.height) >= minimumPixels)
        && (row.codecRank !== 2 || (row.width > 0 && row.height > 0 && typeof info.video_id === 'string'
            && info.video_id.trim() && Number.isFinite(Number(info.video_duration)) && Number(info.video_duration) > 0)));
    const rows = compatibleRows.filter(row => allowLowerQuality || meetsDownloadQuality(row, requestedQuality)).sort((a, b) => {
        if (requestedQuality === 'auto') {
            if ((a.codecRank === 2) !== (b.codecRank === 2)) return Number(a.codecRank === 2) - Number(b.codecRank === 2);
            return preferH264
                ? a.codecRank - b.codecRank || b.pixels - a.pixels || b.defPixels - a.defPixels || b.bitrate - a.bitrate
                : b.pixels - a.pixels || a.codecRank - b.codecRank || b.defPixels - a.defPixels || b.bitrate - a.bitrate;
        }
        const aMeets = meetsDownloadQuality(a, requestedQuality), bMeets = meetsDownloadQuality(b, requestedQuality);
        if (aMeets !== bMeets) return Number(bMeets) - Number(aMeets);
        const aPixels = Math.min(a.width, a.height), bPixels = Math.min(b.width, b.height);
        if (aMeets && (a.codecRank === 2) !== (b.codecRank === 2)) return Number(a.codecRank === 2) - Number(b.codecRank === 2);
        return (aMeets ? aPixels - bPixels : bPixels - aPixels) || a.codecRank - b.codecRank || b.defPixels - a.defPixels || b.bitrate - a.bitrate;
    });
    if (!rows.length) {
        const strictQuality = compatibleRows.length > 0 && requestedQuality !== 'auto' && !allowLowerQuality;
        throw Object.assign(new Error(strictQuality
            ? `本集暂无尺寸可确认且满足 ${requestedQuality} 的 H.264/HEVC 片源，未降级`
            : Object.values(info.video_list || {}).some(item => str(item?.codec_type || item?.video_meta?.codec_type).toLowerCase() === 'bytevc2')
                ? '本集仅提供播放器不支持的 ByteVC2 编码，当前无法播放或下载，请在官方 App 观看'
                : '本集暂未提供兼容的 H.264/HEVC 片源'), {
            code: strictQuality ? 'QUALITY_UNAVAILABLE' : 'NO_COMPATIBLE_SOURCE',
            ...(strictQuality ? { quality: requestedQuality } : {}),
        });
    }
    let lastError;
    let incompleteEncryptionMetadata = false;
    const variants = [];
    const seen = new Set();
    // Auto and allowLowerQuality mean "best available tier". Keep every compatible
    // encoding at the same highest resolution tier, and never mix lower tiers into
    // variants where media recovery could silently fall down to 360p.
    const bestPixels = rows[0].pixels;
    const selectedRows = (requestedQuality === 'auto' || allowLowerQuality)
        ? (bestPixels > 0 ? rows.filter(row => row.pixels === bestPixels) : rows.slice(0, 1))
        : rows;
    for (const selected of selectedRows) {
        try {
            const spade = selected.item.spade_a || selected.item.encrypt_info?.spade_a;
            const encrypt = selected.item.encrypt_info?.encrypt ?? selected.item.encrypt;
            if (requireEncryptionMetadata && !spade && ![false, 0, '0', 'false'].includes(encrypt)) {
                if (encrypt == null) incompleteEncryptionMetadata = true;
                throw Object.assign(new Error('本集片源缺少有效解密信息'), { code: 'INVALID_RESPONSE' });
            }
            const key = spade ? deriveContentKey(spade) : null;
            for (const candidate of [selected.item.main_url, selected.item.backup_url, selected.item.backup_url_1,
                ...(Array.isArray(selected.item.backup_url_list) ? selected.item.backup_url_list : [])]) {
                if (typeof candidate !== 'string' || !candidate) continue;
                try {
                    const media = info.key_seed
                        ? decryptSpadeUrl(candidate, Buffer.from(info.key_seed, 'base64'))
                        : cleanUrl(candidate);
                    const url = checkedUrl(media, ['qznovelvod.com', 'fqnovelvod.com', 'douyinvod.com']);
                    const contentKey = key ? key.toString('hex') : null;
                    const identity = `${url}:${contentKey || ''}`;
                    if (seen.has(identity)) continue;
                    seen.add(identity);
                    variants.push({ url, contentKey, codec: selected.codec === 'bytevc1' ? 'hevc' : selected.codec,
                        source: 'app', sourceProvider: options.sourceProvider || 'official', vid,
                        userAgent: inline ? PLAYBACK_UA : VIDEO_UA, quality: allowLowerQuality ? (selected.width && selected.height ? `${Math.min(selected.width, selected.height)}p` : '') : requestedQuality === 'auto' ? selected.quality : requestedQuality,
                        ...(selected.width > 0 && selected.height > 0 ? { width: selected.width, height: selected.height } : {}) });
                    if (selected.codec === 'bytevc2') Object.assign(variants[variants.length - 1], {
                        width: selected.width, height: selected.height, duration: Number(info.video_duration),
                    });
                } catch (error) { lastError = error; }
            }
        } catch (error) { lastError = error; }
    }
    if (variants.length) return { ...variants[0], variants };
    throw lastError?.code === 'SECURITY_BLOCKED' ? lastError
        : Object.assign(new Error('本集片源地址或密钥无法解析'), {
            code: 'INVALID_RESPONSE',
            ...(incompleteEncryptionMetadata ? {
                incompleteEncryptionMetadata: true,
                minimumPixels: Math.min(rows[0].width, rows[0].height),
            } : {}),
        });
}

const APP_DETAIL_EDGE_HOSTS = Object.freeze([
    'api5-normal-sinfonlineb.fqnovel.com',
    'api5-normal-sinfonlinea.fqnovel.com',
    'api5-normal-sinfonlinec.fqnovel.com',
    'api5-normal-hl.fqnovel.com',
    'api5-normal-lf.fqnovel.com',
    'api3-normal-hl.fqnovel.com',
    'api3-normal-lq.fqnovel.com',
]);

function videoDetailRequest(identity, seriesId, host = '', auth = 'player') {
    const cleanHost = str(host).toLowerCase();
    let apiUrl = VIDEO_DETAIL_API;
    if (cleanHost) {
        const parsed = new URL(VIDEO_DETAIL_API);
        parsed.hostname = cleanHost;
        apiUrl = checkedUrl(parsed.href, ['fqnovel.com', 'snssdk.com']);
    }
    const payload = JSON.stringify({
        series_id: String(seriesId),
        biz_param: {
            caller_scene: 'single_col',
            detail_page_version: 0,
            from_video_id: '',
            need_all_video_definition: false,
            need_mp4_align: false,
            source: 4,
            video_id_type: 1,
        },
    });
    const body = gzipSync(Buffer.from(payload));
    const fp = identityProfileParams(identity);
    return signedRoute(apiUrl, {
        aid: '8662', app_name: 'novelread', version_code: '74532', version_name: '7.4.5.32',
        update_version_code: '74532', manifest_version_code: '74532', os: 'android', ssmix: 'a',
        channel: 'update_64', device_platform: 'android', device_type: fp.device_type,
        device_brand: fp.device_brand, os_version: fp.os_version, os_api: fp.os_api, ac: 'wifi', language: 'zh',
        host_abi: 'arm64-v8a', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
    }, body, { auth, headers: { 'User-Agent': buildProfileUserAgent(identity, '74532') } });
}

function safeDetailCover(value) {
    return normalizeCoverUrl(str(value));
}

function detailContentType(value, fallback = '1004') {
    const normalized = String(value ?? '');
    return ['1001', '1004'].includes(normalized) ? normalized : fallback;
}

function detailBusinessCode(response) {
    const raw = response?.code ?? response?.Code ?? response?.BaseResp?.StatusCode ?? response?.base_resp?.StatusCode;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
}

const MAX_APP_DETAIL_ATTEMPTS = APP_DETAIL_EDGE_HOSTS.length;

function isRetryableAppDetailError(error) {
    const code = String(error?.code || '');
    if (code === 'EMPTY_RESPONSE' || code === 'ETIMEDOUT' || code === 'ECONNABORTED'
        || code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN'
        || code === 'ENOTFOUND' || code === 'EPIPE' || code === 'ERR_NETWORK') {
        return true;
    }
    if (/^HTTP_5\d\d$/.test(code)) return true;
    const status = Number(error?.status || error?.response?.status);
    return Number.isFinite(status) && status >= 500 && status <= 599;
}

async function fetchAppEpisodeList(seriesId, options = {}) {
    throwIfAborted(options.signal);
    const sid = String(seriesId || '');
    if (!/^\d{1,30}$/.test(sid)) throw Object.assign(new Error('红果剧集编号无效'), { code: 'INVALID_OPTIONS' });
    const deadline = Number(options.deadline) || (Date.now() + 9000);
    if (deadline <= Date.now()) throw Object.assign(new Error('App 详情请求超时'), { code: 'ETIMEDOUT' });
    const getIdentity = playbackDevice.getPlaybackDevice || playbackDevice.registerPlaybackDevice;
    const canRotateIdentity = typeof playbackDevice.resetPlaybackDevice === 'function';
    const maxAttempts = MAX_APP_DETAIL_ATTEMPTS;
    let response;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        throwIfAborted(options.signal);
        if (Date.now() >= deadline) throw Object.assign(new Error('App 详情请求超时'), { code: 'ETIMEDOUT' });
        const identity = await getIdentity(requestJson, { signal: options.signal });
        throwIfAborted(options.signal);
        const host = APP_DETAIL_EDGE_HOSTS[attempt % APP_DETAIL_EDGE_HOSTS.length];
        const auth = attempt < 4 ? 'player' : 'v5';
        const req = videoDetailRequest(identity, sid, host, auth);
        try {
            response = await requestJson(req.url, {
                method: 'POST',
                headers: req.headers,
                data: req.body,
                maxContentLength: 8 * 1024 * 1024,
                preserveLargeIntegerFields: ['series_id', 'vid'],
            }, deadline, options.signal);
        } catch (error) {
            throwIfAborted(options.signal);
            if (isRetryableAppDetailError(error) && attempt + 1 < maxAttempts && Date.now() < deadline) {
                if (error?.code === 'EMPTY_RESPONSE' && canRotateIdentity) playbackDevice.resetPlaybackDevice();
                continue;
            }
            throw error;
        }
        throwIfAborted(options.signal);
        const businessCode = detailBusinessCode(response);
        if (response && Number(response.code) === 0) break;
        if (businessCode === 110001 && canRotateIdentity && attempt + 1 < maxAttempts && Date.now() < deadline) {
            playbackDevice.resetPlaybackDevice();
            continue;
        }
        throw Object.assign(new Error('App 详情接口拒绝请求'), {
            code: 'BUSINESS_REJECTED',
            ...(businessCode != null ? { businessCode } : {}),
        });
    }
    const vd = response.data?.video_data;
    if (!vd || String(vd.series_id || '') !== sid) {
        throw Object.assign(new Error('App 详情返回的剧集与请求不一致'), { code: 'INVALID_RESPONSE' });
    }
    const rows = Array.isArray(vd.video_list) ? vd.video_list : [];
    if (!rows.length) throw Object.assign(new Error('App 详情分集列表为空'), { code: 'INVALID_RESPONSE' });
    const requestedType = detailContentType(options.content_type || options.contentType, '');
    const seriesType = detailContentType(vd.content_type, '');
    const seriesTitle = typeof vd.series_title === 'string' && vd.series_title ? vd.series_title : '未命名短剧';
    const seriesCover = safeDetailCover(vd.series_cover || vd.cover_url);
    const nonNegativeInt = value => {
        if (value === null || value === undefined || value === '') return null;
        const num = Number(value);
        return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null;
    };
    const episodes = rows.map((item, index) => {
        const vid = String(item?.vid || '');
        if (!/^\d{1,30}$/.test(vid) || (item?.series_id != null && String(item.series_id) !== sid)) {
            throw Object.assign(new Error('App 详情分集数据异常'), { code: 'INVALID_RESPONSE' });
        }
        const contentType = requestedType || detailContentType(item?.content_type, seriesType || '1004');
        const vidIndex = Number(item.vid_index);
        const epLikeCount = nonNegativeInt(item.digged_count ?? item.digg_count ?? item.like_count);
        const epCommentCount = nonNegativeInt(item.comment_count);
        return {
            vid,
            vid_index: Number.isSafeInteger(vidIndex) && vidIndex > 0 ? vidIndex : index + 1,
            title: typeof item.title === 'string' ? item.title : '',
            series_id: sid,
            series_title: seriesTitle,
            cover: safeDetailCover(item.cover_url || item.series_cover) || seriesCover,
            content_type: contentType,
            web_available: null,
            locked: item.disable_play === true,
            ...(epLikeCount !== null ? { like_count: epLikeCount } : {}),
            ...(epCommentCount !== null ? { comment_count: epCommentCount } : {}),
        };
    }).sort((a, b) => a.vid_index - b.vid_index);
    if (new Set(episodes.map(item => item.vid)).size !== episodes.length
        || new Set(episodes.map(item => item.vid_index)).size !== episodes.length
        || Number(vd.episode_cnt) > episodes.length) {
        throw Object.assign(new Error('App 详情分集列表不完整'), { code: 'INVALID_RESPONSE' });
    }
    const seriesDigg = nonNegativeInt(vd.digg_cnt ?? vd.series_like_count ?? vd.like_count);
    return {
        series_id: sid,
        series_title: seriesTitle,
        cover: seriesCover || (episodes[0] && episodes[0].cover) || '',
        description: typeof vd.series_intro === 'string' ? vd.series_intro : '',
        content_type: requestedType || seriesType || episodes[0]?.content_type || '1004',
        total: episodes.length,
        web_accessible_episodes: null,
        episodes,
        ...(seriesDigg !== null && seriesDigg > 0 ? { like_count: seriesDigg } : {}),
        source: 'app',
    };
}

const RACE_POLICY_ROUTES = new Set(['preload_current', 'video_tab', 'player_b', 'player_a', 'model_0', 'model_1', 'legacy']);
const DEFAULT_PLAYBACK_ROUTES = Object.freeze([
    Object.freeze({ id: 'preload_current', order: 10, auth: 'v5', enabled: true }),
    Object.freeze({ id: 'video_tab', order: 20, auth: 'player', enabled: true }),
    Object.freeze({ id: 'player_b', order: 30, auth: 'v5', enabled: true }),
    Object.freeze({ id: 'player_a', order: 40, auth: 'v5', enabled: true }),
    Object.freeze({ id: 'model_0', order: 50, auth: 'v5', enabled: true }),
    Object.freeze({ id: 'model_1', order: 60, auth: 'v5', enabled: true }),
    Object.freeze({ id: 'legacy', order: 70, auth: 'player', enabled: true }),
]);
function buildRaceRequest(kind, identity, vid, contentType = '1004', host = '', batchVids = null, policyOverride = null) {
    const policy = policyOverride || sourcePolicy.getPolicy();
    if (sourcePolicy.isCustomRouteId(kind)) {
        const customRoute = sourcePolicy.route(kind, policy);
        if (!customRoute) throw Object.assign(new Error(`自定义取源路由 ${kind} 不存在`), { code: 'INVALID_OPTIONS' });
        return upstreamProbe.buildCustomRouteRequest(customRoute, {
            identity,
            vid,
            contentType,
            batchVids,
            signedRoute,
            playbackDeviceParams: { ...PLAYBACK_DEVICE, ...identityProfileParams(identity) },
            defaultUserAgent: buildProfileUserAgent(identity, '74332'),
        });
    }
    const cleanHost = str(host).toLowerCase();
    const withHost = (baseUrl) => {
        if (!cleanHost) return baseUrl;
        const parsed = new URL(baseUrl);
        parsed.hostname = cleanHost;
        return checkedUrl(parsed.href, sourcePolicy.SAFE_HOSTS);
    };
    const routeId = RACE_POLICY_ROUTES.has(kind) ? kind : ({
        preload: 'preload_current', player: 'player_b', model: 'model_0', legacy: 'legacy',
    }[kind] || 'video_tab');
    const configured = sourcePolicy.route(routeId, policy) || {};
    const policyRoute = configured && policy.revision <= 1 && routeId === 'video_tab' && configured.auth === 'v5'
        ? { ...configured, auth: 'player' } : configured;
    const routeWith = (defaults) => {
        const route = { ...defaults, ...policyRoute };
        return { ...route, url: withHost(route.url || defaults.url) };
    };
    const vidList = Array.isArray(batchVids) && batchVids.length > 0
        ? [...new Set([String(vid), ...batchVids.map(v => String(v || '').trim()).filter(v => /^\d{1,30}$/.test(v))])].slice(0, 8)
        : [String(vid)];
    if (routeId === 'preload_current') {
        const route = routeWith({ auth: 'v5', url: PRELOAD_API });
        const payload = JSON.stringify(applyBodyOverrides({
            biz_param: { detail_page_version: 0, device_level: 2, disable_digg_stat: false,
                disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false,
                use_os_player: false, use_server_dns: false, video_platform: 1024 },
            mixed_video_id_map: { [contentType]: vidList },
            dr_scene: 'preload',
        }, route.body));
        const body = gzipSync(Buffer.from(payload));
        const fp = identityProfileParams(identity);
        return signedRoute(route.url, {
            aid: '8662', app_name: 'novelread', version_code: '74532', version_name: '7.4.5.32',
            update_version_code: '74532', manifest_version_code: '74532', os: 'android', ssmix: 'a',
            channel: 'update_64', device_platform: 'android', device_type: fp.device_type,
            device_brand: fp.device_brand, os_version: fp.os_version, os_api: fp.os_api, ac: 'wifi', language: 'zh',
            host_abi: 'arm64-v8a', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
        }, body, { ...route, headers: { 'user-agent': buildProfileUserAgent(identity, '74532'), ...(route.headers || {}) } });
    }
    if (routeId === 'video_tab') {
        const route = routeWith({ auth: 'player', url: VIDEO_TAB_API });
        const signed = signedRoute(route.url, {
            aid: '8662', app_name: 'novelread', version_code: '74332', version_name: '7.4.3.32',
            channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10',
            os_version: '12', update_version_code: '74332',
            iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
            video_id: String(vid), video_id_type: '0', device_level: '1',
            need_all_video_definition: '1', need_mp4_align: '0', use_os_player: '0',
            video_platform: '1024', source: '0', from_video_id: '',
        }, null, { ...route, headers: { 'user-agent': buildProfileUserAgent(identity, '74332'), ...(route.headers || {}) } }, {
            method: 'GET', userAgent: buildProfileUserAgent(identity, '74332'),
        });
        return { ...signed, body: null, method: 'GET' };
    }
    if (routeId.startsWith('model_')) {
        const route = routeWith({ auth: 'v5', url: MODEL_APIS[0] });
        const payload = JSON.stringify(applyBodyOverrides({
            biz_param: { detail_page_version: 0, device_level: 3, disable_digg_stat: false, from_video_id: '',
                need_all_video_definition: true, need_mp4_align: false, source: 9, use_os_player: false,
                use_server_dns: false, video_platform: 3 },
            content_type: Number(contentType),
            video_id: String(vid),
        }, route.body));
        const body = gzipSync(Buffer.from(payload));
        return signedRoute(route.url, {
            aid: '8662', app_name: 'novelread', version_code: '74332', version_name: '7.4.3.32',
            channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10', os_version: '12',
            update_version_code: '74332', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
        }, body, { ...route, headers: { 'user-agent': buildProfileUserAgent(identity, '74332'), ...(route.headers || {}) } });
    }
    if (routeId === 'legacy') {
        const route = routeWith({ auth: 'player', url: VIDEO_API });
        const payload = JSON.stringify(applyBodyOverrides({
            biz_param: { detail_page_version: 0, device_level: 1, disable_digg_stat: false, disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
            mixed_video_id_map: { [contentType]: vidList },
            dr_scene: 'player',
        }, route.body));
        const body = gzipSync(Buffer.from(payload));
        const fp = identityProfileParams(identity);
        return signedRoute(route.url, {
            ...PLAYBACK_DEVICE, ...fp, iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
        }, body, { ...route, headers: { 'user-agent': buildProfileUserAgent(identity, '74332'), ...(route.headers || {}) } }, {
            userAgent: buildProfileUserAgent(identity, '74332'),
        });
    }
    const route = routeWith({ auth: 'v5', url: PLAYER_API });
    const payload = JSON.stringify(applyBodyOverrides({
        biz_param: { detail_page_version: 0, device_level: 1, disable_digg_stat: false, disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
        mixed_video_id_map: { [contentType]: vidList },
        dr_scene: 'player',
    }, route.body));
    const body = gzipSync(Buffer.from(payload));
    return signedRoute(route.url, {
        aid: '8662', app_name: 'novelread', version_code: '74332', version_name: '7.4.3.32',
        channel: 'vivo_8662_64', device_platform: 'android', device_type: 'PGT-AN10', os_version: '12',
        update_version_code: '74332', iid: identity.iid, cdid: identity.cdid, device_id: identity.device_id,
    }, body, { ...route, headers: { 'user-agent': buildProfileUserAgent(identity, '74332'), ...(route.headers || {}) } });
}

async function resolveAppPlayModel(model, vid, options = {}, deadline = Date.now() + 10000, signal) {
    const inline = model.video_list && typeof model.video_list === 'object' && Object.keys(model.video_list).length > 0;
    const readFallback = async ({ codec = '', forceCodec = '' } = {}) => {
        let fallback = parseFallback(model.fallback_api);
        if (!fallback) throw Object.assign(new Error('App 接口未返回本集片源地址'), { code: 'MISSING_MODEL' });
        if (codec) {
            const target = new URL(fallback);
            target.searchParams.set('codec_type', codec);
            if (forceCodec) target.searchParams.set('force_codec', forceCodec);
            fallback = target.href;
        }
        const outer = await requestJson(fallback, { headers: { 'User-Agent': VIDEO_UA } }, deadline, signal);
        throwIfAborted(signal);
        if ([outer, outer.video_info].some(value => Number(value?.Code || value?.code || 0) !== 0)) {
            throw Object.assign(new Error('App 接口暂未提供本集播放信息'), { code: 'BUSINESS_REJECTED' });
        }
        return outer?.video_info?.data;
    };
    const codecAttempts = options.preferH264 === true
        ? [{ codec: '0', forceCodec: 'h264' }, { codec: '1' }]
        : [{ codec: '1' }, { codec: '0', forceCodec: 'h264' }];
    const validateAgainst = (expectedVideoId, expectedDuration) => info => {
        const fallbackDuration = Number(info?.video_duration);
        if (info?.video_id !== expectedVideoId || !Number.isFinite(fallbackDuration) || fallbackDuration <= 0
            || Math.abs(fallbackDuration - expectedDuration) > 0.5) {
            throw Object.assign(new Error('备用片源编号或完整时长无法确认，已停止取址'), { code: 'INVALID_RESPONSE' });
        }
        return info;
    };
    const swapBytevc2ViaFallback = async (current, validator, parseOptions, minimumPixels = 0) => {
        if (current.codec !== 'bytevc2' || !model.fallback_api) return current;
        const currentPixels = Math.min(Number(current.width) || 0, Number(current.height) || 0);
        for (const attempt of codecAttempts) {
            try {
                const raw = await readFallback(attempt);
                throwIfAborted(signal);
                const info = validator ? validator(raw) : raw;
                const alt = parseAppPlayModel(info, vid, parseOptions, false, minimumPixels > 0, minimumPixels);
                const altPixels = Math.min(Number(alt.width) || 0, Number(alt.height) || 0);
                if (alt.codec !== 'bytevc2' && altPixels >= currentPixels) return alt;
            } catch (fallbackError) {
                throwIfAborted(signal);
            }
        }
        return current;
    };
    if (!inline) {
        const info = await readFallback();
        throwIfAborted(signal);
        const parsed = parseAppPlayModel(info, vid, options, false);
        const fallbackDuration = Number(info?.video_duration);
        const validator = typeof info?.video_id === 'string' && info.video_id.trim()
            && Number.isFinite(fallbackDuration) && fallbackDuration > 0
            ? validateAgainst(info.video_id, fallbackDuration)
            : null;
        return swapBytevc2ViaFallback(parsed, validator, options);
    }
    const duration = Number(model.video_duration);
    const canUseFallback = typeof model.video_id === 'string' && Boolean(model.video_id.trim())
        && Number.isFinite(duration) && duration > 0 && Boolean(model.fallback_api);
    const validateFallback = validateAgainst(model.video_id, duration);
    try {
        const parsed = parseAppPlayModel(model, vid, options, true);
        const requestedQuality = normalizeDownloadQuality(options.quality);
        const targetQuality = requestedQuality === 'auto'
            ? (options.preferH264 === true ? '' : '1080p')
            : (options.allowLowerQuality === true ? requestedQuality : '');
        const needQualityUpgrade = Boolean(targetQuality && !meetsDownloadQuality(parsed, targetQuality));
        const needCodecSwap = parsed.codec === 'bytevc2';
        if ((needQualityUpgrade || needCodecSwap) && canUseFallback) {
            const inlinePixels = Math.min(Number(parsed.width) || 0, Number(parsed.height) || 0);
            const upgradeQuality = targetQuality || (requestedQuality === 'auto' ? 'auto' : requestedQuality);
            const upgradeOptions = {
                ...options,
                quality: upgradeQuality,
                allowLowerQuality: needQualityUpgrade ? true : options.allowLowerQuality === true,
            };
            let bestUpgraded = null;
            let bestPixels = inlinePixels;
            let bestIsBytevc2 = parsed.codec === 'bytevc2';
            for (const attempt of codecAttempts) {
                try {
                    const info = validateFallback(await readFallback(attempt));
                    throwIfAborted(signal);
                    const upgraded = parseAppPlayModel(info, vid, upgradeOptions, false);
                    const upgradedPixels = Math.min(Number(upgraded.width) || 0, Number(upgraded.height) || 0);
                    const upgradedIsBytevc2 = upgraded.codec === 'bytevc2';
                    if (!upgradedIsBytevc2 && (!targetQuality || meetsDownloadQuality(upgraded, targetQuality))
                        && upgradedPixels >= bestPixels) {
                        return upgraded;
                    }
                    if (upgradedPixels > bestPixels || (upgradedPixels === bestPixels && bestIsBytevc2 && !upgradedIsBytevc2)) {
                        bestUpgraded = upgraded;
                        bestPixels = upgradedPixels;
                        bestIsBytevc2 = upgradedIsBytevc2;
                    }
                } catch (fallbackError) {
                    throwIfAborted(signal);
                }
            }
            if (bestUpgraded) return bestUpgraded;
        }
        return parsed;
    } catch (error) {
        const codecFallback = ['NO_COMPATIBLE_SOURCE', 'QUALITY_UNAVAILABLE'].includes(error.code);
        if ((error.incompleteEncryptionMetadata ? !error.minimumPixels : !codecFallback) || !canUseFallback) throw error;
        if (error.incompleteEncryptionMetadata) {
            const info = validateFallback(await readFallback());
            throwIfAborted(signal);
            const recovered = parseAppPlayModel(info, vid, options, false, true, error.minimumPixels);
            return swapBytevc2ViaFallback(recovered, validateFallback, options, error.minimumPixels);
        }
        let lastError = error;
        let bestFallback = null;
        for (const attempt of codecAttempts) {
            try {
                const info = validateFallback(await readFallback(attempt));
                throwIfAborted(signal);
                const parsed = parseAppPlayModel(info, vid, options, false);
                if (parsed.codec !== 'bytevc2') return parsed;
                bestFallback ||= parsed;
            } catch (fallbackError) {
                throwIfAborted(signal);
                lastError = fallbackError;
            }
        }
        if (bestFallback) return bestFallback;
        throw lastError;
    }
}

async function probePolicyRoutes(vid, candidatePolicy = null, options = {}) {
    const episodeVid = String(vid || '').trim();
    if (!/^\d{1,30}$/.test(episodeVid)) {
        throw Object.assign(new Error('沙盒试播分集编号无效'), { code: 'INVALID_OPTIONS' });
    }
    const normalizedPolicy = candidatePolicy
        ? sourcePolicy.normalizePolicy({
            revision: Math.max(2, Number(candidatePolicy.revision) || 2),
            routes: candidatePolicy.routes,
        })
        : sourcePolicy.getPolicy();
    const contentType = String(options.contentType || '1004');
    const probeAll = options.probeAll === true;
    const perRouteTimeoutMs = Math.max(2000, Math.min(12000, Number(options.perRouteTimeoutMs) || 6000));
    const totalTimeoutMs = Math.max(perRouteTimeoutMs, Math.min(30000, Number(options.totalTimeoutMs) || (probeAll ? 18000 : 14000)));
    const customRequestInjected = typeof options.request === 'function';
    const reqFn = customRequestInjected ? options.request : requestJson;
    const resolveModelFn = typeof options.resolveModel === 'function' ? options.resolveModel : resolveAppPlayModel;
    const shouldVerifyStream = options.verifyStream === true
        || typeof options.verifyStream === 'function'
        || (options.verifyStream !== false && !customRequestInjected);
    const verifyStreamFn = typeof options.verifyStream === 'function'
        ? options.verifyStream
        : upstreamProbe.verifyPlayableStreamUrl;
    const overallStart = Date.now();
    const overallDeadline = overallStart + totalTimeoutMs;
    const overallBudget = boundedSignal(options.signal, totalTimeoutMs);
    const { signal } = overallBudget;
    try {
        const defaults = DEFAULT_PLAYBACK_ROUTES.map(item => ({ ...item }));
        const activeRoutes = sourcePolicy.applyRoutes(defaults, normalizedPolicy);
        const activeIds = new Set(activeRoutes.map(item => item.id));
        const getIdentity = typeof options.getIdentity === 'function'
            ? options.getIdentity
            : (playbackDevice.getPlaybackDevice || playbackDevice.registerPlaybackDevice);
        let identity = options.identity || null;
        let identityFailed = null;
        const ensureIdentity = async (sig) => {
            if (identity) return identity;
            if (identityFailed) throw identityFailed;
            try {
                identity = await getIdentity(reqFn, { signal: sig });
                return identity;
            } catch (err) {
                identityFailed = err;
                throw err;
            }
        };
        throwIfAborted(signal);
        const routeResults = [];
        let matched = null;

        for (const routeCandidate of activeRoutes) {
            throwIfAborted(signal);
            const remaining = overallDeadline - Date.now();
            if (remaining < 600) break;
            const routeStart = Date.now();
            const routeDeadline = Math.min(overallDeadline, routeStart + Math.min(perRouteTimeoutMs, remaining));
            const routeBudget = boundedSignal(signal, Math.max(500, routeDeadline - routeStart));
            try {
                const routeNeedsIdentity = !sourcePolicy.isCustomRouteId(routeCandidate.id) || routeCandidate.auth !== 'none';
                const routeIdentity = routeNeedsIdentity ? await ensureIdentity(routeBudget.signal) : null;
                const req = buildRaceRequest(routeCandidate.id, routeIdentity, episodeVid, contentType, '', null, normalizedPolicy);
                const usePublicFetcher = req.allowPublicHost && !customRequestInjected;
                const response = usePublicFetcher
                    ? await upstreamProbe.requestPublicJson(req.url, {
                        method: req.method,
                        headers: req.headers,
                        data: req.body,
                    }, routeDeadline, routeBudget.signal)
                    : await reqFn(req.url, {
                        method: req.method,
                        headers: req.headers,
                        data: req.body,
                    }, routeDeadline, routeBudget.signal);
                throwIfAborted(routeBudget.signal);

                const routeCfg = sourcePolicy.route(routeCandidate.id, normalizedPolicy) || routeCandidate;
                const parsed = await upstreamProbe.extractPlayResultFromResponse(response, {
                    vid: episodeVid,
                    contentType,
                    routeCfg,
                    options: { quality: 'auto' },
                    deadline: routeDeadline,
                    signal: routeBudget.signal,
                    resolveModelFn,
                });
                const shortSide = parsed?.width && parsed?.height ? Math.min(Number(parsed.width), Number(parsed.height)) : 0;
                const quality = parsed?.quality || (shortSide > 0 ? `${shortSide}p` : '');

                let streamCheck = null;
                if (parsed?.url && shouldVerifyStream) {
                    const streamHeaders = {
                        ...(parsed.headers || {}),
                        ...(parsed.userAgent ? { 'user-agent': parsed.userAgent } : {}),
                        ...(parsed.referer ? { referer: parsed.referer } : {}),
                    };
                    streamCheck = await verifyStreamFn(parsed.url, {
                        headers: streamHeaders,
                        timeoutMs: Math.min(6000, Math.max(1800, overallDeadline - Date.now())),
                        signal: routeBudget.signal,
                    });
                }

                const streamOk = !shouldVerifyStream || Boolean(streamCheck?.ok);
                const isOk = Boolean(parsed?.url) && streamOk;
                const resultRow = {
                    id: routeCandidate.id,
                    enabled: true,
                    auth: routeCandidate.auth,
                    order: routeCandidate.order,
                    ok: isOk,
                    elapsedMs: Date.now() - routeStart,
                    status: 200,
                    code: !parsed?.url ? 'MISSING_URL' : (streamOk ? 'OK' : 'STREAM_UNPLAYABLE'),
                    quality,
                    codec: parsed?.codec || '',
                    ...(streamCheck ? {
                        streamVerified: Boolean(streamCheck.ok),
                        streamStatus: Number(streamCheck.status || 0),
                        streamBytes: Number(streamCheck.bytes || 0),
                    } : {}),
                    ...(!streamOk && streamCheck?.error ? { error: streamCheck.error } : {}),
                };
                routeResults.push(resultRow);
                if (resultRow.ok && !matched) {
                    matched = resultRow;
                    if (!probeAll) break;
                }
            } catch (error) {
                throwIfAborted(signal);
                routeResults.push({
                    id: routeCandidate.id,
                    enabled: true,
                    auth: routeCandidate.auth,
                    order: routeCandidate.order,
                    ok: false,
                    elapsedMs: Date.now() - routeStart,
                    code: String(error?.code || 'REQUEST_FAILED'),
                    status: Number(error?.status || error?.response?.status || 0) || 0,
                    businessCode: Number(error?.businessCode || 0) || 0,
                    error: String(error?.message || '探测失败').slice(0, 160),
                });
            } finally {
                routeBudget.dispose();
            }
        }

        if (probeAll) {
            for (const item of DEFAULT_PLAYBACK_ROUTES) {
                if (activeIds.has(item.id)) continue;
                const configured = sourcePolicy.route(item.id, normalizedPolicy);
                routeResults.push({
                    id: item.id,
                    enabled: false,
                    auth: configured?.auth || item.auth,
                    order: configured?.order ?? item.order,
                    ok: false,
                    skipped: true,
                    elapsedMs: 0,
                    code: 'DISABLED',
                });
            }
        }

        return {
            ok: Boolean(matched),
            matchedRoute: matched?.id || '',
            quality: matched?.quality || '',
            codec: matched?.codec || '',
            elapsedMs: Date.now() - overallStart,
            ...(matched?.streamVerified !== undefined ? {
                streamVerified: matched.streamVerified,
                streamStatus: matched.streamStatus || 0,
                streamBytes: matched.streamBytes || 0,
            } : {}),
            routeResults,
            ...(matched ? {} : { error: routeResults.find(r => r.error)?.error || '候选策略未取得可播放视频流' }),
        };
    } finally {
        overallBudget.dispose();
    }
}

async function probeUpstreamRequest(spec = {}, options = {}) {
    return upstreamProbe.probeUpstreamRequest(spec, {
        getIdentity: options.getIdentity || (async ({ signal }) => {
            const getId = playbackDevice.getPlaybackDevice || playbackDevice.registerPlaybackDevice;
            return getId(requestJson, { signal });
        }),
        signedRoute,
        playbackDeviceParams: PLAYBACK_DEVICE,
        defaultUserAgent: PLAYBACK_UA,
        ...options,
    });
}

module.exports = { canTrySingleEpisode, fetchSingleEpisodeModel, fetchAppPlayUrl, fetchAppEpisodeList, buildRaceRequest, probePolicyRoutes, probeUpstreamRequest, verifyPlayableStreamUrl: upstreamProbe.verifyPlayableStreamUrl, DEFAULT_PLAYBACK_ROUTES, resolveAppPlayModel, resetPlaybackState, jsonBody, signedSearchRequest, signedMetadataRequest, signedAccountRequest, signedV5ReadRequest, signedPassportRequest, normalizeStoreRegion, extractCookieStoreRegion, PASSPORT_HOSTS, parseSearchInteger, preserveLargeJsonIntegers, requestJson, SEARCH_API, SEARCH_UA };
