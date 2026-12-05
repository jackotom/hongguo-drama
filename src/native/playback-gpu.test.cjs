const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPlaybackGpuState, needsAnime4KOptIn } = require('./playback-gpu.cjs');

test('Anime4K opt-in targets the affected macOS runtime', () => {
  assert.equal(needsAnime4KOptIn('darwin', '152.0.7977.169'), true);
  assert.equal(needsAnime4KOptIn('win32', '152.0.7977.169'), false);
  assert.equal(needsAnime4KOptIn('darwin', '151.0.0.0'), false);
});

test('saved Anime4K is opt-in on the affected runtime and can be suspended', () => {
  const { effectiveEnhancementMode } = require('../videoEnhancement.js');
  const options = { requiresOptIn: true, optedIn: false, suspended: false };
  assert.equal(effectiveEnhancementMode('anime4k', options), 'original');
  assert.equal(effectiveEnhancementMode('anime4k', { ...options, optedIn: true }), 'anime4k');
  assert.equal(effectiveEnhancementMode('anime4k', { ...options, optedIn: true, suspended: true }), 'original');
  assert.equal(effectiveEnhancementMode('sharpen', { ...options, suspended: true }), 'sharpen');
  assert.equal(effectiveEnhancementMode('anime4k', { ...options, requiresOptIn: false }), 'anime4k');
});

test('hardware decoder state follows GPU loss and recovery', () => {
  let feature = 'enabled';
  const updates = [];
  const state = createPlaybackGpuState('darwin', '152.0.7977.169',
    () => ({ video_decode: feature }), update => updates.push(update));
  state.infoUpdated();
  state.childGone({ type: 'GPU', reason: 'clean-exit' });
  state.childGone({ type: 'Utility', reason: 'crashed' });
  assert.equal(updates.length, 1);
  assert.equal(state.snapshot().gpuInterrupted, false);
  state.childGone({ type: 'GPU', reason: 'crashed' });
  assert.deepEqual(state.snapshot(), { anime4kRequiresOptIn: true, gpuExit: 'crashed', gpuInterrupted: true, videoDecode: 'unknown' });
  feature = 'unavailable_off';
  state.infoUpdated();
  assert.deepEqual(state.snapshot(), { anime4kRequiresOptIn: true, gpuExit: 'crashed', gpuInterrupted: true, videoDecode: 'unavailable' });
  feature = 'enabled';
  state.infoUpdated();
  assert.deepEqual(state.snapshot(), { anime4kRequiresOptIn: true, gpuExit: null, gpuInterrupted: true, videoDecode: 'enabled' });
  assert.equal(updates.length, 4);
});
