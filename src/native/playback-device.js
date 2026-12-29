// SPDX-License-Identifier: GPL-3.0-only
// ttEncrypt and registration fields adapted from tsukiyo-zero/hongguoTV,
// commit 388931852ddc614db8b00775a3dc54c5ede6307f,
// kotlin-tv/core/src/main/kotlin/com/hongguotv/core/DeviceRegister.kt
// (itself adapted from charlie901208/HGTV feat/phone-login, GPL-3.0-only).
// Changes: fixed anonymous phone profile; process-only identity; no cookies or tokens.
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { abortError, throwIfAborted, boundedSignal, networkFailure, withAbort, createAbortController } = require('./request-signal');

const REGISTER_PATH = '/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1';
const REGISTER_HOSTS = Object.freeze([
    'log5-applog-lf.fqnovel.com',
    'log5-applog-lq.fqnovel.com',
    'log5-applog-hl.fqnovel.com',
    'log3-applog-lf.fqnovel.com',
    'log.snssdk.com',
]);
const REGISTER_URL = `https://${REGISTER_HOSTS[0]}${REGISTER_PATH}`;
const KDF_SALT = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex');

const DEVICE_PROFILES = Object.freeze([
    Object.freeze({
        id: 'redmi-25053rt47c',
        device_model: '25053RT47C',
        device_brand: 'Redmi',
        device_manufacturer: 'Redmi',
        os_version: '16',
        os_api: 36,
        density_dpi: 520,
        resolution: '1280x2772',
        rom: 'eng.root.20231116.160340',
        rom_version: 'W528JS release-keys',
        build_id: 'BP2A.250605.031.A3',
    }),
    Object.freeze({
        id: 'xiaomi-24117rk2cc',
        device_model: '24117RK2CC',
        device_brand: 'Xiaomi',
        device_manufacturer: 'Xiaomi',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1440x3200',
        rom: 'V816.0.12.0.VOKCNXM',
        rom_version: 'AQ3A.240829.003 release-keys',
        build_id: 'AQ3A.240829.003',
    }),
    Object.freeze({
        id: 'oppo-pkb110',
        device_model: 'PKB110',
        device_brand: 'OPPO',
        device_manufacturer: 'OPPO',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1264x2780',
        rom: 'PKB110_15.0.0.401',
        rom_version: 'AP3A.240617.008 release-keys',
        build_id: 'AP3A.240617.008',
    }),
    Object.freeze({
        id: 'vivo-v2405a',
        device_model: 'V2405A',
        device_brand: 'vivo',
        device_manufacturer: 'vivo',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1260x2800',
        rom: 'PD2405_A_15.0.9.5',
        rom_version: 'AP3A.240905.015 release-keys',
        build_id: 'AP3A.240905.015',
    }),
    Object.freeze({
        id: 'honor-ptp-an10',
        device_model: 'PTP-AN10',
        device_brand: 'HONOR',
        device_manufacturer: 'HONOR',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1280x2800',
        rom: 'MagicOS 9.0.0.145',
        rom_version: 'HONORPTP-AN10 release-keys',
        build_id: 'HONORPTP-AN10',
    }),
    Object.freeze({
        id: 'oneplus-pjz110',
        device_model: 'PJZ110',
        device_brand: 'OnePlus',
        device_manufacturer: 'OnePlus',
        os_version: '15',
        os_api: 35,
        density_dpi: 560,
        resolution: '1440x3168',
        rom: 'PJZ110_15.0.0.305',
        rom_version: 'AP3A.240617.008 release-keys',
        build_id: 'AP3A.240617.008',
    }),
    Object.freeze({
        id: 'redmi-24122rmc7c',
        device_model: '24122RMC7C',
        device_brand: 'Redmi',
        device_manufacturer: 'Xiaomi',
        os_version: '15',
        os_api: 35,
        density_dpi: 520,
        resolution: '1440x3200',
        rom: 'OS2.0.10.0.VOMCNXM',
        rom_version: 'AQ3A.240829.003 release-keys',
        build_id: 'AQ3A.240829.003',
    }),
    Object.freeze({
        id: 'redmi-24129rt7cc',
        device_model: '24129RT7CC',
        device_brand: 'Redmi',
        device_manufacturer: 'Xiaomi',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1220x2712',
        rom: 'OS2.0.8.0.VOJCNXM',
        rom_version: 'AQ3A.240829.003 release-keys',
        build_id: 'AQ3A.240829.003',
    }),
    Object.freeze({
        id: 'xiaomi-2410dpn6cc',
        device_model: '2410DPN6CC',
        device_brand: 'Xiaomi',
        device_manufacturer: 'Xiaomi',
        os_version: '15',
        os_api: 35,
        density_dpi: 560,
        resolution: '1440x3200',
        rom: 'OS2.0.14.0.VOACNXM',
        rom_version: 'AQ3A.240812.002 release-keys',
        build_id: 'AQ3A.240812.002',
    }),
    Object.freeze({
        id: 'xiaomi-24031pn0dc',
        device_model: '24031PN0DC',
        device_brand: 'Xiaomi',
        device_manufacturer: 'Xiaomi',
        os_version: '15',
        os_api: 35,
        density_dpi: 560,
        resolution: '1440x3200',
        rom: 'OS2.0.6.0.VNACNXM',
        rom_version: 'AP3A.240905.015 release-keys',
        build_id: 'AP3A.240905.015',
    }),
    Object.freeze({
        id: 'xiaomi-24053py09c',
        device_model: '24053PY09C',
        device_brand: 'Xiaomi',
        device_manufacturer: 'Xiaomi',
        os_version: '14',
        os_api: 34,
        density_dpi: 480,
        resolution: '1236x2750',
        rom: 'V816.0.9.0.UNJCNXM',
        rom_version: 'UKQ1.231003.002 release-keys',
        build_id: 'UKQ1.231003.002',
    }),
    Object.freeze({
        id: 'oppo-pkc110',
        device_model: 'PKC110',
        device_brand: 'OPPO',
        device_manufacturer: 'OPPO',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1264x2780',
        rom: 'PKC110_15.0.0.412',
        rom_version: 'AP3A.240617.008 release-keys',
        build_id: 'AP3A.240617.008',
    }),
    Object.freeze({
        id: 'oppo-pkm110',
        device_model: 'PKM110',
        device_brand: 'OPPO',
        device_manufacturer: 'OPPO',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1272x2800',
        rom: 'PKM110_15.0.0.308',
        rom_version: 'AP3A.240617.008 release-keys',
        build_id: 'AP3A.240617.008',
    }),
    Object.freeze({
        id: 'oneplus-pkg110',
        device_model: 'PKG110',
        device_brand: 'OnePlus',
        device_manufacturer: 'OnePlus',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1264x2780',
        rom: 'PKG110_15.0.0.402',
        rom_version: 'AP3A.240617.008 release-keys',
        build_id: 'AP3A.240617.008',
    }),
    Object.freeze({
        id: 'realme-rmx5010',
        device_model: 'RMX5010',
        device_brand: 'realme',
        device_manufacturer: 'realme',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1264x2780',
        rom: 'RMX5010_15.0.0.320',
        rom_version: 'AP3A.240617.008 release-keys',
        build_id: 'AP3A.240617.008',
    }),
    Object.freeze({
        id: 'realme-rmx3850',
        device_model: 'RMX3850',
        device_brand: 'realme',
        device_manufacturer: 'realme',
        os_version: '14',
        os_api: 34,
        density_dpi: 480,
        resolution: '1264x2780',
        rom: 'RMX3850_14.1.0.510',
        rom_version: 'UKQ1.230924.001 release-keys',
        build_id: 'UKQ1.230924.001',
    }),
    Object.freeze({
        id: 'vivo-v2408a',
        device_model: 'V2408A',
        device_brand: 'vivo',
        device_manufacturer: 'vivo',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1260x2800',
        rom: 'PD2408_A_15.0.10.2',
        rom_version: 'AP3A.240905.015 release-keys',
        build_id: 'AP3A.240905.015',
    }),
    Object.freeze({
        id: 'vivo-v2430a',
        device_model: 'V2430A',
        device_brand: 'vivo',
        device_manufacturer: 'vivo',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1260x2800',
        rom: 'PD2430_A_15.0.7.4',
        rom_version: 'AP3A.240905.015 release-keys',
        build_id: 'AP3A.240905.015',
    }),
    Object.freeze({
        id: 'iqoo-v2409a',
        device_model: 'V2409A',
        device_brand: 'iQOO',
        device_manufacturer: 'vivo',
        os_version: '15',
        os_api: 35,
        density_dpi: 560,
        resolution: '1440x3168',
        rom: 'PD2409_A_15.0.11.6',
        rom_version: 'AP3A.240905.015 release-keys',
        build_id: 'AP3A.240905.015',
    }),
    Object.freeze({
        id: 'iqoo-v2425a',
        device_model: 'V2425A',
        device_brand: 'iQOO',
        device_manufacturer: 'vivo',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1260x2800',
        rom: 'PD2425_A_15.0.8.3',
        rom_version: 'AP3A.240905.015 release-keys',
        build_id: 'AP3A.240905.015',
    }),
    Object.freeze({
        id: 'honor-bvl-an16',
        device_model: 'BVL-AN16',
        device_brand: 'HONOR',
        device_manufacturer: 'HONOR',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1280x2800',
        rom: 'MagicOS 9.0.0.152',
        rom_version: 'HONORBVL-AN16 release-keys',
        build_id: 'HONORBVL-AN16',
    }),
    Object.freeze({
        id: 'honor-amp-an00',
        device_model: 'AMP-AN00',
        device_brand: 'HONOR',
        device_manufacturer: 'HONOR',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1224x2700',
        rom: 'MagicOS 9.0.0.130',
        rom_version: 'HONORAMP-AN00 release-keys',
        build_id: 'HONORAMP-AN00',
    }),
    Object.freeze({
        id: 'samsung-sm-s9280',
        device_model: 'SM-S9280',
        device_brand: 'samsung',
        device_manufacturer: 'samsung',
        os_version: '14',
        os_api: 34,
        density_dpi: 560,
        resolution: '1440x3120',
        rom: 'S9280ZCU4AXJ4',
        rom_version: 'UP1A.231005.007 release-keys',
        build_id: 'UP1A.231005.007',
    }),
    Object.freeze({
        id: 'meizu-m481q',
        device_model: 'M481Q',
        device_brand: 'meizu',
        device_manufacturer: 'meizu',
        os_version: '14',
        os_api: 34,
        density_dpi: 520,
        resolution: '1368x3192',
        rom: 'Flyme 11.0.2.0A',
        rom_version: 'UKQ1.231003.002 release-keys',
        build_id: 'UKQ1.231003.002',
    }),
    Object.freeze({
        id: 'nubia-nx733j',
        device_model: 'NX733J',
        device_brand: 'nubia',
        device_manufacturer: 'ZTE',
        os_version: '15',
        os_api: 35,
        density_dpi: 480,
        resolution: '1216x2688',
        rom: 'MyOS15.0.6_NX733J',
        rom_version: 'AQ3A.240812.002 release-keys',
        build_id: 'AQ3A.240812.002',
    }),
    Object.freeze({
        id: 'motorola-xt2401-2',
        device_model: 'XT2401-2',
        device_brand: 'motorola',
        device_manufacturer: 'motorola',
        os_version: '14',
        os_api: 34,
        density_dpi: 480,
        resolution: '1220x2712',
        rom: 'U1UV34.33-42-5',
        rom_version: 'U1UV34.33-42-5 release-keys',
        build_id: 'U1UV34.33-42-5',
    }),
]);

