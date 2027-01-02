export const SIDEBAR_VISIBILITY_STORAGE_KEY = 'hongguo:hidden-sidebar-items:v1';
export const SIDEBAR_VISIBILITY_EVENT = 'hongguo-sidebar-visibility-changed';
export const PURE_WATCH_MODE_STORAGE_KEY = 'hongguo:pure-watch-mode:v1';
export const PURE_WATCH_HIDDEN_IDS = Object.freeze(['feed', 'immersive', 'account']);
export const DISABLED_MODULES_MIRROR_KEY = 'hongguo:disabled-modules-mirror:v1';
export const MODULE_PRESET_MIRROR_KEY = 'hongguo:module-preset-mirror:v1';
export const MODULES_CHANGED_EVENT = 'hongguo-modules-changed';

const PURE_WATCH_HIDDEN_SET = new Set(PURE_WATCH_HIDDEN_IDS);

// 5 项不可关闭底座（始终常驻）
export const CORE_BASE_MODULES = Object.freeze([
  { id: 'core_settings', label: '软件设置与外观语言', desc: '开关总控台、外观主题、多语言与恢复默认入口' },
  { id: 'core_playback', label: '核心点播播放引擎', desc: '视频解码、选集续播、本机断点与流媒体播放底座' },
  { id: 'core_network', label: '网络代理与安全护栏', desc: '系统/手动代理、直连防护与渲染进程安全隔离' },
  { id: 'core_storage', label: '本地持久化与缓存清理', desc: '剧库/设置原子落盘、便携版迁移与磁盘缓存清理' },
  { id: 'core_window', label: '窗口基础操控', desc: '横竖屏布局切换、置顶、缩放与窗口尺寸记忆' },
]);

export const MODULE_GROUPS = Object.freeze([
  { id: 'discover', label: '内容发现与刷剧' },
  { id: 'playback', label: '记录、互动与播放增强' },
  { id: 'desktop', label: '桌面摸鱼与界面效率' },
  { id: 'system', label: '下载、账号、多源与运维' },
]);

// 17 个高内聚可选 DIY 模块
export const APP_MODULES = Object.freeze([
  // A. 内容发现与刷剧
  {
    id: 'discover_browse',
    label: '发现短剧',
    group: 'discover',
    pageId: 'browse',
    desc: '分类片库与热门榜单浏览；关闭后隐藏侧边栏与各页引导入口。',
  },
  {
    id: 'hot_feed',
    label: '热播推荐',
    group: 'discover',
    pageId: 'feed',
    desc: '热播信息流与随机推荐剧集；关闭后不缓存推荐流数据。',
  },
  {
    id: 'new_dramas',
    label: '新剧查询',
    group: 'discover',
    pageId: 'new-dramas',
    desc: '新剧推荐、上新日历与新剧预约榜；关闭后停止设备预热与排期请求。',
  },
  {
    id: 'immersive_feed',
    label: '沉浸刷剧',
    group: 'discover',
    pageId: 'immersive',
    desc: '全屏上下滑刷剧与口味偏好过滤；关闭后释放内嵌播放与刷剧缓存。',
  },
  {
    id: 'search_resolve',
    label: '搜索与链接解析',
    group: 'discover',
    pageId: 'download',
    desc: '剧名搜索、分享链接与口令解析；关闭后隐藏全站搜索入口。',
  },
  // B. 记录、互动与播放增强
  {
    id: 'watch_history',
    label: '观看记录与追剧提醒',
    group: 'playback',
    pageId: 'history',
    desc: '观看历史、15 分钟自动追更与续作提醒；关闭后停止后台追剧轮询与通知。',
  },
  {
    id: 'danmaku_community',
    label: '弹幕与社区互动',
    group: 'playback',
    pageId: '',
    desc: '时间轴弹幕、本集评论、点赞互动与创作者主页；关闭后零弹幕请求。',
  },
  {
    id: 'playback_enhance',
    label: '播放画质与进阶控制',
    group: 'playback',
    pageId: '',
    desc: 'Anime4K 画质增强、关灯模式、大集连播、选季/续作检索、截图与外部播放器。',
  },
  {
    id: 'dlna_cast',
    label: '局域网投屏',
    group: 'playback',
    pageId: '',
    desc: 'DLNA 搜索电视与局域网投流；关闭后立即释放 UDP 与本地投流端口。',
  },
  // C. 桌面摸鱼与界面效率
  {
    id: 'stealth_desk',
    label: '摸鱼小窗与桌面效率',
    group: 'desktop',
    pageId: '',
    desc: '隐身小窗、画中画、鼠标穿透、透明度、老板键与托盘常驻；关闭后自动注销全局热键。',
  },
  {
    id: 'my_library_nav',
    label: '我的剧库入口',
    group: 'desktop',
    pageId: 'player',
    isPlaybackNavOnly: true,
    desc: '仅控制侧边栏「我的剧库」入口显隐；关闭后点任意剧集播放仍正常打开播放器。',
  },
  {
    id: 'sidebar_quick_tools',
    label: '侧边栏快捷工具组',
    group: 'desktop',
    pageId: '',
    desc: '侧边栏底部「收起菜单」「模块中心」「视觉风格」快捷按钮；关闭保持极简侧边栏。',
  },
  // D. 下载、账号、多源与运维
  {
    id: 'download_suite',
    label: '下载与本地整理套件',
    group: 'system',
    pageId: 'manager',
    desc: '批量/单集下载、下载管理、一键合并、NAS 导出与显卡编码；关闭不删已下文件。',
  },
  {
    id: 'hongguo_account',
    label: '红果账号与云同步',
    group: 'system',
    pageId: 'account',
    desc: '账号登录、云端追更/收藏/预约/消息与云端进度同步；关闭后仅保留本机数据。',
  },
  {
    id: 'multi_sources',
    label: '多片源与自定义来源',
    group: 'system',
    pageId: '',
    desc: '内置海外扩展片源与自定义 JSON 来源管理；关闭后锁定红果主源。',
  },
  {
    id: 'diagnostics_ai',
    label: '播放诊断与 AI 自愈',
    group: 'system',
    pageId: 'diagnostics',
    desc: '播放排障、AI 自检、本地 Agent 桥接与 6 小时动态策略包轮询；关闭后停轮询与桥接。',
  },
  {
    id: 'updates_announcements',
    label: '自动更新与官方公告',
    group: 'system',
    pageId: '',
    desc: '每 6 小时版本更新检查与每 5 分钟紧急公告提醒；关闭后彻底静默无弹窗。',
  },
]);

