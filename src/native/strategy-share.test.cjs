const assert = require('node:assert/strict');
const { test } = require('node:test');

const strategyShare = require('./strategy-share');

test('computeStrategyFingerprint is invariant to key order, revision, metadata, and route order, but changes on route param edits', () => {
  const policyA = {
    revision: 2,
    issuedAt: '2026-12-25T00:00:00Z',
    keyId: 'primary-2026-11',
    routes: [
      { id: 'video_tab', auth: 'player', order: 20, values: { version_code: '74332', version_name: '7.4.3.32' } },
      { id: 'preload_current', order: 10, enabled: true, auth: 'v5', field21: 369 },
    ],
  };
  const policyB = {
    revision: 99,
    routes: [
      { field21: 369, auth: 'v5', id: 'preload_current', order: 10 },
      { values: { version_name: '7.4.3.32', version_code: '74332' }, order: 20, id: 'video_tab', auth: 'player', enabled: true },
    ],
  };
  const policyChanged = {
    revision: 2,
    routes: [
      { id: 'preload_current', order: 10, enabled: true, auth: 'v5', field21: 370 },
      { id: 'video_tab', auth: 'player', order: 20, values: { version_code: '74332', version_name: '7.4.3.32' } },
    ],
  };

  const fpA = strategyShare.computeStrategyFingerprint(policyA);
  const fpB = strategyShare.computeStrategyFingerprint(policyB);
  const fpChanged = strategyShare.computeStrategyFingerprint(policyChanged);

  assert.equal(fpA.fingerprint.length, 64);
  assert.equal(fpA.fingerprint, fpB.fingerprint);
  assert.notEqual(fpA.fingerprint, fpChanged.fingerprint);

  const diff = strategyShare.diffStrategyPolicies(policyA, policyChanged);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.changedCount, 1);
  assert.equal(diff.changes[0].id, 'preload_current');
  assert.deepEqual(diff.changes[0].changedFields, ['field21']);
});

test('checkStrategyDuplicate detects official pack and online community duplicates and blocks duplicate uploads', async () => {
  const officialPolicy = {
    revision: 2,
    routes: [{ id: 'preload_current', order: 10, auth: 'v5', field21: 369 }],
  };
  const newPolicy = {
    revision: 3,
    routes: [{ id: 'video_tab', order: 5, auth: 'player' }],
  };
  const newFp = strategyShare.computeStrategyFingerprint(newPolicy).fingerprint;

  // Duplicate against official pack
  const dupOfficial = await strategyShare.checkStrategyDuplicate({
    policy: { revision: 9, routes: [{ id: 'preload_current', field21: 369, auth: 'v5', order: 10 }] },
    officialPack: { revision: 2, policy: officialPolicy },
    request: async () => { throw new Error('should not query remote when official pack already matches'); },
  });
  assert.equal(dupOfficial.duplicate, true);
  assert.equal(dupOfficial.source, 'official');
  assert.match(dupOfficial.label, /v2/);

  // Duplicate against online community hub prefers label over summary
  const dupCommunity = await strategyShare.checkStrategyDuplicate({
    policy: newPolicy,
    officialPack: { revision: 2, policy: officialPolicy },
    request: async () => ({
      data: {
        items: [{ id: 'st-001', fingerprint: newFp, label: 'Claude 1080P 修复', summary: '社区已上传 1080P 修复' }],
      },
    }),
  });
  assert.equal(dupCommunity.duplicate, true);
  assert.equal(dupCommunity.source, 'community');
  assert.equal(dupCommunity.id, 'st-001');
  assert.equal(dupCommunity.label, 'Claude 1080P 修复');

  // uploadStrategy sends label + summary cleanly and leaves summary empty when only label is supplied
  let postedBody = null;
  const uploaded = await strategyShare.uploadStrategy({
    policy: newPolicy,
    label: 'Claude 1080P 修复',
    summary: '',
    officialPack: { revision: 2, policy: officialPolicy },
    probePolicy: async () => ({ ok: true, matchedRoute: 'video_tab', quality: '1080p', codec: 'h264' }),
    getRequest: async () => ({ data: { items: [] } }),
    postRequest: async (_url, body) => {
      postedBody = body;
      return { data: { id: 'st_ok', status: 'published' } };
    },
  });
  assert.equal(uploaded.success, true);
  assert.equal(postedBody.label, 'Claude 1080P 修复');
  assert.equal(postedBody.summary, '');

  // uploadStrategy blocks upload when duplicate hits
  let postCalled = false;
  const blocked = await strategyShare.uploadStrategy({
    policy: newPolicy,
    officialPack: { revision: 2, policy: officialPolicy },
    probePolicy: async () => ({ ok: true, matchedRoute: 'video_tab', quality: '1080p', codec: 'h264' }),
    getRequest: async () => ({ data: { items: [{ id: 'st-001', fingerprint: newFp, summary: '社区已上传' }] } }),
    postRequest: async () => { postCalled = true; return { data: {} }; },
  });
  assert.equal(blocked.success, false);
  assert.equal(blocked.duplicate, true);
  assert.equal(postCalled, false);
  assert.match(blocked.error, /线上已有该策略/);

  // uploadStrategy refuses when sandbox playback fails
  const failedSandbox = await strategyShare.uploadStrategy({
    policy: newPolicy,
    officialPack: { revision: 2, policy: officialPolicy },
    probePolicy: async () => ({ ok: false, error: 'EMPTY_RESPONSE' }),
  });
  assert.equal(failedSandbox.success, false);
  assert.match(failedSandbox.error, /沙盒试播未通过/);

  // uploadStrategy gracefully falls back to sanitized JSON when hub returns 404
  const offline = await strategyShare.uploadStrategy({
    policy: newPolicy,
    summary: '新修复方案',
    officialPack: { revision: 2, policy: officialPolicy },
    probePolicy: async () => ({ ok: true, matchedRoute: 'video_tab', quality: '1080p', codec: 'h264' }),
    getRequest: async () => ({ data: { items: [] } }),
    postRequest: async () => { throw Object.assign(new Error('Not Found'), { response: { status: 404 } }); },
  });
  assert.equal(offline.success, false);
  assert.equal(offline.hubUnavailable, true);
  assert.ok(offline.fallbackJson.includes(newFp));
});

