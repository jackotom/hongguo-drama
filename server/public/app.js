'use strict';

const $ = (id) => document.getElementById(id);
const state = { authenticated: false, authType: '', modeReady: false, authMode: { passwordLogin: false, tokenLogin: true }, loginMethod: 'token', token: '', session: 0, page: 1, query: '', series: null, tasks: [], taskFilter: 'all', mergeCompatibleDefault: false, mergeDraft: null, selected: new Set(), merging: new Set(), timer: null, refreshing: false, refreshSeq: 0, refreshQueued: false, downloading: false, mergePending: false, retryingFailures: false, queuePaused: false, detailRequest: 0, searchRequest: 0 };
const pending = new Set();
const statusNames = { queued: '等待中', running: '进行中', paused: '已暂停', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

function safeMessage(error) {
  return String(error?.message || error || '操作失败，请稍后重试').replace(/https?:\/\/[^\s<>"']+/gi, '[地址已隐藏]').slice(0, 600);
}

function notice(message, error = false) {
  $('notice').textContent = safeMessage(message);
  $('notice').className = error ? 'notice error' : 'notice';
  $('notice').hidden = !message;
}

async function api(path, body) {
  const session = state.session;
  const controller = new AbortController();
  pending.add(controller);
  const timeout = setTimeout(() => controller.abort(), 60000);
  try {
    const headers = {};
    if (state.authType === 'token' && state.token) headers.Authorization = `Bearer ${state.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
      credentials: state.authType === 'cookie' ? 'same-origin' : 'omit',
      redirect: 'error',
    });
    if (session !== state.session) throw new Error('连接已断开');
    if (response.status === 401 || response.status === 403) {
      const authMessage = state.authType === 'cookie'
        ? '登录已失效或凭据已变更，请重新登录。'
        : '访问令牌无效或已变更，请重新输入。';
      disconnect(authMessage);
      throw new Error(authMessage);
    }
    const data = await response.json().catch(() => { throw new Error(`服务响应异常（HTTP ${response.status}），请检查 NAS 服务。`); });
    if (session !== state.session) throw new Error('连接已断开');
    if (!response.ok || data.success === false) throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(session === state.session ? '请求超时，请检查网络后重试。' : '连接已断开');
    if (error instanceof TypeError) throw new Error('无法连接 NAS，请检查网络和服务状态后重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
    pending.delete(controller);
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('请求超时，请检查网络后重试。');
    if (error instanceof TypeError) throw new Error('无法连接 NAS，请检查网络和服务状态后重试。');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function renderLoginMode() {
  if (!state.modeReady) {
    $('login-password-fields').hidden = true;
    $('login-token-field').hidden = true;
    $('username').required = false;
    $('password').required = false;
    $('token').required = false;
    $('login-hint').textContent = '尚未获取到服务端登录方式，请确认 NAS 服务运行后点击重试。';
    $('login-button').textContent = '重新连接';
    $('login-mode-toggle').hidden = true;
    return;
  }
  const usePassword = state.loginMethod === 'password' && state.authMode.passwordLogin;
  $('login-password-fields').hidden = !usePassword;
  $('login-token-field').hidden = usePassword;
  $('username').required = usePassword;
  $('password').required = usePassword;
  $('token').required = !usePassword;
  $('login-hint').textContent = usePassword
    ? '由 NAS 管理员配置，无默认密码。登录后本浏览器通过 HttpOnly 会话 Cookie 保持 7 天免重登；退出登录将使所有已登录设备下线。'
    : '由 NAS 管理员设置，无默认密码。令牌仅保留在当前页面内存，刷新后需重新输入。';
  $('login-button').textContent = usePassword ? '登录 NAS' : '连接 NAS';
  const both = state.authMode.passwordLogin && state.authMode.tokenLogin;
  $('login-mode-toggle').hidden = !both;
  if (both) $('login-mode-toggle').textContent = usePassword ? '改用访问令牌连接' : '返回账号密码登录';
}

function updateApiAuthDocs() {
  const origin = window.location.origin;
  const { passwordLogin, tokenLogin } = state.authMode;
  const summary = $('api-auth-summary');
  if (passwordLogin && tokenLogin) {
    summary.textContent = '浏览器支持账号密码登录（7 天 HttpOnly 会话 Cookie，退出登录将使所有设备下线）；脚本调用同时支持 Authorization: Bearer <HONGGUO_TOKEN> 与 HTTP Basic（HONGGUO_USER / HONGGUO_PASSWORD）；JSON 请求添加 Content-Type: application/json。';
    $('api-example').textContent = `# 方式 1：Bearer 访问令牌\ncurl -H "Authorization: Bearer $HONGGUO_TOKEN" '${origin}/api/status'\n\n# 方式 2：HTTP Basic 账号密码\ncurl -u "$HONGGUO_USER:$HONGGUO_PASSWORD" '${origin}/api/status'`;
  } else if (passwordLogin) {
    summary.textContent = '浏览器通过 POST /api/login 获取 7 天 HttpOnly 会话 Cookie（退出登录将使所有设备下线）；脚本调用使用 HTTP Basic 鉴权（HONGGUO_USER / HONGGUO_PASSWORD）；JSON 请求添加 Content-Type: application/json。';
    $('api-example').textContent = `# 请先设置环境变量 HONGGUO_USER 和 HONGGUO_PASSWORD\ncurl -u "$HONGGUO_USER:$HONGGUO_PASSWORD" '${origin}/api/status'`;
  } else {
    summary.textContent = '所有接口都需要 Authorization: Bearer <HONGGUO_TOKEN>；JSON 请求添加 Content-Type: application/json。';
    $('api-example').textContent = `# 请先设置环境变量 HONGGUO_TOKEN\ncurl -H "Authorization: Bearer $HONGGUO_TOKEN" '${origin}/api/status'`;
  }
}

function focusLoginInput() {
  if (!state.modeReady) {
    $('login-button').focus();
    return;
  }
  if (state.loginMethod === 'password' && state.authMode.passwordLogin) {
    ($('username').value ? $('password') : $('username')).focus();
  } else {
    $('token').focus();
  }
}

function disconnect(message = '') {
  state.session += 1;
  state.authenticated = false;
  state.authType = '';
  state.token = '';
  clearTimeout(state.timer);
  for (const controller of pending) controller.abort();
  pending.clear();
  state.series = null;
  state.tasks = [];
  state.taskFilter = 'all';
  state.mergeDraft = null;
  state.selected.clear();
  state.merging.clear();
  state.refreshing = false;
  state.refreshQueued = false;
  state.refreshSeq += 1;
  state.downloading = false;
  state.mergePending = false;
  state.retryingFailures = false;
  state.detailRequest += 1;
  state.searchRequest += 1;
  $('app').hidden = true;
  renderLoginMode();
  $('login').hidden = false;
  $('token').value = '';
  $('password').value = '';
  $('login-error').textContent = message;
  $('login-error').hidden = !message;
  $('results').replaceChildren();
  $('tasks').replaceChildren();
  $('episodes').replaceChildren();
  $('detail-content').hidden = true;
  $('detail-empty').hidden = false;
  $('detail-empty').replaceChildren(element('h2', '选择一部短剧'), element('p', '查看分集，再选择保存到 NAS 的内容。'));
  $('search-status').textContent = '输入剧名，找到想保存的短剧。';
  $('search-status').hidden = false;
  $('previous-page').hidden = true;
  $('next-page').hidden = true;
  $('search-button').disabled = false;
  $('search-button').textContent = '搜索';
  $('page-label').textContent = '';
  focusLoginInput();
}

function currentHashView() {
  const hash = window.location.hash.replace(/^#/, '');
  return ['search', 'tasks', 'api'].includes(hash) ? hash : 'search';
}

function showView(view, { updateHash = true } = {}) {
  for (const name of ['search', 'tasks', 'api']) $('view-' + name).hidden = name !== view;
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  if (updateHash && window.location.hash !== `#${view}`) window.history.replaceState(null, '', `#${view}`);
  if (view === 'tasks' && state.authenticated) refreshTasks();
}

function enterApp(data) {
  if (data.authModes) {
    state.authMode = { passwordLogin: Boolean(data.authModes.password), tokenLogin: Boolean(data.authModes.token) };
    state.modeReady = true;
    updateApiAuthDocs();
  }
  $('version').textContent = (data.version || '').replace(/^(\d+\.\d+)\.0$/, '$1');
  $('download-root').textContent = `容器下载目录：${data.downloadRoot || '/downloads'}`;
  state.mergeCompatibleDefault = data.mergeCompatibleDefault === true;
  $('connection-status').textContent = '已连接';
  $('logout').disabled = false;
  $('logout').textContent = state.authType === 'cookie' ? '退出登录' : '断开连接';
  $('logout').title = state.authType === 'cookie' ? '退出登录并使所有已登录设备下线' : '断开当前连接';
  $('login').hidden = true;
  $('app').hidden = false;
  notice('');
  const view = currentHashView();
  showView(view, { updateHash: true });
  if (view === 'search') $('query').focus();
  refreshTasks();
}

async function bootstrap() {
  const session = state.session;
  let modeFetched = false;
  $('login-button').disabled = true;
  $('login-mode-toggle').disabled = true;
  try {
    const response = await fetchWithTimeout('/api/auth/mode', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' }, 15000);
    const mode = await response.json().catch(() => null);
    if (session !== state.session) return;
    if (!response.ok || !mode || mode.success === false) {
      throw new Error(mode?.error || `服务响应异常（HTTP ${response.status}），请检查 NAS 服务。`);
    }
    modeFetched = true;
    state.modeReady = true;
    state.authMode = { passwordLogin: Boolean(mode.passwordLogin), tokenLogin: Boolean(mode.tokenLogin) };
    state.loginMethod = state.authMode.passwordLogin ? 'password' : 'token';
    updateApiAuthDocs();
    if (mode.authenticated && state.authMode.passwordLogin) {
      state.authenticated = true;
      state.authType = 'cookie';
      const data = await api('/status');
      if (session !== state.session) return;
      enterApp(data);
      return;
    }
    disconnect('');
  } catch (error) {
    if (session !== state.session) return;
    if (!modeFetched) state.modeReady = false;
    disconnect(safeMessage(error));
  } finally {
    $('login-button').disabled = false;
    $('login-mode-toggle').disabled = false;
    renderLoginMode();
  }
}

$('login-mode-toggle').addEventListener('click', () => {
  if (!state.modeReady || !(state.authMode.passwordLogin && state.authMode.tokenLogin)) return;
  state.loginMethod = state.loginMethod === 'password' ? 'token' : 'password';
  $('login-error').hidden = true;
  $('password').value = '';
  $('token').value = '';
  renderLoginMode();
  focusLoginInput();
});

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('login-button').disabled) return;
  if (!state.modeReady) {
    $('login-error').hidden = true;
    $('login-button').textContent = '正在连接…';
    await bootstrap();
    return;
  }
  const usePassword = state.loginMethod === 'password' && state.authMode.passwordLogin;
  state.session += 1;
  const session = state.session;
  $('login-button').disabled = true;
  $('login-mode-toggle').disabled = true;
  $('login-button').textContent = usePassword ? '正在登录…' : '正在连接…';
  $('login-error').hidden = true;
  try {
    if (usePassword) {
      const username = $('username').value.trim();
      const password = $('password').value;
      $('password').value = '';
      if (!username || !password) {
        $('login-error').textContent = '请输入账号和密码。';
        $('login-error').hidden = false;
        focusLoginInput();
        return;
      }
      const response = await fetchWithTimeout('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      }, 15000);
      const loginData = await response.json().catch(() => null);
      if (session !== state.session) return;
      if (!response.ok || !loginData || loginData.success === false) {
        $('login-error').textContent = safeMessage(loginData?.error || `登录失败（HTTP ${response.status}）`);
        $('login-error').hidden = false;
        $('password').focus();
        return;
      }
      state.authenticated = true;
      state.authType = 'cookie';
      state.token = '';
    } else {
      const token = $('token').value.trim();
      $('token').value = '';
      if (!token) return;
      state.authenticated = true;
      state.authType = 'token';
      state.token = token;
    }
    const data = await api('/status');
    if (session !== state.session) return;
    enterApp(data);
  } catch (error) {
    if (session === state.session) {
      if (usePassword) {
        state.authenticated = false;
        state.authType = '';
        $('login-error').textContent = safeMessage(error);
        $('login-error').hidden = false;
      } else {
        disconnect(safeMessage(error));
      }
    }
  } finally {
    $('login-button').disabled = false;
    $('login-mode-toggle').disabled = false;
    renderLoginMode();
  }
});
$('logout').addEventListener('click', async () => {
  if ($('logout').disabled) return;
  const wasCookie = state.authType === 'cookie';
  $('logout').disabled = true;
  let logoutError = '';
  if (wasCookie) {
    $('logout').textContent = '正在退出…';
    try {
      const response = await fetchWithTimeout('/api/logout', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        keepalive: true,
      }, 10000);
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        logoutError = safeMessage(data?.error || `服务端退出失败（HTTP ${response.status}），请检查 NAS 服务状态。`);
      }
    } catch (error) {
      logoutError = safeMessage(error);
    }
  }
  $('logout').disabled = false;
  disconnect(logoutError);
});
for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => showView(button.dataset.view));
document.querySelector('.brand').addEventListener('click', (event) => { event.preventDefault(); showView('search'); });

