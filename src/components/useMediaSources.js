import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { BUILTIN_MEDIA_SOURCES, createMediaSourcesStore } from './mediaSourcesModel.mjs';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);

const store = createMediaSourcesStore(() => window.electronAPI.getMediaSources
  ? window.electronAPI.getMediaSources() : Promise.resolve({ success: true, sources: BUILTIN_MEDIA_SOURCES }));
window.addEventListener('custom-sources-changed', () => store.refresh(true));
window.electronAPI.onMediaSourcesChanged?.(() => store.refresh(true));

export function notifyMediaSourcesChanged() {
  window.dispatchEvent(new Event('custom-sources-changed'));
}
export default function useMediaSources() {
  const multiSourcesEnabled = useModuleEnabled('multi_sources');
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => {
    if (multiSourcesEnabled) store.refresh();
  }, [multiSourcesEnabled]);
  return useMemo(() => {
    if (multiSourcesEnabled) return state;
    const primary = (state.sources || BUILTIN_MEDIA_SOURCES).filter((item) => item.id === 'hongguo');
    return {
      ...state,
      sources: primary.length ? primary : [BUILTIN_MEDIA_SOURCES[0]],
    };
  }, [multiSourcesEnabled, state]);
}
