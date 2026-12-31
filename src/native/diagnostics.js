const net = require('node:net');

const LOOPBACK_BYPASS = ['127.0.0.1', 'localhost', '::1'];

function parseProxyHostPort(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const normalized = /^[a-z]+:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`;
    const u = new URL(normalized);
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    return { host, port, isLoopback, protocol: u.protocol };
  } catch (_) {
    return null;
  }
}

function probeTcpPort(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function ensureNoProxyLoopback(env = process.env) {
  const existing = String(env.NO_PROXY || env.no_proxy || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const lower = new Set(existing.map(s => s.toLowerCase()));
  let changed = false;
  for (const host of LOOPBACK_BYPASS) {
    if (!lower.has(host)) {
      existing.push(host);
      lower.add(host);
      changed = true;
    }
  }
  const merged = existing.join(',');
  env.NO_PROXY = merged;
  env.no_proxy = merged;
  return { changed, value: merged };
}

function hasLoopbackBypass(env = process.env) {
  const items = new Set(
    String(env.NO_PROXY || env.no_proxy || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean),
  );
  return items.has('127.0.0.1') && items.has('localhost');
}

function resolveCustomProxyUrl(settings = {}) {
  if (!settings || settings.proxy_mode !== 'custom' || settings.proxy_enabled === false) return '';
  if (typeof settings.proxy_url === 'string' && settings.proxy_url.trim()) {
    return settings.proxy_url.trim();
  }
  if (settings.proxy_enabled !== true) return '';
  const host = String(settings.proxy_host || '').trim();
  if (!host) return '';
  const port = String(settings.proxy_port ?? '').trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`);
    if (!port && !/:\d+\/?$/.test(host)) return '';
    if (port) {
      if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return '';
      url.port = port;
    }
    return url.toString().replace(/\/$/, '');
  } catch (_) {
    return '';
  }
}