async function search(page) {
  const query = $('query').value.trim();
  if (!query) return;
  const request = ++state.searchRequest;
  const session = state.session;
  $('search-button').disabled = true;
  $('previous-page').disabled = true;
  $('next-page').disabled = true;
  $('search-button').textContent = '搜索中…';
  $('search-status').textContent = '正在搜索…';
  $('search-status').hidden = false;
  notice('');
  try {
    const data = await api(`/search?q=${encodeURIComponent(query)}&page=${page}`);
    if (request !== state.searchRequest || session !== state.session) return;
    state.query = query;
    state.page = page;
    const results = Array.isArray(data.results) ? data.results : [];
    $('results').replaceChildren();
    for (const result of results) {
      const button = element('button', undefined, 'result');
      button.type = 'button';
      button.dataset.seriesId = String(result.series_id);
      button.setAttribute('aria-pressed', String(String(state.series?.series_id) === String(result.series_id)));
      try {
        const cover = new URL(result.cover);
        if (cover.protocol === 'https:' && !cover.username && !cover.password) {
          const img = element('img');
          img.src = cover.href;
          img.alt = '';
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', () => img.remove(), { once: true });
          button.append(img);
        }
      } catch { /* Missing covers do not block selecting a series. */ }
      const label = element('span');
      label.append(element('span', result.series_title || '未命名剧集', 'result-title'));
      label.append(element('span', result.total ? `共 ${result.total} 集 · 查看分集` : '查看分集', 'result-meta'));
      button.append(label);
      button.addEventListener('click', () => loadSeries(result.series_id));
      $('results').append(button);
    }
    $('search-status').textContent = results.length ? '' : '没有找到相关剧集，换个关键词试试。';
    $('search-status').hidden = Boolean(results.length);
    $('page-label').textContent = `第 ${page} 页`;
    $('previous-page').hidden = page <= 1;
    $('next-page').hidden = data.hasMore === false || !results.length;
  } catch (error) {
    if (request !== state.searchRequest || session !== state.session) return;
    $('search-status').textContent = '搜索失败，已保留上次结果。';
    notice(error, true);
  } finally {
    if (request === state.searchRequest) {
      $('search-button').disabled = false;
      $('search-button').textContent = '搜索';
      $('previous-page').disabled = false;
      $('next-page').disabled = false;
    }
  }
}
$('search-form').addEventListener('submit', (event) => { event.preventDefault(); search(1); });
$('previous-page').addEventListener('click', () => { $('query').value = state.query; search(state.page - 1); });
$('next-page').addEventListener('click', () => { $('query').value = state.query; search(state.page + 1); });

