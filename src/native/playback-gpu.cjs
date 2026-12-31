// Chromium 152 is the branch shipped with the affected macOS build.
function needsAnime4KOptIn(platform, chromium) {
  return platform === 'darwin' && Number(chromium?.split('.')[0]) === 152;
}

function createPlaybackGpuState(platform, chromium, readFeatureStatus, notify) {
  const anime4kRequiresOptIn = needsAnime4KOptIn(platform, chromium);
  const affectedPlatform = platform === 'darwin';
  let gpuExit = null;
  let gpuInterrupted = false;
  let videoDecode = 'unknown';

  const snapshot = () => ({ anime4kRequiresOptIn, gpuExit, gpuInterrupted, videoDecode });
  return {
    snapshot,
    childGone(details) {
      if (!affectedPlatform || details?.type !== 'GPU' || !details.reason || details.reason === 'clean-exit') return;
      gpuExit = details.reason;
      gpuInterrupted = true;
      videoDecode = 'unknown';
      notify(snapshot());
    },
    infoUpdated() {
      if (!affectedPlatform) return;
      const previousDecode = videoDecode;
      const previousExit = gpuExit;
      const feature = readFeatureStatus()?.video_decode;
      videoDecode = feature === 'enabled' ? 'enabled'
        : /^(?:disabled|unavailable|software)(?:_|$)/.test(feature || '') ? 'unavailable' : 'unknown';
      if (videoDecode === 'enabled') gpuExit = null;
      if (previousDecode !== videoDecode || previousExit !== gpuExit) notify(snapshot());
    },
  };
}

module.exports = { createPlaybackGpuState, needsAnime4KOptIn };
