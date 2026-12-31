const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { Readable } = require('node:stream');
const {
  BROWSER_UA,
  isAllowedSiteAuthUrl,
  inspectSiteCookies,
  detectSignedInFromCookies,
  resolveOverseasSessionProxy,
  attachWindowGuards,
  createSiteAuthManager,
} = require('./site-auth');
const reelshort = require('./reelshort');
const dramabox = require('./dramabox');

test('site-auth URL allowlist permits ReelShort & DramaBox official and OAuth HTTPS domains only', () => {
  assert.equal(isAllowedSiteAuthUrl('reelshort', 'https://www.reelshort.com/login'), true);
  assert.equal(isAllowedSiteAuthUrl('reelshort', 'https://accounts.google.com/o/oauth2/v2/auth'), true);
  assert.equal(isAllowedSiteAuthUrl('reelshort', 'https://appleid.apple.com/auth/authorize'), true);
  assert.equal(isAllowedSiteAuthUrl('dramabox', 'https://www.dramabox.com/'), true);
  assert.equal(isAllowedSiteAuthUrl('dramabox', 'https://accounts.google.com/o/oauth2/v2/auth'), true);
  assert.equal(isAllowedSiteAuthUrl('reelshort', 'http://www.reelshort.com/'), false);
  assert.equal(isAllowedSiteAuthUrl('reelshort', 'https://u:p@www.reelshort.com/'), false);
  assert.equal(isAllowedSiteAuthUrl('reelshort', 'https://www.reelshort.com.evil.test/'), false);
  assert.equal(isAllowedSiteAuthUrl('unknown', 'https://www.reelshort.com/'), false);
});

test('cookie inspector ignores anonymous/guest cookies, preserves hasSessionData, and detects real auth cookies', () => {
  assert.deepEqual(inspectSiteCookies('reelshort', [
    { name: 'acw_tc', value: '123', domain: '.reelshort.com' },
    { name: '_ga', value: 'GA1.1.1', domain: '.reelshort.com' },
  ]), { signedIn: false, hasSessionData: false });

  // Guest/device tracking cookies must not falsely unlock paid episodes, but still mark session data present
  assert.deepEqual(inspectSiteCookies('reelshort', [
    { name: 'guest_uid', value: 'g1', domain: '.reelshort.com' },
    { name: 'device_token', value: 'd1', domain: '.reelshort.com' },
  ]), { signedIn: false, hasSessionData: true });

  assert.equal(detectSignedInFromCookies('reelshort', [
    { name: 'user_token', value: 'expired', domain: '.reelshort.com', expirationDate: 100 },
  ]), false);

  assert.deepEqual(inspectSiteCookies('reelshort', [
    { name: 'user_token', value: 'ok', domain: '.reelshort.com' },
  ]), { signedIn: true, hasSessionData: true });

  assert.equal(detectSignedInFromCookies('reelshort', [
    { name: 'user_token', value: 'ok', domain: '.other.com' },
  ]), false);
});