export const VALID_MODULE_IDS = new Set(APP_MODULES.map((m) => m.id));
export const MODULE_BY_ID = new Map(APP_MODULES.map((m) => [m.id, m]));

export const PAGE_TO_MODULE_ID = Object.freeze({
  browse: 'discover_browse',
  feed: 'hot_feed',
  'new-dramas': 'new_dramas',
  immersive: 'immersive_feed',
  download: 'search_resolve',
  player: 'my_library_nav',
  history: 'watch_history',
  manager: 'download_suite',
  account: 'hongguo_account',
  diagnostics: 'diagnostics_ai',
});

// 4 套一键场景预设
export const MODULE_PRESETS = Object.freeze([
  {
    id: 'full',
    label: '全功能默认',
    desc: '开启全部 17 个功能模块，完整保留所有看剧、下载、社交与工具能力。',
    disabled: Object.freeze([]),
  },
  {
    id: 'minimal_watch',
    label: '极简看剧',
    desc: '保留发现、搜索、剧库与本机观看记录，关闭社交/下载/摸鱼/轮询，零打扰低占用。',
    disabled: Object.freeze([
      'hot_feed',
      'new_dramas',
      'immersive_feed',
      'danmaku_community',
      'playback_enhance',
      'dlna_cast',
      'stealth_desk',
      'download_suite',
      'hongguo_account',
      'multi_sources',
      'diagnostics_ai',
      'updates_announcements',
      'sidebar_quick_tools',
    ]),
  },
  {
    id: 'downloader',
    label: '下载整理专用',
    desc: '聚焦搜索解析、发现短剧、下载合并、NAS 与多片源，释放算力给下载与转码。',
    disabled: Object.freeze([
      'hot_feed',
      'new_dramas',
      'immersive_feed',
      'watch_history',
      'danmaku_community',
      'playback_enhance',
      'dlna_cast',
      'stealth_desk',
      'hongguo_account',
      'sidebar_quick_tools',
    ]),
  },
  {
    id: 'desk_stealth',
    label: '办公摸鱼刷剧',
    desc: '保留沉浸刷剧、发现、记录、画质与隐身小窗/老板键/鼠标穿透，屏蔽弹窗与下载。',
    disabled: Object.freeze([
      'hot_feed',
      'new_dramas',
      'download_suite',
      'dlna_cast',
      'danmaku_community',
      'hongguo_account',
      'multi_sources',
      'diagnostics_ai',
      'updates_announcements',
      'sidebar_quick_tools',
    ]),
  },
]);

export const VALID_PRESET_IDS = new Set([...MODULE_PRESETS.map((p) => p.id), 'custom']);

