export const SHORTCUT_STORAGE_KEY = 'hongguo:preview:playback-shortcuts:v1';
export const SHORTCUT_EVENT = 'hongguo:playback-shortcuts-changed';
export const SHORTCUT_SPEED_STEPS = Object.freeze([0.25, 0.5, 0.75, 1]);
export const SHORTCUT_VOLUME_STEP = 0.05;
export const SHORTCUT_ACTIONS = [
  { id: 'play', label: '播放 / 暂停', key: 'space' },
  { id: 'holdSpeed', label: '长按临时 2 倍速', key: 'space' },
  { id: 'backward', label: '快退 5 秒', key: 'arrowleft', repeat: true },
  { id: 'forward', label: '快进 5 秒', key: 'arrowright', repeat: true },
  { id: 'previous', label: '上一集', key: 'arrowup' },
  { id: 'next', label: '下一集', key: 'arrowdown' },
  { id: 'autoNext', label: '切换连播', key: 'a' },
  { id: 'slower', label: '减速播放', key: 's', repeat: true },
  { id: 'faster', label: '加速播放', key: 'd', repeat: true },
  { id: 'volumeUp', label: '增大音量', key: 'equal', repeat: true },
  { id: 'volumeDown', label: '减小音量', key: 'minus', repeat: true },
  { id: 'fullscreen', label: '切换全屏', key: 'f' },
];
export const DEFAULT_SHORTCUTS = Object.freeze({
  ...Object.fromEntries(SHORTCUT_ACTIONS.map(action => [action.id, action.key])),
  speedStep: SHORTCUT_SPEED_STEPS[0],
});
const KEY_PATTERN = /^(shift\+)?([a-z0-9]|space|arrowleft|arrowright|arrowup|arrowdown|minus|equal|bracketleft|bracketright|comma|period|numpadadd|numpadsubtract)$/;
const CODE_KEYS = {
  Space: 'space',
  Minus: 'minus',
  Equal: 'equal',
  BracketLeft: 'bracketleft',
  BracketRight: 'bracketright',
  Comma: 'comma',
  Period: 'period',
  NumpadAdd: 'numpadadd',
  NumpadSubtract: 'numpadsubtract',
};
const SYMBOL_KEYS = {
  ' ': 'space',
  '-': 'minus',
  '=': 'equal',
  '[': 'bracketleft',
  ']': 'bracketright',
  ',': 'comma',
  '.': 'period',
};
const VOLUME_FALLBACK_KEYS = {
  volumeUp: ['equal', 'shift+arrowup', 'bracketright', 'numpadadd', 'shift+equal'],
  volumeDown: ['minus', 'shift+arrowdown', 'bracketleft', 'numpadsubtract', 'shift+minus'],
};
const normalizeSpeedStep = value => SHORTCUT_SPEED_STEPS.includes(Number(value)) ? Number(value) : DEFAULT_SHORTCUTS.speedStep;

export function adjustPlaybackRate(rate, action, speedStep = DEFAULT_SHORTCUTS.speedStep) {
  const current = Number.isFinite(Number(rate)) ? Number(rate) : 1;
  const delta = action === 'slower' ? -normalizeSpeedStep(speedStep) : normalizeSpeedStep(speedStep);
  return Math.max(0.25, Math.min(4, current + delta));
}

export function adjustVolume(volume, muted, action, step = SHORTCUT_VOLUME_STEP) {
  const raw = Number(volume);
  const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1;
  if (muted && action === 'volumeDown') return { volume: clamped, muted: true };
  const base = muted ? 0 : clamped;
  const delta = action === 'volumeDown' ? -step : step;
  const next = Math.round(Math.max(0, Math.min(1, base + delta)) * 100) / 100;
  return { volume: next, muted: next === 0 };
}

export function shortcutKey(event) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return null;
  const rawKey = String(event.key || '').toLowerCase();
  let key = CODE_KEYS[event.code || ''] || '';
  if (!key) {
    if (/^Key[A-Z]$/.test(event.code || '')) key = event.code.slice(3).toLowerCase();
    else if (/^Digit[0-9]$/.test(event.code || '')) key = event.code.slice(5);
    else if (rawKey === '+' && !event.shiftKey && !event.code) key = 'numpadadd';
    else key = SYMBOL_KEYS[rawKey] || rawKey;
  }
  const value = `${event.shiftKey ? 'shift+' : ''}${key}`;
  return KEY_PATTERN.test(value) && value !== 'shift+space' ? value : null;
}