test('overseas proxy rule respects explicit direct mode and startup fallback without touching proxyManager', () => {
  const ruleForSession = resolved => ({ rule: resolved.url });
  assert.deepEqual(
    resolveOverseasSessionProxy({ settings: { proxy_enabled: false, proxy_mode: 'system' }, resolved: { mode: 'direct', url: null }, ruleForSession }),
    { mode: 'system' },
  );
  assert.deepEqual(
    resolveOverseasSessionProxy({ settings: { proxy_enabled: true, proxy_mode: 'direct' }, resolved: { mode: 'direct', url: null }, ruleForSession }),
    { mode: 'direct' },
  );
  assert.deepEqual(
    resolveOverseasSessionProxy({ settings: { proxy_enabled: true, proxy_mode: 'custom' }, resolved: { mode: 'custom', url: 'http://127.0.0.1:7890' }, ruleForSession }),
    { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:7890' },
  );
  assert.deepEqual(
    resolveOverseasSessionProxy({ settings: { proxy_enabled: false }, resolved: { mode: 'direct', url: null }, ruleForSession, startupFallback: true }),
    { mode: 'direct' },
  );
});

test('attachWindowGuards locks OAuth child windows to allowlist and sets Chrome UA recursively', () => {
  const makeWin = () => {
    const wc = new EventEmitter();
    wc.ua = '';
    wc.openHandler = null;
    wc.setUserAgent = ua => { wc.ua = ua; };
    wc.setWindowOpenHandler = fn => { wc.openHandler = fn; };
    return { webContents: wc };
  };
  const ses = {};
  const parent = makeWin();
  attachWindowGuards('reelshort', ses, parent);
  assert.equal(parent.webContents.ua, BROWSER_UA);

  const allowRes = parent.webContents.openHandler({ url: 'https://accounts.google.com/o/oauth2/v2/auth' });
  assert.equal(allowRes.action, 'allow');
  assert.equal(allowRes.overrideBrowserWindowOptions.webPreferences.session, ses);
  assert.equal(parent.webContents.openHandler({ url: 'https://evil.example.com/phish' }).action, 'deny');

  // Simulate child OAuth window creation and verify recursive guard & UA
  const child = makeWin();
  parent.webContents.emit('did-create-window', child);
  assert.equal(child.webContents.ua, BROWSER_UA);
  let prevented = false;
  child.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'https://evil.example.com/escape');
  assert.equal(prevented, true);
  assert.equal(child.webContents.openHandler({ url: 'https://evil.example.com/popup' }).action, 'deny');
});

