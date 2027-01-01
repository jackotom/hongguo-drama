import { t, tc as rawTc, useLanguage, getLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import useDialogKeyboard from './useDialogKeyboard';
import './DownloadManager.css';
import { Download, Trash2, RefreshCw, X, Film, Square, Folder, Zap, CheckSquare, Play, Pause, Layers, Bell } from './icons';

const STATUS_TEXT = {
  pending: '等待中',
  downloading: '下载中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
};

const STATUS_ORDER = {
  downloading: 0,
  pending: 1,
  failed: 2,
  stopped: 3,
  completed: 4,
};

const VALID_DOWNLOAD_ENCODERS = ['auto', 'nvenc', 'amf', 'qsv', 'mf', 'videotoolbox', 'vaapi', 'cpu'];
const DM_GPU_CHOICES = [
  { value: 'auto', label: '自动显卡' },
  { value: 'nvenc', label: 'NVIDIA NVENC', platforms: ['win32', 'linux'] },
  { value: 'amf', label: 'AMD AMF', platforms: ['win32'] },
  { value: 'qsv', label: 'Intel QSV', platforms: ['win32', 'linux'] },
  { value: 'mf', label: 'MediaFoundation', platforms: ['win32'] },
  { value: 'videotoolbox', label: 'VideoToolbox', platforms: ['darwin'] },
  { value: 'vaapi', label: 'VAAPI', platforms: ['linux'] },
];

const isWaitingRetry = task => task.status === 'failed' && !!task.retryAt;
const needsManualRetry = task => task.status === 'stopped' || task.status === 'failed' && !isWaitingRetry(task);
const seriesKey = task => task.hongguoInfo?.series_id != null ? `series:${task.hongguoInfo.series_id}` : `task:${task.id}`;
const seriesLabel = task => task.hongguoInfo?.series_title || task.title || task.filename || '';
const UNKNOWN_RESOLUTION_KEY = '__unknown__';

function taskResolutionPixels(task) {
  const raw = String(task?.actualQuality || '').trim();
  const match = /^(\d{2,5})p?$/i.exec(raw);
  const px = match ? Number.parseInt(match[1], 10) : 0;
  return Number.isFinite(px) && px > 0 ? px : 0;
}

function taskResolutionKey(task) {
  const px = taskResolutionPixels(task);
  return px > 0 ? `${px}p` : UNKNOWN_RESOLUTION_KEY;
}

function formatResolutionTag(key) {
  return key && key !== UNKNOWN_RESOLUTION_KEY ? key.toUpperCase() : '';
}

function sortTasks(list) {
  const key = seriesKey;
  const groups = new Map();
  for (const task of list) {
    const group = groups.get(key(task)) || { rank: 99, time: 0 };
    group.rank = Math.min(group.rank, STATUS_ORDER[task.status] ?? 99);
    group.time = Math.max(group.time, task.startTime || 0);
    groups.set(key(task), group);
  }
  return [...list].sort((a, b) => {
    const ka = key(a), kb = key(b), ga = groups.get(ka), gb = groups.get(kb);
    if (ka !== kb) return ga.rank - gb.rank || gb.time - ga.time || ka.localeCompare(kb, 'zh-CN', { numeric: true });
    return (Number(a.hongguoInfo?.vid_index) || 0) - (Number(b.hongguoInfo?.vid_index) || 0) || (a.startTime || 0) - (b.startTime || 0);
  });
}

function fmtElapsed(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return value < 60 ? `${value} 秒` : value < 3600 ? `${Math.floor(value / 60)} 分 ${value % 60} 秒` : `${Math.floor(value / 3600)} 小时 ${Math.floor(value % 3600 / 60)} 分`;
}

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return v.toFixed(v >= 100 || i === 0 ? 0 : 1) + ' ' + units[i];
}

const PAGE_SIZE = 100;

