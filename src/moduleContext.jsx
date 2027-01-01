import React, { useSyncExternalStore } from 'react';
import { normalizeDisabledModules, isModuleDisabledInSet } from './sidebarModules.mjs';

// 轻量外部存储模式（兼容 check-ui-state.cjs 精简 react mock，不依赖 React.createContext！）
let currentDisabledSet = new Set();
let currentPreset = 'full';
let snapshotVersion = 0;
const listeners = new Set();

function emit() {
  snapshotVersion += 1;
  for (const listener of listeners) {
    try { listener(); } catch {}
  }
}

export function setActiveModuleState(disabledModules, preset = 'full') {
  const norm = normalizeDisabledModules(disabledModules);
  const nextSet = new Set(norm);
  const sameSize = nextSet.size === currentDisabledSet.size;
  const sameItems = sameSize && norm.every((id) => currentDisabledSet.has(id));
  if (sameItems && preset === currentPreset) return;
  currentDisabledSet = nextSet;
  currentPreset = preset || 'full';
  emit();
}

export function getActiveDisabledModulesSet() {
  return currentDisabledSet;
}

export function getActiveModulePreset() {
  return currentPreset;
}

export function isModuleEnabledSync(moduleId) {
  return !isModuleDisabledInSet(moduleId, currentDisabledSet);
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return snapshotVersion;
}

export function useModuleEnabled(moduleId) {
  if (typeof React?.useSyncExternalStore === 'function') {
    useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  }
  return !isModuleDisabledInSet(moduleId, currentDisabledSet);
}

export function useDisabledModules() {
  if (typeof React?.useSyncExternalStore === 'function') {
    useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  }
  return currentDisabledSet;
}