export function formatShortcut(value, translate = value => value) {
  if (typeof value !== 'string' || !value) return '';
  const names = {
    space: '空格',
    arrowleft: '←',
    arrowright: '→',
    arrowup: '↑',
    arrowdown: '↓',
    minus: '-',
    equal: '=',
    bracketleft: '[',
    bracketright: ']',
    comma: ',',
    period: '.',
    numpadadd: '小键盘 +',
    numpadsubtract: '小键盘 -',
  };
  return value.split('+').map(key => translate(names[key] || (key === 'shift' ? 'Shift' : key.toUpperCase()))).join(' + ');
}

export function validateShortcuts(bindings, translate = value => value) {
  const seen = new Map();
  for (const action of SHORTCUT_ACTIONS) {
    const key = bindings?.[action.id];
    if (typeof key !== 'string' || !KEY_PATTERN.test(key) || key === 'shift+space') return `${translate(action.label)}的按键不可用`;
    const previous = seen.get(key);
    if (previous && !(previous.id === 'play' && action.id === 'holdSpeed')) return `与「${translate(previous.label)}」冲突，请换一个按键`;
    seen.set(key, action);
  }
  return '';
}

export function readShortcuts() {
  try {
    const stored = JSON.parse(window.localStorage.getItem(SHORTCUT_STORAGE_KEY));
    if (stored && typeof stored === 'object') {
      const migrated = { ...stored };
      if (migrated.holdSpeed === undefined) migrated.holdSpeed = migrated.play;
      const used = new Set(
        SHORTCUT_ACTIONS
          .map(({ id }) => migrated[id])
          .filter(value => typeof value === 'string' && KEY_PATTERN.test(value))
      );
      for (const id of ['volumeUp', 'volumeDown']) {
        if (migrated[id] === undefined) {
          const candidate = VOLUME_FALLBACK_KEYS[id].find(key => !used.has(key)) || DEFAULT_SHORTCUTS[id];
          migrated[id] = candidate;
          used.add(candidate);
        }
      }
      if (!validateShortcuts(migrated)) return {
        ...Object.fromEntries(SHORTCUT_ACTIONS.map(({ id }) => [id, migrated[id]])),
        speedStep: normalizeSpeedStep(migrated.speedStep),
      };
    }
  } catch { /* Missing or damaged preferences use the complete default map. */ }
  return { ...DEFAULT_SHORTCUTS };
}

export function saveShortcuts(bindings) {
  const error = validateShortcuts(bindings);
  if (error) throw new Error(error);
  const saved = {
    ...Object.fromEntries(SHORTCUT_ACTIONS.map(({ id }) => [id, bindings[id]])),
    speedStep: normalizeSpeedStep(bindings.speedStep),
  };
  window.localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(saved));
  window.dispatchEvent(new Event(SHORTCUT_EVENT));
}

export function subscribeShortcuts(onChange) {
  const update = event => {
    if (event.type !== 'storage' || event.key === SHORTCUT_STORAGE_KEY || event.key === null) onChange(readShortcuts());
  };
  window.addEventListener(SHORTCUT_EVENT, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(SHORTCUT_EVENT, update);
    window.removeEventListener('storage', update);
  };
}

export function ignoresPlaybackShortcut(target, key) {
  if (target?.isContentEditable || target?.closest?.('input, select, textarea, [contenteditable]:not([contenteditable="false"]), [data-shortcut-settings], [role="dialog"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="listbox"]')) return true;
  if (target?.closest?.('[data-player-menu]')) {
    // Escape/selection returns focus to the trigger; a closed menu must not keep swallowing playback keys.
    const closedTrigger = target.closest('button[aria-haspopup][aria-expanded="false"]') && target.closest('.player-container');
    if (!closedTrigger || !key || key === ' ' || key === 'Enter') return true;
  }
  return !!(target?.closest?.('button, a') && !target.closest('.player-container'));
}