async function diagnoseLocalPlay({
  env = process.env,
  settings = {},
  gpuStatus = {},
  ffmpegInfo = null,
  hevcCache = null,
  streamStats = null,
  sqliteStatus = null,
  probePort = probeTcpPort,
} = {}) {
  const checks = [];

  // 1. Loopback & Proxy check
  const envProxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || '';
  const customProxy = resolveCustomProxyUrl(settings);
  const activeProxy = customProxy || envProxy;
  const parsed = parseProxyHostPort(activeProxy);
  const bypassOk = hasLoopbackBypass(env);

  if (parsed?.isLoopback) {
    const reachable = await probePort(parsed.host, parsed.port);
    if (!reachable) {
      checks.push({
        id: 'proxy-loopback',
        name: '本地回环代理',
        status: 'error',
        detail: `检测到本地代理端口 ${parsed.host}:${parsed.port} 未响应，可能导致视频或接口全部失败`,
        suggestion: '点击右侧「立即修复」自动清理失效本地代理并切换直连，或检查代理软件是否已启动。',
        action: 'fix-loopback-proxy',
      });
    } else if (!bypassOk) {
      checks.push({
        id: 'proxy-loopback',
        name: '本地回环代理',
        status: 'warn',
        detail: `代理 ${parsed.host}:${parsed.port} 在线，但 NO_PROXY 缺少 127.0.0.1/localhost，可能拦截本地媒体流`,
        suggestion: '点击右侧「立即修复」将本地地址加入直连白名单，避免代理误拦截本地播放流。',
        action: 'fix-loopback-proxy',
      });
    } else {
      checks.push({
        id: 'proxy-loopback',
        name: '本地回环代理',
        status: 'ok',
        detail: `代理 ${parsed.host}:${parsed.port} 正常且已配置回环直连`,
      });
    }
  } else if (!bypassOk && activeProxy) {
    checks.push({
      id: 'proxy-loopback',
      name: '本地回环代理',
      status: 'warn',
      detail: '已配置代理但 NO_PROXY 未排除 localhost/127.0.0.1',
      suggestion: '点击右侧「立即修复」将本地地址加入直连白名单，避免影响本地媒体缓存与播放。',
      action: 'fix-loopback-proxy',
    });
  } else {
    checks.push({
      id: 'proxy-loopback',
      name: '本地回环代理',
      status: 'ok',
      detail: activeProxy ? '代理配置正常' : '当前为直连模式，无回环代理冲突',
    });
  }

  // 2. HEVC / GPU decode status
  const videoDecode = String(gpuStatus?.video_decode || 'unknown');
  if (hevcCache?.status === 'bad') {
    checks.push({
      id: 'hevc-decode',
      name: 'HEVC 硬解与软解缓存',
      status: 'warn',
      detail: `已标记本机 HEVC 存在兼容问题（${hevcCache.reason || '自动回退软解'}），可在重置后重新探测`,
      suggestion: '当前会自动回退软解播放，可正常观看无需担忧；若升级过系统或显卡驱动，可点「重置缓存」重新探测。',
      action: 'reset-hevc-cache',
    });
  } else if (/unavailable|disabled/i.test(videoDecode)) {
    checks.push({
      id: 'hevc-decode',
      name: 'HEVC 硬解与软解缓存',
      status: 'warn',
      detail: `GPU 视频解码状态为 ${videoDecode}，建议启用 WebCodecs/WASM 软解`,
      suggestion: '不影响正常播放，软件会自动启用内置软解；如遇黑屏有声，可在上方将软解后端切为「仅 WASM 软解」。',
    });
  } else {
    checks.push({
      id: 'hevc-decode',
      name: 'HEVC 硬解与软解缓存',
      status: 'ok',
      detail: `GPU 解码状态：${videoDecode}${hevcCache?.status === 'ok' ? '（已缓存可用）' : ''}`,
    });
  }

  // 3. FFmpeg availability
  if (ffmpegInfo?.ffmpeg) {
    checks.push({
      id: 'ffmpeg',
      name: '本地转码组件 (FFmpeg)',
      status: 'ok',
      detail: `可用（${ffmpegInfo.source || 'bundled'}）`,
    });
  } else {
    checks.push({
      id: 'ffmpeg',
      name: '本地转码组件 (FFmpeg)',
      status: 'warn',
      detail: '未检测到可用 FFmpeg，兼容转码与部分下载封装可能受限',
      suggestion: '不影响正常在线观看，无需担忧；仅兼容转码与部分特殊格式封装会用到，如需使用可重新安装完整包。',
    });
  }

  // 4. Local stream cache & line stats
  if (streamStats) {
    const mb = (Number(streamStats.cachedBytes || 0) / (1024 * 1024)).toFixed(1);
    const total = Number(streamStats.hits || 0) + Number(streamStats.misses || 0);
    const hitRate = total > 0 ? Math.round((streamStats.hits / total) * 100) : 0;
    const bestLine = streamStats.lines?.[0];
    checks.push({
      id: 'stream-cache',
      name: '本地媒体代理缓存',
      status: 'ok',
      detail: `已缓存 ${mb} MB（命中率 ${hitRate}%）${bestLine ? `，最快线路 ${bestLine.host} (${bestLine.avgMs}ms)` : ''}`,
    });
  }

  // 5. SQLite store integrity
  if (sqliteStatus) {
    checks.push({
      id: 'sqlite-store',
      name: '本地数据库 (SQLite)',
      status: sqliteStatus.healthy ? 'ok' : 'warn',
      detail: sqliteStatus.healthy
        ? `完整性校验通过${sqliteStatus.pendingCount ? `（待同步 ${sqliteStatus.pendingCount} 条）` : ''}`
        : `数据库曾触发自愈：${sqliteStatus.message || '已重建'}`,
      ...(sqliteStatus.healthy ? {} : { suggestion: '数据库已自动修复完成，不影响当前正常使用，无需担忧。' }),
    });
  }

  const errorCount = checks.filter(c => c.status === 'error').length;
  const warnCount = checks.filter(c => c.status === 'warn').length;
  const overall = errorCount > 0 ? 'error' : warnCount > 0 ? 'warn' : 'ok';
  const summary = overall === 'ok'
    ? '本地播放环境正常（若仍无法获取剧集或播放，请点击下方「自动获取播放源」测试连通性）。'
    : overall === 'warn'
      ? `可以正常在线播放，无需担忧；以下有 ${warnCount} 项次要提示，可按需查看建议。`
      : `发现 ${errorCount} 项可能影响正常播放的问题，请按下方建议修复。`;
  return {
    success: true,
    overall,
    summary,
    checkedAt: Date.now(),
    checks,
  };
}