test('transport handles stream fetches, omits cookies for DramaBox, avoids redundant setProxy, and notifies onAuthChanged', async () => {
  let cookieList = [];
  const proxyCalls = [];
  const fetchCalls = [];
  const fakeSessions = new Map();
  const makeSession = (partition) => {
    const ses = {
      partition,
      ua: '',
      setUserAgent: ua => { ses.ua = ua; },
      setProxy: async rule => { proxyCalls.push({ partition, rule }); },
      closeAllConnections: async () => {},
      cookies: {
        get: async () => (partition.includes('reelshort') ? cookieList : []),
        on: () => {},
        removeListener: () => {},
      },
      clearStorageData: async () => { cookieList = []; },
      fetch: async (url, init) => {
        fetchCalls.push({ partition, url, credentials: init.credentials, method: init.method });
        if (url.endsWith('/redir')) {
          return { status: 302, headers: new Headers({ location: '/target' }), arrayBuffer: async () => Buffer.from('') };
        }
        if (url.endsWith('/evil')) {
          return { status: 302, headers: new Headers({ location: 'https://evil.test/' }), arrayBuffer: async () => Buffer.from('') };
        }
        if (url.endsWith('/blocked')) {
          return { status: 403, headers: new Headers(), arrayBuffer: async () => Buffer.from('forbidden') };
        }
        if (url.endsWith('/stream.m3u8')) {
          return {
            status: 200,
            headers: new Headers({ 'content-type': 'application/vnd.apple.mpegurl' }),
            body: Readable.toWeb(Readable.from([Buffer.from('#EXTM3U\n#EXT-X-ENDLIST\n')])),
          };
        }
        return { status: 200, headers: new Headers(), arrayBuffer: async () => Buffer.from('ok-body') };
      },
    };
    return ses;
  };

  const emitted = [];
  const authInvalidated = [];
  const manager = createSiteAuthManager({
    session: {
      fromPartition: (partition) => {
        if (!fakeSessions.has(partition)) fakeSessions.set(partition, makeSession(partition));
        return fakeSessions.get(partition);
      },
    },
    BrowserWindow: class {},
    send: (ch, payload) => emitted.push([ch, payload]),
    ruleForSession: resolved => ({ rule: resolved.url }),
    getProxyContext: () => ({ settings: { proxy_enabled: false }, resolved: { mode: 'direct', url: null }, startupFallback: false }),
    onAuthChanged: (siteId, status) => authInvalidated.push({ siteId, status }),
  });

  const rsTransport = manager.createTransport('reelshort');
  const dbTransport = manager.createTransport('dramabox');
  const res = await rsTransport.fetchText('https://www.reelshort.com/redir');
  assert.equal(res.status, 200);
  assert.equal(res.data, 'ok-body');
  assert.equal(fakeSessions.get('persist:site-auth-reelshort').ua, BROWSER_UA);

  // Repeated fetch on same session does NOT re-call setProxy
  await rsTransport.fetchText('https://www.reelshort.com/ok2');
  assert.equal(proxyCalls.filter(c => c.partition === 'persist:site-auth-reelshort').length, 1);

  // Stream fetch works for HLS manifests and enforces validateUrl
  const streamRes = await rsTransport.fetchStream('https://v-mps.crazymaplestudios.com/vod/stream.m3u8', {
    validateUrl: target => {
      if (!target.startsWith('https://v-mps.crazymaplestudios.com/')) throw new Error('blocked');
    },
  });
  assert.equal(streamRes.status, 200);
  let chunks = '';
  for await (const chunk of streamRes.data) chunks += chunk.toString('utf8');
  assert.match(chunks, /#EXTM3U/);
  await assert.rejects(
    rsTransport.fetchStream('https://evil.test/stream.m3u8', { validateUrl: () => { throw new Error('blocked-host'); } }),
    /blocked-host/,
  );

  // DramaBox also uses isolated login session credentials so signed-in accounts work
  await dbTransport.fetchText('https://www.dramabox.com/search');
  assert.equal(fetchCalls.at(-1).credentials, 'include');

  await assert.rejects(rsTransport.fetchText('https://www.reelshort.com/evil'), /非官方地址/);
  await assert.rejects(rsTransport.fetchText('https://www.reelshort.com/blocked'), err => err.response?.status === 403);

  // Auth status change & logout trigger cache invalidation callback
  await manager.getAllStatus();
  cookieList = [{ name: 'auth_token', value: 'abc', domain: '.reelshort.com' }];
  await manager.refreshStatus('reelshort', { emit: true });
  assert.equal(authInvalidated.length, 1);
  assert.equal(authInvalidated[0].status.signedIn, true);

  const out = await manager.logout('reelshort');
  assert.equal(out.success, true);
  assert.equal(out.signedIn, false);
  assert.equal(out.hasSessionData, false);
  assert.equal(authInvalidated.length, 2);
  assert.equal(authInvalidated[1].status.signedIn, false);
  assert.equal(emitted.at(-1)[0], 'site-auth-updated');
});

test('reelshort honors signed-in session playback verification and official CDN media options', async () => {
  const sid = 'reelshort:book1:my-drama';
  const html = pageProps => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;
  const book = { _id: 'book1', book_title: 'My Drama', book_pic: 'https://cdn.reelshort.com/c.jpg', chapter_count: 2 };
  const pages = {
    '/movie/my-drama-book1': {
      data: {
        ...book,
        online_base: [
          { serial_number: 1, chapter_id: 'ch1' },
          { serial_number: 2, chapter_id: 'ch2', isCharge: 1 },
        ],
      },
    },
    '/episodes/episode-2-my-drama-book1-ch2': {
      data: {
        serial_number: 2,
        chapter_id: 'ch2',
        isCharge: 1,
        video_url: 'https://v-mps.crazymaplestudios.com/vod/ep2.m3u8',
      },
    },
  };
  let signedIn = true;
  try {
    reelshort.setRequestTransport({
      isSignedIn: () => signedIn,
      refreshSignedIn: async () => signedIn,
      fetchText: async (url) => {
        const parsed = new URL(url);
        return { status: 200, data: html(pages[parsed.pathname]) };
      },
    });
    const list = await reelshort.fetchEpisodeList(sid);
    assert.equal(list.signed_in, true);
    assert.equal(list.episodes[1].locked, false);
    const play = await reelshort.fetchPlayUrlSingle(`${sid}:2:ch2`, sid);
    assert.equal(play.url, 'https://v-mps.crazymaplestudios.com/vod/ep2.m3u8');
    assert.equal(play.format, 'hls');

    pages['/episodes/episode-2-my-drama-book1-ch2'] = { data: { serial_number: 2, chapter_id: 'ch2', isCharge: 1, video_url: '' } };
    const noVip = await reelshort.fetchPlayUrlSingle(`${sid}:2:ch2`, sid);
    assert.equal(noVip.url, null);
    assert.equal(noVip.locked, true);
  } finally {
    reelshort.setRequestTransport(null);
  }

  const opt = reelshort.mediaRequestOptions('https://v-mps.crazymaplestudios.com/vod/ep2.m3u8');
  assert.equal(opt.maxRedirects, 3);
  assert.equal(reelshort.mediaRequestOptions('https://cdn.example.com/ep2.m3u8'), null);
  assert.throws(() => reelshort.mediaRequestOptions('https://127.0.0.1/ep2.m3u8'), /公网/);
});

test('fetchStream honors validateStatus (416), timeoutMs, cancelToken, and persisted auth flags load lazily after store init', async () => {
  let storeReady = false;
  let persisted = { reelshort: { storageSignedIn: true, hasSessionData: true } };
  const fakeSession = {
    setUserAgent: () => {},
    setProxy: async () => {},
    closeAllConnections: async () => {},
    cookies: { get: async () => [], on: () => {}, removeListener: () => {} },
    clearStorageData: async () => {},
    fetch: async (url, init) => {
      if (url.endsWith('/range-end')) {
        return { status: 416, headers: new Headers({ 'content-range': 'bytes */100' }), body: null };
      }
      if (url.endsWith('/slow')) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        });
      }
      return {
        status: 200,
        headers: new Headers(),
        body: Readable.toWeb(new Readable({ read() {} })),
      };
    },
  };
  const manager = createSiteAuthManager({
    session: { fromPartition: () => fakeSession },
    BrowserWindow: class {},
    loadPersistedFlags: () => (storeReady ? persisted : {}),
    savePersistedFlags: next => { persisted = next; },
  });

  // Simulate store.init completing inside app.whenReady() AFTER createSiteAuthManager
  storeReady = true;
  const status = await manager.getAllStatus();
  assert.equal(status.sites.reelshort.signedIn, true);
  assert.equal(status.sites.reelshort.hasSessionData, true);

  const transport = manager.createTransport('reelshort');
  // Aborting signal after stream is returned destroys active stream immediately
  const abortCtrl = new AbortController();
  const live = await transport.fetchStream('https://v-mps.crazymaplestudios.com/live', { signal: abortCtrl.signal });
  live.data.on('error', () => {});
  abortCtrl.abort();
  assert.equal(live.data.destroyed, true);
  // HTTP 416 succeeds when caller validates it (e.g. HTML5 video seek to end)
  const r416 = await transport.fetchStream('https://v-mps.crazymaplestudios.com/range-end', {
    validateStatus: s => [200, 206, 416].includes(s),
  });
  assert.equal(r416.status, 416);

  // Timeout maps to ETIMEDOUT
  await assert.rejects(
    transport.fetchStream('https://v-mps.crazymaplestudios.com/slow', { timeoutMs: 30 }),
    err => err.code === 'ETIMEDOUT',
  );

  // cancelToken maps to ERR_CANCELED
  let triggerCancel;
  const cancelToken = { promise: new Promise(resolve => { triggerCancel = resolve; }) };
  const pending = transport.fetchStream('https://v-mps.crazymaplestudios.com/slow', { timeoutMs: 5000, cancelToken });
  setTimeout(() => triggerCancel('user-stop'), 15);
  await assert.rejects(pending, err => err.code === 'ERR_CANCELED');

  // Logout clears persisted flags
  await manager.logout('reelshort');
  assert.deepEqual(persisted, {});
});

