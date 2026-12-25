// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const appSource = require('./app-source');
const playbackDevice = require('./playback-device');
const sourcePolicy = require('./source-policy');
const upstreamProbe = require('./upstream-probe');
const { abortError, throwIfAborted, boundedSignal, createAbortController } = require('./request-signal');

const DEFAULT_EDGE_HOSTS = Object.freeze([
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-sinfonlinea.fqnovel.com',
  'api5-normal-sinfonlinec.fqnovel.com',
  'api5-normal-hl.fqnovel.com',
  'api5-normal-lf.fqnovel.com',
  'api5-normal-lq.fqnovel.com',
  'api5-normal.fqnovel.com',
  'api3-normal-hl.fqnovel.com',
  'api3-normal-lq.fqnovel.com',
  'api3-normal-lf.fqnovel.com',
  'api3-normal-sinfonlinea.fqnovel.com',
  'api3-normal.fqnovel.com',
  'api-hl.fqnovel.com',
]);

const PRELOAD_EDGE_HOSTS = Object.freeze([
  'reading.snssdk.com',
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-hl.fqnovel.com',
  'api5-normal-lf.fqnovel.com',
  'api5-normal-lq.fqnovel.com',
]);

const DEFAULT_ROUTE_KINDS = Object.freeze(['video_tab', 'preload', 'player', 'model']);
const POLICY_RACE_ROUTES = Object.freeze([
  { id: 'video_tab', order: 5, auth: 'player' },
  { id: 'preload_current', order: 10, auth: 'v5' },
  { id: 'player_b', order: 30, auth: 'v5' },
  { id: 'player_a', order: 40, auth: 'v5' },
  { id: 'model_0', order: 50, auth: 'v5' },
  { id: 'model_1', order: 60, auth: 'v5' },
  { id: 'legacy', order: 70, auth: 'player' },
]);
const POLICY_ROUTE_IDS = new Set(POLICY_RACE_ROUTES.map(route => route.id));
const hostKindOf = kind => kind === 'preload' || kind === 'preload_current' ? 'preload' : 'player';
const policyRouteIdOf = kind => (POLICY_ROUTE_IDS.has(kind) || sourcePolicy.isCustomRouteId(kind)) ? kind : ({
  preload: 'preload_current', player: 'player_b', model: 'model_0', legacy: 'legacy',
}[kind] || 'video_tab');
const DEFAULT_MAX_DEVICES = 5;
const DEFAULT_HEDGE_DELAYS_MS = Object.freeze([0, 380, 950]);
const DEFAULT_REGISTER_PACING_MS = 4000;
const DEFAULT_DEVICE_COOLDOWN_MS = 45000;
const DEFAULT_HOST_BASE_COOLDOWN_MS = 15000;
const DEFAULT_HOST_MAX_COOLDOWN_MS = 60000;
const DEFAULT_ROUTE_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_MODEL_CACHE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MODEL_CACHE_MAX = 64;