let profileCursor = 0;
let registerHostCursor = 0;
const identityProfiles = new WeakMap();
let registration;
let registrationState = null;
let retryAfter = 0;
let registrationRetryAfter = 0;
let lastRegistrationFailure;
let lastNetworkFailure;

function getCurrentDeviceProfile() {
    return DEVICE_PROFILES[profileCursor % DEVICE_PROFILES.length];
}

function getDeviceProfileForIdentity(identity) {
    if (identity && typeof identity === 'object' && identityProfiles.has(identity)) {
        return identityProfiles.get(identity);
    }
    return getCurrentDeviceProfile();
}

function rotateDeviceProfile() {
    profileCursor = (profileCursor + 1) % DEVICE_PROFILES.length;
    return getCurrentDeviceProfile();
}

function responseId(response, name) {
    const preferred = response?.[`${name}_str`];
    const value = preferred === undefined || preferred === null || preferred === '' ? response?.[name] : preferred;
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
    return typeof value === 'string' && /^\d{1,30}$/.test(value) && /[1-9]/.test(value) ? value : '';
}

async function registerPlaybackDevice(requestJson, { signal, profile = null, rotate = false } = {}) {
    throwIfAborted(signal);
    if (Date.now() < registrationRetryAfter) throw Object.assign(new Error('匿名播放设备注册失败，请检查网络，10 秒后重试'), {
        code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: lastRegistrationFailure,
        ...(lastNetworkFailure ? { networkFailure: lastNetworkFailure } : {}),
    });
    const activeProfile = profile || (rotate ? rotateDeviceProfile() : getCurrentDeviceProfile());
    const requestDeadline = Date.now() + 8000;
    const request = boundedSignal(signal, 8000);
    try {
            throwIfAborted(request.signal);
            const now = Date.now();
            const cdid = crypto.randomUUID();
            const header = {
                display_name: '红果免费短剧', update_version_code: 73932, manifest_version_code: 73932,
                app_version_minor: '7.3.9.32', aid: 8662, channel: 'update_64', package: 'com.phoenix.read',
                app_version: '7.3.9.32', version_code: 73932, sdk_version: '3.7.0-rc.34-fanqie-xiaoshuo',
                sdk_target_version: 29, git_hash: '3a88f4e', os: 'Android',
                os_version: activeProfile.os_version, os_api: activeProfile.os_api,
                device_model: activeProfile.device_model,
                device_brand: activeProfile.device_brand,
                device_manufacturer: activeProfile.device_manufacturer,
                cpu_abi: 'arm64-v8a', release_build: 'b5e187f',
                density_dpi: activeProfile.density_dpi, display_density: 'mdpi',
                resolution: activeProfile.resolution, language: 'zh', timezone: 8, access: 'wifi', not_request_sender: 0,
                carrier: 'CHINA MOBILE', mcc_mnc: '46000',
                rom: activeProfile.rom,
                rom_version: activeProfile.rom_version, cdid,
                sig_hash: '56a962410c494bbaf0b58dba20cae56f', openudid: crypto.randomBytes(8).toString('hex'),
                clientudid: crypto.randomUUID(), ipv6_list: [], region: 'CN', tz_name: 'Asia/Shanghai',
                tz_offset: 28800, sim_region: 'cn', sim_serial_number: [], oaid_may_support: false,
                req_id: crypto.randomUUID(), device_platform: 'android',
                custom: { account_region_src: 'fallback', account_region: 'cn', host_bit: 64, dragon_device_type: 'phone' }, pre_installed_channel: '',
                apk_first_install_time: now, is_system_app: 0, sdk_flavor: 'china', guest_mode: 0,
            };
            const compressed = gzipSync(Buffer.from(JSON.stringify({ magic_tag: 'ss_app_log', header, _gen_time: now })));
            const random = crypto.randomBytes(32);
            const derived = crypto.createHash('sha512').update(Buffer.concat([
                crypto.createHash('sha512').update(random).digest(), KDF_SALT,
            ])).digest();
            const cipher = crypto.createCipheriv('aes-128-cbc', derived.subarray(0, 16), derived.subarray(16, 32));
            const plaintext = Buffer.concat([crypto.createHash('sha512').update(compressed).digest(), compressed]);
            const data = Buffer.concat([Buffer.from('746305100000', 'hex'), random, cipher.update(plaintext), cipher.final()]);
            const requestHeaders = {
                'User-Agent': `com.phoenix.read/72232 (Linux; U; Android ${activeProfile.os_version}; zh_CN; ${activeProfile.device_model}; Build/${activeProfile.build_id})`,
                Accept: 'application/json', 'Content-Type': 'application/octet-stream;tt-data=a',
                'log-encode-type': 'gzip', 'x-ss-dp': '8662', 'x-ss-req-ticket': String(now),
                'x-vc-bdturing-sdk-version': '4.0.3.cn', lc: '101', 'sdk-version': '2',
                'passport-sdk-version': '5051452', 'x-neptune': '-8|50:51:59:30:40:47:49:39',
                'x-ss-stub': crypto.createHash('md5').update(data).digest('hex').toUpperCase(),
            };
            const isRetryableHostFailure = (err) => {
                if (!err || request.signal.aborted || err.code === 'ERR_CANCELED') return false;
                if (['ECONNABORTED', 'ETIMEDOUT'].includes(err.code)) return true;
                const status = Number(err.status);
                if (status === 403 || (status >= 500 && status <= 599)) return true;
                return Boolean(networkFailure(err.code)) || err.code === 'ERR_NETWORK';
            };
            let response;
            let lastHostError;
            for (let offset = 0; offset < REGISTER_HOSTS.length; offset += 1) {
                throwIfAborted(request.signal);
                const remaining = requestDeadline - Date.now();
                if (remaining <= 0) {
                    throw Object.assign(new Error('Host registration timed out'), { code: 'ETIMEDOUT' });
                }
                const hostIndex = (registerHostCursor + offset) % REGISTER_HOSTS.length;
                const endpointUrl = `https://${REGISTER_HOSTS[hostIndex]}${REGISTER_PATH}`;
                const hostBudgetMs = offset + 1 < REGISTER_HOSTS.length ? Math.min(2500, remaining) : remaining;
                const hostBudget = boundedSignal(request.signal, hostBudgetMs);
                try {
                    response = await requestJson(endpointUrl, {
                        method: 'POST',
                        headers: requestHeaders,
                        data,
                    }, Date.now() + hostBudgetMs, hostBudget.signal);
                    registerHostCursor = hostIndex;
                    lastHostError = undefined;
                    break;
                } catch (hostError) {
                    const normalizedError = (!request.signal.aborted && hostBudget.signal.aborted)
                        ? Object.assign(new Error('Host registration timed out'), { code: 'ETIMEDOUT' })
                        : hostError;
                    lastHostError = normalizedError;
                    if (offset + 1 >= REGISTER_HOSTS.length || !isRetryableHostFailure(normalizedError)) {
                        throw normalizedError;
                    }
                } finally {
                    hostBudget.dispose();
                }
            }
            if (lastHostError) throw lastHostError;
            throwIfAborted(request.signal);
            const device_id = responseId(response, 'device_id');
            const iid = responseId(response, 'install_id');
            if (Number(response?.code ?? response?.Code ?? 0) !== 0) throw Object.assign(new Error('Registration rejected'), { code: 'BUSINESS_REJECTED' });
            if (!device_id || !iid) throw Object.assign(new Error('Invalid registration'), { code: 'INVALID_RESPONSE' });
        registrationRetryAfter = 0;
        const identity = Object.freeze({ device_id, iid, cdid });
        identityProfiles.set(identity, activeProfile);
        return identity;
    } catch (error) {
        if (request.signal.aborted) error = abortError(request.signal);
        if (error?.code === 'ERR_CANCELED') throw abortError();
        const status = Number(error?.status);
        const detail = networkFailure(error?.code);
        const registrationFailure = Number.isInteger(status) && status >= 300 && status <= 599 ? `HTTP_${status}`
            : ['ECONNABORTED', 'ETIMEDOUT'].includes(error?.code) ? 'TIMEOUT'
            : detail || error?.code === 'ERR_NETWORK' ? 'NETWORK_ERROR'
            : ['EMPTY_RESPONSE', 'INVALID_RESPONSE', 'BUSINESS_REJECTED', 'SECURITY_BLOCKED'].includes(error?.code) ? error.code : 'UNKNOWN';
        registrationRetryAfter = Date.now() + 10000;
        lastRegistrationFailure = registrationFailure;
        lastNetworkFailure = registrationFailure === 'NETWORK_ERROR' ? detail : undefined;
        throw Object.assign(new Error('匿名播放设备注册失败，请检查网络，10 秒后重试'), {
            code: 'DEVICE_REGISTRATION_FAILED', registrationFailure,
            ...(lastNetworkFailure ? { networkFailure: lastNetworkFailure } : {}),
        });
    } finally {
        request.dispose();
    }
}