// 兼容旧版 14 项侧边栏清单
export const SIDEBAR_MODULE_ITEMS = [
  { id: 'browse', label: '发现短剧', group: 'main' },
  { id: 'feed', label: '热播推荐', group: 'main' },
  { id: 'new-dramas', label: '新剧查询', group: 'main' },
  { id: 'immersive', label: '沉浸刷剧', group: 'main' },
  { id: 'download', label: '搜索短剧', group: 'main' },
  { id: 'player', label: '我的剧库', group: 'main' },
  { id: 'history', label: '观看记录', group: 'main' },
  { id: 'manager', label: '下载管理', group: 'main' },
  { id: 'account', label: '红果账号', group: 'main' },
  { id: 'diagnostics', label: '播放诊断', group: 'main' },
  { id: 'collapse', label: '收起菜单', group: 'tools' },
  { id: 'playback-settings', label: '模块中心', group: 'tools' },
  { id: 'theme', label: '视觉风格', group: 'tools' },
  { id: 'update', label: '检查更新', group: 'tools' },
];

const VALID_IDS = new Set(SIDEBAR_MODULE_ITEMS.map((item) => item.id));
const MAIN_PAGE_IDS = SIDEBAR_MODULE_ITEMS.filter((item) => item.group === 'main').map((item) => item.id);

function getStorage(storage) {
  if (storage) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeDisabledModules(value) {
  const result = [];
  if (!value) return result;
  const list = value instanceof Set ? [...value] : Array.isArray(value) ? value : [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item === 'string' && VALID_MODULE_IDS.has(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

export function resolvePresetFromDisabled(disabledModules) {
  const norm = new Set(normalizeDisabledModules(disabledModules));
  for (const preset of MODULE_PRESETS) {
    if (preset.disabled.length === norm.size && preset.disabled.every((id) => norm.has(id))) {
      return preset.id;
    }
  }
  return 'custom';
}

export function getPresetDisabledModules(presetId) {
  const found = MODULE_PRESETS.find((p) => p.id === presetId);
  return found ? [...found.disabled] : [];
}

export function isModuleDisabledInSet(moduleId, disabledSet) {
  if (!moduleId || !VALID_MODULE_IDS.has(moduleId)) return false;
  if (!disabledSet) return false;
  if (disabledSet instanceof Set) return disabledSet.has(moduleId);
  if (Array.isArray(disabledSet)) return disabledSet.includes(moduleId);
  return false;
}

// 将 disabled_modules 映射为侧边栏隐藏项 Set（用于侧边栏、竖屏导航、PageMenu）
export function disabledModulesToHiddenSidebarItems(disabledModules, extraHiddenSidebar = null) {
  const disabled = new Set(normalizeDisabledModules(disabledModules));
  const hidden = sanitizeHiddenSidebarItems(extraHiddenSidebar);
  for (const [pageId, modId] of Object.entries(PAGE_TO_MODULE_ID)) {
    if (disabled.has(modId)) hidden.add(pageId);
  }
  if (disabled.has('sidebar_quick_tools')) {
    hidden.add('collapse');
    hidden.add('playback-settings');
    hidden.add('theme');
  }
  if (disabled.has('updates_announcements')) {
    hidden.add('update');
  }
  return hidden;
}

// 判断某个页面是否被模块系统禁止导航进入（注意：player 是点播核心底座，永不禁止进入！）
export function isPageBlockedByModules(pageId, disabledModules, pureWatchMode = false) {
  if (!pageId || pageId === 'settings' || pageId === 'player') return false;
  if (pureWatchMode === true && isPureWatchHiddenPage(pageId)) return true;
  const modId = PAGE_TO_MODULE_ID[pageId];
  if (!modId) return false;
  return isModuleDisabledInSet(modId, disabledModules);
}

// 从旧版 localStorage 侧边栏隐藏项 + pure_watch_mode 一次性迁移为 disabled_modules
export function migrateLegacyToDisabledModules({ legacyHiddenSidebar = [], pureWatchMode = false } = {}) {
  const disabled = new Set();
  const hiddenSet = sanitizeHiddenSidebarItems(legacyHiddenSidebar);
  for (const [pageId, modId] of Object.entries(PAGE_TO_MODULE_ID)) {
    if (hiddenSet.has(pageId)) disabled.add(modId);
  }
  if (hiddenSet.has('collapse') && hiddenSet.has('playback-settings') && hiddenSet.has('theme')) {
    disabled.add('sidebar_quick_tools');
  }
  if (hiddenSet.has('update')) {
    disabled.add('updates_announcements');
  }
  if (pureWatchMode === true) {
    disabled.add('hot_feed');
    disabled.add('immersive_feed');
    disabled.add('hongguo_account');
    disabled.add('danmaku_community');
  }
  return normalizeDisabledModules(disabled);
}

export function readDisabledModulesMirror(storage) {
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(DISABLED_MODULES_MIRROR_KEY);
    if (raw) return normalizeDisabledModules(JSON.parse(raw));
    // 尚未建立新镜像时，尝试从旧键推导首帧防闪烁状态
    const legacyHidden = readHiddenSidebarItems(store);
    const pure = readPureWatchMode(store);
    if (legacyHidden.size > 0 || pure) {
      return migrateLegacyToDisabledModules({ legacyHiddenSidebar: legacyHidden, pureWatchMode: pure });
    }
    return [];
  } catch {
    return [];
  }
}

export function writeDisabledModulesMirror(disabledModules, presetId, storage) {
  const norm = normalizeDisabledModules(disabledModules);
  const resolvedPreset = VALID_PRESET_IDS.has(presetId) ? presetId : resolvePresetFromDisabled(norm);
  const store = getStorage(storage);
  if (store) {
    try {
      if (norm.length === 0) store.removeItem(DISABLED_MODULES_MIRROR_KEY);
      else store.setItem(DISABLED_MODULES_MIRROR_KEY, JSON.stringify(norm));
      if (resolvedPreset === 'full') store.removeItem(MODULE_PRESET_MIRROR_KEY);
      else store.setItem(MODULE_PRESET_MIRROR_KEY, resolvedPreset);
    } catch {}
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(MODULES_CHANGED_EVENT, {
        detail: { disabledModules: norm, preset: resolvedPreset },
      }));
    }
  } catch {}
  return { disabledModules: norm, preset: resolvedPreset };
}

export function sanitizeHiddenSidebarItems(value) {
  const result = new Set();
  if (!value) return result;
  const list = value instanceof Set ? [...value] : Array.isArray(value) ? value : [];
  for (const item of list) {
    if (typeof item === 'string' && VALID_IDS.has(item)) result.add(item);
  }
  return result;
}

export function readHiddenSidebarItems(storage) {
  const store = getStorage(storage);
  if (!store) return new Set();
  try {
    const raw = store.getItem(SIDEBAR_VISIBILITY_STORAGE_KEY);
    if (!raw) return new Set();
    return sanitizeHiddenSidebarItems(JSON.parse(raw));
  } catch {
    return new Set();
  }
}

export function writeHiddenSidebarItems(hiddenIds, storage) {
  const next = sanitizeHiddenSidebarItems(hiddenIds);
  const store = getStorage(storage);
  if (store) {
    try {
      if (next.size === 0) store.removeItem(SIDEBAR_VISIBILITY_STORAGE_KEY);
      else store.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, JSON.stringify([...next]));
    } catch {}
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SIDEBAR_VISIBILITY_EVENT, { detail: [...next] }));
    }
  } catch {}
  return next;
}

