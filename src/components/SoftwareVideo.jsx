import React, { useLayoutEffect, useRef } from 'react';
import { attachSoftwareVideo } from '../softwareVideo.mjs';

let playerModule;
const loadPlayer = async () => {
  if (!playerModule) {
    playerModule = import(/* @vite-ignore */ new URL('software/avplayer/avplayer.js', document.baseURI).href)
      .catch(error => {
        playerModule = null;
        throw error;
      });
  }
  return (await playerModule).default;
};

export default function SoftwareVideo({ videoRef, src, extension = 'mp4', softBackend, onBackendChange, onBeforeDestroy, ...props }) {
  const elementRef = useRef(null);
  const controller = useRef(null);
  const onBeforeDestroyRef = useRef(onBeforeDestroy);
  const onBackendChangeRef = useRef(onBackendChange);
  onBeforeDestroyRef.current = onBeforeDestroy;
  onBackendChangeRef.current = onBackendChange;
  useLayoutEffect(() => {
    const video = elementRef.current;
    videoRef.current = video;
    controller.current = attachSoftwareVideo(video, loadPlayer, new URL('software', document.baseURI).href.replace(/\/$/, ''), {
      backend: softBackend,
      onBackendChange: (backend, reason) => {
        onBackendChangeRef.current?.(backend, reason);
        try {
          if (backend === 'webcodecs') window.electronAPI?.setHevcCache?.({ status: 'ok', reason: 'webcodecs verified' });
          else if (backend === 'wasm' && reason) window.electronAPI?.setHevcCache?.({ status: 'bad', reason });
        } catch {}
      },
    });
    return () => {
      // Save the decoder-clock position before destroy removes the currentTime accessor.
      onBeforeDestroyRef.current?.();
      controller.current.destroy();
      controller.current = null;
      if (videoRef.current === video) videoRef.current = null;
    };
  }, [videoRef, softBackend]);
  useLayoutEffect(() => { controller.current.load(src, extension); }, [src, extension]);
  return <video {...props} ref={elementRef} />;
}