async function loadSeries(id) {
  const request = ++state.detailRequest;
  const session = state.session;
  state.series = null;
  state.selected.clear();
  $('detail-content').hidden = true;
  $('detail-empty').hidden = false;
  $('detail-empty').replaceChildren(element('p', '正在读取分集…'));
  notice('');
  try {
    const data = await api(`/series/${encodeURIComponent(id)}`);
    if (request !== state.detailRequest || session !== state.session) return;
    state.series = data.series;
    const episodes = Array.isArray(state.series?.episodes) ? state.series.episodes : [];
    if (!episodes.length) throw new Error('这部剧暂未提供可下载分集，请稍后重试。');
    $('detail-title').textContent = state.series.series_title || '未命名剧集';
    $('episode-total').textContent = `共 ${episodes.length} 集 · 选择需要下载的分集`;
    $('episodes').replaceChildren();
    for (const episode of episodes) {
      const label = element('label', undefined, 'episode');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.value = String(episode.vid);
      const title = episode.title || `第 ${episode.vid_index} 集`;
      checkbox.setAttribute('aria-label', title);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) state.selected.add(checkbox.value);
        else state.selected.delete(checkbox.value);
        updateSelection();
      });
      label.title = title;
      label.append(checkbox, element('span', `第 ${episode.vid_index} 集`));
      $('episodes').append(label);
    }
    for (const button of $('results').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.seriesId === String(id)));
    $('detail-empty').hidden = true;
    $('detail-content').hidden = false;
    updateSelection();
    if (window.matchMedia('(max-width: 760px)').matches) $('detail').scrollIntoView({ block: 'start' });
    $('detail-title').focus({ preventScroll: true });
  } catch (error) {
    if (request !== state.detailRequest || session !== state.session) return;
    state.series = null;
    $('detail-empty').replaceChildren(element('p', safeMessage(error), 'error'));
    const retry = element('button', '重新读取');
    retry.type = 'button';
    retry.addEventListener('click', () => loadSeries(id));
    $('detail-empty').append(retry);
  }
}

function updateSelection() {
  $('selection-count').textContent = `已选 ${state.selected.size} 集`;
  $('download').disabled = state.downloading || !state.selected.size || !state.series;
  $('download').textContent = state.downloading ? '正在提交…' : state.selected.size ? `下载选中 ${state.selected.size} 集` : '下载选中分集';
}
function selectEpisodes(all) {
  state.selected.clear();
  for (const checkbox of $('episodes').querySelectorAll('input')) {
    checkbox.checked = all;
    if (all) state.selected.add(checkbox.value);
  }
  updateSelection();
}
$('select-all').addEventListener('click', () => selectEpisodes(true));
$('clear-selection').addEventListener('click', () => selectEpisodes(false));
$('download').addEventListener('click', async () => {
  if (!state.series || !state.selected.size || $('download').disabled) return;
  const session = state.session;
  const series = state.series;
  state.downloading = true;
  $('download').disabled = true;
  $('download').textContent = '正在提交…';
  try {
    const data = await api('/downloads', { seriesId: String(series.series_id), episodeIds: [...state.selected], quality: $('quality').value });
    if (session !== state.session) return;
    if (state.series === series) selectEpisodes(false);
    notice(`已提交 ${data.tasks?.length || 0} 个下载任务。文件将保存到 NAS。`);
    showView('tasks');
  } catch (error) {
    if (session === state.session) notice(error, true);
  } finally {
    if (session === state.session) { state.downloading = false; updateSelection(); }
  }
});

function selectedMergeableIds() {
  return state.tasks.filter(task => state.merging.has(task.id) && task.type === 'download' && task.status === 'completed' && !task.archived).map(task => task.id);
}
function updateMerge() {
  const mergeable = state.tasks.filter(task => state.merging.has(task.id) && task.type === 'download' && task.status === 'completed' && !task.archived);
  $('merge').textContent = state.mergePending ? '正在检查…' : `合并已选（${mergeable.length}）`;
  const counts = new Map();
  for (const task of mergeable) counts.set(String(task.seriesId), (counts.get(String(task.seriesId)) || 0) + 1);
  $('merge').disabled = state.mergePending || ![...counts.values()].some(count => count >= 2);
  const showMergeControls = ['all', 'completed'].includes(state.taskFilter);
  const hasSelection = state.merging.size > 0;
  $('clear-merge-selection').hidden = !showMergeControls || !hasSelection;
  $('delete-selected').hidden = !showMergeControls || !hasSelection;
  $('delete-selected').disabled = !hasSelection;
  $('delete-selected').textContent = hasSelection ? `删除已选（${state.merging.size}）` : '删除已选';
}