export function toggleSidebarItemVisibility(id, storage) {
  const next = readHiddenSidebarItems(storage);
  if (!VALID_IDS.has(id)) return next;
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return writeHiddenSidebarItems(next, storage);
}

export function resetHiddenSidebarItems(storage) {
  return writeHiddenSidebarItems([], storage);
}

export function readPureWatchMode(storage) {
  const store = getStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(PURE_WATCH_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writePureWatchMode(enabled, storage) {
  const next = enabled === true;
  const store = getStorage(storage);
  if (store) {
    try {
      if (next) store.setItem(PURE_WATCH_MODE_STORAGE_KEY, '1');
      else store.removeItem(PURE_WATCH_MODE_STORAGE_KEY);
    } catch {}
  }
  return next;
}

export function isPureWatchHiddenPage(id) {
  return typeof id === 'string' && PURE_WATCH_HIDDEN_SET.has(id);
}

export function getEffectiveHiddenSidebarItems(hiddenIds, pureWatchMode = false, disabledModules = null) {
  const effective = disabledModules
    ? disabledModulesToHiddenSidebarItems(disabledModules, hiddenIds)
    : sanitizeHiddenSidebarItems(hiddenIds);
  if (pureWatchMode === true) {
    for (const id of PURE_WATCH_HIDDEN_IDS) effective.add(id);
  }
  return effective;
}

export function resolveInitialPage(hiddenIds) {
  const hidden = sanitizeHiddenSidebarItems(hiddenIds);
  for (const id of MAIN_PAGE_IDS) {
    if (!hidden.has(id)) return id;
  }
  return 'settings';
}
