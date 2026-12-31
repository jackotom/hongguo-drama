const SOFT_BACKEND_KEY = 'hongguo.softBackend';
const WEBCODECS_CACHE_KEY = 'hongguo.hevc.webcodecs';
export const SOFT_BACKENDS = ['auto', 'webcodecs', 'wasm'];

export function normalizeSoftBackend(value) {
  return SOFT_BACKENDS.includes(value) ? value : 'auto';
}

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readHevcWebCodecsCache(storage = defaultStorage()) {
  try {
    const raw = storage?.getItem?.(WEBCODECS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && (parsed.status === 'ok' || parsed.status === 'bad')) return parsed;
  } catch {}
  return null;
}

export function writeHevcWebCodecsCache(status, reason = '', storage = defaultStorage()) {
  try {
    if (!status) {
      storage?.removeItem?.(WEBCODECS_CACHE_KEY);
      return null;
    }
    const entry = { status, reason: String(reason || ''), updatedAt: Date.now() };
    storage?.setItem?.(WEBCODECS_CACHE_KEY, JSON.stringify(entry));
    return entry;
  } catch {
    return null;
  }
}

export function resolveSoftBackend({
  preference,
  hasWebCodecs = typeof VideoDecoder !== 'undefined',
  storage = defaultStorage(),
} = {}) {
  const pref = normalizeSoftBackend(preference ?? storage?.getItem?.(SOFT_BACKEND_KEY));
  if (pref === 'wasm') return 'wasm';
  if (!hasWebCodecs) return 'wasm';
  if (pref === 'webcodecs') return 'webcodecs';
  const cached = readHevcWebCodecsCache(storage);
  if (cached?.status === 'bad') return 'wasm';
  return 'webcodecs';
}