function getPlaybackDevice(requestJson, { signal } = {}) {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (retryAfter && Date.now() >= retryAfter) {
        registration = undefined;
        registrationState = null;
        retryAfter = 0;
    }
    // Share one in-flight registration across callers; only abort the underlying request when every waiter cancels.
    if (!registration) {
        const controller = createAbortController();
        const state = { controller, waiters: 0, settled: false };
        registrationState = state;
        registration = Promise.resolve()
            .then(() => registerPlaybackDevice(requestJson, { signal: controller.signal }))
            .then(value => {
                state.settled = true;
                return value;
            }, error => {
                state.settled = true;
                if (registrationState === state) registrationState = null;
                if (error.code === 'ERR_CANCELED') registration = undefined;
                else retryAfter = Date.now() + 10000;
                throw error;
            });
    }
    const state = registrationState;
    if (!signal) {
        if (state && !state.settled) state.waiters++;
        return registration;
    }
    if (!state || state.settled) return withAbort(registration, signal);
    state.waiters++;
    let released = false;
    const releaseWaiter = aborted => {
        if (released) return;
        released = true;
        state.waiters = Math.max(0, state.waiters - 1);
        if (aborted && !state.settled && state.waiters === 0) state.controller.abort();
    };
    const onAbort = () => releaseWaiter(true);
    signal.addEventListener('abort', onAbort, { once: true });
    return withAbort(registration, signal).finally(() => {
        signal.removeEventListener('abort', onAbort);
        releaseWaiter(false);
    });
}

function resetPlaybackDevice({ rotateProfile = true } = {}) {
    registrationState?.controller?.abort();
    registration = undefined;
    registrationState = null;
    retryAfter = 0;
    registrationRetryAfter = 0;
    lastRegistrationFailure = undefined;
    lastNetworkFailure = undefined;
    if (rotateProfile) rotateDeviceProfile();
}

module.exports = {
    DEVICE_PROFILES,
    getCurrentDeviceProfile,
    getDeviceProfileForIdentity,
    rotateDeviceProfile,
    getPlaybackDevice,
    registerPlaybackDevice,
    resetPlaybackDevice,
};