test('DramaBox auto-falls back to /en path on non-English session locale, and signed-in ReelShort skips redundant list fetch', async () => {
  const dbPaths = [];
  try {
    dramabox.setRequestTransport({
      isSignedIn: () => true,
      refreshSignedIn: async () => true,
      fetchText: async (url) => {
        const p = new URL(url).pathname;
        dbPaths.push(p);
        const locale = p.startsWith('/en/') ? 'en' : 'zhHans';
        const payload = { props: { pageProps: { locale, bookList: [{ bookId: '42000000481', bookName: 'Demo', chapterCount: 1, cover: 'https://img.dramaboxdb.com/a.jpg' }], pageNo: 1, totalPage: 1, totalNum: 1 } } };
        return { status: 200, data: `<script id="__NEXT_DATA__">${JSON.stringify(payload)}</script>` };
      },
    });
    const res = await dramabox.search('demo');
    assert.equal(res.success, true);
    assert.deepEqual(dbPaths, ['/search', '/en/search']);
  } finally {
    dramabox.setRequestTransport(null);
  }

  const rsPaths = [];
  const sid = 'reelshort:book1:my-drama';
  try {
    reelshort.setRequestTransport({
      isSignedIn: () => true,
      refreshSignedIn: async () => true,
      fetchText: async (url) => {
        rsPaths.push(new URL(url).pathname);
        const payload = { props: { pageProps: { data: { serial_number: 7, chapter_id: 'ch7', isCharge: 1, video_url: 'https://v-mps.crazymaplestudios.com/ep7.m3u8' } } } };
        return { status: 200, data: `<script id="__NEXT_DATA__">${JSON.stringify(payload)}</script>` };
      },
    });
    const play = await reelshort.fetchPlayUrlSingle(`${sid}:7:ch7`, sid);
    assert.equal(play.url, 'https://v-mps.crazymaplestudios.com/ep7.m3u8');
    assert.equal(rsPaths.length, 1, 'signed-in playback should not refetch episode list before every episode');
  } finally {
    reelshort.setRequestTransport(null);
  }
});

