const { normalizeStealthWakeRegion } = require('./stealth-region');

// Move the same live renderer into a native macOS panel; media sessions stay intact.
function createStealthController({ screen, getWindow, BaseWindow, View, getWakeRegion = () => undefined, platform = process.platform, env = process.env }) {
  let previous = null;
  let timer = null;
  let concealed = false;
  let panel = null;
  let contentView = null;
  let closingPanel = false;
  // Wayland 不向客户端暴露全局光标位置：getCursorScreenPoint 会返回失效坐标，
  // 自动隐身一旦触发（opacity 0 + 鼠标穿透）就永远无法唤回，表现为整个界面消失。
  // Wayland 会话下禁用自动隐身，小窗仍可缩小、置顶与拖动。
  const waylandSession = platform === 'linux' && (String(env?.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland' || Boolean(env?.WAYLAND_DISPLAY));
  const send = () => {
    const main = getWindow();
    if (main && !main.isDestroyed()) main.webContents.send('stealth-state', { enabled: !!previous, concealed });
  };
  const reveal = win => { concealed = false; win.setIgnoreMouseEvents(false); win.setOpacity(1); };
  const setEnabled = enabled => {
    let win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (enabled === !!previous) return;
    if (!enabled) {
      clearInterval(timer); timer = null;
      const saved = previous;
      previous = null;
      concealed = false;
      if (panel) {
        const host = panel;
        panel = null;
        host.setIgnoreMouseEvents(false);
        win.setIgnoreMouseEvents(false);
        host.setContentView(new View());
        win.setContentView(contentView);
        contentView = null;
        if (!closingPanel) host.close();
        win.show(); win.focus();
        win.webContents.focus();
        send();
        return;
      }
      reveal(win);
      win.setMinimumSize(...saved.minimum);
      win.setBounds(saved.bounds);
      win.setAlwaysOnTop(saved.onTop);
      win.setVisibleOnAllWorkspaces?.(saved.visibleOnAllWorkspaces, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.setFullScreenable(true);
      if (saved.maximized) win.maximize();
      send();
      return;
    }
    previous = { bounds: win.getNormalBounds(), minimum: win.getMinimumSize(), onTop: win.isAlwaysOnTop(), maximized: win.isMaximized(),
      visibleOnAllWorkspaces: typeof win.isVisibleOnAllWorkspaces === 'function' ? win.isVisibleOnAllWorkspaces() : false };
    if (platform === 'darwin') {
      try {
        panel = new BaseWindow({ type: 'panel', show: false, title: win.getTitle() });
        contentView = win.contentView;
        win.setContentView(new View());
        panel.setContentView(contentView);
      } catch (error) {
        if (contentView) win.setContentView(contentView);
        panel?.destroy(); panel = null; contentView = null; previous = null;
        throw error;
      }
      panel.on('close', () => {
        closingPanel = true;
        try { if (previous) setEnabled(false); }
        finally { closingPanel = false; }
      });
      win.hide();
      win = panel;
    }
    if (win.isMaximized()) win.unmaximize();
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    const width = Math.min(400, area.width), height = Math.min(600, area.height);
    win.setMinimumSize(Math.min(300, width), Math.min(360, height));
    win.setBounds({ width, height, x: Math.max(area.x, Math.min(cursor.x - Math.round(width / 2), area.x + area.width - width)), y: Math.max(area.y, Math.min(cursor.y - 60, area.y + area.height - height)) });
    win.setAlwaysOnTop(true);
    // Keep the app's Dock identity while changing the window's workspace visibility.
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setFullScreenable(false);
    reveal(win);
    if (panel) { panel.show(); panel.focus(); getWindow().webContents.focus(); }
    send();
    timer = setInterval(() => {
      if (win.isDestroyed()) { clearInterval(timer); timer = null; return; }
      if (waylandSession) return;
      const p = screen.getCursorScreenPoint(), b = win.getBounds();
      const outside = win.isMinimized() || p.x < b.x || p.x >= b.x + b.width || p.y < b.y || p.y >= b.y + b.height;
      const region = concealed ? normalizeStealthWakeRegion(getWakeRegion()) : null;
      const insideWakeRegion = region && !outside && p.x >= b.x + b.width * region.x && p.x < b.x + b.width * (region.x + region.width)
        && p.y >= b.y + b.height * region.y && p.y < b.y + b.height * (region.y + region.height);
      const nextConcealed = concealed ? !insideWakeRegion : outside;
      if (nextConcealed === concealed) return;
      concealed = nextConcealed;
      // Native polling can wake a click-through window without relying on DOM mouse events.
      win.setOpacity(concealed ? 0 : 1);
      win.setIgnoreMouseEvents(concealed);
      send();
    }, 100);
    timer.unref?.();
  };
  return { setEnabled, get enabled() { return !!previous; }, dispose() {
    if (previous) setEnabled(false);
    clearInterval(timer); timer = null; previous = null; concealed = false;
    panel?.destroy(); panel = null; contentView = null;
  } };
}
module.exports = { createStealthController };
