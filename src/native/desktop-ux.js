/**
 * 桌面端窗口体验增强模块：
 * - 窗口透明度调节（0.25–1.0）
 * - 鼠标穿透（含全局热键与托盘还原防卡死）
 * - 系统托盘常驻与隐藏到托盘
 * - 播放防系统休眠（powerSaveBlocker）
 * - 竖屏贴合窗口尺寸计算与调整
 * - 播放器纯画面 PNG 截图保存
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { normalizeBossKey } = require('./boss-key');

const MIN_OPACITY = 0.25;
const MAX_OPACITY = 1;
const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;
const DEFAULT_PASSTHROUGH_KEY = 'CommandOrControl+Shift+T';

function normalizePassthroughKey(accelerator) {
  const cleaned = String(accelerator ?? '').trim();
  if (!cleaned) return '';
  if (cleaned.length > 64) throw new Error('快捷键格式无效');
  const validated = normalizeBossKey({ enabled: true, accelerator: cleaned }).accelerator;
  const parts = cleaned.split('+').map(part => part.trim()).filter(Boolean);
  const usesCommandOrControl = parts.slice(0, -1).some(part => /^(?:commandorcontrol|cmdorctrl)$/i.test(part));
  if (!usesCommandOrControl) return validated;
  const platformMod = process.platform === 'darwin' ? 'Command' : 'Control';
  return validated.split('+').map((part, idx, arr) => (
    idx < arr.length - 1 && part === platformMod ? 'CommandOrControl' : part
  )).join('+');
}

function clampOpacity(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return MAX_OPACITY;
  return Math.max(MIN_OPACITY, Math.min(MAX_OPACITY, Math.round(num * 100) / 100));
}

function sanitizeFilenamePart(value, fallback = '红果短剧') {
  const text = String(value || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return text || fallback;
}

function computePortraitFitBounds(currentBounds, workArea, videoWidth, videoHeight) {
  const vw = Number(videoWidth);
  const vh = Number(videoHeight);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    throw new Error('视频画面尺寸尚未就绪，请开始播放后再试');
  }
  const area = {
    x: Number(workArea?.x) || 0,
    y: Number(workArea?.y) || 0,
    width: Math.max(480, Number(workArea?.width) || 1280),
    height: Math.max(560, Number(workArea?.height) || 800),
  };
  const ratio = vw / vh;
  const maxHeight = Math.max(560, Math.floor(area.height * 0.88));
  const maxWidth = Math.max(360, Math.floor(area.width * 0.88));
  const chromeHeight = 56;
  const preferredHeight = Math.min(maxHeight, Math.max(600, Number(currentBounds?.height) || maxHeight));
  let videoH = Math.max(360, preferredHeight - chromeHeight);
  let width = Math.round(videoH * ratio);
  if (width > maxWidth) {
    width = maxWidth;
    videoH = Math.round(width / ratio);
  }
  const minW = ratio < 0.85 ? 420 : 520;
  width = Math.max(minW, Math.min(maxWidth, width));
  const height = Math.max(560, Math.min(maxHeight, videoH + chromeHeight));
  const cx = Number.isFinite(currentBounds?.x) ? currentBounds.x + Math.round((currentBounds.width || width) / 2) : area.x + Math.round(area.width / 2);
  const cy = Number.isFinite(currentBounds?.y) ? currentBounds.y + Math.round((currentBounds.height || height) / 2) : area.y + Math.round(area.height / 2);
  const x = Math.max(area.x, Math.min(area.x + area.width - width, cx - Math.round(width / 2)));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, cy - Math.round(height / 2)));
  return { x, y, width, height };
}

function parsePngDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') throw new Error('截图数据无效');
  const trimmed = dataUrl.trim();
  if (trimmed.length > Math.ceil(MAX_SCREENSHOT_BYTES * 1.4) + 64) {
    throw new Error('截图大小超出限制');
  }
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(trimmed);
  if (!match) throw new Error('仅支持 PNG 格式截图');
  const raw = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  if (!raw.length || raw.length > MAX_SCREENSHOT_BYTES) throw new Error('截图大小超出限制');
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (raw.length < 8 || !raw.subarray(0, 8).equals(pngSig)) throw new Error('截图内容不是有效的 PNG 图片');
  return raw;
}

function createDesktopUxController({
  app,
  Tray,
  Menu,
  nativeImage,
  powerSaveBlocker,
  globalShortcut,
  screen,
  getMainWindow,
  getSettings,
  saveSettingsPatch,
  sendToRenderer,
  isQuitting = () => false,
  onQuit = () => app?.quit?.(),
  isStealthEnabled = () => false,
  onExitStealth = () => {},
  onBeforeShow = null,
  getConflictingShortcut = null,
  getWindowLayout = () => 'landscape',
  onPortraitFitApply = null,
  onPortraitFitRestore = null,
  iconPath = '',
  appTitle = '红果短剧',
  getAppTitle = null,
  isEnabled = () => true,
}) {
  let opacity = MAX_OPACITY;
  let passthrough = false;
  let previousAlwaysOnTop = null;
  let passthroughKey = '';
  let passthroughKeyInitialized = false;
  let passthroughShortcutRegistered = false;
  let keepAwakeId = null;
  let tray = null;
  let trayHasVisibleIcon = false;
  let portraitFitted = false;
  let preFitBounds = null;
  let preFitLayout = 'landscape';
  let screenshotSeq = 0;
  let interfaceLanguage = 'zh-CN';

  function mainWin() {
    const win = getMainWindow?.();
    return win && !win.isDestroyed?.() ? win : null;
  }

  function resolveIconPath() {
    if (!iconPath) return '';
    const unpacked = iconPath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    if (unpacked !== iconPath && fs.existsSync(unpacked)) return unpacked;
    if (fs.existsSync(iconPath)) return iconPath;
    return '';
  }

  function notifyPortraitFit() {
    sendToRenderer?.('portrait-fit-state', { fitted: portraitFitted });
  }

  function notifyPassthrough() {
    sendToRenderer?.('mouse-passthrough-state', {
      enabled: passthrough,
      key: passthroughKey,
      shortcutRegistered: passthroughShortcutRegistered,
    });
    updateTrayMenu();
  }

  function showMainWindow() {
    try { onBeforeShow?.(); } catch {}
    const win = mainWin();
    if (!win) {
      app?.emit?.('activate');
      return;
    }
    if (passthrough) setMousePassthrough(false);
    if (win.isMinimized?.()) win.restore();
    win.show?.();
    win.focus?.();
  }

  function currentAppTitle() {
    if (typeof getAppTitle === 'function') return getAppTitle(interfaceLanguage) || appTitle;
    if (appTitle === '红果短剧') {
      if (interfaceLanguage === 'en') return 'Hongguo Drama';
      if (interfaceLanguage === 'zh-TW') return '紅果短劇';
      if (interfaceLanguage === 'vi') return 'Hồng Quả';
    }
    return appTitle;
  }

  function trayLabel(zhCN, en, zhTW = zhCN, vi = en) {
    if (interfaceLanguage === 'en') return en;
    if (interfaceLanguage === 'zh-TW') return zhTW;
    if (interfaceLanguage === 'vi') return vi;
    return zhCN;
  }

  function updateTrayMenu() {
    if (!tray || tray.isDestroyed?.() || !Menu?.buildFromTemplate) return;
    const title = currentAppTitle();
    const items = [
      { label: trayLabel(`显示 ${title}`, `Show ${title}`, `顯示 ${title}`, `Hiện ${title}`), click: () => showMainWindow() },
    ];
    if (passthrough) {
      items.push({ label: trayLabel('关闭鼠标穿透', 'Disable Click-Through', '關閉滑鼠穿透', 'Tắt xuyên chuột'), click: () => setMousePassthrough(false) });
    }
    if (isStealthEnabled()) {
      items.push({ label: trayLabel('退出隐身小窗', 'Exit Mini Window', '離開隱身小窗', 'Thoát cửa sổ nhỏ'), click: () => onExitStealth() });
    }
    items.push({ type: 'separator' });
    items.push({ label: trayLabel(`退出 ${title}`, `Quit ${title}`, `結束 ${title}`, `Thoát ${title}`), click: () => onQuit() });
    tray.setContextMenu(Menu.buildFromTemplate(items));
  }

  function setInterfaceLanguage(language) {
    interfaceLanguage = ['zh-CN', 'zh-TW', 'en', 'vi'].includes(language) ? language : 'zh-CN';
    if (tray && !tray.isDestroyed?.()) {
      tray.setToolTip?.(currentAppTitle());
      updateTrayMenu();
    }
  }

  function ensureTray() {
    if (tray && !tray.isDestroyed?.()) {
      updateTrayMenu();
      return tray;
    }
    if (!Tray || !nativeImage) return null;
    try {
      const resolvedIcon = resolveIconPath();
      let image = resolvedIcon
        ? nativeImage.createFromPath(resolvedIcon)
        : nativeImage.createEmpty();
      const hasIcon = !image.isEmpty?.();
      if (hasIcon) {
        image = image.resize({ width: 18, height: 18 });
      }
      tray = new Tray(image);
      trayHasVisibleIcon = hasIcon;
      tray.setToolTip?.(currentAppTitle());
      tray.on?.('double-click', () => showMainWindow());
      tray.on?.('click', () => {
        if (process.platform !== 'darwin') showMainWindow();
      });
      updateTrayMenu();
      return tray;
    } catch {
      tray = null;
      trayHasVisibleIcon = false;
      return null;
    }
  }

  function destroyTrayIfUnused() {
    const trayEnabled = getSettings?.()?.tray_enabled === true;
    if (!trayEnabled && !passthrough && tray && !tray.isDestroyed?.()) {
      tray.destroy();
      tray = null;
      trayHasVisibleIcon = false;
    }
  }

  function getConfiguredPassthroughKey() {
    if (passthroughKeyInitialized) return passthroughKey;
    const raw = getSettings?.()?.mouse_passthrough_key;
    if (raw === undefined) return DEFAULT_PASSTHROUGH_KEY;
    return String(raw || '').trim();
  }

  function hasConflictingShortcut(normalizedKey) {
    if (!normalizedKey || typeof getConflictingShortcut !== 'function') return false;
    try {
      const other = String(getConflictingShortcut() || '').trim();
      if (!other) return false;
      const canonicalA = normalizeBossKey({ enabled: true, accelerator: normalizedKey }).accelerator;
      const canonicalB = normalizeBossKey({ enabled: true, accelerator: other }).accelerator;
      return canonicalA === canonicalB;
    } catch {
      return false;
    }
  }

  function registerPassthroughShortcut(accelerator) {
    const prevKey = passthroughKey;
    const prevRegistered = passthroughShortcutRegistered;
    let nextKey = '';
    try {
      nextKey = normalizePassthroughKey(accelerator);
    } catch {
      return false;
    }
    if (nextKey && hasConflictingShortcut(nextKey)) return false;
    if (prevKey && prevRegistered && globalShortcut?.unregister) {
      try { globalShortcut.unregister(prevKey); } catch {}
    }
    passthroughShortcutRegistered = false;
    if (!nextKey || !globalShortcut?.register) {
      passthroughKey = nextKey;
      passthroughKeyInitialized = true;
      return false;
    }
    let registered = false;
    try {
      registered = Boolean(globalShortcut.register(nextKey, () => {
        setMousePassthrough(!passthrough);
      }));
    } catch {
      registered = false;
    }
    if (!registered) {
      // 注册失败时尽量恢复原先可用的快捷键，避免用户失去恢复通道。
      if (prevKey && prevRegistered && prevKey !== nextKey) {
        try {
          passthroughShortcutRegistered = Boolean(globalShortcut.register(prevKey, () => {
            setMousePassthrough(!passthrough);
          }));
          passthroughKey = prevKey;
        } catch {
          passthroughShortcutRegistered = false;
          passthroughKey = prevKey;
        }
      }
      return false;
    }
    passthroughKey = nextKey;
    passthroughKeyInitialized = true;
    passthroughShortcutRegistered = true;
    return true;
  }

  function setOpacity(value) {
    const next = clampOpacity(value);
    opacity = next;
    const win = mainWin();
    if (win && typeof win.setOpacity === 'function') {
      win.setOpacity(next);
    }
    sendToRenderer?.('window-opacity-changed', { opacity: next });
    return { success: true, opacity: next };
  }

  function getOpacity() {
    return { success: true, opacity };
  }

  function setMousePassthrough(enabled) {
    const next = Boolean(enabled);
    const win = mainWin();
    if (!win) return { success: false, error: '主窗口尚未就绪' };
    if (next) {
      ensureTray();
      const configuredKey = getConfiguredPassthroughKey();
      if (!passthroughShortcutRegistered && configuredKey) {
        registerPassthroughShortcut(configuredKey);
      }
      const hasRecoveryTray = Boolean(tray && !tray.isDestroyed?.() && (trayHasVisibleIcon || !iconPath));
      if (!passthroughShortcutRegistered && !hasRecoveryTray) {
        destroyTrayIfUnused();
        return {
          success: false,
          error: '无法开启鼠标穿透：全局快捷键不可用且系统托盘图标未就绪，已取消以防窗口无法恢复',
        };
      }
      if (!passthrough) {
        previousAlwaysOnTop = typeof win.isAlwaysOnTop === 'function' ? Boolean(win.isAlwaysOnTop()) : false;
      }
      if (typeof win.setAlwaysOnTop === 'function') win.setAlwaysOnTop(true, 'floating');
    } else if (passthrough && previousAlwaysOnTop !== null) {
      if (typeof win.setAlwaysOnTop === 'function') win.setAlwaysOnTop(previousAlwaysOnTop);
      previousAlwaysOnTop = null;
    }
    if (typeof win.setIgnoreMouseEvents === 'function') {
      win.setIgnoreMouseEvents(next, next ? { forward: true } : undefined);
    }
    passthrough = next;
    if (!next) destroyTrayIfUnused();
    notifyPassthrough();
    return {
      success: true,
      enabled: passthrough,
      key: passthroughKey,
      shortcutRegistered: passthroughShortcutRegistered,
    };
  }

  function getMousePassthrough() {
    return {
      success: true,
      enabled: passthrough,
      key: getConfiguredPassthroughKey(),
      shortcutRegistered: passthroughShortcutRegistered,
    };
  }

  function setMousePassthroughKey(accelerator, { persist = true } = {}) {
    let normalized = '';
    try {
      normalized = normalizePassthroughKey(accelerator);
    } catch (error) {
      return { success: false, error: error?.message || '快捷键格式无效' };
    }
    if (normalized && hasConflictingShortcut(normalized)) {
      return { success: false, error: '该快捷键与老板键冲突，请换一组按键' };
    }
    const registered = registerPassthroughShortcut(normalized);
    if (normalized && !registered && globalShortcut?.register) {
      return { success: false, error: '该全局快捷键已被其他程序占用，请换一个组合键' };
    }
    if (!normalized && passthrough) {
      const hasRecoveryTray = Boolean(tray && !tray.isDestroyed?.() && (trayHasVisibleIcon || !iconPath));
      if (!hasRecoveryTray) setMousePassthrough(false);
    }
    if (persist) {
      try { saveSettingsPatch?.({ mouse_passthrough_key: normalized }); } catch {}
    }
    notifyPassthrough();
    return { success: true, key: passthroughKey, shortcutRegistered: passthroughShortcutRegistered };
  }

  function syncPassthroughKey(accelerator) {
    return setMousePassthroughKey(accelerator, { persist: false });
  }

  function setKeepAwake(enabled) {
    const want = Boolean(enabled);
    if (!powerSaveBlocker) return { success: true, active: false };
    if (want) {
      if (keepAwakeId === null || !powerSaveBlocker.isStarted?.(keepAwakeId)) {
        keepAwakeId = powerSaveBlocker.start('prevent-display-sleep');
      }
      return { success: true, active: true };
    }
    if (keepAwakeId !== null) {
      try {
        if (powerSaveBlocker.isStarted?.(keepAwakeId)) powerSaveBlocker.stop(keepAwakeId);
      } catch {}
      keepAwakeId = null;
    }
    return { success: true, active: false };
  }

  function getPortraitFit() {
    return { success: true, fitted: portraitFitted };
  }

  function clearPortraitFit() {
    if (!portraitFitted && !preFitBounds) return;
    portraitFitted = false;
    preFitBounds = null;
    notifyPortraitFit();
  }

  function restorePortraitWindow() {
    const win = mainWin();
    if (!win) {
      clearPortraitFit();
      return { success: false, error: '主窗口尚未就绪' };
    }
    const targetLayout = preFitLayout || 'landscape';
    const targetBounds = preFitBounds ? { ...preFitBounds } : null;
    portraitFitted = false;
    preFitBounds = null;
    if (onPortraitFitRestore) {
      onPortraitFitRestore({ layout: targetLayout, bounds: targetBounds });
    } else if (targetBounds) {
      const minW = targetLayout === 'portrait' ? 340 : 640;
      const minH = targetLayout === 'portrait' ? 480 : 440;
      win.setMinimumSize?.(Math.min(minW, targetBounds.width), Math.min(minH, targetBounds.height));
      win.setBounds(targetBounds);
    }
    notifyPortraitFit();
    return { success: true, fitted: false, bounds: targetBounds || win.getBounds(), layout: targetLayout };
  }

  function fitPortraitWindow({ videoWidth, videoHeight, restore = false } = {}) {
    if (restore || (portraitFitted && !videoWidth && !videoHeight)) {
      return restorePortraitWindow();
    }
    if (portraitFitted) {
      return restorePortraitWindow();
    }
    const win = mainWin();
    if (!win) return { success: false, error: '主窗口尚未就绪' };
    if (isStealthEnabled()) return { success: false, error: '请先退出隐身小窗' };
    if (win.isFullScreen?.()) return { success: false, error: '全屏状态下无法贴合窗口，请先退出全屏' };
    const vw = Number(videoWidth);
    const vh = Number(videoHeight);
    if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
      return { success: false, error: '视频画面尺寸尚未就绪，请开始播放后再试' };
    }
    const beforeNormal = win.getNormalBounds?.() || win.getBounds();
    const beforeLayout = getWindowLayout?.() || 'landscape';
    if (win.isMaximized?.()) win.unmaximize?.();
    const current = win.getBounds();
    const display = screen?.getDisplayMatching?.(current);
    const bounds = computePortraitFitBounds(current, display?.workArea, videoWidth, videoHeight);
    preFitBounds = beforeNormal ? { ...beforeNormal } : { ...current };
    preFitLayout = beforeLayout;
    if (onPortraitFitApply) {
      onPortraitFitApply({ previousBounds: preFitBounds, previousLayout: preFitLayout, bounds });
    } else {
      win.setMinimumSize?.(Math.min(340, bounds.width), Math.min(480, bounds.height));
      win.setBounds(bounds);
    }
    portraitFitted = true;
    notifyPortraitFit();
    return { success: true, fitted: true, bounds, layout: 'portrait' };
  }

  async function saveVideoScreenshot({ dataUrl, seriesTitle = '', vidIndex = 0 } = {}) {
    const raw = parsePngDataUrl(dataUrl);
    let baseDir = '';
    try { baseDir = app?.getPath?.('pictures') || ''; } catch {}
    if (!baseDir) {
      try { baseDir = app?.getPath?.('downloads') || app?.getPath?.('userData') || ''; } catch {}
    }
    if (!baseDir) throw new Error('无法定位本机图片保存目录');
    const dir = path.join(baseDir, '红果短剧截图');
    await fsp.mkdir(dir, { recursive: true });
    const nowDate = new Date();
    const pad = (n, len = 2) => String(n).padStart(len, '0');
    screenshotSeq = (screenshotSeq + 1) % 1000;
    const stamp = `${nowDate.getFullYear()}${pad(nowDate.getMonth() + 1)}${pad(nowDate.getDate())}-${pad(nowDate.getHours())}${pad(nowDate.getMinutes())}${pad(nowDate.getSeconds())}-${pad(nowDate.getMilliseconds(), 3)}${screenshotSeq ? `-${screenshotSeq}` : ''}`;
    const titlePart = sanitizeFilenamePart(seriesTitle, '红果短剧');
    const epPart = Number(vidIndex) > 0 ? `-第${Math.floor(Number(vidIndex))}集` : '';
    const fileName = `${titlePart}${epPart}-${stamp}.png`;
    const filePath = path.join(dir, fileName);
    await fsp.writeFile(filePath, raw);
    return { success: true, filePath, fileName };
  }

  function hideToTray() {
    const win = mainWin();
    if (!win) return { success: false, error: '主窗口尚未就绪' };
    const currentTray = ensureTray();
    const hasUsableTray = Boolean(currentTray && !currentTray.isDestroyed?.() && (trayHasVisibleIcon || !iconPath));
    if (!hasUsableTray) {
      return { success: false, error: '系统托盘不可用，无法隐藏到托盘' };
    }
    if (passthrough) setMousePassthrough(false);
    win.hide?.();
    return { success: true };
  }

  function syncTraySetting(enabled) {
    if (enabled) ensureTray();
    else destroyTrayIfUnused();
    return { success: true, enabled: Boolean(enabled) };
  }

  function handleWindowClose(event) {
    if (isQuitting()) return false;
    if (typeof isEnabled === 'function' && !isEnabled()) return false;
    if (getSettings?.()?.tray_enabled === true) {
      const result = hideToTray();
      if (result?.success) {
        event.preventDefault();
        return true;
      }
    }
    return false;
  }

  function start() {
    const settings = getSettings?.() || {};
    if (settings.tray_enabled === true) ensureTray();
    const key = settings.mouse_passthrough_key === undefined
      ? DEFAULT_PASSTHROUGH_KEY
      : String(settings.mouse_passthrough_key || '').trim();
    passthroughKey = '';
    passthroughKeyInitialized = true;
    if (key) registerPassthroughShortcut(key);
  }

  function onWindowClosed() {
    setKeepAwake(false);
    opacity = MAX_OPACITY;
    passthrough = false;
    previousAlwaysOnTop = null;
    portraitFitted = false;
    preFitBounds = null;
    destroyTrayIfUnused();
  }

  function dispose() {
    setKeepAwake(false);
    const win = mainWin();
    if (passthrough) {
      try { win?.setIgnoreMouseEvents?.(false); } catch {}
      if (previousAlwaysOnTop !== null) {
        try { win?.setAlwaysOnTop?.(previousAlwaysOnTop); } catch {}
      }
      passthrough = false;
      previousAlwaysOnTop = null;
      try { notifyPassthrough(); } catch {}
    }
    if (opacity !== MAX_OPACITY) {
      try { setOpacity(MAX_OPACITY); } catch { opacity = MAX_OPACITY; }
    }
    if (portraitFitted) {
      try { restorePortraitWindow(); } catch {
        portraitFitted = false;
        preFitBounds = null;
      }
    } else {
      preFitBounds = null;
    }
    if (!isQuitting() && win && typeof win.isVisible === 'function' && !win.isVisible()) {
      try { showMainWindow(); } catch {}
    }
    if (passthroughKey && passthroughShortcutRegistered && globalShortcut?.unregister) {
      try { globalShortcut.unregister(passthroughKey); } catch {}
    }
    passthroughShortcutRegistered = false;
    if (tray && !tray.isDestroyed?.()) {
      try { tray.destroy(); } catch {}
      tray = null;
      trayHasVisibleIcon = false;
    }
  }

  return {
    start,
    dispose,
    onWindowClosed,
    setOpacity,
    getOpacity,
    setMousePassthrough,
    toggleMousePassthrough: () => setMousePassthrough(!passthrough),
    getMousePassthrough,
    setMousePassthroughKey,
    syncPassthroughKey,
    setKeepAwake,
    fitPortraitWindow,
    restorePortraitWindow,
    getPortraitFit,
    clearPortraitFit,
    saveVideoScreenshot,
    hideToTray,
    showMainWindow,
    syncTraySetting,
    handleWindowClose,
    updateTrayMenu,
    setInterfaceLanguage,
  };
}

module.exports = {
  MIN_OPACITY,
  MAX_OPACITY,
  DEFAULT_PASSTHROUGH_KEY,
  normalizePassthroughKey,
  clampOpacity,
  sanitizeFilenamePart,
  computePortraitFitBounds,
  parsePngDataUrl,
  createDesktopUxController,
};