function createHostPicker({
  edgeHosts = DEFAULT_EDGE_HOSTS,
  preloadHosts = PRELOAD_EDGE_HOSTS,
  baseCooldownMs = DEFAULT_HOST_BASE_COOLDOWN_MS,
  maxCooldownMs = DEFAULT_HOST_MAX_COOLDOWN_MS,
  now = () => Date.now(),
} = {}) {
  const stats = new Map();
  let lastWinner = '';

  const entryOf = (host) => {
    let item = stats.get(host);
    if (!item) {
      item = { host, ok: 0, fails: 0, consecutiveFails: 0, ewmaMs: 0, cooldownUntil: 0 };
      stats.set(host, item);
    }
    return item;
  };

  const markGood = (host, elapsedMs = 0) => {
    const item = entryOf(host);
    item.ok += 1;
    item.consecutiveFails = 0;
    item.cooldownUntil = 0;
    const sample = Math.max(1, Number(elapsedMs) || 1);
    item.ewmaMs = item.ewmaMs ? Math.round(item.ewmaMs * 0.65 + sample * 0.35) : sample;
    lastWinner = host;
  };

  const markBad = (host) => {
    const item = entryOf(host);
    item.fails += 1;
    item.consecutiveFails += 1;
    const backoff = Math.min(maxCooldownMs, baseCooldownMs * (2 ** Math.min(3, item.consecutiveFails - 1)));
    item.cooldownUntil = now() + backoff;
    if (lastWinner === host) lastWinner = '';
  };

  const order = (routeKind = 'player') => {
    const pool = routeKind === 'preload' ? [...preloadHosts] : [...edgeHosts];
    const ts = now();
    const healthy = [];
    const cooling = [];
    for (const host of pool) {
      const item = entryOf(host);
      if (item.cooldownUntil > ts) cooling.push(item);
      else healthy.push(item);
    }
    healthy.sort((a, b) => {
      if (a.host === lastWinner) return -1;
      if (b.host === lastWinner) return 1;
      if (a.ewmaMs && b.ewmaMs) return a.ewmaMs - b.ewmaMs;
      if (a.ewmaMs) return -1;
      if (b.ewmaMs) return 1;
      return pool.indexOf(a.host) - pool.indexOf(b.host);
    });
    cooling.sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    return [...healthy.map(x => x.host), ...cooling.map(x => x.host)];
  };

  const reset = () => {
    stats.clear();
    lastWinner = '';
  };

  return { order, markGood, markBad, reset, getLastWinner: () => lastWinner };
}

function createSpareDevicePool({
  registerDevice = (requestJson, opts) => playbackDevice.registerPlaybackDevice(requestJson, { ...opts, rotate: true }),
  requestJson = appSource.requestJson,
  maxDevices = DEFAULT_MAX_DEVICES,
  registerPacingMs = DEFAULT_REGISTER_PACING_MS,
  cooldownMs = DEFAULT_DEVICE_COOLDOWN_MS,
  evictAfterHardFails = 2,
  now = () => Date.now(),
} = {}) {
  const slots = [];
  let inFlightReg = null;
  let lastRegisterAt = 0;

  const isHealthy = (slot, ts) => slot && !slot.evicted && slot.identity && slot.cooldownUntil <= ts;
  const activeCount = () => slots.filter(slot => slot && !slot.evicted).length;

  const acquire = async ({ preferSlot = -1, excludeIndices = new Set(), signal } = {}) => {
    throwIfAborted(signal);
    const ts = now();
    if (preferSlot >= 0 && preferSlot < slots.length && !excludeIndices.has(preferSlot) && isHealthy(slots[preferSlot], ts)) {
      slots[preferSlot].lastUsedAt = ts;
      return { slotIndex: preferSlot, identity: slots[preferSlot].identity };
    }
    for (let i = 0; i < slots.length; i += 1) {
      if (excludeIndices.has(i)) continue;
      if (isHealthy(slots[i], ts)) {
        slots[i].lastUsedAt = ts;
        return { slotIndex: i, identity: slots[i].identity };
      }
    }
    const evictedIdx = slots.findIndex(slot => slot?.evicted);
    const canRegisterMore = (activeCount() < maxDevices || evictedIdx >= 0)
      && (activeCount() === 0 || (ts - lastRegisterAt) >= registerPacingMs);
    if (canRegisterMore) {
      if (!inFlightReg) {
        lastRegisterAt = ts;
        inFlightReg = Promise.resolve()
          .then(() => registerDevice(requestJson, { signal }))
          .then((identity) => {
            const nextSlot = { identity, cooldownUntil: 0, failCount: 0, evicted: false, lastUsedAt: now() };
            const reuseIndex = slots.findIndex(slot => slot?.evicted);
            if (reuseIndex >= 0) {
              slots[reuseIndex] = nextSlot;
              return { slotIndex: reuseIndex, identity };
            }
            const slotIndex = slots.length;
            slots.push(nextSlot);
            return { slotIndex, identity };
          })
          .finally(() => { inFlightReg = null; });
      }
      return await inFlightReg;
    }
    // Fall back to the least-recently-cooled non-evicted device if all slots are cooling or pacing.
    const candidates = slots
      .map((slot, slotIndex) => ({ slot, slotIndex }))
      .filter(item => item.slot && !item.slot.evicted && !excludeIndices.has(item.slotIndex))
      .sort((a, b) => a.slot.cooldownUntil - b.slot.cooldownUntil);
    if (candidates.length > 0) {
      candidates[0].slot.lastUsedAt = ts;
      return { slotIndex: candidates[0].slotIndex, identity: candidates[0].slot.identity };
    }
    const anyLive = slots.findIndex(slot => slot && !slot.evicted);
    if (anyLive >= 0) {
      slots[anyLive].lastUsedAt = ts;
      return { slotIndex: anyLive, identity: slots[anyLive].identity };
    }
    const identity = await registerDevice(requestJson, { signal });
    const nextSlot = { identity, cooldownUntil: 0, failCount: 0, evicted: false, lastUsedAt: now() };
    if (slots.length > 0) {
      slots[0] = nextSlot;
      return { slotIndex: 0, identity };
    }
    slots.push(nextSlot);
    return { slotIndex: 0, identity };
  };

  const markGood = (slotIndex) => {
    const slot = slots[slotIndex];
    if (!slot || slot.evicted) return;
    slot.failCount = 0;
    slot.cooldownUntil = 0;
  };

  const markBad = (slotIndex, { hard = false } = {}) => {
    const slot = slots[slotIndex];
    if (!slot || slot.evicted) return;
    slot.failCount += 1;
    if (hard && slot.failCount >= evictAfterHardFails) {
      slot.evicted = true;
      slot.cooldownUntil = now() + cooldownMs;
      return;
    }
    slot.cooldownUntil = now() + (hard ? cooldownMs : Math.round(cooldownMs / 2));
  };

  const reset = () => {
    slots.length = 0;
    inFlightReg = null;
    lastRegisterAt = 0;
  };

  return { acquire, markGood, markBad, reset, size: () => activeCount() };
}

