import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachSoftwareVideo,
  resolveSoftBackend,
  readHevcWebCodecsCache,
  writeHevcWebCodecsCache,
} from '../../softwareVideo.mjs';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeFakeVideo() {
  const listeners = new Map();
  return {
    paused: true,
    playbackRate: 1,
    srcObject: null,
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    removeAttribute() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    },
  };
}

test('resolveSoftBackend honors preference and cached hevc.bad state', () => {
  const storage = makeMemoryStorage();
  assert.equal(resolveSoftBackend({ preference: 'auto', hasWebCodecs: true, storage }), 'webcodecs');
  assert.equal(resolveSoftBackend({ preference: 'wasm', hasWebCodecs: true, storage }), 'wasm');
  assert.equal(resolveSoftBackend({ preference: 'auto', hasWebCodecs: false, storage }), 'wasm');

  writeHevcWebCodecsCache('bad', 'decoder error', storage);
  assert.equal(resolveSoftBackend({ preference: 'auto', hasWebCodecs: true, storage }), 'wasm');
  assert.equal(resolveSoftBackend({ preference: 'webcodecs', hasWebCodecs: true, storage }), 'webcodecs');
});

test('attachSoftwareVideo falls back from WebCodecs to WASM on error and caches bad state', async () => {
  const origMediaStream = globalThis.MediaStream;
  globalThis.MediaStream = class { getTracks() { return []; } };
  const storage = makeMemoryStorage();
  const created = [];
  const changes = [];

  class FakeAVPlayer {
    constructor(opts) {
      this.opts = opts;
      this.handlers = new Map();
      this.currentTime = 0n;
      created.push(opts);
    }
    on(ev, fn) { this.handlers.set(ev, fn); }
    setVolume() {}
    setPlaybackRate() {}
    getDuration() { return 10000n; }
    async load() {
      if (this.opts.enableWebCodecs) {
        throw new Error('webcodecs hevc unsupported');
      }
    }
    async play() {}
    async pause() {}
    async seek() {}
    async destroy() {}
  }

  try {
    const video = makeFakeVideo();
    const adapter = attachSoftwareVideo(video, async () => FakeAVPlayer, 'file:///software', {
      backend: 'auto',
      hasWebCodecs: true,
      storage,
      onBackendChange: (b, reason) => changes.push({ b, reason }),
    });

    adapter.load('hg-stream://play/1');
    await new Promise(r => setTimeout(r, 30));

    assert.equal(created.length, 2);
    assert.equal(created[0].enableWebCodecs, true);
    assert.equal(created[1].enableWebCodecs, false);
    assert.equal(adapter.getBackend(), 'wasm');
    assert.equal(readHevcWebCodecsCache(storage)?.status, 'bad');
    assert.equal(changes[0]?.b, 'wasm');
    adapter.destroy();
  } finally {
    globalThis.MediaStream = origMediaStream;
  }
});
