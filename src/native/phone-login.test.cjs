const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { signedPassportRequest } = require('./app-source');
const {
  DEFAULT_LOGIN_REGIONS,
  xorEncode,
  normalizePassportMobile,
  parseLoginRegions,
  parseUpsmsChallenge,
  checkedPassportResponse,
} = require('./phone-login');
const { createAccountService } = require('./account-session');

function fakeEncryption() {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: text => Buffer.from(text, 'utf8'),
    decryptString: buf => Buffer.from(buf).toString('utf8'),
  };
}

const IDENTITY = {
  device_id: '7412345678901234567',
  iid: '7412345678909876543',
  cdid: '11111111-2222-4333-8444-555555555555',
};

test('xorEncode and normalizePassportMobile match mainland and international formats', () => {
  assert.equal(xorEncode('24'), '3731');
  assert.equal(xorEncode('+8613800138000'), '2e3d3334363d353534363d353535');

  const cn = normalizePassportMobile('86', '138-0013 8000');
  assert.equal(cn.formatted, '+8613800138000');

  const tw = normalizePassportMobile('886', '0912-345-678');
  assert.equal(tw.formatted, '+886091 2345 678');

  const hk = normalizePassportMobile('852', '+852 6123 4567');
  assert.equal(hk.formatted, '+8526123 4567');

  const sg = normalizePassportMobile('65', '91234567');
  assert.equal(sg.formatted, '+659123 4567');

  assert.throws(() => normalizePassportMobile('86', '23800138000'), /中国大陆 11 位手机号/);
  assert.throws(() => normalizePassportMobile('852', '1234'), /8 位手机号/);
});

test('parseLoginRegions merges remote settings/v3 list with mainland first and falls back cleanly', () => {
  const parsed = parseLoginRegions({
    data: {
      settings: {
        login_region_list: [
          { phone_code: '1', country_name: '美国/加拿大', country_code_iso3: 'usa', min_phone_number_count: 10, max_phone_number_count: 10 },
          { phone_code: '886', country_name: '中国台湾', country_code_iso3: 'twn', min_phone_number_count: 9, max_phone_number_count: 10 },
          { phone_code: '86', country_name: '中国大陆', country_code_iso3: 'chn', min_phone_number_count: 11, max_phone_number_count: 11 },
        ],
      },
    },
  });
  assert.equal(parsed[0].code, '86');
  assert.ok(parsed.some(item => item.code === '1' && item.max === 10));
  assert.ok(parsed.some(item => item.code === '852'));

  const fallback = parseLoginRegions({ data: {} });
  assert.equal(fallback.length, DEFAULT_LOGIN_REGIONS.length);
  assert.equal(fallback[0].code, '86');
});