function createAppRaceSource({
  buildRaceRequest = appSource.buildRaceRequest,
  requestJson = appSource.requestJson,
  resolveAppPlayModel = appSource.resolveAppPlayModel,
  jsonBody = appSource.jsonBody,
  registerDevice = (reqJson, opts) => playbackDevice.registerPlaybackDevice(reqJson, { ...opts, rotate: true }),
  edgeHosts = DEFAULT_EDGE_HOSTS,
  preloadHosts = PRELOAD_EDGE_HOSTS,
  routeKinds = DEFAULT_ROUTE_KINDS,
  hedgeDelaysMs = DEFAULT_HEDGE_DELAYS_MS,
  maxDevices = DEFAULT_MAX_DEVICES,
  registerPacingMs = DEFAULT_REGISTER_PACING_MS,
  deviceCooldownMs = DEFAULT_DEVICE_COOLDOWN_MS,
  routeCooldownMs = DEFAULT_ROUTE_COOLDOWN_MS,
  budgetMs = 11000,
  modelCacheTtlMs = DEFAULT_MODEL_CACHE_TTL_MS,
  modelCacheMax = DEFAULT_MODEL_CACHE_MAX,
  now = () => Date.now(),
} = {}) {
  const useDynamicPolicy = routeKinds === DEFAULT_ROUTE_KINDS && buildRaceRequest === appSource.buildRaceRequest;
  const hostPicker = createHostPicker({ edgeHosts, preloadHosts, now });
  const devicePool = createSpareDevicePool({
    registerDevice,
    requestJson,
    maxDevices,
    registerPacingMs,
    cooldownMs: deviceCooldownMs,
    now,
  });
  let winningRouteKind = '';
  let winningRouteHits = 0;
  let singleTabPreferUntil = 0;
  let policyRevision = sourcePolicy.getPolicy().revision;
  const routeCooldownUntil = new Map();
  const modelCache = new Map();
  const inFlightBatch = new Map(); // `${contentType}:${vid}` -> Promise

  const cacheKeyOf = (contentType, vid) => `${contentType}:${vid}`;
  const syncPolicyRevision = () => {
    const revision = sourcePolicy.getPolicy().revision;
    if (revision === policyRevision) return;
    policyRevision = revision;
    winningRouteKind = '';
    winningRouteHits = 0;
    singleTabPreferUntil = 0;
    routeCooldownUntil.clear();
    modelCache.clear();
    inFlightBatch.clear();
  };
  const activeRouteKinds = () => useDynamicPolicy
    ? sourcePolicy.applyRoutes(POLICY_RACE_ROUTES).map(route => route.id)
    : routeKinds;

  const awaitWithSignal = (promise, signal) => {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortError(signal));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
        (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
      );
    });
  };

  const readCachedModel = (contentType, vid) => {
    const key = cacheKeyOf(contentType, vid);
    const entry = modelCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      modelCache.delete(key);
      return null;
    }
    return entry;
  };

  const writeCachedModel = (contentType, vid, model, meta = {}) => {
    if (!model || typeof model !== 'object' || Array.isArray(model)) return;
    const key = cacheKeyOf(contentType, vid);
    if (modelCache.size >= modelCacheMax && !modelCache.has(key)) {
      const oldestKey = modelCache.keys().next().value;
      if (oldestKey !== undefined) modelCache.delete(oldestKey);
    }
    modelCache.set(key, {
      model,
      routeKind: meta.routeKind || '',
      host: meta.host || '',
      expiresAt: now() + modelCacheTtlMs,
    });
  };

  const BATCH_CAPABLE_ROUTES = new Set(['preload', 'player', 'preload_current', 'player_b', 'player_a', 'legacy']);

  const isRouteCooling = (kind, ts = now()) => (routeCooldownUntil.get(kind) || 0) > ts;

  const isRouteRejectError = (error) => {
    if (!error) return false;
    return ['EMPTY_RESPONSE', 'MISSING_MODEL', 'BUSINESS_REJECTED'].includes(error.code);
  };

  const pickPlan = (preferBatch = false, kinds = routeKinds) => {
    const ts = now();
    const baseOrder = winningRouteKind
      ? [winningRouteKind, ...kinds.filter(kind => kind !== winningRouteKind)]
      : [...kinds];
    const healthyRoutes = baseOrder.filter(kind => !isRouteCooling(kind, ts));
    const coolingRoutes = baseOrder.filter(kind => isRouteCooling(kind, ts));
    const sortBatch = (list) => {
      if (!preferBatch || (winningRouteKind && !BATCH_CAPABLE_ROUTES.has(winningRouteKind))) return list;
      const batchFirst = list.filter(kind => BATCH_CAPABLE_ROUTES.has(kind));
      const singleOnly = list.filter(kind => !BATCH_CAPABLE_ROUTES.has(kind));
      return batchFirst.length > 0 ? [...batchFirst, ...singleOnly] : list;
    };
    const orderedHealthy = sortBatch(healthyRoutes);
    const orderedCooling = sortBatch(coolingRoutes);
    const plan = [];
    const usedPairs = new Set();
    const usedHosts = new Set();
    const pushRoute = (kind) => {
      const policyRoute = sourcePolicy.route(policyRouteIdOf(kind));
      let policyHost = '';
      if (policyRoute?.url) {
        try { policyHost = new URL(policyRoute.url).hostname.toLowerCase(); } catch (_) {}
      }
      const isCustom = sourcePolicy.isCustomRouteId(kind);
      const baseHosts = isCustom ? [] : hostPicker.order(hostKindOf(kind));
      const hosts = policyHost
        ? [policyHost, ...baseHosts.filter(host => host !== policyHost)]
        : baseHosts;
      const chosenHost = hosts.find(h => !usedHosts.has(h) && !usedPairs.has(`${kind}:${h}`))
        || hosts.find(h => !usedPairs.has(`${kind}:${h}`))
        || hosts[0];
      if (!chosenHost || usedPairs.has(`${kind}:${chosenHost}`)) return false;
      usedHosts.add(chosenHost);
      usedPairs.add(`${kind}:${chosenHost}`);
      plan.push({ kind, host: chosenHost });
      return true;
    };
    // 当 video_tab 已连续验证可用时，优先用 video_tab 搭配多个健康边缘节点做错峰竞速，
    // 避免第 2/3 波浪费在已知空体的离线 V5 路由上。
    if (winningRouteKind === 'video_tab' && winningRouteHits >= 1 && orderedHealthy.includes('video_tab')) {
      for (let i = 0; i < 3 && plan.length < 3; i += 1) {
        if (!pushRoute('video_tab')) break;
      }
    }
    for (const kind of orderedHealthy) {
      if (plan.length >= 3) break;
      pushRoute(kind);
    }
    // 当健康路由不足 3 条（例如只剩 video_tab 健康）时，优先用健康路由搭配不同边缘节点填满 3 波竞速，
    // 避免单节点偶发空包时退回必挂的冷却路由。
    if (orderedHealthy.length > 0) {
      let guard = 0;
      while (plan.length < 3 && guard < 6) {
        const kind = orderedHealthy[guard % orderedHealthy.length];
        guard += 1;
        if (!pushRoute(kind)) break;
      }
    }
    for (const kind of orderedCooling) {
      if (plan.length >= 3) break;
      pushRoute(kind);
    }
    return plan;
  };

  const isDeviceRiskError = (error) => {
    if (!error) return false;
    if (error.code === 'EMPTY_RESPONSE') return true;
    if (error.code === 'BUSINESS_REJECTED' && Number(error.businessCode) === 110001) return true;
    return [403, 429].includes(Number(error.status));
  };

  const isHostError = (error) => {
    if (!error) return false;
    const status = Number(error.status);
    if (status >= 500 || status === 408) return true;
    return ['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_NETWORK', 'EMPTY_RESPONSE'].includes(error.code);
  };

  async function runCandidate(candidate, vid, contentType, options, usedDevices, deadline, waveSignal, outerSignal) {
    throwIfAborted(waveSignal);
    const routeCfg = sourcePolicy.route(policyRouteIdOf(candidate.kind));
    const isCustom = sourcePolicy.isCustomRouteId(candidate.kind);
    const needsDevice = !isCustom || (routeCfg?.auth && routeCfg.auth !== 'none');
    let slotIndex = -1;
    let identity = null;
    if (needsDevice) {
      // Use outerSignal for shared device registration so aborting a slower wave
      // never cancels an in-flight registration being awaited by another wave.
      const acquired = await devicePool.acquire({
        excludeIndices: usedDevices,
        signal: outerSignal || waveSignal,
      });
      slotIndex = acquired.slotIndex;
      identity = acquired.identity;
      usedDevices.add(slotIndex);
      throwIfAborted(waveSignal);
    }
    const startedAt = now();
    const batchVids = Array.isArray(options.batchVids) ? options.batchVids : null;
    const route = buildRaceRequest(candidate.kind, identity, vid, contentType, isCustom ? '' : candidate.host, batchVids);
    try {
      const usePublicFetcher = route.allowPublicHost && requestJson === appSource.requestJson;
      const response = await (usePublicFetcher
        ? upstreamProbe.requestPublicJson(route.url, { method: route.method, headers: route.headers, data: route.body }, deadline, waveSignal)
        : requestJson(route.url, { method: route.method, headers: route.headers, data: route.body }, deadline, waveSignal)
      ).catch(error => {
        // Record only an empty model request, never a registration, media or permission failure.
        if (error.code === 'EMPTY_RESPONSE' && identity) {
          candidate.emptyIdentity = identity;
          candidate.emptySlotIndex = slotIndex;
        }
        throw error;
      });
      throwIfAborted(waveSignal);
      let parsed;
      if (isCustom || routeCfg?.extract) {
        parsed = await upstreamProbe.extractPlayResultFromResponse(response, {
          vid,
          contentType,
          routeCfg,
          options: { ...options, sourceProvider: 'app_race' },
          deadline,
          signal: waveSignal,
          resolveModelFn: resolveAppPlayModel,
        });
      } else {
        const businessCode = Number(response?.Code || response?.code || 0);
        if (businessCode !== 0) {
          throw Object.assign(new Error('App 多节点竞速接口拒绝请求'), {
            code: 'BUSINESS_REJECTED',
            businessCode,
          });
        }
        const entries = response?.data?.[contentType] ?? response?.data?.video_model_data ?? response?.data;
        if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
          for (const [entryVid, row] of Object.entries(entries)) {
            if (!/^\d{1,30}$/.test(entryVid)) continue;
            const siblingModel = typeof row?.video_model === 'string' ? jsonBody(row.video_model) : row?.video_model;
            if (siblingModel && typeof siblingModel === 'object' && !Array.isArray(siblingModel)) {
              writeCachedModel(contentType, entryVid, siblingModel, {
                routeKind: candidate.kind,
                host: candidate.host,
              });
            }
          }
        }
        const entry = entries?.[vid];
        const model = typeof entry?.video_model === 'string' ? jsonBody(entry.video_model) : entry?.video_model;
        if (!model || typeof model !== 'object' || Array.isArray(model)) {
          throw Object.assign(new Error('App 多节点竞速未返回有效片源模型'), {
            code: entry?.video_model ? 'INVALID_RESPONSE' : 'MISSING_MODEL',
          });
        }
        parsed = await resolveAppPlayModel(
          model,
          vid,
          { ...options, sourceProvider: 'app_race' },
          deadline,
          waveSignal,
        );
      }
      throwIfAborted(waveSignal);
      const elapsedMs = Math.max(1, now() - startedAt);
      if (!isCustom) hostPicker.markGood(candidate.host, elapsedMs);
      if (slotIndex >= 0) devicePool.markGood(slotIndex);
      routeCooldownUntil.delete(candidate.kind);
      winningRouteKind = candidate.kind;
      winningRouteHits = candidate.kind === 'video_tab' ? winningRouteHits + 1 : 0;
      return {
        ...parsed,
        source: 'app',
        sourceProvider: 'app_race',
        raceRoute: candidate.kind,
        raceHost: candidate.host,
      };
    } catch (error) {
      if (waveSignal.aborted) throw abortError(waveSignal);
      const v5RouteRejected = error?.code === 'EMPTY_RESPONSE' && candidate.kind !== 'video_tab';
      if (!isCustom && isHostError(error) && !v5RouteRejected) hostPicker.markBad(candidate.host);
      if (slotIndex >= 0 && isDeviceRiskError(error) && !v5RouteRejected) devicePool.markBad(slotIndex, { hard: true });
      if (isRouteRejectError(error)) routeCooldownUntil.set(candidate.kind, now() + routeCooldownMs);
      throw error;
    }
  }

  async function fetchAppRacePlayUrl(rawVid, options = {}) {
    throwIfAborted(options.signal);
    syncPolicyRevision();
    const vid = String(rawVid || '').trim();
    if (!/^\d{1,30}$/.test(vid)) {
      throw Object.assign(new Error('红果视频编号无效'), { code: 'INVALID_OPTIONS' });
    }
    const contentType = String(options.contentType || '1004');
    const totalBudget = Math.max(2000, Number(options.budgetMs) || budgetMs);
    const deadline = now() + totalBudget;
    const outer = boundedSignal(options.signal, totalBudget);
    const outerSignal = outer.signal;

    const tryResolveFromCache = async () => {
      const cached = readCachedModel(contentType, vid);
      if (!cached) return null;
      try {
        const parsed = await resolveAppPlayModel(
          cached.model,
          vid,
          { ...options, sourceProvider: 'app_race' },
          deadline,
          outerSignal,
        );
        throwIfAborted(outerSignal);
        return {
          ...parsed,
          source: 'app',
          sourceProvider: 'app_race',
          raceRoute: cached.routeKind || 'cache',
          raceHost: cached.host || '',
          raceBatchHit: true,
        };
      } catch (error) {
        if (outerSignal.aborted) throw abortError(outerSignal);
        modelCache.delete(cacheKeyOf(contentType, vid));
        return null;
      }
    };

    if (options.bypassCache !== true) {
      const hit = await tryResolveFromCache().catch((err) => { outer.dispose(); throw err; });
      if (hit) {
        outer.dispose();
        return hit;
      }
      // Coalesce onto an already in-flight batch request that includes this vid.
      const pendingKey = cacheKeyOf(contentType, vid);
      const pendingBatch = inFlightBatch.get(pendingKey);
      if (pendingBatch) {
        try {
          await awaitWithSignal(pendingBatch, outerSignal);
        } catch (err) {
          if (outerSignal.aborted) {
            outer.dispose();
            throw err;
          }
          // Pending batch failed; fall through to run our own race.
        }
        const coalescedHit = await tryResolveFromCache().catch((err) => { outer.dispose(); throw err; });
        if (coalescedHit) {
          outer.dispose();
          return coalescedHit;
        }
      }
    }

    const batchList = Array.isArray(options.batchVids)
      ? [...new Set([vid, ...options.batchVids.map(v => String(v || '').trim()).filter(v => /^\d{1,30}$/.test(v))])].slice(0, 8)
      : [vid];
    const activeKinds = activeRouteKinds();
    if (useDynamicPolicy && singleTabPreferUntil > now() && appSource.canTrySingleEpisode() && now() < deadline) {
      try {
        const { slotIndex, identity } = await devicePool.acquire({ signal: outerSignal });
        try {
          const model = await appSource.fetchSingleEpisodeModel(identity, vid, deadline, outerSignal, requestJson);
          const parsed = await resolveAppPlayModel(model, vid, { ...options, sourceProvider: 'app_race' }, deadline, outerSignal);
          throwIfAborted(outerSignal);
          devicePool.markGood(slotIndex);
          writeCachedModel(contentType, vid, model, { routeKind: 'single_tab', host: 'api5-normal-sinfonlinea.fqnovel.com' });
          outer.dispose();
          return { ...parsed, source: 'app', sourceProvider: 'app_race', raceRoute: 'single_tab' };
        } catch (error) {
          if (outerSignal.aborted) { outer.dispose(); throw abortError(outerSignal); }
          if (isDeviceRiskError(error)) devicePool.markBad(slotIndex, { hard: true });
          singleTabPreferUntil = 0;
        }
      } catch (error) {
        if (outerSignal.aborted) { outer.dispose(); throw abortError(outerSignal); }
        singleTabPreferUntil = 0;
      }
    }
    const plan = pickPlan(batchList.length > 1, activeKinds);
    if (!plan.length) {
      outer.dispose();
      throw Object.assign(new Error('未配置可用的竞速节点'), { code: 'NO_COMPATIBLE_SOURCE' });
    }

    const waveControllers = [];
    const timers = [];
    const usedDevices = new Set();
    let settled = false;
    let launched = 0;
    let failed = 0;
    let lastError = null;
    let onOuterAbort = null;

    const cleanup = () => {
      if (onOuterAbort) {
        outerSignal.removeEventListener('abort', onOuterAbort);
        onOuterAbort = null;
      }
      for (const timer of timers) clearTimeout(timer);
      timers.length = 0;
      for (const ctrl of waveControllers) {
        try { ctrl.abort(); } catch (_) {}
      }
      outer.dispose();
    };

    const recoverSingleEpisode = async () => {
      const fallbackCandidate = plan.find(item => item.kind !== 'video_tab' && item.emptyIdentity) || plan[0];
      try {
        const model = await appSource.fetchSingleEpisodeModel(fallbackCandidate.emptyIdentity, vid, deadline, outerSignal, requestJson);
        const parsed = await resolveAppPlayModel(model, vid, { ...options, sourceProvider: 'app_race' }, deadline, outerSignal);
        throwIfAborted(outerSignal);
        if (fallbackCandidate.emptySlotIndex != null) devicePool.markGood(fallbackCandidate.emptySlotIndex);
        writeCachedModel(contentType, vid, model, { routeKind: 'single_tab', host: 'api5-normal-sinfonlinea.fqnovel.com' });
        singleTabPreferUntil = now() + routeCooldownMs;
        return { ...parsed, source: 'app', sourceProvider: 'app_race', raceRoute: 'single_tab' };
      } catch (error) {
        if (!outerSignal.aborted && isDeviceRiskError(error) && fallbackCandidate.emptySlotIndex != null) {
          devicePool.markBad(fallbackCandidate.emptySlotIndex, { hard: true });
        }
        throw error;
      }
    };

    const racePromise = new Promise((resolve, reject) => {
      const finishOk = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      onOuterAbort = () => finishErr(abortError(outerSignal));
      if (outerSignal.aborted) {
        onOuterAbort();
        return;
      }
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });

      const launchIndex = (idx) => {
        if (settled || idx >= plan.length || idx < launched) return;
        launched = idx + 1;
        const ctrl = createAbortController();
        waveControllers.push(ctrl);
        runCandidate(plan[idx], vid, contentType, options, usedDevices, deadline, ctrl.signal, outerSignal)
          .then(
            (result) => finishOk(result),
            (error) => {
              if (settled) return;
              if (outerSignal.aborted) {
                finishErr(abortError(outerSignal));
                return;
              }
              failed += 1;
              lastError = error;
              // Fast-fail immediately triggers the next wave instead of waiting for hedge delay.
              if (launched < plan.length) {
                launchIndex(launched);
                return;
              }
              if (failed >= plan.length) {
                if (useDynamicPolicy && plan.every(item => item.emptyIdentity)
                    && appSource.canTrySingleEpisode() && now() < deadline) {
                  recoverSingleEpisode().then(finishOk, finishErr);
                  return;
                }
                finishErr(lastError || Object.assign(new Error('App 多节点竞速全部失败'), { code: 'EMPTY_RESPONSE' }));
              }
            },
          );
      };

      launchIndex(0);
      for (let i = 1; i < plan.length; i += 1) {
        const waitMs = Number(hedgeDelaysMs[i] ?? (i * 500));
        const timer = setTimeout(() => launchIndex(i), Math.max(0, waitMs));
        timers.push(timer);
      }
    });

    const registeredKeys = [];
    let sharedWaiter = null;
    if (options.bypassCache !== true && batchList.length > 1) {
      sharedWaiter = racePromise.catch(() => null);
      for (const siblingVid of batchList) {
        const key = cacheKeyOf(contentType, siblingVid);
        if (!inFlightBatch.has(key)) {
          inFlightBatch.set(key, sharedWaiter);
          registeredKeys.push(key);
        }
      }
    }
    try {
      return await racePromise;
    } finally {
      for (const key of registeredKeys) {
        if (inFlightBatch.get(key) === sharedWaiter) {
          inFlightBatch.delete(key);
        }
      }
    }
  }

  const reset = () => {
    hostPicker.reset();
    devicePool.reset();
    modelCache.clear();
    inFlightBatch.clear();
    routeCooldownUntil.clear();
    winningRouteKind = '';
    winningRouteHits = 0;
    singleTabPreferUntil = 0;
  };

  return {
    fetchAppRacePlayUrl,
    reset,
    _hostPicker: hostPicker,
    _devicePool: devicePool,
    _modelCache: modelCache,
  };
}

const defaultInstance = createAppRaceSource();

module.exports = {
  DEFAULT_EDGE_HOSTS,
  PRELOAD_EDGE_HOSTS,
  DEFAULT_ROUTE_KINDS,
  createHostPicker,
  createSpareDevicePool,
  createAppRaceSource,
  fetchAppRacePlayUrl: defaultInstance.fetchAppRacePlayUrl,
  reset: defaultInstance.reset,
};