// Feed decoded frames/audio to a real video element, so fullscreen, PiP and frame capture still work.
export function attachSoftwareVideo(video, loadPlayer, wasmBaseUrl, options = {}) {
  const nativePlay = video.play.bind(video), nativePause = video.pause.bind(video);
  const removeAttribute = video.removeAttribute.bind(video);
  const storage = options.storage ?? defaultStorage();
  const hasWebCodecs = typeof options.hasWebCodecs === 'boolean' ? options.hasWebCodecs : (typeof VideoDecoder !== 'undefined');
  // StrictMode re-runs layout effects on the same element; clear a previous destroy flag
  // so the fresh adapter can persist positions again.
  try { delete video.__softwareDestroyed; } catch {}
  let session, source = '', rate = video.playbackRate || 1, seeking = false, ended = false, error = null;
  let destroyed = false, desiredPlayback = false, playPromise, playIntent = 0;
  let activeBackend = resolveSoftBackend({ preference: options.backend, hasWebCodecs, storage });
  const emit = name => video.dispatchEvent(new Event(name));
  const current = state => !destroyed && session === state && !state?.failed;
  const bounded = promise => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('软件解码启动超时，请重试或切回自动解码')), 20000);
    })]).finally(() => clearTimeout(timer));
  };
  // AVPlayer's seek/pause/play are asynchronous; keep the native element's synchronous controls ordered.
  const enqueue = (state, action) => {
    const pending = (state?.operations || state?.ready || Promise.resolve()).then(() => {
      if (!current(state) || !state?.loaded) throw new DOMException('Playback cancelled', 'AbortError');
      return bounded(action());
    });
    if (state) state.operations = pending.catch(() => {});
    return pending;
  };
  const release = state => {
    if (!state) return;
    if (state.released) return state.released;
    state.stream?.getTracks().forEach(track => track.stop());
    state.released = state.player ? bounded(state.player.destroy()).catch(() => {}) : Promise.resolve();
    return state.released;
  };
  const fail = (state, reason) => {
    if (!current(state)) return;
    const resumePosition = video.currentTime;
    const shouldResume = desiredPlayback;
    if (state.backend === 'webcodecs' && !state.fellBackToWasm) {
      state.failed = true;
      state.fellBackToWasm = true;
      const msg = reason?.message || 'WebCodecs 解码失败';
      writeHevcWebCodecsCache('bad', msg, storage);
      activeBackend = 'wasm';
      options.onBackendChange?.('wasm', msg);
      release(state);
      load(state.source, state.ext, { forceBackend: 'wasm', resumeAt: resumePosition > 0 ? resumePosition : state.resumeAt, autoPlay: shouldResume });
      return;
    }
    state.position = resumePosition;
    state.failed = true;
    desiredPlayback = false; playIntent++; nativePause();
    release(state);
    error = { code: 3, message: reason?.message || '软件解码失败，请切回自动解码或尝试转码播放' };
    emit('error');
  };
  const load = (nextSource, extension = 'mp4', loadOpts = {}) => {
    source = nextSource || '';
    const ext = extension || 'mp4';
    const backend = loadOpts.forceBackend || resolveSoftBackend({ preference: options.backend, hasWebCodecs, storage });
    activeBackend = backend;
    desiredPlayback = Boolean(loadOpts.autoPlay); playIntent++; ended = false; error = null; seeking = false; playPromise = null;
    nativePause(); video.srcObject = null;
    const previous = session;
    const state = session = {
      source,
      ext,
      backend,
      player: null,
      stream: null,
      resumeAt: loadOpts.resumeAt ?? null,
      markedOk: false,
    };
    const released = release(previous);
    emit('emptied');
    state.ready = bounded((async () => {
      await released;
      if (!state.source || !current(state)) return;
      const AVPlayer = await loadPlayer();
      if (!current(state)) return;
      state.stream = new MediaStream();
      const useWebCodecs = backend === 'webcodecs';
      const player = state.player = new AVPlayer({ container: state.stream, wasmBaseUrl,
        enableHardware: useWebCodecs, enableWebCodecs: useWebCodecs, enableWebGPU: false,
        enableWorker: true, checkUseMSE: () => false });
      player.on('time', () => {
        if (!current(state)) return;
        if (useWebCodecs && !state.markedOk) {
          state.markedOk = true;
          writeHevcWebCodecsCache('ok', 'webcodecs verified', storage);
          options.onBackendChange?.('webcodecs', '');
        }
        if (desiredPlayback && !video.paused && !seeking) state.position = null;
        emit('timeupdate');
      });
      player.on('seeking', () => { if (current(state)) { seeking = true; emit('seeking'); } });
      player.on('seeked', () => { if (current(state)) { seeking = false; emit('seeked'); emit('timeupdate'); } });
      player.on('ended', () => {
        if (!current(state)) return;
        ended = true; desiredPlayback = false; playIntent++; nativePause(); emit('timeupdate'); emit('ended');
      });
      player.on('error', reason => fail(state, reason));
      player.setVolume(1);
      player.setPlaybackRate(rate);
      await player.load(state.source, { ext: state.ext, isLive: false });
      if (!current(state)) return;
      state.duration = Number(player.getDuration()) / 1000;
      state.loaded = true;
      emit('durationchange'); emit('loadedmetadata');
      if (loadOpts.autoPlay && current(state)) {
        video.play().catch(() => {});
      }
    })());
    state.ready.catch(reason => fail(state, reason));
  };
  const descriptors = {
    src: { get: () => source, set: value => { source = value || ''; } },
    currentSrc: { get: () => session?.source || '' },
    softBackend: { get: () => activeBackend },
    duration: { get: () => session?.duration || 0 },
    currentTime: { get: () => session?.position ?? (session?.loaded ? Number(session.player.currentTime) / 1000 : 0), set: value => {
      if (!Number.isFinite(value) || value < 0) return;
      const state = session;
      if (state) state.position = value;
      if (state) state.resumeAt = null;
      ended = false;
      enqueue(state, () => state.player.seek(BigInt(Math.round(value * 1000)))).catch(reason => fail(state, reason));
    } },
    playbackRate: { get: () => rate, set: value => {
      if (!Number.isFinite(value) || value < 0.25 || value > 4) return;
      rate = value; session?.player?.setPlaybackRate(value); emit('ratechange');
    } },
    seeking: { get: () => seeking },
    ended: { get: () => ended },
    error: { get: () => error },
    load: { value: () => load(source) },
    play: { value: () => {
      desiredPlayback = true;
      if (playPromise?.intent === playIntent) return playPromise.pending;
      const state = session;
      const intent = playIntent;
      const pending = enqueue(state, async () => {
        if (!desiredPlayback || intent !== playIntent) throw new DOMException('Playback cancelled', 'AbortError');
        if (ended) { ended = false; await state.player.seek(0n); }
        else if (state.resumeAt != null) {
          const position = state.resumeAt; state.resumeAt = null;
          await state.player.seek(BigInt(Math.round(position * 1000)));
        }
        // Tracks are added by play(); attach the stream first to consume the first generated frame.
        if (video.srcObject !== state.stream) video.srcObject = state.stream;
        await bounded(state.player.play());
        if (!current(state) || !desiredPlayback || intent !== playIntent) { await state.player.pause(); throw new DOMException('Playback cancelled', 'AbortError'); }
        return nativePlay();
      });
      playPromise = { pending, intent };
      pending.catch(reason => {
        if (reason?.name === 'AbortError') return;
        if (reason?.name === 'NotAllowedError') {
          desiredPlayback = false;
          playIntent++;
          nativePause();
          if (current(state) && state.loaded) enqueue(state, () => state.player.pause()).catch(() => {});
          return;
        }
        fail(state, reason);
      });
      pending.finally(() => { if (playPromise?.pending === pending) playPromise = null; }).catch(() => {});
      return pending;
    } },
    pause: { value: () => {
      const position = video.currentTime;
      desiredPlayback = false; playIntent++; nativePause();
      const state = session;
      if (state?.loaded) { state.position = position; state.resumeAt = position; }
      if (state) enqueue(state, () => state.player.pause()).catch(() => {});
    } },
    removeAttribute: { value: name => { if (name === 'src') source = ''; removeAttribute(name); } },
  };
  for (const descriptor of Object.values(descriptors)) descriptor.configurable = true;
  Object.defineProperties(video, descriptors);
  return { load, getBackend: () => activeBackend, destroy() {
    destroyed = true; desiredPlayback = false;
    // Player persists the position after unmount; once these accessors are removed the
    // element falls back to its native (media-free) clock, so flag the transition first.
    try { video.__softwareDestroyed = true; } catch {}
    nativePause(); video.srcObject = null;
    release(session);
    for (const name of Object.keys(descriptors)) delete video[name];
  } };
}