function matchesStatusFilter(task, filter) {
  if (filter === 'archived') return task.archived === true;
  if (task.archived) return false;
  if (filter === 'all') return true;
  if (filter === 'active') return ['queued', 'running', 'paused'].includes(task.status);
  if (filter === 'completed') return task.status === 'completed';
  if (filter === 'failed') return ['failed', 'interrupted', 'cancelled'].includes(task.status);
  return true;
}
function filteredTasks(filter = state.taskFilter, seriesId = $('series-filter').value) {
  return state.tasks.filter(task => (!seriesId || String(task.seriesId) === seriesId) && matchesStatusFilter(task, filter));
}
function countSelectableCompleted(seriesId) {
  const seen = new Set();
  for (const task of state.tasks) {
    const key = `${task.seriesId}:${task.episodeIndex}`;
    if (task.archived || (seriesId && String(task.seriesId) !== seriesId) || task.type !== 'download' || task.status !== 'completed' || seen.has(key)) continue;
    seen.add(key);
  }
  return seen.size;
}
function updateTaskControls(tasks) {
  const seriesId = $('series-filter').value;
  const activeCount = state.tasks.filter(task => !task.archived && ['queued', 'running'].includes(task.status)).length;
  const pausedCount = state.tasks.filter(task => !task.archived && task.status === 'paused').length;
  const stoppableCount = activeCount + pausedCount;
  $('queue-badge').hidden = !state.queuePaused;
  $('pause-all').hidden = state.queuePaused;
  $('pause-all').disabled = activeCount === 0;
  $('pause-all').textContent = activeCount ? `暂停队列（${activeCount}）` : '暂停队列';
  $('resume-all').hidden = !state.queuePaused && pausedCount === 0;
  $('resume-all').disabled = false;
  $('resume-all').textContent = pausedCount ? `继续队列（${pausedCount}）` : '恢复队列';
  $('cancel-all').disabled = stoppableCount === 0;
  $('cancel-all').textContent = stoppableCount ? `取消进行中（${stoppableCount}）` : '取消进行中';

  for (const tab of $('status-tabs').querySelectorAll('[data-filter]')) {
    const key = tab.dataset.filter;
    const count = filteredTasks(key, seriesId).length;
    tab.setAttribute('aria-selected', String(key === state.taskFilter));
    const badge = tab.querySelector('[data-count]');
    if (badge) {
      badge.textContent = String(count);
      badge.className = key === 'failed' && count > 0 ? 'tab-count alert' : 'tab-count';
    }
  }

  const isArchived = state.taskFilter === 'archived';
  $('action-bar-normal').hidden = isArchived;
  $('action-bar-archived').hidden = !isArchived;

  if (isArchived) {
    const restoreCount = tasks.filter(task => task.archived).length;
    $('restore-filtered').disabled = restoreCount === 0 || restoreCount > 1000;
    $('restore-filtered').textContent = restoreCount ? `批量恢复当前记录（${restoreCount}）` : '批量恢复当前记录';
    $('purge-filtered').disabled = restoreCount === 0 || restoreCount > 1000;
    $('purge-filtered').textContent = restoreCount ? `彻底移除当前记录（${restoreCount}）` : '彻底移除当前记录';
    $('archived-hint').textContent = restoreCount > 1000
      ? '当前筛选超过 1000 条，请先在上方按剧集筛选后再批量操作。'
      : '已移除的记录仍保留 NAS 视频文件；可批量恢复或彻底移除记录。';
    return;
  }

  const showMergeControls = ['all', 'completed'].includes(state.taskFilter);
  const selectable = countSelectableCompleted(seriesId);
  $('select-completed').hidden = !showMergeControls;
  $('select-completed').disabled = selectable === 0;
  $('select-completed').textContent = selectable ? `全选已完成（${selectable}）` : '全选已完成';
  $('merge').hidden = !showMergeControls;

  const showRetryControl = ['all', 'failed'].includes(state.taskFilter);
  const retryable = state.tasks.filter(task => !task.archived && (!seriesId || String(task.seriesId) === seriesId) && task.type === 'download' && ['failed', 'interrupted', 'cancelled'].includes(task.status)).length;
  $('retry-failed-series').hidden = !showRetryControl;
  $('retry-failed-series').disabled = state.retryingFailures || retryable === 0;
  $('retry-failed-series').textContent = retryable ? `批量重试（${retryable}）` : '批量重试';
  $('retry-failed-series').className = state.taskFilter === 'failed' && retryable > 0 ? 'primary' : '';
  $('action-divider-left').hidden = !(showMergeControls && showRetryControl);
  $('action-divider-right').hidden = !showMergeControls;

  const archivable = tasks.filter(task => !task.archived && !['queued', 'running', 'paused'].includes(task.status)).length;
  $('archive-filtered').disabled = archivable === 0 || archivable > 1000;
  const archiveTitle = $('archive-filtered').querySelector('.menu-item-title');
  if (archiveTitle) archiveTitle.textContent = archivable ? `移除当前已结束记录（${archivable}）` : '移除当前已结束记录';
  $('archive-filtered-hint').textContent = archivable > 1000
    ? '当前超过 1000 条，请先在上方按剧集筛选'
    : '仅隐藏当前筛选下的已结束记录，保留 NAS 视频';
}
function updateTaskSummary(tasks = filteredTasks()) {
  const downloads = tasks.filter(task => task.type === 'download').length;
  const merges = tasks.filter(task => task.type === 'merge').length;
  const activeTotal = state.tasks.filter(task => !task.archived).length;
  $('tasks-status').textContent = `当前显示 ${tasks.length} 个任务（下载 ${downloads}，合并 ${merges}） · 全部未移除 ${activeTotal} 个任务${state.queuePaused ? ' · 队列已暂停，新任务会等待' : ''} · 每 4 秒自动刷新`;
  $('tasks-status').className = 'hint';
}
function renderTasks() {
  const focused = document.activeElement?.dataset.taskControl;
  const seriesSelect = $('series-filter');
  const selectedSeries = seriesSelect.value;
  const scopedForSeries = state.tasks.filter(task => state.taskFilter === 'archived' ? task.archived : !task.archived);
  const seriesCounts = new Map();
  const seriesTitles = new Map();
  for (const task of scopedForSeries) {
    const id = String(task.seriesId);
    seriesTitles.set(id, task.seriesTitle || '未命名剧集');
    seriesCounts.set(id, (seriesCounts.get(id) || 0) + 1);
  }
  if (selectedSeries && !seriesTitles.has(selectedSeries)) {
    const existing = state.tasks.find(task => String(task.seriesId) === selectedSeries);
    if (existing) { seriesTitles.set(selectedSeries, existing.seriesTitle || '未命名剧集'); seriesCounts.set(selectedSeries, 0); }
  }
  seriesSelect.replaceChildren(new Option('全部剧集', ''));
  for (const [id, title] of seriesTitles) seriesSelect.add(new Option(`${title}（${seriesCounts.get(id) || 0}）`, id));
  seriesSelect.value = seriesTitles.has(selectedSeries) ? selectedSeries : '';
  const tasks = filteredTasks();
  updateTaskControls(tasks);
  updateTaskSummary(tasks);
  $('tasks').replaceChildren();
  if (!tasks.length) $('tasks').append(element('p', state.tasks.length ? '当前筛选下没有任务。' : '还没有下载任务。先搜索剧集并选择分集。', 'empty'));
  for (const task of tasks) {
    const row = element('article', undefined, 'task');
    const eligible = !task.archived && task.status === 'completed';
    const checkbox = element('input', undefined, 'task-check');
    checkbox.type = 'checkbox';
    checkbox.disabled = !eligible;
    checkbox.checked = state.merging.has(task.id);
    checkbox.dataset.taskControl = `select-${task.id}`;
    const episode = task.type === 'merge' ? '合并文件' : `第 ${task.episodeIndex} 集${task.episodeTitle ? ` · ${task.episodeTitle}` : ''}`;
    checkbox.setAttribute('aria-label', `选择：${task.seriesTitle} ${episode}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        if (task.type === 'download') {
          const duplicate = state.tasks.some(item => state.merging.has(item.id) && item.type === 'download' && item.seriesId === task.seriesId && item.episodeIndex === task.episodeIndex);
          if (duplicate) { checkbox.checked = false; notice('同一集只能选择一份视频。', true); return; }
        }
        state.merging.add(task.id);
      } else state.merging.delete(task.id);
      updateMerge();
    });
    const details = element('div');
    details.append(element('div', `${task.seriesTitle || '未命名剧集'} · ${episode}`, 'task-name'));
    const progress = Math.max(0, Math.min(100, Number(task.progress) || 0));
    details.append(element('p', `${task.type === 'merge' ? '合并' : '下载'} · ${statusNames[task.status] || task.status}${task.status === 'running' ? ` · ${Math.round(progress)}%` : ''}`, `task-meta status ${Object.hasOwn(statusNames, task.status) ? task.status : ''}`));
    if (task.type === 'merge' && task.mergeMethod) {
      const encoder = task.mergeEncoder === 'h264_vaapi'
        ? (task.mergeDecoder === 'vaapi' ? 'VA-API 硬件解码+编码' : task.mergeDecoder === 'software' ? 'VA-API 硬件编码（软解）' : 'VA-API 硬件编码')
        : ({
          libx264: 'CPU 编码',
          copy: '无需视频转码',
          h264_nvenc: 'NVIDIA 硬件编码',
          h264_qsv: 'Intel QSV 硬件编码',
          h264_videotoolbox: 'Apple 硬件编码',
          h264_amf: 'AMD 硬件编码',
          h264_mf: 'Windows 硬件编码',
        })[task.mergeEncoder] || '';
      const speed = task.status === 'running' && task.mergeSpeed > 0 ? `速度 ${Number(task.mergeSpeed).toFixed(1)}x` : '';
      const etaSec = Number(task.mergeEtaSeconds);
      const eta = task.status === 'running' && Number.isFinite(etaSec) && etaSec > 0
        ? (etaSec < 60 ? `预计剩余 ${Math.ceil(etaSec)} 秒` : etaSec < 3600 ? `预计剩余 ${Math.floor(etaSec / 60)} 分 ${Math.round(etaSec % 60)} 秒` : `预计剩余 ${Math.floor(etaSec / 3600)} 小时 ${Math.floor((etaSec % 3600) / 60)} 分`)
        : '';
      const modeLabel = task.compatible ? '兼容 H.264' : '';
      details.append(element('p', [task.status === 'running' && task.mergeStage, task.mergeMethod, encoder, modeLabel, speed, eta].filter(Boolean).join(' · '), 'task-meta'));
      if (task.mergeWarning && task.mergeWarning.includes('不可用')) details.append(element('p', task.mergeWarning, 'task-meta'));
    }
    if (task.status === 'running') {
      const bar = element('progress');
      bar.max = 100;
      bar.value = progress;
      bar.setAttribute('aria-label', `${episode}进度`);
      details.append(bar);
    }
    if (task.error) details.append(element('p', safeMessage(task.error), 'task-meta error'));
    if (task.file && task.status === 'completed') details.append(element('p', `保存位置：${task.file}`, 'task-meta'));
    const actions = element('div', undefined, 'task-actions');
    const action = task.archived ? 'restore' : task.status === 'paused' ? 'resume' : ['queued', 'running'].includes(task.status) ? 'cancel' : ['failed', 'interrupted', 'cancelled'].includes(task.status) && !task.recoveredWithoutInputs ? 'retry' : null;
    if (action) {
      const button = element('button', ({ cancel: '取消', retry: '重试', resume: '继续', restore: '恢复记录' })[action]);
      button.type = 'button';
      button.dataset.taskControl = `${action}-${task.id}`;
      button.addEventListener('click', () => taskAction(task.id, action, button));
      actions.append(button);
    }
    if (!task.archived && !['queued', 'running', 'paused'].includes(task.status)) {
      const button = element('button', '删除');
      button.type = 'button';
      button.dataset.taskControl = `delete-${task.id}`;
      button.addEventListener('click', () => openDeleteDialog(task));
      actions.append(button);
    }
    if (task.archived) {
      const button = element('button', '彻底移除记录');
      button.type = 'button';
      button.dataset.taskControl = `purge-${task.id}`;
      button.addEventListener('click', async () => {
        if (!window.confirm('彻底移除这条记录？视频文件保留，但该记录无法通过“已移除记录”恢复。')) return;
        await taskAction(task.id, 'purge', button);
      });
      actions.append(button);
    }
    if (task.recoveredWithoutInputs && task.status !== 'completed') details.append(element('p', '原分集关联不可用，请重新选择分集合并。', 'task-meta'));
    row.append(checkbox, details, actions);
    $('tasks').append(row);
  }
  if (focused) {
    const control = [...$('tasks').querySelectorAll('[data-task-control]')].find((node) => node.dataset.taskControl === focused);
    control?.focus({ preventScroll: true });
  }
  $('task-count').textContent = String(state.tasks.filter((task) => !task.archived && ['queued', 'running'].includes(task.status)).length);
  updateMerge();
}

async function refreshTasks(force = false) {
  if (!state.authenticated) return;
  if (state.refreshing) {
    if (force) { state.refreshSeq += 1; state.refreshQueued = true; }
    return;
  }
  state.refreshing = true;
  state.refreshQueued = false;
  clearTimeout(state.timer);
  const session = state.session;
  const reqSeq = ++state.refreshSeq;
  try {
    const data = await api('/tasks');
    if (session !== state.session || reqSeq !== state.refreshSeq) return;
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    const prevPaused = state.queuePaused;
    state.queuePaused = data.queuePaused === true;
    const recovery = data.recovery;
    if (recovery?.id) {
      $('recovery-status').hidden = false;
      const errors = (recovery.errors || []).slice(0, 5).map(item => `《${item.title}》${item.error}`).join('、');
      $('recovery-status').textContent = recovery.running ? '正在后台扫描保留的视频，关闭网页不影响扫描。' : recovery.error ? `扫描失败：${safeMessage(recovery.error)}` : `扫描完成，恢复 ${recovery.added} 条记录，跳过 ${recovery.skipped} 项${recovery.truncated ? '；数量较多，可再次扫描' : ''}${recovery.errors?.length ? `；${errors}${recovery.errors.length > 5 ? '等' : ''}` : ''}。扫描只检查命名和非空，不保证视频完整。`;
    }
    if (JSON.stringify(tasks) !== JSON.stringify(state.tasks) || prevPaused !== state.queuePaused || !$('tasks').childElementCount) {
      state.tasks = tasks;
      for (const id of state.merging) if (!tasks.some((task) => task.id === id && !task.archived && task.status === 'completed')) state.merging.delete(id);
      renderTasks();
    }
    updateTaskSummary();
    $('connection-status').textContent = '已连接';
  } catch (error) {
    if (session !== state.session || reqSeq !== state.refreshSeq) return;
    $('tasks-status').textContent = `${safeMessage(error)} 已保留上次状态，将自动重试。`;
    $('tasks-status').className = 'error';
    $('connection-status').textContent = '连接暂不可用';
  } finally {
    if (session === state.session) {
      state.refreshing = false;
      if (state.refreshQueued && state.authenticated) {
        state.refreshQueued = false;
        refreshTasks(true);
      } else if (state.authenticated) {
        state.timer = setTimeout(() => refreshTasks(false), 4000);
      }
    }
  }
}
async function taskAction(id, action, button) {
  const session = state.session;
  button.disabled = true;
  try {
    await api(`/tasks/${encodeURIComponent(id)}/${action}`, {});
    if (session !== state.session) return;
    notice(action === 'cancel' ? '已请求取消任务，已完成文件保留。' : action === 'purge' ? '记录已彻底移除，视频文件保留。' : action === 'restore' ? '任务记录已恢复。' : action === 'resume' && state.queuePaused ? '任务已加入队列，队列恢复后开始。' : '已重新提交任务。');
    await refreshTasks(true);
  } catch (error) {
    if (session === state.session) notice(error, true);
  } finally { button.disabled = false; }
}
let deleteTargets = [];
let deletingBusy = false;
function updateDeleteConfirmLabel() {
  $('delete-confirm').textContent = $('delete-file').checked ? '确认删除记录和视频' : '确认移除记录';
}
function openDeleteDialog(tasks) {
  const list = Array.isArray(tasks) ? tasks : [tasks];
  if (!list.length || deletingBusy) return;
  deleteTargets = list;
  const isBatch = list.length > 1;
  const withFiles = list.filter(task => task.status === 'completed' && task.file);
  $('delete-title').textContent = isBatch ? '批量删除已选任务' : '删除任务';
  if (isBatch) {
    const seriesNames = [...new Set(list.map(task => `《${task.seriesTitle || '未命名剧集'}》`))];
    const scope = seriesNames.length <= 2 ? seriesNames.join('、') : `${seriesNames.slice(0, 2).join('、')}等 ${seriesNames.length} 部剧`;
    const mergeCount = list.filter(task => task.type === 'merge').length;
    const epCount = list.length - mergeCount;
    if (mergeCount && epCount) {
      $('delete-description').textContent = `删除已选的 ${list.length} 个任务（含 ${epCount} 个分集、${mergeCount} 个合并文件，${scope}）？`;
    } else if (mergeCount) {
      $('delete-description').textContent = `删除已选的 ${mergeCount} 个合并文件（${scope}）？`;
    } else {
      $('delete-description').textContent = `删除已选的 ${epCount} 个分集（${scope}）？不会影响已生成的合并文件。`;
    }
    $('delete-file-label').textContent = `同时删除 NAS 上对应的 ${withFiles.length} 个视频文件`;
  } else {
    const task = list[0];
    $('delete-description').textContent = `删除“${task.seriesTitle || '未命名剧集'}”的${task.type === 'merge' ? '合并任务' : (task.episodeTitle || `第 ${task.episodeIndex} 集`)}？`;
    $('delete-file-label').textContent = '同时删除该任务对应的 NAS 视频文件';
  }
  $('delete-file').checked = false;
  $('delete-file').disabled = withFiles.length === 0;
  $('delete-cancel').disabled = false;
  $('delete-confirm').disabled = false;
  $('delete-progress-wrap').hidden = true;
  $('delete-progress-bar').value = 0;
  $('delete-progress-text').textContent = '';
  updateDeleteConfirmLabel();
  $('delete-dialog').showModal();
}
$('delete-dialog').addEventListener('cancel', (event) => { if (deletingBusy) event.preventDefault(); });
$('delete-file').addEventListener('change', updateDeleteConfirmLabel);
$('delete-selected').addEventListener('click', () => {
  const targets = state.tasks.filter(task => state.merging.has(task.id));
  if (!targets.length) return;
  openDeleteDialog(targets);
});
$('delete-cancel').addEventListener('click', () => { if (deletingBusy) return; deleteTargets = []; $('delete-dialog').close(); });
$('delete-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!deleteTargets.length || deletingBusy) return;
  const targets = [...deleteTargets];
  const deleteFile = $('delete-file').checked;
  const session = state.session;
  deletingBusy = true;
  $('delete-confirm').disabled = true;
  $('delete-cancel').disabled = true;
  $('delete-file').disabled = true;
  $('delete-confirm').textContent = '正在删除…';
  let totalCount = 0, totalFiles = 0;
  const removedIds = new Set();
  try {
    if (targets.length === 1) {
      const task = targets[0];
      const result = await api(`/tasks/${encodeURIComponent(task.id)}/delete`, { deleteFile });
      if (session !== state.session) return;
      state.merging.delete(task.id);
      if (deleteFile) state.tasks = state.tasks.filter(item => item.id !== task.id);
      else task.archived = true;
      $('delete-dialog').close();
      notice(result.fileDeleted ? '任务记录和 NAS 视频文件已删除。' : '任务记录已移除，NAS 视频文件保留。');
    } else {
      const chunkSize = 200;
      let processed = 0;
      const allSkipped = new Set();
      $('delete-progress-wrap').hidden = false;
      $('delete-progress-bar').max = targets.length;
      $('delete-progress-bar').value = 0;
      $('delete-progress-text').textContent = `正在处理 0 / ${targets.length}…`;
      for (let offset = 0; offset < targets.length; offset += chunkSize) {
        const chunk = targets.slice(offset, offset + chunkSize);
        const result = await api('/tasks/delete-batch', { taskIds: chunk.map(task => task.id), deleteFile });
        if (session !== state.session) return;
        const skipped = new Set(result.skipped || []);
        for (const id of skipped) allSkipped.add(id);
        for (const task of chunk) {
          if (!skipped.has(task.id)) {
            state.merging.delete(task.id);
            removedIds.add(task.id);
          }
        }
        totalCount += Number(result.count) || 0;
        totalFiles += Number(result.filesDeleted) || 0;
        processed += chunk.length;
        $('delete-progress-bar').value = processed;
        $('delete-progress-text').textContent = `已完成 ${processed} / ${targets.length}（已删 ${totalCount} 条）…`;
      }
      if (deleteFile) state.tasks = state.tasks.filter(item => !removedIds.has(item.id));
      else for (const item of state.tasks) if (removedIds.has(item.id)) item.archived = true;
      $('delete-dialog').close();
      notice(deleteFile
        ? `已删除 ${totalCount} 条记录及 ${totalFiles} 个 NAS 视频文件${allSkipped.size ? `，${allSkipped.size} 项因被活跃合并引用或文件异常而跳过` : ''}。`
        : `已移除 ${totalCount} 条记录，NAS 视频文件保留${allSkipped.size ? `，${allSkipped.size} 项已跳过` : ''}。`, allSkipped.size > 0);
    }
    deleteTargets = [];
    renderTasks();
    refreshTasks(true);
  } catch (error) {
    if (session === state.session) {
      deleteTargets = [];
      if (removedIds.size) {
        if (deleteFile) state.tasks = state.tasks.filter(item => !removedIds.has(item.id));
        else for (const item of state.tasks) if (removedIds.has(item.id)) item.archived = true;
        renderTasks();
      }
      const prefix = totalCount > 0
        ? `已先${deleteFile ? `删除 ${totalCount} 条记录及 ${totalFiles} 个视频文件` : `移除 ${totalCount} 条记录`}，后续批次失败：`
        : '';
      notice(`${prefix}${safeMessage(error)}`, true);
      $('delete-dialog').close();
      refreshTasks(true);
    }
  } finally {
    deletingBusy = false;
    $('delete-confirm').disabled = false;
    $('delete-cancel').disabled = false;
    $('delete-progress-wrap').hidden = true;
    updateDeleteConfirmLabel();
  }
});
$('refresh-tasks').addEventListener('click', () => refreshTasks(true));
for (const [id, route, label] of [['pause-all', 'pause-all', '暂停'], ['resume-all', 'resume-all', '恢复'], ['cancel-all', 'cancel-all', '取消']]) {
  $(id).addEventListener('click', async () => {
    if (route === 'cancel-all' && !window.confirm('取消所有剧集中等待、进行中和已暂停的任务？已完成的视频会保留。')) return;
    for (const key of ['pause-all', 'resume-all', 'cancel-all']) $(key).disabled = true;
    try {
      const result = await api(`/tasks/${route}`, {});
      notice(`已${label} ${result.count} 个任务。${route === 'pause-all' ? '恢复后未完成的任务会重新开始。' : ''}`);
      await refreshTasks(true);
    } catch (error) { notice(error, true); }
    finally { renderTasks(); }
  });
}
for (const tab of $('status-tabs').querySelectorAll('[data-filter]')) {
  tab.addEventListener('click', () => {
    const next = tab.dataset.filter;
    if (next === state.taskFilter) return;
    state.taskFilter = next;
    state.merging.clear();
    $('more-actions').open = false;
    renderTasks();
  });
}
$('series-filter').addEventListener('change', () => { state.merging.clear(); $('more-actions').open = false; renderTasks(); });
$('clear-merge-selection').addEventListener('click', () => { state.merging.clear(); renderTasks(); });
document.addEventListener('click', (event) => {
  const menu = $('more-actions');
  if (menu?.open && !menu.contains(event.target)) menu.open = false;
});
async function runRecoverFiles() {
  $('more-actions').open = false;
  const seriesId = $('series-filter').value || null;
  const scope = seriesId ? $('series-filter').selectedOptions[0].textContent : '全部剧集';
  if (!window.confirm(`扫描${scope}按本应用规则命名且未登记的视频？只恢复记录，不修改视频；仅检查命名和非空，不验证视频完整性。分集按当前上游目录的集号匹配，如果目录有变更可能出现对应差异，请恢复后核对。非标准目录、同集已登记或上游目录不可用的文件会跳过。`)) return;
  try {
    await api('/tasks/recover-files', { seriesId });
    $('recovery-status').hidden = false;
    $('recovery-status').textContent = '正在后台扫描保留的视频，关闭网页不影响扫描。';
    await refreshTasks(true);
  } catch (error) { notice(error, true); }
}
$('recover-files').addEventListener('click', runRecoverFiles);
$('recover-files-archived').addEventListener('click', runRecoverFiles);
$('restore-filtered').addEventListener('click', async () => {
  if (state.taskFilter !== 'archived') return;
  const targets = filteredTasks().filter(task => task.archived);
  if (!targets.length) { notice('当前筛选范围没有已移除的记录。'); return; }
  if (targets.length > 1000) { notice('一次最多恢复 1000 条记录，请先按剧集筛选。', true); return; }
  if (!window.confirm(`恢复当前范围内 ${targets.length} 条任务记录？不会修改视频文件。`)) return;
  try { const result = await api('/tasks/restore-batch', { taskIds: targets.map(task => task.id) }); notice(`已恢复 ${result.count} 条记录。`); await refreshTasks(true); }
  catch (error) { notice(error, true); }
});
$('purge-filtered').addEventListener('click', async () => {
  if (state.taskFilter !== 'archived') return;
  const targets = filteredTasks().filter(task => task.archived);
  if (!targets.length) { notice('当前筛选范围没有可彻底移除的记录。'); return; }
  if (targets.length > 1000) { notice('一次最多彻底移除 1000 条记录，请先按剧集筛选。', true); return; }
  if (!window.confirm(`彻底移除当前范围内 ${targets.length} 条记录？NAS 视频文件保留，但这些记录将无法从“已移除”中恢复。`)) return;
  try {
    const result = await api('/tasks/purge-batch', { taskIds: targets.map(task => task.id) });
    notice(`已彻底移除 ${result.count} 条记录${result.skipped.length ? `，${result.skipped.length} 条因被活跃合并引用而跳过` : ''}。视频文件保留。`, result.skipped.length > 0);
    await refreshTasks(true);
  } catch (error) { notice(error, true); }
});
let retrySeriesId = null;
$('retry-failed-series').addEventListener('click', () => {
  const seriesId = $('series-filter').value;
  if (state.retryingFailures) return;
  const targets = state.tasks.filter(task => !task.archived && (!seriesId || String(task.seriesId) === seriesId) && task.type === 'download' && ['failed', 'interrupted', 'cancelled'].includes(task.status));
  if (!targets.length) { notice('当前范围没有失败、已中断或已取消的下载任务。'); return; }
  const counts = ['failed', 'interrupted', 'cancelled'].map(status => targets.filter(task => task.status === status).length);
  const scope = seriesId ? `《${targets[0].seriesTitle}》` : '全部剧集';
  retrySeriesId = seriesId || null;
  $('retry-description').textContent = `${scope}：失败 ${counts[0]}，已中断 ${counts[1]}，已取消 ${counts[2]}。`;
  for (const checkbox of $('retry-form').querySelectorAll('[name="retry-status"]')) checkbox.checked = checkbox.value !== 'cancelled';
  $('retry-error').hidden = true;
  $('retry-dialog').showModal();
});
$('retry-cancel').addEventListener('click', () => $('retry-dialog').close());
$('retry-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.retryingFailures) return;
  const statuses = [...$('retry-form').querySelectorAll('[name="retry-status"]:checked')].map(item => item.value);
  if (!statuses.length) { $('retry-error').textContent = '请至少选择一种状态。'; $('retry-error').hidden = false; return; }
  const session = state.session;
  state.retryingFailures = true;
  $('retry-confirm').disabled = true;
  renderTasks();
  try {
    const result = await api('/tasks/retry-batch', { seriesId: retrySeriesId, statuses });
    $('retry-dialog').close();
    const skipped = result.skipped || [];
    const names = skipped.slice(0, 8).map(item => `《${item.seriesTitle || '未命名'}》第 ${item.episodeIndex} 集`).join('、');
    notice(`已重新提交 ${result.count} 个下载任务${skipped.length ? `，${skipped.length} 个仍在停止或已有同集任务：${names}${skipped.length > 8 ? '等' : ''}` : ''}。`, skipped.length > 0);
    await refreshTasks(true);
  } catch (error) { if (session === state.session) { $('retry-error').textContent = safeMessage(error); $('retry-error').hidden = false; } }
  finally { if (session === state.session) { state.retryingFailures = false; $('retry-confirm').disabled = false; renderTasks(); } }
});
$('archive-filtered').addEventListener('click', async () => {
  $('more-actions').open = false;
  const targets = filteredTasks().filter(task => !task.archived && !['queued', 'running', 'paused'].includes(task.status));
  if (!targets.length) { notice('当前筛选范围没有可移除的已结束任务。'); return; }
  if (targets.length > 1000) { notice('一次最多移除 1000 条记录，请先按剧集筛选。', true); return; }
  if (!window.confirm(`移除当前筛选范围内 ${targets.length} 条已结束任务记录？视频文件全部保留，记录可在“已移除”标签中恢复。`)) return;
  try {
    const result = await api('/tasks/archive-batch', { taskIds: targets.map(task => task.id) });
    for (const task of targets) state.merging.delete(task.id);
    notice(`已移除 ${result.count} 条记录${result.skipped.length ? `，${result.skipped.length} 条状态已变化而跳过` : ''}。视频文件保留。`);
    await refreshTasks(true);
  } catch (error) { notice(error, true); }
});
$('select-completed').addEventListener('click', () => {
  const id = $('series-filter').value;
  const seen = new Set();
  state.merging.clear();
  for (const task of state.tasks) {
    const key = `${task.seriesId}:${task.episodeIndex}`;
    if (task.archived || (id && String(task.seriesId) !== id) || task.type !== 'download' || task.status !== 'completed' || seen.has(key)) continue;
    if (!['all', 'completed'].includes(state.taskFilter)) continue;
    seen.add(key);
    state.merging.add(task.id);
  }
  renderTasks();
  if (!state.merging.size) notice('当前范围没有已完成的分集。');
});
function renderMergePreview(groups) {
  const container = $('merge-preview-list');
  container.replaceChildren();
  for (const group of groups) {
    const item = element('div', undefined, 'merge-preview-item');
    item.append(element('div', `《${group.title}》 · 已选 ${group.count} 集${group.total ? ` / 共 ${group.total} 集` : ''}`, 'merge-preview-title'));
    const statusParts = [];
    if (group.total && !group.totalConfirmed) statusParts.push('当前目录不可用，按上次记录判断');
    if (!group.total) statusParts.push('总集数未知，无法确认全集');
    if (group.count < 2) statusParts.push('不足两集，将跳过');
    if (group.existing) statusParts.push(`已有${statusNames[group.existing] || group.existing}的相同模式合并任务`);
    if (!group.missing.length && group.total) statusParts.unshift('已覆盖全部已知集数');
    if (statusParts.length) item.append(element('div', statusParts.join(' · '), 'merge-preview-meta'));
    if (group.missing.length) {
      item.append(element('div', `缺少第 ${group.missing.slice(0, 20).join('、')} 集${group.missing.length > 20 ? `等 ${group.missing.length} 集` : ''}`, 'merge-preview-warn'));
    }
    container.append(item);
  }
  const hasCompleted = groups.some(group => group.existing === 'completed');
  $('merge-repeat-wrap').hidden = !hasCompleted;
  if (!hasCompleted) $('merge-repeat').checked = false;
}
$('merge').addEventListener('click', async () => {
  if ($('merge').disabled) return;
  const session = state.session;
  state.mergePending = true;
  updateMerge();
  try {
    const ids = selectedMergeableIds();
    if (ids.length > 1000) throw new Error('一次最多合并 1000 个分集，请先按剧集筛选。');
    const compatible = state.mergeCompatibleDefault;
    const preview = await api('/merge/preview', { taskIds: ids, compatible });
    if (session !== state.session) return;
    const latestIds = selectedMergeableIds();
    if (ids.length !== latestIds.length || ids.some(id => !state.merging.has(id))) throw new Error('选集已变化，请重新确认后合并。');
    state.mergeDraft = { ids, compatible, groups: preview.groups };
    for (const radio of $('merge-form').querySelectorAll('input[name="merge-mode"]')) radio.checked = (radio.value === 'compatible') === compatible;
    $('merge-repeat').checked = false;
    $('merge-dialog-error').hidden = true;
    renderMergePreview(preview.groups);
    $('merge-dialog').showModal();
  } catch (error) {
    if (session === state.session) notice(error, true);
  } finally { if (session === state.session) { state.mergePending = false; updateMerge(); } }
});
for (const radio of $('merge-form').querySelectorAll('input[name="merge-mode"]')) {
  radio.addEventListener('change', async () => {
    if (!state.mergeDraft || !radio.checked) return;
    const compatible = radio.value === 'compatible';
    state.mergeDraft.compatible = compatible;
    const session = state.session;
    $('merge-confirm').disabled = true;
    $('merge-dialog-error').hidden = true;
    try {
      const preview = await api('/merge/preview', { taskIds: state.mergeDraft.ids, compatible });
      if (session !== state.session || !state.mergeDraft || state.mergeDraft.compatible !== compatible) return;
      state.mergeDraft.groups = preview.groups;
      renderMergePreview(preview.groups);
    } catch (error) {
      if (session === state.session) { $('merge-dialog-error').textContent = safeMessage(error); $('merge-dialog-error').hidden = false; }
    } finally { if (session === state.session) $('merge-confirm').disabled = false; }
  });
}
$('merge-cancel').addEventListener('click', () => { state.mergeDraft = null; $('merge-dialog').close(); });
$('merge-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.mergeDraft || $('merge-confirm').disabled) return;
  const session = state.session;
  const { ids, compatible } = state.mergeDraft;
  const repeatCompleted = !$('merge-repeat-wrap').hidden && $('merge-repeat').checked;
  $('merge-confirm').disabled = true;
  $('merge-dialog-error').hidden = true;
  try {
    const result = await api('/merge/batch', { taskIds: ids, repeatCompleted, compatible });
    if (session !== state.session) return;
    state.mergeDraft = null;
    $('merge-dialog').close();
    state.merging.clear();
    renderTasks();
    const reusedNames = result.reused.slice(0, 8).map(item => `《${item.title}》`).join('、');
    const skippedNames = result.skipped.slice(0, 8).map(title => `《${title}》`).join('、');
    notice(`已提交 ${result.added} 部剧（${compatible ? '兼容 H.264' : '极速无损优先'}）${result.reused.length ? `，${result.reused.length} 部已有相同任务：${reusedNames}${result.reused.length > 8 ? '等' : ''}` : ''}${result.skipped.length ? `，${result.skipped.length} 部不足两集：${skippedNames}${result.skipped.length > 8 ? '等' : ''}` : ''}。原分集保留。`);
    await refreshTasks(true);
  } catch (error) {
    if (session === state.session) { $('merge-dialog-error').textContent = safeMessage(error); $('merge-dialog-error').hidden = false; }
  } finally { if (session === state.session) $('merge-confirm').disabled = false; }
});

$('api-origin').textContent = window.location.origin;
updateApiAuthDocs();
window.addEventListener('hashchange', () => { if (state.authenticated) showView(currentHashView(), { updateHash: false }); });
window.addEventListener('pagehide', () => { state.token = ''; for (const controller of pending) controller.abort(); clearTimeout(state.timer); });
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  if (state.authType === 'cookie') bootstrap();
  else disconnect();
});
bootstrap();
