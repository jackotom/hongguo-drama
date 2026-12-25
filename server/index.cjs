// Hongguo Drama 9.4 release: server entry.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Storage, fail, safeError, assertFields, numericId } = require('./storage.cjs');
const { createAuth, validateAuthOptions, loadOrCreateSessionSecret, rotateSessionSecret } = require('./auth.cjs');
const defaultMedia = require('./media.cjs');
const { search: searchHongguo } = require('./search.cjs');
const { DOWNLOAD_QUALITY_OPTIONS } = require('../src/native/download-quality');
const { recoverFiles } = require('./recover-files.cjs');
const PUBLIC = path.join(__dirname, 'public');

function makeTask(fields) {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), ...fields, status: 'queued', progress: 0, createdAt: now, updatedAt: now };
}
function pausesDownloads(error) {
  if ([403, 429].includes(Number(error?.response?.status))) return true;
  return ['BUSINESS_REJECTED', 'DEVICE_REGISTRATION_FAILED'].includes(error?.code)
    || error?.code === 'SOURCE_UNAVAILABLE' && error.sources?.some(item => item.source === 'app' && /^(?:BUSINESS_REJECTED|DEVICE_REGISTRATION_FAILED|HTTP_(?:403|429))$/.test(item.code));
}
async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw fail('请求必须使用 application/json', 415);
  let bytes = 0, chunks = [];
  for await (const chunk of request) { bytes += chunk.length; if (bytes > 65536) throw fail('请求过大', 413); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('JSON 格式无效'); }
}
function createApp({ token, username, password, sessionSecret, dataRoot, downloadRoot, media = defaultMedia, search = searchHongguo, autoStart = true }) {
  const { hasPassword } = validateAuthOptions({ token, username, password });
  const store = new Storage(dataRoot, downloadRoot);
  const resolvedSecret = hasPassword ? (sessionSecret || loadOrCreateSessionSecret(store.dataRoot)) : null;
  const onRotateSecret = hasPassword && !sessionSecret ? () => rotateSessionSecret(store.dataRoot) : undefined;
  const authorized = createAuth({ token, username, password, sessionSecret: resolvedSecret, onRotateSecret });
  function assertSameOrigin(request) {
    if (request.headers.origin) {
      let origin; try { origin = new URL(request.headers.origin); } catch { throw fail('来源无效', 403); }
      if (origin.host !== request.headers.host || !['http:', 'https:'].includes(origin.protocol)) throw fail('只允许同源请求', 403);
    }
  }
  let active, stopped = false, reading = 0, deletingFiles = 0, shuttingDown, nextDownloadAt = 0, downloadTimer;
  const controllerById = new Map();
  let recovery = { running: false, id: null };
  function mergeGroups(ids) {
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 1000 || new Set(ids).size !== ids.length) throw fail('请选择 2 至 1000 个不重复的已完成分集');
    const groups = new Map();
    for (const id of ids) {
      const task = store.get(id);
      if (task.archived || task.type !== 'download' || task.status !== 'completed') throw fail('只能合并未移除且已完成的下载', 409);
      store.artifact(task);
      if (!groups.has(task.seriesId)) groups.set(task.seriesId, []);
      groups.get(task.seriesId).push(task);
    }
    for (const tasks of groups.values()) {
      tasks.sort((a, b) => a.episodeIndex - b.episodeIndex);
      if (new Set(tasks.map(task => task.episodeIndex)).size !== tasks.length) throw fail(`《${tasks[0].seriesTitle}》存在重复集数，请每集只选一份`, 409);
    }
    return [...groups.values()];
  }
  const defaultCompatible = typeof media.defaultMergeCompatible === 'function' ? media.defaultMergeCompatible() : /^(?:1|true|yes|on)$/i.test(String(process.env.HONGGUO_MERGE_COMPATIBLE || '').trim());
  function existingMerge(tasks, compatible = false) {
    const signature = tasks.map(task => task.id).sort().join(',');
    const matches = store.tasks.filter(task => task.type === 'merge' && ['queued', 'running', 'paused', 'completed'].includes(task.status) && task.seriesId === tasks[0].seriesId && Boolean(task.compatible) === Boolean(compatible) && [...task.taskIds].sort().join(',') === signature && (task.status !== 'completed' || (() => { try { store.artifact(task); return true; } catch { return false; } })()));
    return matches.find(task => task.status !== 'completed') || matches[0];
  }
  function activeMergeReferencedIds() {
    return new Set(
      store.tasks
        .filter(other => other.type === 'merge' && ['queued', 'running', 'paused'].includes(other.status))
        .flatMap(other => other.taskIds || []),
    );
  }
  function drain() {
    if (active || stopped || store.queuePaused) return;
    try { store.checkRoot(); } catch (error) {
      if (error.code !== 'MOUNT_CHANGED') return;
      try { store.interruptQueued('下载挂载已变化，已暂停剩余任务；请恢复原挂载后手动重试'); } catch { stopped = true; }
      return;
    }
    const task = store.tasks.find(item => item.status === 'queued');
    if (!task) return;
    if (task.type === 'download' && nextDownloadAt > Date.now()) {
      clearTimeout(downloadTimer);
      downloadTimer = setTimeout(drain, nextDownloadAt - Date.now());
      return;
    }
    const controller = new AbortController();
    controllerById.set(task.id, controller);
    const resetFields = task.type === 'merge'
      ? { mergeMethod: '', mergeEncoder: '', mergeDecoder: '', mergeStage: '', mergeWarning: '', mergeSpeed: 0, mergeEtaSeconds: null }
      : {};
    try { store.update(task, { status: 'running', error: '', progress: 0, ...resetFields }); } catch { stopped = true; return; }
    let lastUpdate = 0, storageFailed = false;
    const update = (progress, details = {}) => {
      if (task.status !== 'running' || Date.now() - lastUpdate < 1000 || storageFailed) return;
      lastUpdate = Date.now();
      try { store.update(task, { progress, ...details }); } catch { storageFailed = true; stopped = true; controller.abort(); }
    };
    active = (async () => {
      try {
        await media[task.type](task, store, controller.signal, update);
        if (task.status === 'running' && !storageFailed) store.complete(task);
      } catch (error) {
        if (task.status === 'running' && !storageFailed) {
          store.update(task, { status: 'failed', error: safeError(error) });
          if (error.code === 'MOUNT_CHANGED') store.interruptQueued('下载挂载已变化，已暂停剩余任务；请恢复原挂载后手动重试');
          else if (pausesDownloads(error)) store.interruptQueued('来源拒绝请求，已暂停队列；请稍后手动重试');
        }
      } finally {
        if (task.type === 'download') nextDownloadAt = Date.now() + 1000;
        controllerById.delete(task.id); active = null; if (!stopped) setImmediate(drain);
      }
    })().catch(() => { stopped = true; });
  }
  const server = http.createServer(async (request, response) => {
    const send = (status, value) => { if (!response.headersSent) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); } };
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/health' && request.method === 'GET') return send(stopped ? 503 : 200, { status: stopped ? 'stopping' : 'ok' });
      if (!url.pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(request.method)) throw fail('方法不允许', 405);
        const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };
        const file = files[url.pathname]; if (!file || !fs.existsSync(path.join(PUBLIC, file[0]))) throw fail('页面不存在', 404);
        response.setHeader('Content-Type', file[1]); return response.end(request.method === 'HEAD' ? undefined : fs.readFileSync(path.join(PUBLIC, file[0])));
      }
      assertSameOrigin(request);
      const route = url.pathname;
      if (request.method === 'GET' && route === '/api/auth/mode') {
        return send(200, { success: true, passwordLogin: authorized.hasPassword, tokenLogin: authorized.hasToken, authenticated: authorized.hasCookieSession(request) });
      }
      if (request.method === 'POST' && route === '/api/login') {
        if (stopped) throw fail('服务正在停止或持久化失败，请检查存储后重启', 503);
        const payload = await body(request);
        assertFields(payload, ['username', 'password']);
        const sessionToken = authorized.login(request, payload.username, payload.password);
        if (!sessionToken) throw fail('账号或密码错误', 401);
        response.setHeader('Set-Cookie', authorized.cookieHeader(sessionToken, request));
        return send(200, { success: true });
      }
      if (request.method === 'POST' && route === '/api/logout') {
        authorized.logout(request);
        response.setHeader('Set-Cookie', authorized.cookieHeader('', request, 0));
        return send(200, { success: true });
      }
      if (!authorized(request)) throw fail(authorized.unauthorizedMessage, 401);
      if (stopped) throw fail('服务正在停止或持久化失败，请检查存储后重启', 503);
      if (request.method === 'GET' && route === '/api/status') return send(200, { success: true, version: require('../package.json').version, downloadRoot: '/downloads', concurrency: 1, mergeCompatibleDefault: defaultCompatible, authModes: { password: authorized.hasPassword, token: authorized.hasToken } });
      if (request.method === 'GET' && route === '/api/tasks') {
        store.checkRoot();
        const { files } = store.reconcileCompleted();
        return send(200, { success: true, queuePaused: store.queuePaused, recovery, tasks: store.tasks.map(task => store.publicTask(task, files.get(task.id))).reverse() });
      }
      if (request.method === 'GET' && (route === '/api/search' || /^\/api\/series\/[^/]+$/.test(route))) {
        if (reading >= 2) throw fail('上游查询繁忙，请稍后重试', 429);
        reading++;
        try {
          if (route === '/api/search') {
            const q = (url.searchParams.get('q') || '').trim(), page = Number(url.searchParams.get('page') || 1);
            if (!q || q.length > 200 || !Number.isInteger(page) || page < 1 || page > 50) throw fail('搜索词或页码无效');
            const controller = new AbortController();
            const abort = () => { if (!response.writableEnded) controller.abort(); };
            response.once('close', abort);
            let result;
            try {
              result = await search(q, { page, retries: 1, deadline: Date.now() + 20000, signal: controller.signal });
            } finally {
              response.removeListener('close', abort);
            }
            const results = (result.results || []).filter(item => /^\d{1,30}$/.test(String(item.series_id))).map(item => ({
              series_id: String(item.series_id),
              series_title: String(item.series_title || ''),
              cover: String(item.cover || ''),
              total: Number(item.episode_count ?? item.total ?? 0) || 0,
            }));
            return send(200, { success: true, results, page, hasMore: result.hasMore === true || result.has_more === true });
          }
          return send(200, { success: true, series: await media.series(numericId(route.split('/').pop())) });
        } finally { reading--; }
      }
      const fileRoute = /^\/api\/files\/([a-f0-9-]{36})$/.exec(route);
      if (fileRoute && request.method === 'GET') {
        const task = store.get(fileRoute[1]); if (task.status !== 'completed') throw fail('文件尚未完成', 409);
        const file = store.artifact(task).file;
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        let stat;
        try { stat = fs.fstatSync(fd); }
        catch (error) { fs.closeSync(fd); throw error; }
        if (!stat.isFile() || stat.size < 1) { fs.closeSync(fd); throw fail('文件不可用', 409, 'ARTIFACT_INVALID'); }
        response.setHeader('Content-Type', 'video/mp4'); response.setHeader('Content-Length', stat.size);
        response.setHeader('Content-Disposition', `attachment; filename="${task.id}.mp4"`);
        const stream = fs.createReadStream(file, { fd, autoClose: true });
        response.once('close', () => stream.destroy()); stream.on('error', () => response.destroy()); return stream.pipe(response);
      }
      if (request.method !== 'POST') throw fail('接口不存在', 404);
      const payload = await body(request);
      if (route === '/api/downloads') {
        assertFields(payload, ['seriesId', 'episodeIds', 'quality']); numericId(payload.seriesId);
        store.checkRoot();
        if (!Array.isArray(payload.episodeIds) || !payload.episodeIds.length || payload.episodeIds.length > 1000 || payload.episodeIds.some(id => typeof id !== 'string' || !/^\d{1,30}$/.test(id)) || new Set(payload.episodeIds).size !== payload.episodeIds.length) throw fail('请选择有效且不重复的分集');
        const quality = payload.quality || 'auto'; if (!DOWNLOAD_QUALITY_OPTIONS.includes(quality)) throw fail('画质无效');
        if (reading >= 2) throw fail('上游查询繁忙，请稍后重试', 429);
        let detail; reading++; try { detail = await media.series(payload.seriesId); } finally { reading--; }
        const selected = detail.episodes.filter(item => payload.episodeIds.includes(item.vid));
        if (selected.length !== payload.episodeIds.length) throw fail('选择包含不属于本剧的分集');
        // Resolve duplicates after the awaited catalogue so concurrent submissions remain idempotent.
        const tasks = [], added = [];
        for (const episode of selected) {
          let existing = store.tasks.find(item => item.type === 'download' && item.seriesId === payload.seriesId && item.vid === episode.vid && item.quality === quality && ['queued', 'running', 'paused', 'completed'].includes(item.status));
          if (existing?.status === 'completed') {
            try { store.artifact(existing); } catch (error) {
              if (error.code !== 'ARTIFACT_INVALID') throw error;
              store.quarantineArtifact(existing);
              store.update(existing, { status: 'queued', progress: 0, error: '', artifact: null });
            }
          }
          if (existing?.archived) store.update(existing, { archived: false });
          if (existing?.status === 'paused' && !store.queuePaused) store.update(existing, { status: 'queued', progress: 0, error: '' });
          const task = existing || makeTask({ type: 'download', seriesId: detail.series_id, seriesTitle: detail.series_title, vid: episode.vid, episodeIndex: episode.vid_index, episodeTitle: episode.title, episodeTotal: detail.total || detail.episodes.length, quality });
          tasks.push(task); if (!existing) added.push(task);
        }
        if (added.length) store.add(added);
        send(202, { success: true, tasks: tasks.map(task => store.publicTask(task)) }); if (autoStart) drain(); return;
      }
      if (route === '/api/merge') {
        assertFields(payload, ['taskIds', 'confirmIncomplete', 'repeatCompleted', 'compatible']);
        if (payload.confirmIncomplete !== undefined && typeof payload.confirmIncomplete !== 'boolean' || payload.repeatCompleted !== undefined && typeof payload.repeatCompleted !== 'boolean' || payload.compatible !== undefined && typeof payload.compatible !== 'boolean') throw fail('合并选项无效');
        const compatible = payload.compatible === undefined ? defaultCompatible : payload.compatible;
        if (!Array.isArray(payload.taskIds) || payload.taskIds.length < 2 || payload.taskIds.length > 1000 || new Set(payload.taskIds).size !== payload.taskIds.length) throw fail('请至少选择两个不同的已完成分集');
        const inputs = payload.taskIds.map(id => store.get(id)).sort((a, b) => a.episodeIndex - b.episodeIndex), first = inputs[0];
        if (inputs.some(input => input.archived || input.type !== 'download' || input.status !== 'completed' || input.seriesId !== first.seriesId) || new Set(inputs.map(input => input.episodeIndex)).size !== inputs.length) throw fail('只允许同剧且集号不重复的已完成分集合并');
        for (const input of inputs) {
          try { store.artifact(input); } catch (error) {
            if (error.code === 'MOUNT_CHANGED') throw error;
            if (error.code === 'ARTIFACT_INVALID') throw fail('分集文件不可用，请重新下载', 409, 'ARTIFACT_INVALID');
            throw error;
          }
        }
        const indices = new Set(inputs.map(input => input.episodeIndex));
        const expected = Math.max(...inputs.map(input => Math.max(input.episodeIndex, Number(input.episodeTotal) || 0)));
        let hasGap = false;
        for (let i = 1; i <= Math.min(expected, 1000); i++) if (!indices.has(i)) { hasGap = true; break; }
        if (hasGap && payload.confirmIncomplete !== true) throw fail('检测到未选分集，请先检查缺集并确认合并部分内容', 409);
        const prior = existingMerge(inputs, compatible);
        if (prior && (prior.status !== 'completed' || payload.repeatCompleted !== true)) {
          if (prior.archived) store.archiveMany([prior], false);
          send(202, { success: true, task: store.publicTask(prior), reused: true }); return;
        }
        const task = makeTask({ type: 'merge', seriesId: first.seriesId, seriesTitle: first.seriesTitle, taskIds: inputs.map(input => input.id), compatible });
        store.add([task]); send(202, { success: true, task: store.publicTask(task) }); if (autoStart) drain(); return;
      }
      if (route === '/api/merge/preview') {
        assertFields(payload, ['taskIds', 'compatible']); store.checkRoot();
        if (payload.compatible !== undefined && typeof payload.compatible !== 'boolean') throw fail('合并选项无效');
        const compatible = payload.compatible === undefined ? defaultCompatible : payload.compatible;
        const groups = mergeGroups(payload.taskIds);
        if (reading >= 2) throw fail('上游查询繁忙，请稍后重试', 429);
        reading++;
        let lookups = 0;
        const result = [];
        try {
          for (const tasks of groups) {
            const indices = tasks.map(task => task.episodeIndex);
            const recordedTotal = Math.max(0, ...tasks.map(task => Number(task.episodeTotal) || 0));
            let total = 0, totalConfirmed = false;
            if (lookups++ < 4) {
              let timer;
              try {
                const detail = await Promise.race([
                  Promise.resolve().then(() => media.series(tasks[0].seriesId)).catch(() => null),
                  new Promise(resolve => { timer = setTimeout(() => resolve(null), 5000); }),
                ]);
                if (detail && Number.isInteger(Number(detail.total)) && Number(detail.total) >= Math.max(...indices)) { total = Number(detail.total); totalConfirmed = true; }
              } catch {} finally { clearTimeout(timer); }
            }
            if (!total && recordedTotal >= Math.max(...indices)) total = recordedTotal;
            const expected = total || Math.max(...indices);
            const have = new Set(indices), missing = [];
            for (let i = 1; i <= Math.min(expected, 1000); i++) if (!have.has(i)) missing.push(i);
            const prior = existingMerge(tasks, compatible);
            result.push({ seriesId: tasks[0].seriesId, title: tasks[0].seriesTitle, count: tasks.length, total: total || null, totalConfirmed, missing, existing: prior?.status || null });
          }
        } finally { reading--; }
        send(200, { success: true, groups: result }); return;
      }
      if (route === '/api/merge/batch') {
        assertFields(payload, ['taskIds', 'repeatCompleted', 'compatible']);
        if (typeof payload.repeatCompleted !== 'boolean' || payload.compatible !== undefined && typeof payload.compatible !== 'boolean') throw fail('合并选项无效');
        const compatible = payload.compatible === undefined ? defaultCompatible : payload.compatible;
        store.checkRoot();
        const groups = mergeGroups(payload.taskIds), added = [], reused = [], skipped = [], restore = [];
        for (const tasks of groups) {
          if (tasks.length < 2) { skipped.push(tasks[0].seriesTitle); continue; }
          const prior = existingMerge(tasks, compatible);
          if (prior && (prior.status !== 'completed' || !payload.repeatCompleted)) { reused.push({ title: tasks[0].seriesTitle, status: prior.status }); if (prior.archived) restore.push(prior); continue; }
          added.push(makeTask({ type: 'merge', seriesId: tasks[0].seriesId, seriesTitle: tasks[0].seriesTitle, taskIds: tasks.map(task => task.id), compatible }));
        }
        if (added.length || restore.length) store.addAndRestore(added, restore);
        send(202, { success: true, added: added.length, tasks: added.map(task => store.publicTask(task)), reused, skipped }); if (autoStart) drain(); return;
      }
      if (route === '/api/tasks/retry-batch') {
        assertFields(payload, ['seriesId', 'statuses']);
        if (payload.seriesId !== null) numericId(payload.seriesId);
        const allowed = ['failed', 'interrupted', 'cancelled'];
        if (!Array.isArray(payload.statuses) || !payload.statuses.length || payload.statuses.some(status => !allowed.includes(status))) throw fail('重试状态无效');
        store.checkRoot();
        const candidates = store.tasks.filter(task => !task.archived && task.type === 'download' && (!payload.seriesId || task.seriesId === payload.seriesId) && payload.statuses.includes(task.status));
        const blocked = new Set(store.tasks.filter(task => task.type === 'download' && !(task.archived && task.status === 'paused') && ['queued', 'running', 'paused', 'completed'].includes(task.status)).map(task => `${task.seriesId}:${task.vid}:${task.quality}`));
        const targets = [], skipped = [];
        for (const task of candidates) {
          const key = `${task.seriesId}:${task.vid}:${task.quality}`;
          if (controllerById.has(task.id) || blocked.has(key)) { skipped.push({ id: task.id, seriesTitle: task.seriesTitle, episodeIndex: task.episodeIndex }); continue; }
          blocked.add(key); targets.push(task);
        }
        store.bulkStatus(targets, 'queued');
        send(200, { success: true, count: targets.length, skipped }); if (autoStart) drain(); return;
      }
      if (route === '/api/tasks/archive-batch') {
        assertFields(payload, ['taskIds']);
        if (!Array.isArray(payload.taskIds) || payload.taskIds.length > 1000 || new Set(payload.taskIds).size !== payload.taskIds.length) throw fail('任务列表无效');
        store.checkRoot();
        const targets = [], skipped = [];
        for (const id of payload.taskIds) {
          const task = store.get(id);
          if (task.archived || ['queued', 'running', 'paused'].includes(task.status) || controllerById.has(task.id)) { skipped.push(id); continue; }
          targets.push(task);
        }
        store.archiveMany(targets, true);
        send(200, { success: true, count: targets.length, skipped }); return;
      }
      if (route === '/api/tasks/restore-batch') {
        assertFields(payload, ['taskIds']);
        if (!Array.isArray(payload.taskIds) || payload.taskIds.length > 1000 || new Set(payload.taskIds).size !== payload.taskIds.length) throw fail('任务列表无效');
        store.checkRoot();
        const targets = payload.taskIds.map(id => store.get(id)).filter(task => task.archived);
        store.archiveMany(targets, false);
        send(200, { success: true, count: targets.length }); return;
      }
      if (route === '/api/tasks/purge-batch') {
        assertFields(payload, ['taskIds']);
        if (!Array.isArray(payload.taskIds) || !payload.taskIds.length || payload.taskIds.length > 1000 || new Set(payload.taskIds).size !== payload.taskIds.length) throw fail('任务列表无效');
        store.checkRoot();
        const referenced = activeMergeReferencedIds();
        const targets = [], skipped = [];
        for (const id of payload.taskIds) {
          const task = store.get(id);
          if (!task.archived || (task.type === 'download' && referenced.has(task.id))) { skipped.push(id); continue; }
          targets.push(task);
        }
        const count = store.removeMany(targets);
        send(200, { success: true, count, skipped }); return;
      }
      if (route === '/api/tasks/delete-batch') {
        assertFields(payload, ['taskIds', 'deleteFile']);
        if (!Array.isArray(payload.taskIds) || !payload.taskIds.length || payload.taskIds.length > 1000 || new Set(payload.taskIds).size !== payload.taskIds.length) throw fail('任务列表无效');
        if (typeof payload.deleteFile !== 'boolean') throw fail('请选择是否删除视频文件');
        store.checkRoot();
        const referenced = activeMergeReferencedIds();
        if (!payload.deleteFile) {
          const targets = [], skipped = [];
          for (const id of payload.taskIds) {
            const task = store.get(id);
            if (task.archived || ['queued', 'running', 'paused'].includes(task.status) || controllerById.has(task.id)) { skipped.push(id); continue; }
            targets.push(task);
          }
          store.archiveMany(targets, true);
          send(200, { success: true, count: targets.length, filesDeleted: 0, archived: true, skipped }); return;
        }
        if (recovery.running) throw fail('视频扫描正在进行，请稍后再删除视频文件', 409);
        const eligible = [], skipped = [];
        for (const id of payload.taskIds) {
          const task = store.get(id);
          if (task.archived || ['queued', 'running', 'paused'].includes(task.status) || controllerById.has(task.id) || task.status !== 'completed' || (task.type === 'download' && referenced.has(task.id))) {
            skipped.push(id); continue;
          }
          let file;
          try { file = store.artifact(task).file; }
          catch (error) {
            if (error.code === 'MOUNT_CHANGED') throw error;
            skipped.push(id); continue;
          }
          eligible.push({ task, file });
        }
        if (!eligible.length) {
          send(200, { success: true, count: 0, filesDeleted: 0, archived: false, skipped }); return;
        }
        deletingFiles++;
        let count = 0, filesDeleted = 0, nextIndex = 0, mountError = null;
        try {
          store.removeMany(eligible.map(item => item.task));
          const failedRestore = [];
          const unlinkWorkers = Math.min(8, eligible.length);
          await Promise.all(Array.from({ length: unlinkWorkers }, async () => {
            while (!mountError && nextIndex < eligible.length) {
              const item = eligible[nextIndex++];
              try {
                store.artifact(item.task);
                await fs.promises.unlink(item.file);
                count++; filesDeleted++;
              } catch (error) {
                failedRestore.push(item.task);
                if (error.code === 'MOUNT_CHANGED') { mountError = error; break; }
                skipped.push(item.task.id);
              }
            }
          }));
          if (mountError) {
            while (nextIndex < eligible.length) failedRestore.push(eligible[nextIndex++].task);
          }
          if (failedRestore.length) {
            try { store.restoreMany(failedRestore); }
            catch { stopped = true; throw fail('视频删除失败且任务记录恢复失败，请检查存储并重启', 500); }
          }
        } finally { deletingFiles--; }
        if (mountError) throw mountError;
        send(200, { success: true, count, filesDeleted, archived: false, skipped }); return;
      }
      if (route === '/api/tasks/recover-files') {
        assertFields(payload, ['seriesId']);
        if (payload.seriesId !== null) numericId(payload.seriesId);
        if (recovery.running) throw fail('视频扫描正在进行，请稍候', 409);
        if (deletingFiles > 0) throw fail('正在删除视频文件，请稍后再扫描', 409);
        store.checkRoot();
        const id = crypto.randomUUID();
        recovery = { id, running: true };
        Promise.resolve().then(() => recoverFiles({ store, media, makeTask, seriesId: payload.seriesId, shouldStop: () => stopped }))
          .then(result => { recovery = { id, running: false, ...result }; })
          .catch(error => { recovery = { id, running: false, error: safeError(error) }; });
        send(202, { success: true, id }); return;
      }
      const bulk = /^\/api\/tasks\/(pause-all|resume-all|cancel-all)$/.exec(route);
      if (bulk) {
        assertFields(payload, []); store.checkRoot();
        const op = bulk[1];
        const eligible = op === 'resume-all' ? ['paused'] : op === 'cancel-all' ? ['queued', 'running', 'paused'] : ['queued', 'running'];
        const targets = store.tasks.filter(task => !task.archived && eligible.includes(task.status));
        store.bulkStatus(targets, op === 'pause-all' ? 'paused' : op === 'resume-all' ? 'queued' : 'cancelled', op === 'pause-all' ? '已暂停' : op === 'cancel-all' ? '已取消；已完成文件保留' : '', op === 'pause-all' ? true : op === 'resume-all' ? false : store.queuePaused);
        if (op !== 'resume-all') for (const task of targets) controllerById.get(task.id)?.abort();
        send(200, { success: true, count: targets.length }); if (autoStart && op === 'resume-all') drain(); return;
      }
      const deletion = /^\/api\/tasks\/([a-f0-9-]{36})\/delete$/.exec(route);
      if (deletion) {
        assertFields(payload, ['deleteFile']);
        if (typeof payload.deleteFile !== 'boolean') throw fail('请选择是否删除视频文件');
        const task = store.get(deletion[1]); store.checkRoot();
        if (['queued', 'running', 'paused'].includes(task.status) || controllerById.has(task.id)) throw fail('任务仍在等待、运行或已暂停，请先取消后再删除', 409);
        if (payload.deleteFile && task.type === 'download' && activeMergeReferencedIds().has(task.id)) throw fail('此分集被活跃的合并任务引用，请先处理合并任务', 409);
        if (payload.deleteFile && task.status !== 'completed') throw fail('只有已完成的任务可以删除视频文件', 409);
        if (!payload.deleteFile) { store.archiveMany([task], true); send(200, { success: true, fileDeleted: false, archived: true }); return; }
        if (recovery.running) throw fail('视频扫描正在进行，请稍后再删除视频文件', 409);
        const file = store.artifact(task).file;
        deletingFiles++;
        try {
          const index = store.remove(task);
          if (file) {
            try { store.artifact(task); fs.unlinkSync(file); }
            catch (error) { try { store.restore(task, index); } catch { stopped = true; throw fail('视频删除失败且任务记录恢复失败，请检查存储并重启', 500); } throw error; }
          }
        } finally { deletingFiles--; }
        send(200, { success: true, fileDeleted: Boolean(file) }); return;
      }
      const action = /^\/api\/tasks\/([a-f0-9-]{36})\/(retry|cancel|resume|restore|purge)$/.exec(route);
      if (action) {
        assertFields(payload, []); const task = store.get(action[1]);
        if (task.archived && !['restore', 'purge'].includes(action[2])) throw fail('请先恢复已移除的任务记录', 409);
        if (action[2] === 'purge') {
          if (!task.archived) throw fail('请先移除任务记录', 409);
          if (task.type === 'download' && activeMergeReferencedIds().has(task.id)) throw fail('此分集被活跃的合并任务引用，请先处理合并任务', 409);
          store.remove(task); send(200, { success: true }); return;
        }
        if (action[2] === 'restore') {
          if (!task.archived) throw fail('任务记录没有被移除', 409);
          store.archiveMany([task], false);
        } else if (action[2] === 'resume') {
          if (task.archived || task.status !== 'paused' || controllerById.has(task.id)) throw fail('当前任务不能恢复，请等待停止完成', 409);
          store.update(task, { status: 'queued', progress: 0, error: '' });
        } else if (action[2] === 'retry') {
          if (task.type === 'merge') {
            if (task.recoveredWithoutInputs) throw fail('此合并文件没有原分集关联，请重新选择分集合并', 409);
            const missingInput = (task.taskIds || []).some(inputId => {
              const input = store.tasks.find(item => item.id === inputId);
              return !input || input.type !== 'download' || input.status !== 'completed';
            });
            if (missingInput) throw fail('原分集记录已被删除或未完成，请重新选择分集合并', 409);
          }
          if (!['failed', 'cancelled', 'interrupted'].includes(task.status) || controllerById.has(task.id)) throw fail('当前任务不能重试，请等待停止完成', 409);
          if (task.type === 'download' && store.tasks.some(other => other.id !== task.id && other.type === 'download' && !(other.archived && other.status === 'paused') && other.seriesId === task.seriesId && other.vid === task.vid && other.quality === task.quality && ['queued', 'running', 'paused', 'completed'].includes(other.status))) throw fail('同集同画质已有有效任务，请使用现有任务', 409);
          store.update(task, { status: 'queued', progress: 0, error: '' });
        } else {
          if (!['queued', 'running'].includes(task.status)) throw fail('当前任务不能取消', 409);
          store.update(task, { status: 'cancelled', error: '已取消；已完成文件保留' }); controllerById.get(task.id)?.abort();
        }
        send(200, { success: true, task: store.publicTask(task) }); if (autoStart) drain(); return;
      }
      throw fail('接口不存在', 404);
    } catch (error) {
      if (error.code === 'MOUNT_CHANGED') {
        try { store.interruptQueued('下载挂载已变化，已暂停剩余任务；请恢复原挂载后手动重试'); } catch { stopped = true; }
        return send(409, { success: false, code: 'MOUNT_CHANGED', error: safeError(error) });
      }
      send(error.status || 500, { success: false, error: safeError(error) });
    }
  });
  server.requestTimeout = 30000; server.headersTimeout = 15000; server.maxConnections = 64;
  if (autoStart) setImmediate(drain);
  async function close() {
    if (shuttingDown) return shuttingDown;
    stopped = true;
    clearTimeout(downloadTimer);
    shuttingDown = (async () => {
      try {
        for (const task of store.tasks.filter(item => item.status === 'running')) store.update(task, { status: 'interrupted', error: '服务已停止，请手动重试' });
      } catch {} finally { for (const controller of controllerById.values()) controller.abort(); }
      const closed = new Promise(resolve => server.listening ? server.close(resolve) : resolve());
      server.closeIdleConnections();
      await active; await closed;
    })();
    return shuttingDown;
  }
  return { server, store, close, drain };
}
if (require.main === module) {
  try {
    const app = createApp({
      token: process.env.HONGGUO_TOKEN,
      username: process.env.HONGGUO_USER,
      password: process.env.HONGGUO_PASSWORD,
      dataRoot: process.env.DATA_DIR || '/data',
      downloadRoot: process.env.DOWNLOAD_DIR || '/downloads',
    });
    const port = Number(process.env.PORT || 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail('端口无效');
    app.server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Hongguo Web listening on port ${port}`));
    app.server.on('error', error => { console.error(`服务启动失败：${error.code || '未知'}`); process.exit(1); });
    for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => { app.close().then(() => process.exit(0), () => process.exit(1)); });
  } catch (error) { console.error(safeError(error)); process.exitCode = 1; }
}
module.exports = { createApp, makeTask };