async function fixLoopbackProxy({
  env = process.env,
  settings = {},
  applyProxy,
  saveSettings,
  probePort = probeTcpPort,
} = {}) {
  const actions = [];
  const hadLoopbackBypass = hasLoopbackBypass(env);
  const envVars = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
  const deadEnvKeys = [];
  for (const key of envVars) {
    const parsed = parseProxyHostPort(env[key]);
    if (parsed?.isLoopback) {
      const ok = await probePort(parsed.host, parsed.port);
      if (!ok) {
        deadEnvKeys.push(key);
        delete env[key];
        actions.push(`已清理失效环境变量 ${key}`);
      }
    }
  }

  let nextSettings = { ...settings };
  let switchedToDirect = false;
  const customProxy = resolveCustomProxyUrl(settings);
  if (customProxy) {
    const parsed = parseProxyHostPort(customProxy);
    if (parsed?.isLoopback) {
      const ok = await probePort(parsed.host, parsed.port);
      if (!ok) {
        nextSettings = { ...nextSettings, proxy_enabled: false, proxy_mode: 'direct' };
        switchedToDirect = true;
        actions.push('检测到失效的本地自定义代理，已切换为直连模式');
      }
    }
  } else if (deadEnvKeys.length > 0 && settings.proxy_enabled === true && (settings.proxy_mode || 'system') === 'system') {
    nextSettings = { ...nextSettings, proxy_enabled: false, proxy_mode: 'direct' };
    switchedToDirect = true;
    actions.push('检测到失效的系统回环代理环境变量，已切换为直连模式');
  }

  if (switchedToDirect && typeof saveSettings === 'function') {
    await saveSettings(nextSettings);
  }
  if (typeof applyProxy === 'function') {
    await applyProxy(nextSettings);
    actions.push('已刷新应用网络代理会话');
  }
  // Re-apply loopback bypass and dead-env cleanup after applyProxy so env sync cannot undo them.
  for (const key of deadEnvKeys) {
    delete env[key];
  }
  const bypass = ensureNoProxyLoopback(env);
  if (!hadLoopbackBypass || bypass.changed) {
    actions.unshift('已将 127.0.0.1, localhost, ::1 加入 NO_PROXY');
  }

  return {
    success: true,
    switchedToDirect,
    actions: actions.length ? actions : ['回环代理配置正常，无需额外修复'],
  };
}

async function openFirewallSettings({ platform = process.platform, openExternal, spawn } = {}) {
  if (platform === 'darwin') {
    if (typeof openExternal === 'function') {
      await openExternal('x-apple.systempreferences:com.apple.preference.security?Firewall');
      return { success: true, message: '已打开 macOS 防火墙设置' };
    }
  }
  if (platform === 'win32') {
    if (typeof openExternal === 'function') {
      try {
        await openExternal('windowsdefender://network');
        return { success: true, message: '已打开 Windows 防火墙与网络保护设置' };
      } catch (_) {}
    }
    if (typeof spawn === 'function') {
      spawn('control.exe', ['/name', 'Microsoft.WindowsFirewall'], { detached: true, stdio: 'ignore' });
      return { success: true, message: '已打开 Windows 防火墙控制面板' };
    }
  }
  return {
    success: true,
    unsupported: true,
    message: '请在系统设置中检查防火墙规则（Linux 可检查 ufw / firewalld 是否放行本应用）',
  };
}

module.exports = {
  parseProxyHostPort,
  ensureNoProxyLoopback,
  hasLoopbackBypass,
  diagnoseLocalPlay,
  fixLoopbackProxy,
  openFirewallSettings,
};