test('hongguo-drama:// protocol parser round-trips valid strategies and blocks malicious or oversized URLs', () => {
  const routes = [{ id: 'video_tab', order: 5, auth: 'player' }];
  const url = strategyShare.buildStrategyProtocolUrl({ routes }, { label: '社区 1080P 策略', id: 'comm_1' });
  const parsed = strategyShare.parseStrategyProtocolUrl(url);
  assert.equal(parsed.kind, 'inline');
  assert.equal(parsed.label, '社区 1080P 策略');
  assert.equal(parsed.strategyId, 'comm_1');
  assert.equal(parsed.policy.routes[0].id, 'video_tab');

  // Oversized URL blocked
  const huge = `hongguo-drama://import-strategy?payload=${'a'.repeat(strategyShare.MAX_IMPORT_URL_LENGTH + 10)}`;
  assert.throws(() => strategyShare.parseStrategyProtocolUrl(huge), /过长/);

  // Wrong scheme or action blocked
  assert.throws(() => strategyShare.parseStrategyProtocolUrl('javascript:alert(1)'), /hongguo-drama/);
  assert.throws(() => strategyShare.parseStrategyProtocolUrl('hongguo-drama://exec-shell?cmd=whoami'), /不支持的协议指令/);

  // Malicious non-whitelist host embedded in payload blocked
  const evilPayload = Buffer.from(JSON.stringify({
    routes: [{ id: 'video_tab', url: 'https://evil.example.com/steal' }],
  }), 'utf8').toString('base64url');
  assert.throws(
    () => strategyShare.parseStrategyProtocolUrl(`hongguo-drama://import-strategy?payload=${evilPayload}`),
    /红果官方 HTTPS 域名/,
  );

  // Control characters blocked
  assert.throws(
    () => strategyShare.parseStrategyProtocolUrl(`${url}\r\nX-Injected: 1`),
    /非法控制字符/,
  );
});

test('parseStrategyImportInput accepts fenced markdown JSON, external AI candidateRoutes, and valid template; 404 duplicate check returns friendly message', async () => {
  const templateParsed = strategyShare.parseStrategyImportInput(strategyShare.buildStrategyTemplateJson());
  assert.equal(templateParsed.kind, 'inline');
  assert.equal(templateParsed.policy.routes.length, 2);

  const aiFenced = '```json\n{"label":"Claude 1080P","diagnosis":"切到 video_tab","candidateRoutes":[{"id":"video_tab","order":5,"auth":"player"}]}\n```';
  const parsedAi = strategyShare.parseStrategyImportInput(aiFenced);
  assert.equal(parsedAi.label, 'Claude 1080P');
  assert.equal(parsedAi.summary, '切到 video_tab');
  assert.equal(parsedAi.policy.routes[0].id, 'video_tab');

  const dup404 = await strategyShare.checkStrategyDuplicate({
    policy: parsedAi.policy,
    officialPack: { revision: 2, policy: { revision: 2, routes: [{ id: 'preload_current', order: 10, auth: 'v5', field21: 369 }] } },
    request: async () => { throw Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }); },
  });
  assert.equal(dup404.duplicate, false);
  assert.equal(dup404.remoteStatus, 404);
  assert.match(dup404.remoteError, /官网策略中心线上接口暂未开放/);
});