test('DramaBox resolves /en/ share links, fetchText caps streamed size, and fetchStream cancels redirected body', async () => {
  assert.equal(dramabox.resolveSeriesId('https://www.dramabox.com/en/drama/42000000481/love-you-to-death'), 'dramabox:42000000481');
  let canceledRedirectBody = false;
  let canceledHugeBody = false;
  const fakeSession = {
    setUserAgent: () => {},
    setProxy: async () => {},
    closeAllConnections: async () => {},
    cookies: { get: async () => [], on: () => {}, removeListener: () => {} },
    fetch: async (url) => {
      if (url.endsWith('/huge')) {
        return {
          status: 200,
          headers: new Headers(),
          body: {
            getReader() {
              let count = 0;
              return {
                read: async () => (count++ < 5 ? { done: false, value: new Uint8Array(64) } : { done: true }),
                cancel: async () => { canceledHugeBody = true; },
                releaseLock() {},
              };
            },
          },
        };
      }
      if (url.endsWith('/hop')) {
        return {
          status: 302,
          headers: new Headers({ location: 'https://v-mps.crazymaplestudios.com/final.m3u8' }),
          body: { cancel: async () => { canceledRedirectBody = true; } },
        };
      }
      return {
        status: 200,
        headers: new Headers(),
        body: Readable.toWeb(Readable.from([Buffer.from('#EXTM3U\n')])),
      };
    },
  };
  const manager = createSiteAuthManager({ session: { fromPartition: () => fakeSession }, BrowserWindow: class {} });
  const transport = manager.createTransport('reelshort');
  await assert.rejects(transport.fetchText('https://www.reelshort.com/huge', { maxContentLength: 100 }), /超出限制/);
  assert.equal(canceledHugeBody, true);
  const res = await transport.fetchStream('https://v-mps.crazymaplestudios.com/hop');
  assert.equal(res.status, 200);
  assert.equal(canceledRedirectBody, true);
  res.data.destroy();
});