test('signedPassportRequest generates full passport headers and form body for allowlisted routes only', () => {
  const signed = signedPassportRequest('/passport/mobile/send_code/v1/', {
    form: { mix_mode: '1', mobile: xorEncode('+886912 3456 78'), type: xorEncode('24') },
    session: { normal_session_id: 's1', cold_start_session_id: 's2' },
    identity: IDENTITY,
    csrfToken: '0123456789abcdef0123456789abcdef',
    nowMs: 1770000000000,
  });
  assert.equal(signed.method, 'POST');
  assert.match(signed.url, /^https:\/\/api5-normal-sinfonlineb\.fqnovel\.com\/passport\/mobile\/send_code\/v1\/\?/);
  assert.equal(signed.headers['Content-Type'], 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(signed.headers['x-tt-passport-csrf-token'], '0123456789abcdef0123456789abcdef');
  assert.ok(signed.headers['x-gorgon'].startsWith('8404'));
  assert.ok(signed.headers['x-helios'].length > 20);
  assert.ok(signed.headers['x-medusa'].length > 40);
  assert.ok(signed.headers['x-ss-stub'].length === 32);
  assert.match(signed.body.toString('utf8'), /mix_mode=1/);
  assert.match(signed.body.toString('utf8'), /normal_session_id=s1/);

  assert.throws(() => signedPassportRequest('/passport/unknown/', { form: {}, identity: IDENTITY }), /不支持/);
  assert.throws(() => signedPassportRequest('/passport/account/info/v2/', { form: {}, identity: IDENTITY }), /请求方式无效/);
});

test('sendSmsCode surfaces captcha fallback without leaking sensitive upstream text', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sms-captcha-'));
  let clock = 1770000000000;
  let calls = 0;
  const service = createAccountService({
    filePath: path.join(root, 'account-session.bin'),
    safeStorage: fakeEncryption(),
    now: () => clock,
    identityRequest: async () => IDENTITY,
    passportRequest: async (url, options) => {
      calls++;
      assert.match(url, /\/passport\/mobile\/send_code\/v1\//);
      assert.ok(options.headers['x-tt-passport-csrf-token']);
      assert.match(options.body.toString('utf8'), /unbind_exist=34/);
      return {
        status: 200,
        headers: { 'set-cookie': ['passport_csrf_token=abcd1234; Path=/'] },
        data: JSON.stringify({
          message: 'error',
          data: {
            error_code: 1105,
            description: 'secret_phone_leak_0912345678',
            verify_center_decision_conf: '{"code":"slider"}',
          },
        }),
      };
    },
  });

  const result = await service.sendSmsCode({ regionCode: '886', phone: '0912345678' });
  assert.equal(calls, 1);
  assert.equal(result.success, false);
  assert.equal(result.captchaRequired, true);
  assert.equal(result.suggestAppCode, true);
  assert.doesNotMatch(result.error, /secret_phone_leak/);
  assert.match(result.error, /手机红果 App/);

  // Cooldown prevents accidental rapid re-send.
  const second = await service.sendSmsCode({ regionCode: '886', phone: '0912345678' });
  assert.equal(calls, 1);
  assert.equal(second.success, false);
  assert.ok(second.retryAfter > 0);
});

test('loginWithSms supports direct app-obtained code, persists session, and restores without web login', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sms-direct-'));
  const filePath = path.join(root, 'account-session.bin');
  const seen = [];
  let webCalled = 0;
  const passportRequest = async (url, options) => {
    seen.push({ url, method: options.method, headers: options.headers, body: options.body?.toString('utf8') || '' });
    if (url.includes('/passport/mobile/sms_login/')) {
      assert.match(options.body.toString('utf8'), new RegExp(`mobile=${xorEncode('+886091 2345 678')}`));
      assert.match(options.body.toString('utf8'), new RegExp(`code=${xorEncode('654321')}`));
      return {
        status: 200,
        headers: {
          'set-cookie': ['sessionid=sess_overseas_1; Path=/', 'sid_tt=sid_overseas_1; Path=/'],
          'x-tt-token': 'tt_token_overseas_1',
        },
        data: JSON.stringify({
          message: 'success',
          data: { user_id_str: '900123456789', screen_name: '海外剧迷' },
        }),
      };
    }
    if (url.includes('/passport/account/info/v2/')) {
      assert.equal(options.headers['x-tt-token'], 'tt_token_overseas_1');
      assert.match(options.headers.Cookie, /sessionid=sess_overseas_1/);
      return {
        status: 200,
        headers: {},
        data: JSON.stringify({
          message: 'success',
          data: { user_id_str: '900123456789', screen_name: '海外剧迷' },
        }),
      };
    }
    throw new Error(`unexpected passport url: ${url}`);
  };

  let historyHeaders = null;
  const service = createAccountService({
    filePath,
    safeStorage: fakeEncryption(),
    identityRequest: async () => IDENTITY,
    passportRequest,
    webRequest: async () => { webCalled++; throw new Error('web unavailable overseas'); },
    accountRequest: async (url, options) => {
      historyHeaders = options.headers;
      return { code: 0, message: 'success', data: { data_list: [], video_data: [] } };
    },
  });

  // Directly log in with SMS code obtained in mobile app (no prior sendSmsCode call).
  const loginRes = await service.loginWithSms({ regionCode: '886', phone: '0912345678', code: '654321' });
  assert.equal(loginRes.success, true);
  assert.equal(loginRes.status, 'signed-in');
  assert.deepEqual(loginRes.account, { id: '900123456789', nickname: '海外剧迷' });

  // History calls forward x-tt-token alongside Cookie.
  const hist = await service.history({ refresh: true });
  assert.equal(hist.success, true);
  assert.equal(historyHeaders['x-tt-token'], 'tt_token_overseas_1');
  assert.match(historyHeaders.Cookie, /sessionid=sess_overseas_1/);

  // Restart service: restores via App /passport/account/info/v2/ without touching hongguoduanju.com.
  const restored = createAccountService({
    filePath,
    safeStorage: fakeEncryption(),
    identityRequest: async () => { throw new Error('should reuse persisted deviceId'); },
    passportRequest,
    webRequest: async () => { webCalled++; throw new Error('web unavailable overseas'); },
  });
  const status = await restored.status();
  assert.equal(status.signedIn, true);
  assert.deepEqual(status.account, { id: '900123456789', nickname: '海外剧迷' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(webCalled, 0);
  assert.ok(seen.some(item => item.url.includes('/passport/account/info/v2/')));
});

test('loginWithSms handles upsms MFA challenge, pending 1045, and retry sign-in', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sms-mfa-'));
  let step = 0;
  const service = createAccountService({
    filePath: path.join(root, 'account-session.bin'),
    safeStorage: fakeEncryption(),
    identityRequest: async () => IDENTITY,
    accountRequest: async () => ({ code: 0, message: 'success', data: {} }),
    passportRequest: async (url, options) => {
      step++;
      const body = options.body?.toString('utf8') || '';
      if (step === 1) {
        assert.match(url, /\/passport\/mobile\/sms_login\//);
        return {
          status: 200,
          headers: {},
          data: JSON.stringify({
            message: 'error',
            data: {
              error_code: 2046,
              encrypt_uid: 'enc_uid_1',
              sms_code_key: 'code_key_1',
              mobile_ticket: 'mt_1',
              event_params: JSON.stringify({ log_id: 'log_1' }),
              verify_ways: [{ verify_way: 'upsms', channel_mobile: '10691859839103', sms_content: 'YZ8899' }],
            },
          }),
        };
      }
      if (step === 2) {
        assert.match(url, /\/passport\/upsms\/verify\//);
        assert.match(body, /encrypt_uid=enc_uid_1/);
        return {
          status: 200,
          headers: {},
          data: JSON.stringify({ message: 'error', data: { error_code: 1045 } }),
        };
      }
      if (step === 3) {
        assert.match(url, /\/passport\/upsms\/verify\//);
        return {
          status: 200,
          headers: {},
          data: JSON.stringify({ message: 'success', data: { ticket: 'verify_ok_ticket' } }),
        };
      }
      if (step === 4) {
        assert.match(url, /\/passport\/mobile\/sms_login\//);
        assert.match(body, /passport_mfa_retry_tag=1/);
        assert.match(body, new RegExp(`sms_code_key=${xorEncode('code_key_1')}`));
        return {
          status: 200,
          headers: { 'set-cookie': ['sessionid=sess_mfa_ok; Path=/'], 'x-tt-token': 'tok_mfa_ok' },
          data: JSON.stringify({
            message: 'success',
            data: { user_id_str: '900888777666', screen_name: '验证通过用户' },
          }),
        };
      }
      throw new Error(`unexpected step ${step}`);
    },
  });

  const first = await service.loginWithSms({ regionCode: '852', phone: '61234567', code: '123456' });
  assert.equal(first.success, true);
  assert.equal(first.status, 'mfa_required');
  assert.equal(first.verification.destination, '10691859839103');
  assert.equal(first.verification.content, 'YZ8899');

  const pending = await service.verifySmsMfa();
  assert.equal(pending.success, true);
  assert.equal(pending.status, 'pending');

  const done = await service.verifySmsMfa();
  assert.equal(done.success, true);
  assert.equal(done.status, 'signed-in');
  assert.deepEqual(done.account, { id: '900888777666', nickname: '验证通过用户' });
});

test('parseUpsmsChallenge and checkedPassportResponse reject malformed upstream data safely', () => {
  assert.equal(parseUpsmsChallenge({ data: {} }), null);
  assert.throws(() => checkedPassportResponse({ message: 'error', data: { error_code: 2003, description: 'raw_secret' } }, 'login'), /验证码无效/);
});

test('loginWithSms preserves 19-digit user_id precision against user_id_str', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sms-int64-'));
  const service = createAccountService({
    filePath: path.join(root, 'account-session.bin'),
    safeStorage: fakeEncryption(),
    identityRequest: async () => IDENTITY,
    accountRequest: async () => ({ code: 0, message: 'success', data: {} }),
    passportRequest: async () => ({
      status: 200,
      headers: { 'set-cookie': ['sessionid=sess_int64; Path=/'], 'x-tt-token': 'tok_int64' },
      data: '{"message":"success","data":{"user_id":7384910283746519283,"user_id_str":"7384910283746519283","screen_name":"大整数账号"}}',
    }),
  });
  const res = await service.loginWithSms({ regionCode: '86', phone: '13800138000', code: '123456' });
  assert.equal(res.success, true);
  assert.equal(res.status, 'signed-in');
  assert.equal(res.account.id, '7384910283746519283');
});