function DownloadManager({
  onNavigate,
  active = true,
  postDownloadAction,
  onPostDownloadActionChange,
  onPreviewCompletionChime,
}) {
  useLanguage();
  const [tasks, setTasks] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [toast, setToast] = useState(null);
  const [queue, setQueue] = useState({ active: 0, queued: 0, maxConcurrent: 3, postProcessing: 0, cooldownUntil: 0 });
  const [seriesList, setSeriesList] = useState([]);
  const [mergeSeriesId, setMergeSeriesId] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState('');
  const [mergeTasks, setMergeTasks] = useState([]);
  const [mergeDeleteSources, setMergeDeleteSources] = useState(false);
  const [mergeDanmaku, setMergeDanmaku] = useState(false);
  const [mergePreview, setMergePreview] = useState(null);
  const [confirmAsk, setConfirmAsk] = useState(null); // 删除确认（可勾选删除本地文件）
  const [mergeAsk, setMergeAsk] = useState(false);    // 合并格式选择
  const [batchMergeAsk, setBatchMergeAsk] = useState(false); // 批量按剧目合并弹窗
  const [batchMergeIds, setBatchMergeIds] = useState(() => new Set());
  const [batchMergeDeleteSources, setBatchMergeDeleteSources] = useState(false);
  const [batchMergeDanmaku, setBatchMergeDanmaku] = useState(false);
  const [batchMergeError, setBatchMergeError] = useState('');
  const [batchMergeState, setBatchMergeState] = useState(null);
  const [page, setPage] = useState(1);
  const [seriesFilter, setSeriesFilter] = useState('');
  const [qualityFilter, setQualityFilter] = useState('');
  const [orderVersion, setOrderVersion] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [deleteError, setDeleteError] = useState(null);
  const [cooldownNow, setCooldownNow] = useState(() => Date.now());
  const [downloadCodec, setDownloadCodec] = useState('h264');
  const [lastUnifiedCodec, setLastUnifiedCodec] = useState('h264');
  const [codecSaving, setCodecSaving] = useState(false);
  const [downloadEncoder, setDownloadEncoder] = useState('auto');
  const [lastGpuEncoder, setLastGpuEncoder] = useState('auto');
  const [encoderSaving, setEncoderSaving] = useState(false);
  const [liveProgress, setLiveProgress] = useState({});
  const [clearMergesAsk, setClearMergesAsk] = useState(false);
  const [clearingMerges, setClearingMerges] = useState(false);
  const [localPostAction, setLocalPostAction] = useState('none');
  const currentPostAction = postDownloadAction ?? localPostAction;
  const handlePostActionChange = (next) => {
    const normalized = ['none', 'chime', 'quit', 'chime_quit'].includes(next) ? next : 'none';
    if (typeof onPostDownloadActionChange === 'function') {
      onPostDownloadActionChange(normalized);
    } else {
      setLocalPostAction(normalized);
    }
  };
  const previewChime = () => {
    if (typeof onPreviewCompletionChime === 'function') {
      const ok = onPreviewCompletionChime();
      showToast(ok === false ? '当前环境不支持音频提示音' : '已试听下载完成提示音');
      return;
    }
    try {
      const AudioCtx = window?.AudioContext || window?.webkitAudioContext;
      if (typeof AudioCtx !== 'function') {
        showToast('当前环境不支持音频提示音');
        return;
      }
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') void ctx.resume?.().catch(() => {});
      const now = ctx.currentTime || 0;
      for (const [freq, start, dur] of [[523.25, 0, 0.24], [659.25, 0.14, 0.26], [783.99, 0.28, 0.42]]) {
        const osc = ctx.createOscillator();
        const amp = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + start);
        amp.gain.setValueAtTime(0.0001, now + start);
        amp.gain.linearRampToValueAtTime(0.15, now + start + 0.02);
        amp.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
        osc.connect(amp);
        amp.connect(ctx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur + 0.03);
      }
      setTimeout(() => { try { void ctx.close?.(); } catch {} }, 950);
      showToast('已试听下载完成提示音');
    } catch {
      showToast('当前环境不支持音频提示音');
    }
  };
  const toastTimerRef = useRef(null);
  const moreActionsRef = useRef(null);
  const deletingRef = useRef(false);
  const mergeRequestRef = useRef(false);
  const mergeDialogGenerationRef = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const requests = useRef({ tasks: 0, queue: 0, series: 0, merges: 0 });
  const taskIndex = useRef(new Map());
  const downloadedSeries = useRef(new Set());

  useEffect(() => {
    let cancelled = false;
    const syncCodec = (settings) => {
      if (cancelled || !settings || typeof settings !== 'object') return;
      if (Object.prototype.hasOwnProperty.call(settings, 'download_codec')) {
        const codec = ['h264', 'hevc', 'auto'].includes(settings.download_codec) ? settings.download_codec : 'h264';
        setDownloadCodec(codec);
        if (codec !== 'auto') setLastUnifiedCodec(codec);
      }
      if (Object.prototype.hasOwnProperty.call(settings, 'download_encoder')) {
        const enc = VALID_DOWNLOAD_ENCODERS.includes(settings.download_encoder) ? settings.download_encoder : 'auto';
        setDownloadEncoder(enc);
        if (enc !== 'cpu') setLastGpuEncoder(enc);
      }
    };
    window.electronAPI?.getSettings?.().then(syncCodec).catch(() => {});
    const onSettings = (event) => syncCodec(event?.detail);
    window.addEventListener('hongguo-playback-settings', onSettings);
    return () => {
      cancelled = true;
      window.removeEventListener('hongguo-playback-settings', onSettings);
    };
  }, [active]);

  const toggleDownloadCodec = async (checked) => {
    if (codecSaving || !window.electronAPI?.saveSettings) return;
    const previous = downloadCodec;
    const next = checked ? (lastUnifiedCodec === 'hevc' ? 'hevc' : 'h264') : 'auto';
    setDownloadCodec(next);
    setCodecSaving(true);
    try {
      const res = await window.electronAPI.saveSettings({ download_codec: next });
      if (!res?.success) throw new Error(res?.error || '编码统一设置保存失败');
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { download_codec: next } }));
      showToast(next === 'auto'
        ? '已关闭编码统一：直接下载片源原编码，不再转码'
        : `已开启编码统一（${next === 'hevc' ? 'HEVC' : 'H.264'}）：便于全集无损合并`);
    } catch (error) {
      setDownloadCodec(previous);
      showToast(error?.message || '编码统一设置保存失败');
    } finally {
      setCodecSaving(false);
    }
  };

  const changeDownloadEncoder = async (next) => {
    if (encoderSaving || !VALID_DOWNLOAD_ENCODERS.includes(next) || next === downloadEncoder || !window.electronAPI?.saveSettings) return;
    const previous = downloadEncoder;
    setDownloadEncoder(next);
    if (next !== 'cpu') setLastGpuEncoder(next);
    setEncoderSaving(true);
    try {
      const res = await window.electronAPI.saveSettings({ download_encoder: next });
      if (!res?.success) throw new Error(res?.error || '编码器设置保存失败');
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { download_encoder: next } }));
      const label = DM_GPU_CHOICES.find(item => item.value === next)?.label || next;
      showToast(next === 'cpu'
        ? '已关闭显卡加速：下载编码改用 CPU 软件编码'
        : `已开启显卡加速（${label}）：不支持时自动回退 CPU`);
    } catch (error) {
      setDownloadEncoder(previous);
      showToast(error?.message || '编码器设置保存失败');
    } finally {
      setEncoderSaving(false);
    }
  };

  const toggleGpuEncoding = (enabled) => {
    const next = enabled ? (lastGpuEncoder !== 'cpu' ? lastGpuEncoder : 'auto') : 'cpu';
    void changeDownloadEncoder(next);
  };

  useEffect(() => {
    const menu = moreActionsRef.current;
    const close = () => { if (menu) menu.open = false; };
    if (!active) { close(); return; }
    const outside = event => { if (!menu?.contains(event.target)) close(); };
    const escape = event => {
      if (event.key !== 'Escape' || !menu?.open) return;
      event.preventDefault(); event.stopPropagation();
      close(); menu.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', close);
    };
  }, [active]);

  const refresh = useCallback(async (verifyFiles = false) => {
    const request = ++requests.current.tasks;
    try {
      const list = await window.electronAPI.getDownloadTasks({ verifyFiles });
      if (!activeRef.current || request !== requests.current.tasks) return;
      if (!Array.isArray(list)) throw new Error('下载任务读取失败，请重试');
      for (const task of list) if (task.status === 'completed' && task.hongguoInfo?.series_id) downloadedSeries.current.add(String(task.hongguoInfo.series_id));
      setTasks(list);
      setLiveProgress({});
      setOrderVersion(value => value + 1);
      const ids = new Set(list.map(task => task.id));
      setSelected(previous => new Set([...previous].filter(id => ids.has(id))));
      setLoadError('');
    } catch (error) {
      if (activeRef.current && request === requests.current.tasks) setLoadError(error.message || '下载任务读取失败，请重试');
    }
  }, []);

  const loadQueue = useCallback(async () => {
    const request = ++requests.current.queue;
    try {
      const q = await window.electronAPI.getQueueStatus();
      if (q && activeRef.current && request === requests.current.queue) setQueue(q);
    } catch (_) {}
  }, []);

  useEffect(() => {
    if (!active || !queue.cooldownUntil || queue.cooldownUntil <= Date.now()) return undefined;
    setCooldownNow(Date.now());
    const timer = setInterval(() => {
      const now = Date.now();
      setCooldownNow(now);
      if (now >= queue.cooldownUntil) {
        clearInterval(timer);
        loadQueue();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [active, queue.cooldownUntil, loadQueue]);

  const cooldownSeconds = queue.cooldownUntil > cooldownNow
    ? Math.max(1, Math.ceil((queue.cooldownUntil - cooldownNow) / 1000))
    : 0;

  const loadSeriesList = useCallback(async (verifyFiles = true) => {
    const request = ++requests.current.series;
    try {
      let list = (await window.electronAPI.getSeriesList(verifyFiles ? { downloadedOnly: true } : undefined)) || [];
      if (!activeRef.current || request !== requests.current.series) return;
      if (verifyFiles) downloadedSeries.current = new Set(list.map(series => String(series.series_id)));
      else list = list.filter(series => downloadedSeries.current.has(String(series.series_id)));
      setSeriesList(list);
      setMergeSeriesId((prev) => list.some(item => String(item.series_id) === prev) ? prev : (list[0] ? String(list[0].series_id) : ''));
    } catch (_) {}
  }, []);

  // 列表刷新改选另一部剧时，旧确认框不能继续提交。
  useEffect(() => {
    mergeDialogGenerationRef.current += 1;
    setMergeAsk(false);
    setMergeError('');
    setMergeDeleteSources(false);
  }, [mergeSeriesId]);

  const loadMergeTasks = useCallback(async () => {
    const request = ++requests.current.merges;
    try {
      const list = (await window.electronAPI.getMergeTasks()) || [];
      if (activeRef.current && request === requests.current.merges) setMergeTasks(list);
    } catch (_) {}
  }, []);

  const showToast = useCallback((text, type = 'success') => {
    setToast({ text, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), type === 'error' ? 6000 : 3200);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (!active) return;
    refresh();
    let verifying = false;
    const verifyTimer = setTimeout(async () => {
      verifying = true;
      try { await refresh(true); }
      finally { verifying = false; }
    }, 1000);
    loadQueue();
    loadSeriesList();
    loadMergeTasks();
    const patches = new Map();
    const progressOnlyPatches = new Map();
    const clearLiveIds = new Set();
    let batchTimer = null, fullRefresh = false, reorder = false, seriesDirty = false, queueDirty = false;
    const schedule = () => {
      if (batchTimer !== null) return;
      batchTimer = setTimeout(() => {
        batchTimer = null;
        if (fullRefresh) refresh();
        else {
          if (patches.size) {
            const updates = new Map(patches);
            setTasks(previous => previous.map(task => updates.has(task.id) ? { ...task, ...updates.get(task.id) } : task));
            if (reorder) setOrderVersion(value => value + 1);
          }
          if (progressOnlyPatches.size || clearLiveIds.size) {
            const liveUpdates = new Map(progressOnlyPatches);
            const clears = new Set(clearLiveIds);
            setLiveProgress(previous => {
              let changed = false;
              const next = { ...previous };
              for (const id of clears) {
                if (Object.hasOwn(next, id)) {
                  delete next[id];
                  changed = true;
                }
              }
              for (const [id, patch] of liveUpdates.entries()) {
                next[id] = { ...(next[id] || {}), ...patch };
                changed = true;
              }
              return changed ? next : previous;
            });
          }
        }
        if (seriesDirty) loadSeriesList(false);
        if (queueDirty) loadQueue();
        patches.clear();
        progressOnlyPatches.clear();
        clearLiveIds.clear();
        fullRefresh = reorder = seriesDirty = queueDirty = false;
      }, 200);
    };
    const patchTask = (data, status, affectsOrder = false) => {
      if (!data?.id) return;
      if (status === 'downloading') {
        const current = taskIndex.current.get(data.id);
        const sameQuality = !Object.prototype.hasOwnProperty.call(data, 'actualQuality')
          || data.actualQuality === current?.actualQuality;
        if (current?.status === 'downloading' && sameQuality && !affectsOrder) {
          progressOnlyPatches.set(data.id, { ...progressOnlyPatches.get(data.id), ...data });
          schedule();
          return;
        }
      }
      clearLiveIds.add(data.id);
      progressOnlyPatches.delete(data.id);
      patches.set(data.id, { ...patches.get(data.id), ...data, status });
      reorder ||= affectsOrder || taskIndex.current.get(data.id)?.status !== status;
      schedule();
    };
    let mergePatches = new Map(), mergeTimer = null, lastMergeFlush = 0;
    const flushMergeProgress = () => {
      mergeTimer = null;
      if (!mergePatches.size) return;
      lastMergeFlush = Date.now();
      const updates = mergePatches;
      mergePatches = new Map();
      setMergeTasks((prev) =>
        prev.map((item) => (updates.has(item.id) ? { ...item, ...updates.get(item.id) } : item))
      );
    };
    const cleanups = [
      window.electronAPI.onDownloadProgress((data) => {
        patchTask(data, 'downloading');
      }),
      window.electronAPI.onDownloadTaskAdded(() => { fullRefresh = seriesDirty = true; schedule(); }),
      window.electronAPI.onDownloadCompleted((data) => {
        const sid = data?.hongguoInfo?.series_id ?? taskIndex.current.get(data?.id)?.hongguoInfo?.series_id;
        if (sid) downloadedSeries.current.add(String(sid));
        seriesDirty = true;
        patchTask({ ...data, progress: 100 }, 'completed', true);
      }),
      window.electronAPI.onDownloadFailed((data) => {
        patchTask(data, 'failed', true);
      }),
      window.electronAPI.onDownloadStopped((data) => {
        patchTask(data, 'stopped', true);
      }),
      window.electronAPI.onDownloadQueueChanged((payload) => {
        if (payload?.queueOnly === true) {
          queueDirty = true;
        } else {
          fullRefresh = queueDirty = seriesDirty = true;
        }
        schedule();
      }),
      window.electronAPI.onMergeTaskAdded(() => loadMergeTasks()),
      window.electronAPI.onMergeProgress((data) => {
        mergePatches.set(data.id, { ...(mergePatches.get(data.id) || {}), ...data });
        const elapsed = Date.now() - lastMergeFlush;
        if (elapsed >= 200) {
          clearTimeout(mergeTimer);
          flushMergeProgress();
        } else if (!mergeTimer) {
          mergeTimer = setTimeout(flushMergeProgress, 200 - elapsed);
        }
      }),
      window.electronAPI.onMergeCompleted((data) => {
        loadMergeTasks();
        if (data.cleanedCount || data.cleanupWarning) {
          refresh();
          loadSeriesList();
        }
        const name = data.path ? data.path.split(/[\\/]/).pop() : '';
        const warning = [data.cleanupWarning && `分集删除未完全成功：${data.cleanupWarning}`, data.storageWarning]
          .filter(Boolean).join('；');
        if (warning) showToast(`合并完成，但${warning}`, 'error');
        else if (data.cleanedCount) showToast(`合并完成，已删除 ${data.cleanedCount} 个分集文件`, 'success');
        else showToast('合并完成：' + name, 'success');
      }),
      window.electronAPI.onMergeFailed((data) => {
        loadMergeTasks();
        showToast('合并失败：' + (data.error || '未知错误'), 'error');
      }),
      ...(window.electronAPI.onMergeBatchProgress ? [window.electronAPI.onMergeBatchProgress((data) => {
        setBatchMergeState(data);
        if (!data?.running && data?.total > 0) {
          loadMergeTasks();
          loadSeriesList();
          showToast(data.cancelled
            ? `批量合并已取消（已完成 ${data.succeeded}/${data.total} 部）`
            : `批量合并结束：成功 ${data.succeeded} 部${data.failed ? `，失败 ${data.failed} 部` : ''}`,
            data.failed > 0 && !data.cancelled ? 'error' : 'success');
        }
      })] : []),
    ];
    window.electronAPI.getMergeBatchStatus?.().then(st => { if (st) setBatchMergeState(st); }).catch(() => {});
    let polling = false;
    const timer = setInterval(async () => {
      if (polling || verifying) return;
      polling = true;
      try {
        await Promise.all([loadQueue(), refresh(), loadMergeTasks()]);
      } finally {
        polling = false;
      }
    }, 15000);
    return () => {
      cleanups.forEach(cleanup => cleanup());
      clearInterval(timer);
      clearTimeout(verifyTimer);
      clearTimeout(batchTimer);
      clearTimeout(mergeTimer);
      for (const key of Object.keys(requests.current)) requests.current[key]++;
    };
  }, [active, refresh, loadQueue, loadSeriesList, loadMergeTasks, showToast]);

  const toggleSelect = (id) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const clearSelection = () => setSelected(new Set());
  const fmtSize = fmtBytes;

  const runDeleteTasks = async (ids, deleteFiles) => {
    const targetIds = (ids || []).filter(Boolean);
    if (deletingRef.current || !targetIds.length) return;
    deletingRef.current = true;
    try {
      const res = await window.electronAPI.deleteTasksWithFiles(targetIds, deleteFiles);
      await Promise.all([refresh(), loadSeriesList()]);
      if (!res?.success) {
        const progress = Number.isFinite(res?.count) && Number.isFinite(res?.freed)
          ? `已移除 ${res.count} 个任务记录，已释放 ${fmtSize(res.freed)}；` : '';
        const message = progress + (res?.error || '删除失败，请重试');
        setDeleteError({ message, ids: targetIds, canKeepFiles: Boolean(deleteFiles) });
        showToast(message, 'error');
        return;
      }
      setDeleteError(null);
      showToast(deleteFiles
        ? `已删除 ${res.count} 个任务，释放 ${fmtSize(res.freed)}`
        : `已删除 ${res.count} 个任务记录（本地文件已保留）`);
    } catch (error) {
      const message = error.message || '删除失败，请重试';
      setDeleteError({ message, ids: targetIds, canKeepFiles: Boolean(deleteFiles) });
      showToast(message, 'error');
    } finally {
      deletingRef.current = false;
    }
  };

  /** 弹删除确认：默认只删记录，可勾选同时删除本地文件 */
  const askDelete = (list, label) => {
    const items = (list || []).filter(Boolean);
    if (!items.length) return;
    // 用已下载字节数估算可释放空间（完成任务才有意义）
    const estBytes = items.reduce((s, t) => s + (t.totalBytes || t.receivedBytes || 0), 0);
    const withFile = items.filter((t) => t.status === 'completed').length;
    setConfirmAsk({
      title: label,
      count: items.length,
      withFile,
      estBytes,
      onOk: async (deleteFiles) => {
        await runDeleteTasks(items.map((t) => t.id), deleteFiles);
      },
    });
  };

  const deleteSelected = async () => {
    if (selected.size === 0) return;
    askDelete(tasks.filter((t) => selected.has(t.id)), '删除选中任务');
  };
  const retrySelected = async () => {
    if (selected.size === 0) return;
    const res = await window.electronAPI.retryTasks(Array.from(selected));
    setSelected(new Set());
    await refresh();
    if (res && res.success) {
      showToast(res.count > 0 ? `已重新加入队列：${res.count} 项` : '选中项中没有可重试的任务');
    } else {
      showToast((res && res.error) || '重试失败', 'error');
    }
  };

  // 一键合并选中的短剧
  const openMergeDialog = () => {
    const dialogGeneration = mergeDialogGenerationRef.current + 1;
    mergeDialogGenerationRef.current = dialogGeneration;
    setMergeError('');
    setMergeDeleteSources(false);
    setMergeDanmaku(false);
    setMergePreview(null);
    setMergeAsk(true);
    if (mergeSeriesId && window.electronAPI.inspectMergeSeries) {
      window.electronAPI.inspectMergeSeries(mergeSeriesId).then((res) => {
        if (dialogGeneration !== mergeDialogGenerationRef.current) return;
        if (res && res.success) {
          setMergePreview(res);
          setMergeDanmaku(res.danmakuCount > 0);
        }
      }).catch(() => {});
    }
  };

  const closeMergeDialog = (force = false) => {
    if (merging && !force) return;
    mergeDialogGenerationRef.current += 1;
    setMergeError('');
    setMergeDeleteSources(false);
    setMergeDanmaku(false);
    setMergePreview(null);
    setMergeAsk(false);
  };

  const doMerge = async (compatible, require1080 = false) => {
    if (mergeRequestRef.current) return;
    if (!mergeSeriesId) {
      showToast('请先选择要合并的短剧', 'error');
      return;
    }
    mergeRequestRef.current = true;
    const dialogGeneration = mergeDialogGenerationRef.current;
    setMerging(true);
    setMergeError('');
    try {
      const options = {
        compatible,
        ...(require1080 ? { require1080: true } : {}),
        ...(mergeDeleteSources ? { deleteSources: true } : {}),
        ...(mergeDanmaku ? { mergeDanmaku: true } : {}),
      };
      const res = await window.electronAPI.mergeSeries(mergeSeriesId, '', options);
      if (dialogGeneration !== mergeDialogGenerationRef.current) return;
      if (!res || !res.success) {
        setMergeError((res && res.error) || '合并失败');
        return;
      }
      closeMergeDialog(true);
      await loadMergeTasks();
      const sizeGb = (res.totalBytes / 1073741824).toFixed(2);
      const duration = res.totalDuration > 0 ? ` / ${fmtElapsed(res.totalDuration)}` : ' / 时长待探测';
      showToast((compatible
        ? `开始兼容格式合并 ${res.count} 集（H.264，耗时较长）`
        : require1080
        ? `开始高质量分辨率合并 ${res.count} 集`
        : `开始合并 ${res.count} 集（约 ${sizeGb} GB${duration}）`)
        + (mergeDeleteSources ? '；成功后删除已合并分集' : ''));
      if (res.codecWarning) showToast(res.codecWarning, 'error');
    } catch (e) {
      if (dialogGeneration === mergeDialogGenerationRef.current) setMergeError('合并异常: ' + e.message);
    } finally {
      mergeRequestRef.current = false;
      setMerging(false);
    }
  };

  const openBatchMergeDialog = async () => {
    setBatchMergeError('');
    setBatchMergeDeleteSources(false);
    setBatchMergeDanmaku(false);
    await loadSeriesList();
    setBatchMergeIds(new Set(seriesList.map(s => String(s.series_id))));
    setBatchMergeAsk(true);
  };

  const closeBatchMergeDialog = (force = false) => {
    if (merging && !force) return;
    setBatchMergeError('');
    setBatchMergeAsk(false);
  };

  const toggleBatchMergeSeries = (sid) => {
    setBatchMergeIds(prev => {
      const next = new Set(prev);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });
  };

  const doBatchMerge = async (compatible, require1080 = false) => {
    if (mergeRequestRef.current) return;
    const pickedIds = seriesList.map(s => String(s.series_id)).filter(id => batchMergeIds.has(id));
    if (!pickedIds.length) {
      setBatchMergeError('请至少选择一部短剧');
      return;
    }
    if (!window.electronAPI.mergeSeriesBatch) {
      setBatchMergeError('当前环境不支持批量合并');
      return;
    }
    mergeRequestRef.current = true;
    setMerging(true);
    setBatchMergeError('');
    try {
      const options = {
        compatible,
        ...(require1080 ? { require1080: true } : {}),
        ...(batchMergeDeleteSources ? { deleteSources: true } : {}),
        ...(batchMergeDanmaku ? { mergeDanmaku: true } : {}),
      };
      const res = await window.electronAPI.mergeSeriesBatch(pickedIds, options);
      if (!res?.success) {
        setBatchMergeError(res?.error || '批量合并启动失败');
        return;
      }
      closeBatchMergeDialog(true);
      await loadMergeTasks();
      showToast(`已开始按剧目批量合并，共 ${res.total} 部短剧将依次生成独立视频` + (batchMergeDeleteSources ? '；成功后删除已合并分集' : ''));
    } catch (e) {
      setBatchMergeError('批量合并异常: ' + e.message);
    } finally {
      mergeRequestRef.current = false;
      setMerging(false);
    }
  };

  const cancelBatchMerge = async () => {
    try {
      const res = await window.electronAPI.cancelMergeBatch?.();
      if (!res?.success) throw new Error(res?.error || '取消批量合并失败');
      showToast('已发送取消请求，正在停止批量合并队列。');
    } catch (error) {
      showToast(error.message || '取消批量合并失败', 'error');
    }
  };

  const cancelMerge = async (id) => {
    try {
      const result = await window.electronAPI.cancelMerge(id);
      if (!result?.success) throw new Error(result?.error || '取消请求失败，请重试');
      showToast('取消请求已发送，正在等待合并停止。');
      await loadMergeTasks();
    } catch (error) { showToast(error.message || '取消请求失败，请重试', 'error'); }
  };

  const openMergedFile = async (path) => {
    if (!path) return;
    try {
      const result = await window.electronAPI.showInFolder(path);
      if (!result?.success) throw new Error(result?.error || '无法打开文件夹');
    } catch (error) { showToast(error.message || '无法打开文件夹', 'error'); }
  };

  const openTaskFolder = async (id) => {
    try {
      const result = await window.electronAPI.openFolder(id);
      if (!result?.success) throw new Error(result?.error || '无法打开文件夹');
    } catch (error) { showToast(error.message || '无法打开文件夹', 'error'); }
  };

  // 一键暂停：取消进行中的 + 清空等待队列
  const pauseAll = async () => {
    try {
      const res = await window.electronAPI.pauseAll();
      await refresh();
      await loadQueue();
      showToast(res?.success ? `已暂停 ${res.count} 个任务` : (res?.error || '暂停失败'), res?.success ? 'success' : 'error');
    } catch (error) { showToast(error.message || '暂停失败', 'error'); }
  };

  // 一键启动：把所有已停止/失败/等待中的任务重新排队开跑
  const resumeAll = async () => {
    try {
      const res = await window.electronAPI.resumeAll();
      await refresh();
      await loadQueue();
      showToast(res?.success ? `已启动 ${res.count} 个任务` : (res?.error || '启动失败'), res?.success ? 'success' : 'error');
    } catch (error) { showToast(error.message || '启动失败', 'error'); }
  };

  // 重试失败/已停止的任务
  const retryAllFailed = async () => {
    const ids = scopedTasks.filter(needsManualRetry).map((t) => t.id);
    if (ids.length === 0) return;
    const res = await window.electronAPI.retryTasks(ids);
    await refresh();
    if (res && res.success) {
      showToast(`已重新加入队列：${res.count} 项`);
    } else {
      showToast((res && res.error) || '重试失败', 'error');
    }
  };

  // 一键选中全部失败/已停止的任务（选中后可再点「重试选中」）
  const selectAllFailed = () => {
    const ids = scopedTasks.filter(needsManualRetry).map((t) => t.id);
    if (ids.length === 0) {
      showToast('没有失败或已停止的任务');
      return;
    }
    setSelected(new Set(ids));
    showToast(`已选中 ${ids.length} 项，可点「重试选中」重新下载`);
  };

  const clearCompleted = async () => {
    const done = scopedTasks.filter((t) => t.status === 'completed');
    if (done.length === 0) return;
    askDelete(done, '清空已完成任务');
  };

  // Progress updates change row values, not the established series/episode order.
  const sortedIds = useMemo(() => sortTasks(tasks).map(task => task.id), [orderVersion]);
  const taskById = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks]);
  taskIndex.current = taskById;
  const seriesOptions = useMemo(() => {
    const groups = new Map();
    for (const task of tasks) {
      const key = seriesKey(task);
      const group = groups.get(key) || { key, label:seriesLabel(task), count:0, waiting:0, failed:0 };
      group.count++;
      if (isWaitingRetry(task)) group.waiting++;
      if (needsManualRetry(task)) group.failed++;
      groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) =>
      a.label.localeCompare(b.label, 'zh-CN', { numeric:true }));
  }, [tasks]);
  const activeFilter = seriesOptions.some(option => option.key === seriesFilter) ? seriesFilter : '';
  const seriesScopedTasks = useMemo(() => activeFilter
    ? tasks.filter(task => seriesKey(task) === activeFilter) : tasks, [tasks, activeFilter]);
  const resolutionOptions = useMemo(() => {
    const groups = new Map();
    for (const task of seriesScopedTasks) {
      const px = taskResolutionPixels(task);
      const key = px > 0 ? `${px}p` : UNKNOWN_RESOLUTION_KEY;
      const group = groups.get(key) || { key, px, count: 0 };
      group.count++;
      groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) => {
      if (a.px === b.px) return 0;
      if (a.px === 0) return 1;
      if (b.px === 0) return -1;
      return b.px - a.px;
    });
  }, [seriesScopedTasks]);
  const hasKnownResolution = useMemo(
    () => resolutionOptions.some(option => option.key !== UNKNOWN_RESOLUTION_KEY),
    [resolutionOptions],
  );
  const activeQualityFilter = hasKnownResolution && resolutionOptions.some(option => option.key === qualityFilter)
    ? qualityFilter : '';
  const scopedTasks = useMemo(() => activeQualityFilter
    ? seriesScopedTasks.filter(task => taskResolutionKey(task) === activeQualityFilter)
    : seriesScopedTasks, [seriesScopedTasks, activeQualityFilter]);
  const scopedIds = useMemo(() => (activeFilter || activeQualityFilter)
    ? sortedIds.filter(id => {
      const task = taskById.get(id);
      if (!task) return false;
      if (activeFilter && seriesKey(task) !== activeFilter) return false;
      if (activeQualityFilter && taskResolutionKey(task) !== activeQualityFilter) return false;
      return true;
    }) : sortedIds,
  [sortedIds, taskById, activeFilter, activeQualityFilter]);
  const allSelected = scopedTasks.length > 0 && scopedTasks.every(task => selected.has(task.id));
  const selectAll = () => setSelected(new Set(scopedTasks.map(task => task.id)));
  const pageCount = Math.max(1, Math.ceil(scopedIds.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleTasks = useMemo(
    () => scopedIds.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map(id => {
      const task = taskById.get(id);
      if (!task) return null;
      const live = liveProgress[id];
      return live ? { ...task, ...live } : task;
    }).filter(Boolean),
    [scopedIds, currentPage, taskById, liveProgress],
  );

  const { activeCount, completedCount, retryingCount, failedTasks } = useMemo(() => {
    let activeTotal = 0, completedTotal = 0, retryingTotal = 0;
    const failed = [];
    for (const item of scopedTasks) {
      if (item.status === 'downloading' || item.status === 'pending') activeTotal++;
      else if (item.status === 'completed') completedTotal++;
      if (isWaitingRetry(item)) retryingTotal++;
      if (needsManualRetry(item)) failed.push(item);
    }
    return { activeCount: activeTotal, completedCount: completedTotal, retryingCount: retryingTotal, failedTasks: failed };
  }, [scopedTasks]);
  const failedCount = failedTasks.length;

  // 与主进程 pauseAllTasks 一致；按钮始终控制所有剧，不受当前筛选影响。
  const pausableCount = useMemo(
    () => tasks.filter((t) => ['pending', 'downloading'].includes(t.status) || t.status === 'failed' && t.retryAt).length,
    [tasks]
  );

  // 已选中项里真正可重试的数量
  const retryableSelectedCount = useMemo(
    () =>
      Array.from(selected).filter((id) => {
        const t = taskById.get(id);
        return t && (t.status === 'failed' || t.status === 'stopped');
      }).length,
    [selected, taskById]
  );

  const activeMergeCount = useMemo(
    () => mergeTasks.filter(m => ['running', 'queued', 'pending'].includes(String(m.status || '').toLowerCase())).length,
    [mergeTasks],
  );
  const clearableMergeCount = mergeTasks.length - activeMergeCount;

  const confirmClearMergeTasks = async () => {
    if (clearingMerges || clearableMergeCount === 0 || !window.electronAPI?.clearMergeTasks) return;
    setClearingMerges(true);
    try {
      const result = await window.electronAPI.clearMergeTasks();
      if (!result?.success) throw new Error(result?.error || '清空合并记录失败，请重试');
      setClearMergesAsk(false);
      await loadMergeTasks();
      const cleared = Number(result.cleared) || 0;
      const remaining = Number(result.remaining) || 0;
      showToast(remaining > 0
        ? t('已清空 {0} 条合并记录（保留 {1} 个进行中任务，本地视频文件不受影响）', [cleared, remaining])
        : t('已清空 {0} 条合并记录（本地视频文件已保留）', [cleared]));
    } catch (error) {
      showToast(error?.message || '清空合并记录失败，请重试', 'error');
    } finally {
      setClearingMerges(false);
    }
  };

  useDialogKeyboard(active && !!(confirmAsk || mergeAsk || batchMergeAsk || clearMergesAsk), () => {
    setConfirmAsk(null);
    closeMergeDialog();
    closeBatchMergeDialog();
    if (!clearingMerges) setClearMergesAsk(false);
  }, '.dm-container .player-confirm');

  return (
    <div className="dm-container">
      <div className="dm-header">
        <div className="dm-title">
          <h2>{t("下载管理")}</h2>
        </div>
        <div className="dm-stats">
          <span className="stat stat-active">{t("进行中 ")}{t(activeCount)}</span>
          {retryingCount > 0 && <span className="stat stat-active">{t("等待重试 ")}{t(retryingCount)}</span>}
          <span className="stat stat-done">{t("已完成 ")}{t(completedCount)}</span>
          <span className="stat stat-fail">{t("失败/停止 ")}{t(failedCount)}</span>
        </div>
      </div>

      <div className="dm-usage-notice" role="note" aria-label={t("下载风险与使用倡议")}>
        <p><strong>{t("临时故障会自动重试。")}</strong>{t("红果片源下载遇到断网、超时或传输不完整时，普通故障最多追加 3 次重试，分别等待 10、30、60 秒；注册拒绝或空响应最多追加 6 轮重试，分别等待 15、30、60、120、300、600 秒；来源暂不可用时等待 3、8、15 分钟。等待期间可停止或手动重试，但共享冷却可能让手动重试延后开始。权限限制、磁盘错误等需手动处理；重试后仍失败的任务会保留。")}</p>
        <p>{t("本软件用于学习研究，建议体验后 24 小时内自行删除；请勿冒充官方或以虚假授权名义收费。开源权利义务以 GPLv3 为准。上述倡议不代表获得平台或版权方授权，也不构成免责承诺。")}</p>
      </div>

      <div className="dm-toolbar">
        <button
          className="btn btn-primary"
          onClick={resumeAll}
          disabled={!tasks.some(task => ['stopped', 'failed', 'pending'].includes(task.status))}
          title={t("全部开始：把所有剧中等待中 / 已停止 / 失败的任务排队开跑")}
        >
          <Play size={15} />{t("全部开始")}</button>
        <button
          className="btn btn-outline"
          onClick={pauseAll}
          disabled={pausableCount === 0}
          title={t("全部暂停：暂停所有剧中正在下载、等待中及等待自动重试的任务")}
        >
          <Pause size={15} />{t("全部暂停")}</button>
        <button
          className="btn btn-outline"
          onClick={retryAllFailed}
          disabled={failedCount === 0}
          title={t("把所有失败/已停止的任务一次性重新加入下载队列")}
        >
          <Zap size={15} />
          {t(failedCount > 0 ? `重试失败 (${failedCount})` : '重试失败')}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={downloadCodec !== 'auto'}
          aria-label={t("下载编码统一")}
          disabled={codecSaving}
          className={`btn btn-outline dm-codec-toggle ${downloadCodec !== 'auto' ? 'is-on' : ''}`}
          onClick={() => toggleDownloadCodec(downloadCodec === 'auto')}
          title={t(downloadCodec !== 'auto'
            ? '已开启下载编码统一：个别编码不一致的分集会自动补转，便于无损合并；关闭后直接下载原编码不转码'
            : '已关闭下载编码统一：直接下载片源原编码，不额外转码（下载更快）；如需全集无损合并可重新开启')}
        >
          <span className="dm-codec-dot" aria-hidden="true" />
          <span>{t("编码统一")}</span>
        </button>
        {window.electronAPI?.platform !== 'android' && (() => {
          const platform = window.electronAPI?.platform || (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? 'darwin' : typeof navigator !== 'undefined' && /Linux/i.test(navigator.platform) ? 'linux' : 'win32');
          const gpuOn = downloadEncoder !== 'cpu';
          const choices = DM_GPU_CHOICES.filter(item => !item.platforms || item.platforms.includes(platform) || item.value === downloadEncoder);
          return (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={gpuOn}
                aria-label={t("显卡加速")}
                disabled={encoderSaving}
                className={`btn btn-outline dm-codec-toggle ${gpuOn ? 'is-on' : ''}`}
                onClick={() => toggleGpuEncoding(!gpuOn)}
                title={t(gpuOn
                  ? '已开启下载显卡加速：编码统一时优先使用 GPU 硬件编码，不可用时自动回退 CPU；点击可关闭并改用 CPU'
                  : '已关闭下载显卡加速：编码统一时仅使用 CPU 软件编码；点击可开启显卡硬件编码加速')}
              >
                <span className="dm-codec-dot" aria-hidden="true" />
                <span>{t("显卡加速")}</span>
              </button>
              {gpuOn && (
                <select
                  className="input-field dm-encoder-select is-gpu"
                  aria-label={t("下载显卡编码器")}
                  disabled={encoderSaving}
                  value={downloadEncoder}
                  title={t("选择下载转码优先使用的显卡编码器；不支持时自动回退 CPU")}
                  onChange={event => changeDownloadEncoder(event.target.value)}
                >
                  {choices.map(item => (
                    <option key={item.value} value={item.value}>{t(item.label)}</option>
                  ))}
                </select>
              )}
            </>
          );
        })()}
        <details className="dm-more-actions" ref={moreActionsRef}><summary>{t("更多操作")}</summary><div className="dm-more-menu" onClick={event => { const button = event.target.closest('button'); if (button && !button.disabled) moreActionsRef.current.open = false; }}>
        <button
          className="btn btn-outline"
          onClick={selectAllFailed}
          disabled={failedCount === 0}
          title={t("一键勾选所有失败/已停止的任务")}
        >
          <CheckSquare size={15} />
          {t(failedCount > 0 ? `选中失败项 (${failedCount})` : '选中失败项')}
        </button>
        <button className="btn btn-outline" onClick={retrySelected} disabled={retryableSelectedCount === 0}>
          <RefreshCw size={15} />{t("重试选中 (")}{t(retryableSelectedCount)})
        </button>
        <button className="btn btn-outline" onClick={clearCompleted} disabled={completedCount === 0}>
          <X size={15} />{t("清空已完成")}</button>
        <button className="btn btn-outline" onClick={clearSelection} disabled={selected.size === 0}>{t("取消选择")}</button>
        <button
          className="btn btn-outline"
          onClick={async () => {
            const r = await window.electronAPI.rescanDownloads();
            await refresh();
            await loadSeriesList();
            showToast(r && r.success
              ? (r.count > 0 ? `已从磁盘补回 ${r.count} 条下载记录` : '没有发现未登记的文件')
              : '扫描失败');
          }}
          title={t("扫描下载目录，把磁盘上已有但列表里没有的文件补登记回来")}
        >
          <RefreshCw size={15} />{t("扫描下载目录")}</button>
        </div></details>
        {seriesList.length > 0 && (
          <div className="merge-inline">
            <select
              className="input-field merge-select"
              value={mergeSeriesId}
              onFocus={() => loadSeriesList()}
              onChange={(e) => setMergeSeriesId(e.target.value)}
              title={t("选择要合并的短剧")}
            >
              {seriesList.map((s) => (
                <option key={s.series_id} value={String(s.series_id)}>
                  {tc(s.series_title)}
                </option>
              ))}
            </select>
            <button className="btn btn-outline" onClick={openMergeDialog} disabled={merging || batchMergeState?.running} title={t("把该剧已下载的分集合并成单个 mp4")}>
              <Layers size={15} />
              {t(merging ? '合并中...' : '合并整部剧')}
            </button>
            {window.electronAPI.mergeSeriesBatch && (
              <button
                className="btn btn-outline"
                onClick={openBatchMergeDialog}
                disabled={merging || batchMergeState?.running}
                title={t("一键扫描所有已下载短剧，按剧目自动分组分别合并成独立 mp4")}
              >
                <Layers size={15} />
                {t("批量合并 ({0} 部)", [seriesList.length])}
              </button>
            )}
          </div>
        )}
        {onNavigate && (
          <button className="btn btn-primary dm-toolbar-end" onClick={() => onNavigate('download')}>
            <Film size={15} />{t("添加下载")}</button>
        )}
      </div>

      {window.electronAPI?.platform !== 'android' && (
        <div className="dm-after-complete-bar">
          <label className="dm-after-complete-label" htmlFor="dm-post-download-action">
            <Bell size={14} />
            <span>{t("下载完成后")}</span>
          </label>
          <select
            id="dm-post-download-action"
            className="input-field dm-after-complete-select"
            aria-label={t("下载完成后操作")}
            value={currentPostAction}
            onChange={(event) => handlePostActionChange(event.target.value)}
          >
            <option value="none">{t("不执行操作")}</option>
            <option value="chime">{t("铃声提醒")}</option>
            <option value="quit">{t("关闭程序")}</option>
            <option value="chime_quit">{t("铃声提醒并关闭程序")}</option>
          </select>
          {(currentPostAction === 'chime' || currentPostAction === 'chime_quit') && (
            <button type="button" className="btn btn-outline btn-sm" onClick={previewChime}>
              <Bell size={13} />
              {t("试听提示音")}
            </button>
          )}
          {currentPostAction !== 'none' && (
            <span className="dm-after-complete-hint">
              {currentPostAction === 'chime'
                ? t("仅当前会话生效：本批次下载全部完成且至少成功 1 项时播放提示音。")
                : t("仅当前会话生效：本批次下载全部完成后将先弹出 10 秒倒计时，可随时取消；绝不执行休眠或关机。")}
            </span>
          )}
        </div>
      )}

      {seriesList.length > 0 && <p className="settings-hint dm-merge-hint">{t("选择剧名后点“合并整部剧”导出单部，或点“批量合并”按剧目自动分组逐部生成独立视频，无需勾选任务。")}</p>}

      {batchMergeState?.running && (
        <div className="merge-card merge-running merge-batch-banner" role="status">
          <Layers size={16} />
          <div className="merge-body">
            <div className="merge-title">
              {t("批量按剧目合并进行中：{0} / {1} 部", [batchMergeState.done, batchMergeState.total])}
              {batchMergeState.currentSeriesTitle ? ` · ${t("当前")}《${batchMergeState.currentSeriesTitle}》` : ''}
            </div>
            <div className="merge-sub">
              {t("成功 {0} 部", [batchMergeState.succeeded])}
              {batchMergeState.failed > 0 ? ` · ${t("失败 {0} 部", [batchMergeState.failed])}` : ''}
              {batchMergeState.cancelled ? ` · ${t("正在取消剩余队列…")}` : ` · ${t("各剧目将依次生成独立视频")}`}
            </div>
          </div>
          <div className="merge-actions">
            <button className="btn btn-outline btn-sm" disabled={batchMergeState.cancelled} onClick={cancelBatchMerge}>
              {t(batchMergeState.cancelled ? '正在取消…' : '取消批量合并')}
            </button>
          </div>
        </div>
      )}

      {/* 合并任务 */}
      {mergeTasks.length > 0 && (
        <div className="merge-list">
          <div className="merge-list-header">
            <span className="merge-list-title">
              <Layers size={14} />
              {t("合并记录（{0}）", [mergeTasks.length])}
            </span>
            {window.electronAPI?.clearMergeTasks && (
              <button
                type="button"
                className="btn btn-outline btn-sm merge-clear-btn"
                disabled={clearableMergeCount === 0 || clearingMerges}
                title={t("一键移除全部已结束的合并历史记录；仅删记录，绝不删除本地视频文件")}
                onClick={() => setClearMergesAsk(true)}
              >
                <Trash2 size={13} />
                {t("清空合并记录")}
              </button>
            )}
          </div>
          {mergeTasks.map((m) => (
            <div key={m.id} className={`merge-card merge-${m.status}`}>
              <Layers size={16} />
              <div className="merge-body">
                <div className="merge-title">{t("合并《")}{m.seriesTitle}》· {m.done || 0}/{t(m.total)}{t(" 集")}</div>
                <div className="merge-sub">
                  {m.status === 'running' && <>{t(m.stageText || '正在合并')}{t(m.method && m.method !== m.stageText ? ` · ${m.method}` : '')}</>}
                  {m.status === 'completed' && (
                    <>{t("已完成 · ")}{m.outputName}
                      {t(m.outputBytes ? ` · ${fmtBytes(m.outputBytes)}` : '')}
                      {m.danmakuMergedCount > 0 ? t(` · 已合并弹幕 ${m.danmakuMergedCount} 条`) : ''}
                    </>
                  )}
                  {m.status === 'failed' && <>{t("失败：")}{t(m.error)}</>}
                  {m.status === 'stopped' && <>{t(m.error || '已取消')}</>}
                </div>
                <div className="merge-metrics">
                  <span>{t(m.stage === 'checking' ? `已检查 ${m.checked || 0}` : `已处理 ${m.done || 0}`)} / {t(m.total)}{t(" 集")}</span>
                  <span>{t("用时 ")}{t(fmtElapsed(m.status === 'running' ? (Date.now() - m.startTime) / 1000 : m.elapsedSeconds || ((m.endTime || m.startTime) - m.startTime) / 1000))}</span>
                  {m.status === 'running' && m.speed > 0 && <span>{t(m.speed.toFixed(1))}{t(" 倍速")}</span>}
                  {m.status === 'running' && Number.isFinite(m.etaSeconds) && <span>{t("本阶段约剩 ")}{t(fmtElapsed(m.etaSeconds))}</span>}
                </div>
                {(m.codecWarning || m.storageWarning || m.cleanupWarning) && <div className="merge-note">{t(m.storageWarning || m.cleanupWarning || m.codecWarning)}</div>}
                {(m.status === 'running') && (
                  <div className="dm-progress">
                    <div className="dm-progress-bar" role="progressbar" aria-label={t("合并进度")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={m.progress || 0}>
                      <div className="dm-progress-fill" style={{ width: `${m.progress || 0}%` }} />
                    </div>
                    <span className="dm-pct">{m.progress || 0}%</span>
                  </div>
                )}
              </div>
              <div className="merge-actions">
                {m.status === 'running' && (
                  <button className="icon-btn" title={t("取消合并")} onClick={() => cancelMerge(m.id)}>
                    <X size={16} />
                  </button>
                )}
                {m.status === 'completed' && (
                  <button className="icon-btn" title={t("打开所在文件夹")} onClick={() => openMergedFile(m.output)}>
                    <Folder size={16} />
                  </button>
                )}
                {m.status !== 'running' && (
                  <button
                    className="icon-btn icon-btn-danger"
                    title={t("移除记录")}
                    onClick={async () => {
                      try {
                        const result = await window.electronAPI.deleteMergeTask(m.id);
                        if (!result?.success) throw new Error(result?.error || '移除记录失败');
                        await loadMergeTasks();
                      } catch (error) { showToast(error.message || '移除记录失败，请重试', 'error'); }
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {(queue.active > 0 || queue.postProcessing > 0 || (queue.queued > 0 && cooldownSeconds > 0)) && (
        <div className="dm-queue-bar">
          <span className="dm-queue-running">
            <span className="dm-queue-pulse" />
            {queue.active > 0 ? (
              <>{t("正在并发下载 ")}<b>{t(queue.active)}</b> / {t(queue.maxConcurrent)}</>
            ) : cooldownSeconds > 0 ? (
              <>{t("取源冷却中，") }<b>{t(cooldownSeconds)}</b>{t(" 秒后自动继续")}</>
            ) : (
              <>{t("正在转码/后处理 ")}<b>{t(queue.postProcessing)}</b></>
            )}
            {queue.active > 0 && queue.postProcessing > 0 ? <>{t(" · 转码/后处理 ")}<b>{t(queue.postProcessing)}</b></> : null}
            {queue.queued > 0 ? <>{t(" · 队列等待 ")}<b>{t(queue.queued)}</b></> : null}
          </span>
          <span className="dm-queue-hint">{t(cooldownSeconds > 0 ? '点「继续全部」可立即恢复下载' : '并发数可在「设置 → 最大并发下载数」调整')}</span>
        </div>
      )}

      {retryableSelectedCount > 0 && (
        <div className="dm-hint">{t("已选中 ")}<b>{t(retryableSelectedCount)}</b>{t(" 个失败项，点")}<b>{t("「重试选中」")}</b>{t(" 即会重新下载（无需重新解析）。")}</div>
      )}

      {loadError && <div className="alert alert-error" role="alert">{t(loadError)}<button className="btn btn-outline btn-sm" onClick={() => refresh(true)}>{t("重新加载")}</button></div>}
      {deleteError && (
        <div className="alert alert-error dm-delete-alert" role="alert">
          <span>{t(deleteError.message)}</span>
          <div className="dm-delete-alert-actions">
            {deleteError.canKeepFiles && deleteError.ids.some(id => taskById.has(id)) && (
              <button
                className="btn btn-outline btn-sm"
                onClick={() => runDeleteTasks(deleteError.ids.filter(id => taskById.has(id)), false)}
              >
                {t("仅删除记录")}
              </button>
            )}
            <button className="btn btn-outline btn-sm" onClick={() => setDeleteError(null)}>
              {t("关闭提示")}
            </button>
          </div>
        </div>
      )}
      {(seriesOptions.length > 1 || hasKnownResolution) && (
        <div className="dm-filters">
          {seriesOptions.length > 1 && (
            <div className="dm-series-filter">
              <label htmlFor="dm-series-select">{t("按剧集查看")}</label>
              <select id="dm-series-select" className="input-field dm-series-select" value={activeFilter}
                onChange={(event) => {
                  setSeriesFilter(event.target.value);
                  setSelected(new Set());
                  setPage(1);
                }}
                title={t("选择一部剧后，列表、统计和批量重试只作用于该剧；不选则作用于全部")}>
                <option value="">{t("全部剧集（{0} 项）", [tasks.length])}</option>
                {seriesOptions.map(option => (
                  <option key={option.key} value={option.key}>
                    {tc(option.label)} · {option.count}{option.waiting ? ` · ${t('等待重试')} ${option.waiting}` : ''}{option.failed ? ` · ${t('待重试')} ${option.failed}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          {hasKnownResolution && (
            <div className="dm-series-filter dm-quality-filter">
              <label htmlFor="dm-quality-select">{t("按分辨率查看")}</label>
              <select id="dm-quality-select" className="input-field dm-quality-select" value={activeQualityFilter}
                onChange={(event) => {
                  setQualityFilter(event.target.value);
                  setSelected(new Set());
                  setPage(1);
                }}
                title={t("选择分辨率后，列表、统计和批量操作只作用于该分辨率；不选则作用于全部")}>
                <option value="">{t("全部分辨率（{0} 项）", [seriesScopedTasks.length])}</option>
                {resolutionOptions.map(option => (
                  <option key={option.key} value={option.key}>
                    {option.key === UNKNOWN_RESOLUTION_KEY ? t("未记录分辨率") : formatResolutionTag(option.key)} · {option.count}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
      {scopedTasks.length > 0 && <div className="dm-pagination">
        <div className="dm-selection-summary">
          <button className="btn btn-outline btn-sm" onClick={allSelected ? clearSelection : selectAll}
            title={activeQualityFilter
              ? t(allSelected ? '取消当前筛选的分页选择' : '选中当前筛选的 {0} 项，包含其他分页', [scopedTasks.length])
              : activeFilter
                ? t(allSelected ? '取消当前剧的分页选择' : '选中当前剧 {0} 项，包含其他分页', [scopedTasks.length])
                : t(allSelected ? '取消所有分页中的选择' : '选中全部 {0} 项，包含其他分页', [scopedTasks.length])}>
            <CheckSquare size={15} />{t(allSelected ? '取消全选' : '全选')}
          </button>
          <button className="btn btn-outline btn-sm" onClick={deleteSelected} disabled={selected.size === 0}
            title={t("删除所有分页中已选的任务，确认时可选择是否同时删除本地文件")}>
            <Trash2 size={15} />{t("删除已选（")}{t(selected.size)}{t("项）")}</button>
        <span>{t("共 ")}{t(scopedIds.length)}{t(" 项 · 当前 ")}{t(scopedIds.length ? (currentPage - 1) * PAGE_SIZE + 1 : 0)}-{t(Math.min(currentPage * PAGE_SIZE, scopedIds.length))}{t(" 项")}{t(selected.size > 0 ? ` · 已选 ${selected.size} 项（跨页保留）` : '')}</span>
        </div>
        <nav aria-label={t("下载任务分页")}>
          <button className="btn btn-outline btn-sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>{t("上一页")}</button>
          <span>{t("第 {0} / {1} 页", [currentPage, pageCount])}</span>
          <button className="btn btn-outline btn-sm" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>{t("下一页")}</button>
        </nav>
      </div>}

      {scopedTasks.length === 0 ? (
        <div className="dm-empty">
          <Download size={40} />
          <p>{t("暂无下载任务")}</p>
          <p className="dm-empty-sub">{t("搜索剧名或粘贴分享链接，选择想保存的集数。")}</p>
          {onNavigate && <button className="btn btn-primary" onClick={() => onNavigate('download')}>{t("添加第一部短剧")}</button>}
        </div>
      ) : (
        <div className="dm-list">
          {visibleTasks.map((task) => {

            const isSel = selected.has(task.id);
            const waitingRetry = isWaitingRetry(task);
            const canStop = task.status === 'downloading' || task.status === 'pending' || waitingRetry;
            const canRetry = task.status === 'failed' || task.status === 'stopped';
            const pct = task.progress || 0;
            const resolutionPx = taskResolutionPixels(task);
            const resolutionLabel = resolutionPx > 0 ? `${resolutionPx}P` : '';
            return (
              <div key={task.id} className={`dm-task ${isSel ? 'selected' : ''}`} onClick={() => toggleSelect(task.id)}>
                <input className="dm-task-select" type="checkbox" aria-label={t(`选择 ${task.title || task.filename}`)} checked={isSel} onClick={(e) => e.stopPropagation()} onChange={() => toggleSelect(task.id)} />
                <div className="dm-task-cover">
                  {task.videoInfo && task.videoInfo.cover ? (
                    <img src={task.videoInfo.cover} alt="" />
                  ) : (
                    <div className="cover-placeholder"><Film size={18} /></div>
                  )}
                </div>
                <div className="dm-task-body">
                  <div className="dm-task-title">{tc(task.title || task.filename)}</div>
                  <div className="dm-task-meta">
                    <span className={`status-tag status-${waitingRetry ? 'pending' : task.status}`}>{t(waitingRetry ? '等待重试' : STATUS_TEXT[task.status] || task.status)}</span>
                    {resolutionLabel && (
                      <span
                        className={`dm-quality-tag${resolutionPx >= 1080 ? ' is-hd' : resolutionPx <= 540 ? ' is-low' : ' is-mid'}`}
                        title={t("实测分辨率：{0}", [resolutionLabel])}
                      >
                        {resolutionLabel}
                      </span>
                    )}
                    {waitingRetry && <span className="dm-size">{t("自动重试 ")}{t(task.sourceRetries)}/{t(task.sourceRetryLimit || 3)} · {t(new Date(task.retryAt).toLocaleTimeString(getLanguage(), { hour12: false }))}{t(" 后排队")}</span>}
                    {task.status === 'downloading' && task.totalBytes > 0 && (
                      <span className="dm-size">{t(fmtBytes(task.receivedBytes))} / {t(fmtBytes(task.totalBytes))}</span>
                    )}
                    {['failed', 'stopped'].includes(task.status) && task.error && <span className="dm-error">{t(task.error)}</span>}
                  </div>
                  {['downloading', 'completed'].includes(task.status) && task.qualityNotice && <div className="dm-quality-notice">{t(task.qualityNotice)}</div>}
                  {task.nasWarning && <div className="dm-error">{t(task.nasWarning)}</div>}
                  {task.metadataWarning && <div className="dm-error">{t(task.metadataWarning)}</div>}
                  {(task.status === 'downloading' || task.status === 'pending') && (
                    <div className="dm-progress">
                      <div className="dm-progress-bar">
                        <div className="dm-progress-fill" style={{ width: pct + '%' }}></div>
                      </div>
                      <span className="dm-pct">{t(pct)}%</span>
                    </div>
                  )}
                </div>
                <div className="dm-task-actions" onClick={(e) => e.stopPropagation()}>
                  {canStop && (
                    <button className="icon-btn" title={t(waitingRetry ? '停止自动重试' : '停止')} onClick={async () => {
                      try {
                        const result = await window.electronAPI.stopDownload(task.id);
                        if (!result?.success) throw new Error(result?.error || '停止失败');
                        await refresh();
                      } catch (error) { showToast(error.message || '停止失败', 'error'); }
                    }}>
                      <Square size={16} />
                    </button>
                  )}
                  {canRetry && (
                    <button className="icon-btn" title={t(waitingRetry ? '手动重试（共享冷却可能延后开始）' : '重试')} onClick={async () => {
                      try {
                        const result = await window.electronAPI.retryTask(task.id);
                        if (!result?.success) throw new Error(result?.error || '重试失败');
                      } catch (error) { showToast(error.message || '重试失败', 'error'); }
                    }}>
                      <RefreshCw size={16} />
                    </button>
                  )}
                  <button className="icon-btn" title={t("打开文件夹")} onClick={() => openTaskFolder(task.id)}>
                    <Folder size={16} />
                  </button>
                  <button
                    className="icon-btn icon-btn-danger"
                    title={t("删除任务（可选是否同时删除本地文件）")}
                    onClick={() => {
                      askDelete([task], `删除《${task.hongguoInfo && task.hongguoInfo.series_title ? task.hongguoInfo.series_title : ''}》第 ${task.hongguoInfo ? task.hongguoInfo.vid_index : ''} 集任务`);
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {toast && (
        <div className={`dm-toast dm-toast-${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'} onClick={() => setToast(null)}>
          {t(toast.text)}
        </div>
      )}

      {/* 合并格式选择 */}
      {mergeAsk && (
        <div className="player-confirm-mask" onClick={() => closeMergeDialog()}>
          <div className="player-confirm" role="dialog" aria-modal="true" aria-label={t('合并导出')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="player-confirm-title" style={{ color: 'var(--accent)' }}>
              <Layers size={17} />{t("合并整部剧")}</div>
            <div className="player-confirm-msg">
              <p>{t("将《")}{(tc(seriesList.find((series) => String(series.series_id) === mergeSeriesId)?.series_title) || t('所选短剧'))}{t("》的全部已下载分集合并为一个 mp4。未下载的分集不会自动补齐。")}</p>
              {mergePreview && (mergePreview.missingEpisodes?.length > 0 || mergePreview.pendingCount > 0) && (
                <p className="alert-error" role="alert" style={{ background: 'rgba(245, 158, 11, 0.14)', borderColor: 'rgba(245, 158, 11, 0.45)', color: 'var(--warning, #d97706)' }}>
                  {t("提醒：当前仅已下载 ")}{mergePreview.downloadedCount}{mergePreview.expectedTotal > 0 ? ` / ${mergePreview.expectedTotal}` : ''}{t(" 集")}
                  {mergePreview.missingEpisodes?.length > 0 ? `${t("，缺少 ")}${mergePreview.missingSummary}` : ''}
                  {mergePreview.pendingCount > 0 ? `${t("（另有 ")}${mergePreview.pendingCount}${t(" 集尚未下载完成）")}` : ''}
                  {t("。如非刻意合并部分集数，请先补齐后再合并。")}
                </p>
              )}
              {mergePreview && !(mergePreview.missingEpisodes?.length > 0) && !(mergePreview.pendingCount > 0) && mergePreview.downloadedCount > 0 && (
                <p className="dm-confirm-hint">
                  {t("已检查：共 ")}{mergePreview.downloadedCount}{mergePreview.expectedTotal > 0 ? ` / ${mergePreview.expectedTotal}` : ''}{t(" 集，当前分集连续完整。")}
                </p>
              )}
              <p><b>{t("高质量分辨率合并")}</b>{t("：逐集检查实际文件，全部达到1080P才能开始；有低清分集请选快速或兼容合并。")}</p>
              <p><b>{t("快速合并")}</b>{t("：优先无损拼接，保留每段原分辨率，部分设备可能不兼容。")}</p>
              <p><b>{t("兼容合并")}</b>{t("：必要时转为H.264/AAC，仍保留每段原分辨率，处理较慢。")}</p>
              <p>{t("三种方式都保留原文件，只合并已下载分集，不自动补齐，也不会把低清变成真高清。")}</p>
              <label className="dm-confirm-check">
                <input type="checkbox" checked={mergeDeleteSources} onChange={event => setMergeDeleteSources(event.target.checked)} />
                <span>{t("合并成功后删除已合并分集")}</span>
              </label>
              <p>{t("开启后会永久删除本次已合并的分集视频和下载记录；合并失败、取消或输出未成功时不会删除。")}</p>
              <label className="dm-confirm-check">
                <input
                  type="checkbox"
                  checked={mergeDanmaku}
                  disabled={mergePreview ? mergePreview.danmakuCount === 0 : false}
                  onChange={event => setMergeDanmaku(event.target.checked)}
                />
                <span>
                  {t("同时合并弹幕文件（.danmaku.json）")}
                  {mergePreview
                    ? (mergePreview.danmakuCount > 0
                      ? t(`（${mergePreview.danmakuCount}/${mergePreview.downloadedCount} 集含弹幕，无弹幕集数按时长自动隔开）`)
                      : t("（当前分集暂无已下载弹幕）"))
                    : ''}
                </span>
              </label>
              {mergeError && <p className="alert-error" role="alert">{t(mergeError)}</p>}
            </div>
            <div className="player-confirm-foot">
              <button className="btn btn-outline" onClick={() => doMerge(false, true)} disabled={merging}>{t("高质量分辨率合并")}</button>
              <button className="btn btn-outline" onClick={() => closeMergeDialog()} disabled={merging}>{t("取消")}</button>
              <button className="btn btn-outline" onClick={() => doMerge(true)} disabled={merging}>{t("兼容合并（H.264）")}</button>
              <button className="btn btn-primary" onClick={() => doMerge(false)} disabled={merging}>{t("智能快速合并")}</button>
            </div>
          </div>
        </div>
      )}

      {/* 批量按剧目合并弹窗 */}
      {batchMergeAsk && (
        <div className="player-confirm-mask" onClick={() => closeBatchMergeDialog()}>
          <div className="player-confirm" role="dialog" aria-modal="true" aria-label={t('批量按剧目合并')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="player-confirm-title" style={{ color: 'var(--accent)' }}>
              <Layers size={17} />{t("批量按剧目合并")}</div>
            <div className="player-confirm-msg">
              <p>{t("自动按剧目分组，依次将每部已选短剧的已下载分集合并为一个独立 mp4（共已选 {0} / {1} 部）。", [batchMergeIds.size, seriesList.length])}</p>
              <div className="batch-merge-pick-bar">
                <button type="button" className="btn-chip" onClick={() => setBatchMergeIds(new Set(seriesList.map(s => String(s.series_id))))}>{t("全选")}</button>
                <button type="button" className="btn-chip" onClick={() => setBatchMergeIds(new Set())}>{t("清空")}</button>
              </div>
              <div className="batch-merge-series-list">
                {seriesList.map(s => {
                  const sid = String(s.series_id);
                  return (
                    <label key={sid} className="dm-confirm-check batch-merge-series-item">
                      <input type="checkbox" checked={batchMergeIds.has(sid)} onChange={() => toggleBatchMergeSeries(sid)} />
                      <span>{tc(s.series_title)}</span>
                    </label>
                  );
                })}
              </div>
              <label className="dm-confirm-check">
                <input type="checkbox" checked={batchMergeDeleteSources} onChange={event => setBatchMergeDeleteSources(event.target.checked)} />
                <span>{t("每部合并成功后删除对应已合并分集")}</span>
              </label>
              <label className="dm-confirm-check">
                <input type="checkbox" checked={batchMergeDanmaku} onChange={event => setBatchMergeDanmaku(event.target.checked)} />
                <span>{t("同时合并弹幕文件（.danmaku.json，无弹幕剧目自动跳过）")}</span>
              </label>
              {batchMergeError && <p className="alert-error" role="alert">{t(batchMergeError)}</p>}
            </div>
            <div className="player-confirm-foot">
              <button className="btn btn-outline" onClick={() => doBatchMerge(false, true)} disabled={merging || batchMergeIds.size === 0}>{t("高质量分辨率合并")}</button>
              <button className="btn btn-outline" onClick={() => closeBatchMergeDialog()} disabled={merging}>{t("取消")}</button>
              <button className="btn btn-outline" onClick={() => doBatchMerge(true)} disabled={merging || batchMergeIds.size === 0}>{t("兼容合并（H.264）")}</button>
              <button className="btn btn-primary" onClick={() => doBatchMerge(false)} disabled={merging || batchMergeIds.size === 0}>{t("智能快速合并")}</button>
            </div>
          </div>
        </div>
      )}

      {/* 清空合并记录二次确认 */}
      {clearMergesAsk && (
        <div className="player-confirm-mask" onClick={() => { if (!clearingMerges) setClearMergesAsk(false); }}>
          <div className="player-confirm" role="dialog" aria-modal="true" aria-label={t('清空合并记录')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="player-confirm-title">
              <Trash2 size={17} />
              {t("清空合并记录")}
            </div>
            <div className="player-confirm-msg">
              <p>{t("将一键移除 {0} 条已结束（已完成 / 已失败 / 已取消）的合并历史记录。", [clearableMergeCount])}</p>
              <p className="dm-confirm-hint">{t("仅清理合并历史记录，不会删除磁盘上已合并生成的本地视频文件。")}</p>
              {activeMergeCount > 0 && (
                <p className="dm-confirm-hint">{t("当前有 {0} 个进行中或排队中的合并任务，将被完整保留且不会中断。", [activeMergeCount])}</p>
              )}
            </div>
            <div className="player-confirm-foot">
              <button type="button" className="btn btn-outline" disabled={clearingMerges} onClick={() => setClearMergesAsk(false)}>{t("取消")}</button>
              <button type="button" className="btn btn-primary" disabled={clearingMerges || clearableMergeCount === 0} onClick={confirmClearMergeTasks}>
                {t(clearingMerges ? '正在清空…' : '确认清空记录')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除确认（可选是否连本地文件一起删） */}
      {confirmAsk && (
        <div className="player-confirm-mask" onClick={() => setConfirmAsk(null)}>
          <div className="player-confirm" role="dialog" aria-modal="true" aria-label={t(confirmAsk ? confirmAsk.title : '合并导出')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="player-confirm-title">
              <Trash2 size={17} />
              {t(confirmAsk.title)}
            </div>
            <div className="player-confirm-msg">
              <p>{t("共 ")}{t(confirmAsk.count)}{t(" 个任务，其中 ")}{t(confirmAsk.withFile)}{t(" 个已下载完成")}{t(confirmAsk.estBytes > 0 ? `（约 ${fmtSize(confirmAsk.estBytes)}）` : '')}。</p>
              <label className="dm-confirm-check">
                <input
                  type="checkbox"
                  checked={!!confirmAsk._del}
                  onChange={(e) => setConfirmAsk({ ...confirmAsk, _del: e.target.checked })}
                />
                <span>{t("同时删除本地文件")}{t(confirmAsk.estBytes > 0 ? `（释放约 ${fmtSize(confirmAsk.estBytes)}）` : '')}
                </span>
              </label>
              <p className="dm-confirm-hint">{t("不勾选则只移除任务记录，磁盘上的视频文件会保留（可在文件管理器里自行管理）。")}</p>
            </div>
            <div className="player-confirm-foot">
              <button className="btn btn-outline" onClick={() => setConfirmAsk(null)}>{t("取消")}</button>
              <button
                className={`btn ${confirmAsk._del ? 'btn-danger-solid' : 'btn-primary'}`}
                onClick={async () => {
                  const fn = confirmAsk.onOk;
                  const del = !!confirmAsk._del;
                  setConfirmAsk(null);
                  await fn(del);
                }}
              >
                {t(confirmAsk._del ? '删除任务和文件' : '仅删除记录')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default DownloadManager;
