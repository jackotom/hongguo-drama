import { DOWNLOAD_QUALITY_OPTIONS, normalizeSavedDownloadQuality, downloadQualityLabel } from './qualityModel.mjs';
import { t, useLanguage } from '../i18n';
import React, { useState, useEffect, useRef } from 'react';
import { useDanmakuSource, writeDanmakuSource } from './danmakuSource.mjs';
import useDialogKeyboard from './useDialogKeyboard';
import './Settings.css';
import AppearanceSettings from './AppearanceSettings';
import SidebarModulesSettings from './SidebarModulesSettings';
import ShortcutSettings from './ShortcutSettings';
import StealthWakeRegion from './StealthWakeRegion.jsx';
import CustomSources from './CustomSources';
import BuiltinSources from './BuiltinSources';
import AnnouncementSettings from './AnnouncementSettings';
import { Settings, Folder, Check, Globe, X, RefreshCw, AlertCircle, Trash2 } from './icons';

const CACHE_CATEGORY_META = [
  { id: 'browser', label: '浏览器与界面缓存', desc: 'Cache、Code Cache、GPUCache 等目录' },
  { id: 'compat', label: '播放兼容转码缓存', desc: 'compat-cache 转码视频缓存' },
  { id: 'online', label: '在线播放临时缓存', desc: '在线播放预缓存与流媒体临时缓存' },
  { id: 'translation', label: '简介译文缓存', desc: '已翻译的剧情简介；清理后需要重新翻译' },
];

function formatCacheBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2)} ${units[i]}`;
}

function normalizeCacheStatus(res) {
  const incoming = Array.isArray(res?.categories) ? res.categories : [];
  const categories = CACHE_CATEGORY_META.map(meta => {
    const found = incoming.find(item => item && item.id === meta.id);
    return {
      id: meta.id,
      bytes: Math.max(0, Number(found?.bytes) || 0),
      files: Math.max(0, Number(found?.files) || 0),
    };
  });
  const computedTotal = categories.reduce((sum, item) => sum + item.bytes, 0);
  const totalBytes = Number.isFinite(Number(res?.totalBytes)) ? Math.max(0, Number(res.totalBytes)) : computedTotal;
  const computedFiles = categories.reduce((sum, item) => sum + item.files, 0);
  const totalFiles = Number.isFinite(Number(res?.totalFiles)) ? Math.max(0, Number(res.totalFiles)) : computedFiles;
  return { totalBytes, totalFiles, categories };
}


const FORMAT_PRESETS = [
  { label: '剧名_第N集', value: '剧名 集数' },
  { label: '剧名_第N集_标题', value: '剧名 集数 标题' },
];

const PROXY_MODES = [
  { value: 'system', label: '跟随系统', desc: '接口与下载读取启动环境代理；发现页等浏览器请求使用系统代理' },
  { value: 'custom', label: '手动指定', desc: '填写 HTTP/HTTPS 代理地址与端口，忽略环境变量中的绕过规则（NO_PROXY）' },
  { value: 'direct', label: '强制直连', desc: '忽略一切代理，直接连接' },
];

// 常见代理软件默认端口，方便一键填入
const PORT_PRESETS = [
  { label: 'Clash / Mihomo', port: 7890 },
  { label: 'V2rayN', port: 10809 },
  { label: 'Shadowsocks', port: 1080 },
  { label: 'Burp / 抓包', port: 8080 },
];

const TASTE_TAG_PRESETS = ['甜宠', '逆袭', '古装', '悬疑', '复仇', '重生', '都市', '喜剧', '虐恋', '战神'];
const PASSTHROUGH_KEY_PRESETS = ['CommandOrControl+Shift+T', 'CommandOrControl+Shift+P', 'Alt+Shift+T'];
const VALID_DOWNLOAD_ENCODERS = ['auto', 'nvenc', 'amf', 'qsv', 'mf', 'videotoolbox', 'vaapi', 'cpu'];
const DOWNLOAD_GPU_CHOICES = [
  { value: 'auto', label: '自动（优先可用显卡，不可用时回退 CPU）' },
  { value: 'nvenc', label: 'NVIDIA 显卡（NVENC）', platforms: ['win32', 'linux'] },
  { value: 'amf', label: 'AMD 显卡（AMF）', platforms: ['win32'] },
  { value: 'qsv', label: 'Intel 显卡（QSV）', platforms: ['win32', 'linux'] },
  { value: 'mf', label: 'Windows 通用显卡（MediaFoundation）', platforms: ['win32'] },
  { value: 'videotoolbox', label: 'Apple 芯片 / 显卡（VideoToolbox）', platforms: ['darwin'] },
  { value: 'vaapi', label: 'Linux 显卡（VAAPI）', platforms: ['linux'] },
];

function downloadGpuOptionsForPlatform(platform, currentValue) {
  return DOWNLOAD_GPU_CHOICES.filter(item => !item.platforms || item.platforms.includes(platform) || item.value === currentValue);
}

/** 已保存设置 -> 当前生效的代理描述 */
function describeProxy(settings) {
  if (!settings || settings.proxy_enabled !== true) {
    return { on: false, text: '未启用（所有请求直连）' };
  }
  const mode = settings.proxy_mode || 'system';
  if (mode === 'direct') {
    return { on: false, text: '已开启但模式为「强制直连」' };
  }
  if (mode === 'custom') {
    const host = (settings.proxy_host || '').trim();
    const port = (settings.proxy_port || '').toString().trim();
    if (!host) return { on: false, text: '已开启，但未填写代理地址' };
    return { on: true, text: `${host}${port ? ':' + port : ''}` };
  }
  return { on: true, text: '接口/下载跟随启动环境，浏览器跟随系统' };
}

function SettingsPage({ active = true, preview = false, appInfo = null, wakeRegionFocus = 0, playbackSettingsFocus = 0, moduleCenterFocus = 0 }) {
  useLanguage();
  const danmakuSource = useDanmakuSource();
  const [settings, setSettings] = useState(null);
  const [saved, setSaved] = useState(false);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyDraft, setProxyDraft] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pictureModeSaving, setPictureModeSaving] = useState(false);
  const [pictureModeNotice, setPictureModeNotice] = useState('');
  const [pictureModeError, setPictureModeError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState('');
  const testVersion = useRef(0);
  const savingRef = useRef(false);
  const refreshVersion = useRef(0);
  const pictureModeRequest = useRef({ pending: false, version: 0 });
  const instantSwitchPending = useRef(new Set());
  const [instantSwitchSaving, setInstantSwitchSaving] = useState({});
  const editedKeys = useRef(new Set());
  const savedTimer = useRef(null);
  const playbackCardRef = useRef(null);
  const handledPlaybackFocus = useRef(0);
  const playbackHighlightTimer = useRef(null);
  const [playbackHighlighted, setPlaybackHighlighted] = useState(false);
  const moduleCenterCardRef = useRef(null);
  const handledModuleCenterFocus = useRef(0);
  const moduleCenterHighlightTimer = useRef(null);
  const [moduleCenterHighlighted, setModuleCenterHighlighted] = useState(false);

  const withSettingsDefaults = value => ({
    download_quality: 'auto',
    download_codec: 'h264',
    download_encoder: 'auto',
    download_allow_lower_quality: true,
    fast_conversion: false,
    max_concurrent_transcode: 1,
    app_update_concurrency: 4,
    picture_in_picture_mode: 'custom',
    lights_off_mode: false,
    pure_watch_mode: false,
    disabled_modules: [],
    module_preset: 'full',
    background_compat_transcode: false,
    tray_enabled: false,
    mouse_passthrough_key: 'CommandOrControl+Shift+T',
    auto_next_season: true,
    taste_prefer_tags: [],
    taste_block_tags: [],
    disliked_series_ids: [],
    ...value,
  });
  const [tastePreferDraft, setTastePreferDraft] = useState('');
  const [tasteBlockDraft, setTasteBlockDraft] = useState('');
  const [tasteSaving, setTasteSaving] = useState(false);
  const [tasteNotice, setTasteNotice] = useState('');
  const [passthroughKeyDraft, setPassthroughKeyDraft] = useState('CommandOrControl+Shift+T');
  const [passthroughKeyNotice, setPassthroughKeyNotice] = useState('');
  const [hwDetecting, setHwDetecting] = useState(false);
  const [hwDetectResult, setHwDetectResult] = useState(null);
  const [hwDetectError, setHwDetectError] = useState('');
  const [lastGpuEncoder, setLastGpuEncoder] = useState('auto');
  const [cacheStatus, setCacheStatus] = useState(() => normalizeCacheStatus(null));
  const [cacheLoading, setCacheLoading] = useState(false);
  const [cacheClearing, setCacheClearing] = useState('');
  const [cacheNotice, setCacheNotice] = useState('');
  const [cacheError, setCacheError] = useState('');
  const cacheRequestVersion = useRef(0);

  const loadCacheStatus = async () => {
    if (typeof window.electronAPI?.appCacheStatus !== 'function') return;
    const version = ++cacheRequestVersion.current;
    setCacheLoading(true);
    setCacheError('');
    try {
      const res = await window.electronAPI.appCacheStatus();
      if (version !== cacheRequestVersion.current) return;
      if (res && res.success === false) {
        setCacheError(res.error || '缓存统计失败，请重试');
        return;
      }
      setCacheStatus(normalizeCacheStatus(res));
    } catch (error) {
      if (version === cacheRequestVersion.current) {
        setCacheError(error?.message || '缓存统计失败，请重试');
      }
    } finally {
      if (version === cacheRequestVersion.current) setCacheLoading(false);
    }
  };

  const handleClearCache = async (target = 'all') => {
    if (cacheClearing || typeof window.electronAPI?.clearAppCache !== 'function') return;
    const version = ++cacheRequestVersion.current;
    setCacheClearing(target);
    setCacheNotice('');
    setCacheError('');
    try {
      const res = await window.electronAPI.clearAppCache(target);
      if (version !== cacheRequestVersion.current) return;
      if (res?.status) setCacheStatus(normalizeCacheStatus(res.status));
      if (res && res.success === false) {
        setCacheError(res.error || '缓存清理失败，请重试');
        return;
      }
      const freed = Math.max(0, Number(res?.freed) || 0);
      const remaining = Math.max(0, Number(res?.remainingBytes) || 0);
      if (freed > 0 && remaining > 0) {
        setCacheNotice(t('已清理缓存，释放 {0}；其余运行中缓存将在重启后释放', [formatCacheBytes(freed)]));
      } else if (freed > 0) {
        setCacheNotice(t('已清理缓存，释放 {0}', [formatCacheBytes(freed)]));
      } else if (remaining > 0) {
        setCacheNotice(t('当前缓存正在使用中，重启应用后将完全释放'));
      } else {
        setCacheNotice(t('暂无可清理的缓存'));
      }
      if (!res?.status) void loadCacheStatus();
    } catch (error) {
      if (version === cacheRequestVersion.current) {
        setCacheError(error?.message || '缓存清理失败，请重试');
      }
    } finally {
      if (version === cacheRequestVersion.current) setCacheClearing('');
    }
  };

  const saveDownloadEncoderNow = async (nextEncoder) => {
    if (!VALID_DOWNLOAD_ENCODERS.includes(nextEncoder) || instantSwitchPending.current.has('download_encoder')) return;
    const prev = settings?.download_encoder || 'auto';
    if (nextEncoder !== 'cpu') setLastGpuEncoder(nextEncoder);
    instantSwitchPending.current.add('download_encoder');
    setInstantSwitchSaving(curr => ({ ...curr, download_encoder: true }));
    setSaveError('');
    setSettings(curr => (curr ? { ...curr, download_encoder: nextEncoder } : curr));
    try {
      const res = await window.electronAPI.saveSettings({ download_encoder: nextEncoder });
      if (!res?.success) throw new Error(res?.error || '编码器设置保存失败');
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { download_encoder: nextEncoder } }));
    } catch (error) {
      setSettings(curr => (curr ? { ...curr, download_encoder: prev } : curr));
      setSaveError(error?.message || '编码器设置保存失败');
    } finally {
      instantSwitchPending.current.delete('download_encoder');
      setInstantSwitchSaving(curr => ({ ...curr, download_encoder: false }));
    }
  };

  const detectEncoders = async (force = true) => {
    if (hwDetecting || typeof window.electronAPI?.detectHardwareEncoders !== 'function') return;
    setHwDetecting(true);
    setHwDetectError('');
    try {
      const res = await window.electronAPI.detectHardwareEncoders({ force });
      if (res?.success) setHwDetectResult(res);
      else setHwDetectError(res?.error || '硬件编码器检测失败');
    } catch (error) {
      setHwDetectError(error?.message || '硬件编码器检测失败');
    } finally {
      setHwDetecting(false);
    }
  };

  const loadSettings = async () => {
    const version = ++refreshVersion.current;
    setLoadError('');
    try {
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      if (version === refreshVersion.current) {
        if (fresh.download_encoder && fresh.download_encoder !== 'cpu') setLastGpuEncoder(fresh.download_encoder);
        setSettings(fresh);
        setTastePreferDraft((fresh.taste_prefer_tags || []).join('，'));
        setTasteBlockDraft((fresh.taste_block_tags || []).join('，'));
        setPassthroughKeyDraft(fresh.mouse_passthrough_key === undefined ? 'CommandOrControl+Shift+T' : String(fresh.mouse_passthrough_key || ''));
      }
    } catch (error) {
      if (version === refreshVersion.current) setLoadError(error.message || '设置加载失败，请重试');
    }
  };

  // 重新进入设置页时同步播放器里刚改过的共享选项；保留用户未保存的字段。
  const refreshSettings = async () => {
    if (savingRef.current) return;
    const version = ++refreshVersion.current;
    const modeVersion = pictureModeRequest.current.version;
    try {
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      if (version !== refreshVersion.current || savingRef.current) return;
      if (!instantSwitchPending.current.has('download_encoder') && fresh.download_encoder && fresh.download_encoder !== 'cpu') {
        setLastGpuEncoder(fresh.download_encoder);
      }
      setSettings(prev => {
        if (!prev) return fresh;
        const merged = { ...fresh };
        for (const key of editedKeys.current) {
          if (Object.hasOwn(prev, key)) merged[key] = prev[key];
        }
        if (pictureModeRequest.current.pending || modeVersion !== pictureModeRequest.current.version) {
          merged.picture_in_picture_mode = prev.picture_in_picture_mode;
        }
        for (const key of instantSwitchPending.current) {
          if (Object.hasOwn(prev, key)) merged[key] = prev[key];
        }
        return merged;
      });
      if (!editedKeys.current.has('taste_prefer_tags')) setTastePreferDraft((fresh.taste_prefer_tags || []).join('，'));
      if (!editedKeys.current.has('taste_block_tags')) setTasteBlockDraft((fresh.taste_block_tags || []).join('，'));
      if (!editedKeys.current.has('mouse_passthrough_key')) {
        setPassthroughKeyDraft(fresh.mouse_passthrough_key === undefined ? 'CommandOrControl+Shift+T' : String(fresh.mouse_passthrough_key || ''));
      }
      setLoadError('');
    } catch (error) {
      if (version === refreshVersion.current) setLoadError(error.message || '设置加载失败，请重试');
    }
  };

  useEffect(() => () => {
    testVersion.current++;
    clearTimeout(savedTimer.current);
    clearTimeout(playbackHighlightTimer.current);
    clearTimeout(moduleCenterHighlightTimer.current);
  }, []);

  const hasSettings = Boolean(settings);

  useEffect(() => {
    if (!active || !hasSettings || !playbackSettingsFocus || playbackSettingsFocus === handledPlaybackFocus.current) return undefined;
    const triggerScroll = () => {
      handledPlaybackFocus.current = playbackSettingsFocus;
      playbackCardRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      setPlaybackHighlighted(true);
      clearTimeout(playbackHighlightTimer.current);
      playbackHighlightTimer.current = setTimeout(() => setPlaybackHighlighted(false), 1600);
    };
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(triggerScroll);
      return () => cancelAnimationFrame(raf);
    }
    triggerScroll();
    return undefined;
  }, [active, hasSettings, playbackSettingsFocus]);

  useEffect(() => {
    if (!active || !hasSettings || !moduleCenterFocus || moduleCenterFocus === handledModuleCenterFocus.current) return undefined;
    const triggerScroll = () => {
      handledModuleCenterFocus.current = moduleCenterFocus;
      moduleCenterCardRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      setModuleCenterHighlighted(true);
      clearTimeout(moduleCenterHighlightTimer.current);
      moduleCenterHighlightTimer.current = setTimeout(() => setModuleCenterHighlighted(false), 1600);
    };
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(triggerScroll);
      return () => cancelAnimationFrame(raf);
    }
    triggerScroll();
    return undefined;
  }, [active, hasSettings, moduleCenterFocus]);

  useEffect(() => {
    if (!active) {
      testVersion.current++;
      setTesting(false);
      setTestResult(null);
      return;
    }
    void refreshSettings();
    void loadCacheStatus();
  }, [active]);

  const update = (key, value) => {
    editedKeys.current.add(key);
    setSettings((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
    setDirty(true);
    setSaveError('');
  };

  const changePictureInPictureMode = async (event) => {
    const mode = event.target.value;
    const request = pictureModeRequest.current;
    if (!['native', 'custom'].includes(mode) || request.pending) return;
    request.pending = true;
    request.version++;
    const previous = settings.picture_in_picture_mode === 'native' ? 'native' : 'custom';
    setSettings(prev => ({ ...prev, picture_in_picture_mode: mode }));
    setPictureModeSaving(true);
    setPictureModeNotice('');
    setPictureModeError('');
    try {
      const result = await window.electronAPI.saveSettings({ picture_in_picture_mode: mode });
      if (!result?.success) throw new Error(result?.error || '画中画小窗设置保存失败，请重试');
      setPictureModeNotice('已自动保存，下次开启悬浮窗时生效');
    } catch (error) {
      setSettings(prev => ({ ...prev, picture_in_picture_mode: previous }));
      setPictureModeError(error.message || '画中画小窗设置保存失败，请重试');
    } finally {
      request.pending = false;
      request.version++;
      setPictureModeSaving(false);
    }
  };

  const toggleInstantSwitch = async (key, checked) => {
    if (!settings || instantSwitchPending.current.has(key) || savingRef.current) return;
    instantSwitchPending.current.add(key);
    const previous = key === 'download_allow_lower_quality'
      ? settings[key] !== false
      : settings[key] === true;
    const nextValue = !!checked;
    setSettings(prev => ({ ...prev, [key]: nextValue }));
    setInstantSwitchSaving(prev => ({ ...prev, [key]: true }));
    setSaveError('');
    try {
      const result = await window.electronAPI.saveSettings({ [key]: nextValue });
      if (!result?.success) throw new Error(result?.error || '设置保存失败，请重试');
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      setSettings(prev => {
        if (!prev) return fresh;
        const merged = { ...fresh };
        for (const editedKey of editedKeys.current) {
          if (Object.hasOwn(prev, editedKey)) merged[editedKey] = prev[editedKey];
        }
        return merged;
      });
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: fresh }));
    } catch (error) {
      setSettings(prev => ({ ...prev, [key]: previous }));
      setSaveError(error.message || '设置保存失败，请重试');
    } finally {
      instantSwitchPending.current.delete(key);
      setInstantSwitchSaving(prev => ({ ...prev, [key]: false }));
    }
  };

  const saveInstantField = async (key, nextValue, fallbackError = '设置保存失败，请重试') => {
    if (!settings || instantSwitchPending.current.has(key) || savingRef.current) return;
    const previous = settings[key];
    if (previous === nextValue) return;
    instantSwitchPending.current.add(key);
    editedKeys.current.delete(key);
    setDirty(editedKeys.current.size > 0);
    setSettings(prev => (prev ? { ...prev, [key]: nextValue } : prev));
    setInstantSwitchSaving(prev => ({ ...prev, [key]: true }));
    setSaveError('');
    try {
      const result = await window.electronAPI.saveSettings({ [key]: nextValue });
      if (!result?.success) throw new Error(result?.error || fallbackError);
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      setSettings(prev => {
        if (!prev) return fresh;
        const merged = { ...fresh };
        for (const editedKey of editedKeys.current) {
          if (Object.hasOwn(prev, editedKey)) merged[editedKey] = prev[editedKey];
        }
        for (const pendingKey of instantSwitchPending.current) {
          if (pendingKey !== key && Object.hasOwn(prev, pendingKey)) merged[pendingKey] = prev[pendingKey];
        }
        return merged;
      });
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: fresh }));
    } catch (error) {
      setSettings(prev => (prev ? { ...prev, [key]: previous } : prev));
      setSaveError(error?.message || fallbackError);
    } finally {
      instantSwitchPending.current.delete(key);
      setInstantSwitchSaving(prev => ({ ...prev, [key]: false }));
    }
  };

  const mergeFreshSettings = fresh => {
    setSettings(prev => {
      if (!prev) return fresh;
      const merged = { ...fresh };
      for (const editedKey of editedKeys.current) {
        if (Object.hasOwn(prev, editedKey)) merged[editedKey] = prev[editedKey];
      }
      return merged;
    });
  };

  const saveTaste = async (preferInput = tastePreferDraft, blockInput = tasteBlockDraft) => {
    if (!window.electronAPI?.saveTastePreferences || tasteSaving) return;
    setTasteSaving(true);
    setTasteNotice('');
    try {
      const res = await window.electronAPI.saveTastePreferences({ preferTags: preferInput, blockTags: blockInput });
      if (!res?.success) throw new Error(res?.error || '口味偏好保存失败');
      editedKeys.current.delete('taste_prefer_tags');
      editedKeys.current.delete('taste_block_tags');
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      mergeFreshSettings(fresh);
      setTastePreferDraft((fresh.taste_prefer_tags || []).join('，'));
      setTasteBlockDraft((fresh.taste_block_tags || []).join('，'));
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: fresh }));
      setTasteNotice('已保存刷剧口味偏好');
    } catch (error) {
      setTasteNotice(error.message || '口味偏好保存失败');
    } finally {
      setTasteSaving(false);
    }
  };

  const splitTagTokens = raw => String(raw || '').split(/[,，、\n\r]+/).map(item => item.trim()).filter(Boolean);

  const togglePresetTag = (kind, tag) => {
    const raw = kind === 'prefer' ? tastePreferDraft : tasteBlockDraft;
    const list = splitTagTokens(raw);
    const exists = list.includes(tag);
    const next = exists ? list.filter(item => item !== tag) : [...list, tag];
    const nextText = next.join('，');
    if (kind === 'prefer') {
      editedKeys.current.add('taste_prefer_tags');
      setTastePreferDraft(nextText);
    } else {
      editedKeys.current.add('taste_block_tags');
      setTasteBlockDraft(nextText);
    }
  };

  const clearDislikedSeries = async () => {
    if (!window.electronAPI?.saveSettings) return;
    setTasteSaving(true);
    setTasteNotice('');
    try {
      const res = await window.electronAPI.saveSettings({ disliked_series_ids: [] });
      if (!res?.success) throw new Error(res?.error || '清空失败');
      try { window.localStorage?.removeItem?.('hongguo:immersive-hidden:v1'); } catch {}
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      mergeFreshSettings(fresh);
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: { ...fresh, __clearedDisliked: true } }));
      setTasteNotice('已清空不感兴趣列表');
    } catch (error) {
      setTasteNotice(error.message || '清空失败');
    } finally {
      setTasteSaving(false);
    }
  };

  const applyPassthroughKey = async (nextKey = passthroughKeyDraft) => {
    if (!window.electronAPI?.setMousePassthroughKey) return;
    setPassthroughKeyNotice('');
    try {
      const res = await window.electronAPI.setMousePassthroughKey(nextKey);
      if (!res?.success) throw new Error(res?.error || '快捷键设置失败');
      const appliedKey = String(res.key ?? '');
      editedKeys.current.delete('mouse_passthrough_key');
      setPassthroughKeyDraft(appliedKey);
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      mergeFreshSettings(fresh);
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: fresh }));
      setPassthroughKeyNotice(appliedKey ? t('已更新鼠标穿透快捷键：{0}', [appliedKey]) : t('已禁用鼠标穿透快捷键'));
    } catch (error) {
      setPassthroughKeyNotice(error.message || '快捷键设置失败');
    }
  };

  const selectFolder = async () => {
    try {
      const dir = await window.electronAPI.selectFolder();
      if (dir) update('root', dir);
    } catch (error) { setSaveError(error.message || '文件夹选择失败，请重试'); }
  };

  const persist = async (next, isProxy = false) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaved(false);
    setSaveError('');
    try {
      // Submit only edited fields; the main process merges newer playback options.
      const editable = ['root', 'name_format', 'download_quality', 'download_codec', 'download_encoder', 'download_metadata', 'cache_next_episode', 'compat_mode', 'background_compat_transcode', 'lights_off_mode', 'auto_delete_watched', 'show_danmaku_controls', 'max_concurrent', 'max_concurrent_transcode', 'proxy_enabled', 'proxy_mode', 'proxy_host', 'proxy_port', 'proxy_username', 'proxy_password', 'watch_updates_enabled', 'watch_sequels_enabled', 'watch_notifications_enabled', 'search_app_enabled', 'app_updates_enabled', 'app_update_concurrency'];
      const submitted = {};
      for (const key of editable) {
        if (!Object.hasOwn(next, key)) continue;
        if (isProxy ? key.startsWith('proxy_') : editedKeys.current.has(key)) submitted[key] = next[key];
      }
      if (isProxy) submitted.clear_proxy_password = next.clear_proxy_password === true && !String(next.proxy_password || '');
      const res = await window.electronAPI.saveSettings(submitted);
      if (!res?.success) throw new Error(res?.error || '设置未保存，请重试');
      refreshVersion.current++;
      if (isProxy) closeProxy();
      const saved = withSettingsDefaults(await window.electronAPI.getSettings());
      if (isProxy) {
        for (const key of [...editedKeys.current]) if (key.startsWith('proxy_')) editedKeys.current.delete(key);
        setSettings(prev => {
          const merged = { ...saved };
          if (prev) {
            for (const key of editedKeys.current) if (Object.hasOwn(prev, key)) merged[key] = prev[key];
          }
          return merged;
        });
        setDirty(editedKeys.current.size > 0);
      } else {
        setSettings(saved);
        editedKeys.current.clear();
        setDirty(false);
      }
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: saved }));
      setSaved(true);
      clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      setSaveError(error.message || '设置保存失败，请重试');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const save = () => persist(settings);

  const closeProxy = () => {
    testVersion.current++;
    setTesting(false);
    setProxyOpen(false);
    setProxyDraft(null);
    setTestResult(null);
  };

  // ===== 代理弹窗 =====
  const openProxyModal = () => {
    testVersion.current++;
    setProxyDraft({
      proxy_enabled: settings.proxy_enabled === true,
      proxy_mode: settings.proxy_mode || 'system',
      proxy_host: settings.proxy_host || '127.0.0.1',
      proxy_port: settings.proxy_port || 7890,
      proxy_username: settings.proxy_username || '',
      proxy_password: '',
      clear_proxy_password: false,
    });
    setTestResult(null);
    setSaveError('');
    setProxyOpen(true);
  };

  const patchDraft = (key, value) => {
    testVersion.current++;
    setProxyDraft((prev) => ({ ...prev, [key]: value }));
    setTesting(false);
    setTestResult(null);
  };

  const runTest = async () => {
    const request = ++testVersion.current;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.electronAPI.testProxy(proxyDraft);
      if (request === testVersion.current) setTestResult(res);
    } catch (e) {
      if (request === testVersion.current) setTestResult({ success: false, error: e.message });
    } finally {
      if (request === testVersion.current) setTesting(false);
    }
  };

  const applyProxy = () => persist({ ...settings, ...proxyDraft }, true);

  useDialogKeyboard(active && proxyOpen, () => { if (!savingRef.current) closeProxy(); }, '.proxy-modal');

  if (!settings) {
    return (
      <div className="settings-container">
        {loadError
          ? <div role="alert"><p>{t(loadError)}</p><button className="btn btn-outline" onClick={loadSettings}>{t("重新加载")}</button></div>
          : t('加载中...')}
      </div>
    );
  }

  const proxyInfo = describeProxy(settings);
  const mode = proxyDraft ? proxyDraft.proxy_mode : 'system';
  const disabledModulesSet = new Set(Array.isArray(settings.disabled_modules) ? settings.disabled_modules : []);
  const modEnabled = (id) => !disabledModulesSet.has(id);
  const stealthDeskEnabled = modEnabled('stealth_desk');
  const downloadSuiteEnabled = modEnabled('download_suite');
  const danmakuCommunityEnabled = modEnabled('danmaku_community');
  const playbackEnhanceEnabled = modEnabled('playback_enhance');
  const watchHistoryEnabled = modEnabled('watch_history');
  const multiSourcesEnabled = modEnabled('multi_sources');
  const updatesAnnouncementsEnabled = modEnabled('updates_announcements');
  const tasteFilterEnabled = modEnabled('immersive_feed') || modEnabled('discover_browse');
  const searchResolveEnabled = modEnabled('search_resolve');

  return (
    <div className="settings-container">
      <div className="settings-header">
        <Settings size={22} />
        <div><h2>{t("设置")}</h2><p className="page-description">{t("让下载、保存和网络连接，按你的习惯运行。")}</p></div>
      </div>

      <section className="settings-card" aria-label={t("外观设置")}><AppearanceSettings active={active} /></section>
      <section
        ref={moduleCenterCardRef}
        id="module-center-card"
        className={`settings-card${moduleCenterHighlighted ? ' settings-card-focused' : ''}`}
        aria-label={t("功能模块中心")}
      >
        <SidebarModulesSettings
          settings={settings}
          onModulesSaved={(patch) => setSettings(prev => (prev ? { ...prev, ...patch } : prev))}
        />
      </section>
      {downloadSuiteEnabled && (
        <section className="settings-card" aria-label={t("下载画质降级")}>
          <div className="settings-group">
            <span className="settings-label">{t("下载画质自动降级")}</span>
            <label className="proxy-switch-row">
              <input
                type="checkbox"
                aria-label={t("允许自动降级下载低画质")}
                checked={settings.download_allow_lower_quality !== false}
                disabled={instantSwitchSaving.download_allow_lower_quality}
                onChange={event => toggleInstantSwitch('download_allow_lower_quality', event.target.checked)}
              />
              <span className="proxy-switch-text">
                {t("允许自动降级下载低画质")}
                <em>{t("默认开启。勾选时，若选定清晰度暂不可用会自动降级下载更低画质并提示；关闭后严格按所选清晰度下载，未获取到对应画质时直接报错，不自动落盘低画质文件。")}</em>
              </span>
            </label>
          </div>
        </section>
      )}
      <fieldset className="settings-card" disabled={saving} aria-label={t("网络代理")}>
        <div className="settings-group">
          <label className="settings-label">{t("网络代理")}</label>
          <div className="proxy-status-row">
            <span className={`proxy-dot ${proxyInfo.on ? 'proxy-dot-on' : 'proxy-dot-off'}`} />
            <span className="proxy-status-text">
              {t(proxyInfo.on ? <>{t("已启用：")}<code>{proxyInfo.text}</code></> : proxyInfo.text)}
            </span>
            <button className="btn btn-outline btn-sm" onClick={openProxyModal}>
              <Globe size={15} />{t("配置代理")}</button>
          </div>
          <p className="settings-hint">{t("手动代理用于接口、下载和应用内浏览器；跟随系统时，接口与下载读取启动时的环境代理及绕过规则，发现页等浏览器请求使用系统代理。保存后立即生效。")}</p>
        </div>

      </fieldset>
      <ShortcutSettings active={active} showBossKey={stealthDeskEnabled} />
      {stealthDeskEnabled && (
        <section className="settings-card" aria-label={t("画中画小窗设置")}>
          <div className="settings-group">
            <label className="settings-label" htmlFor="picture-in-picture-mode">{t("画中画小窗")}</label>
            <select id="picture-in-picture-mode" className="input-field select-field"
              value={settings.picture_in_picture_mode === 'native' ? 'native' : 'custom'}
              disabled={!active || saving || pictureModeSaving}
              aria-describedby="picture-in-picture-mode-hint"
              onChange={changePictureInPictureMode}>
              <option value="native">{t("系统原生")}</option>
              <option value="custom">{t("应用自带")}</option>
            </select>
            <p className="settings-hint" id="picture-in-picture-mode-hint">{t("选择立即自动保存。已打开的小窗不会被中断或切换，下次开启时生效。系统原生使用操作系统的画中画能力；应用自带可显示当前剧名，并支持返回主窗口。")}</p>
            {(pictureModeSaving || pictureModeNotice) && <p className="settings-hint" role="status">{t(pictureModeSaving ? '正在保存…' : pictureModeNotice)}</p>}
            {pictureModeError && <p className="appearance-error" role="alert">{t(pictureModeError)}</p>}
          </div>
        </section>
      )}
      {stealthDeskEnabled && window.electronAPI.platform !== 'android' && <section className="settings-card" aria-label={t('小窗模式')}>
        <StealthWakeRegion active={active} focusRequest={wakeRegionFocus} />
      </section>}
      {multiSourcesEnabled && <BuiltinSources />}
      {multiSourcesEnabled && <CustomSources active={active} />}
      {stealthDeskEnabled && <p className="settings-hint">{t("播放页顶部可开启小窗模式：窗口缩小、置顶并在支持的系统上跨虚拟桌面可见；鼠标移开时暂停隐藏，移回继续，Esc 或 Dock 可恢复主窗口。")}</p>}
      <fieldset ref={playbackCardRef} id="playback-settings-card" className={`settings-card${playbackHighlighted ? ' settings-card-focused' : ''}`} disabled={saving}>
        <div className="settings-group">
          <span className="settings-label">{t("播放与缓存")}</span>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.cache_next_episode !== false} onChange={event => update('cache_next_episode', event.target.checked)} /><span className="proxy-switch-text">{t("缓存后续 2 集")}<em>{t("开始播放后最多预取接下来两集可在线播放的分集，减少连续切集等待；会使用网络流量。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.compat_mode !== false} onChange={event => update('compat_mode', event.target.checked)} /><span className="proxy-switch-text">{t("自动兼容模式")}<em>{t("无法解码时尝试转码播放，解决部分黑屏有声问题。")}</em></span></label>
          {window.electronAPI.platform !== 'android' && (
            <>
              {playbackEnhanceEnabled && <label className="proxy-switch-row"><input type="checkbox" aria-label={t("播放页关灯模式")} checked={settings.lights_off_mode === true} disabled={instantSwitchSaving.lights_off_mode} onChange={event => toggleInstantSwitch('lights_off_mode', event.target.checked)} /><span className="proxy-switch-text">{t("播放页关灯模式")}<em>{t("默认关闭。勾选立即生效：在播放页显示关灯／开灯按钮，可一键压暗周围界面、聚焦视频画面；取消勾选即隐藏该按钮。")}</em></span></label>}
              <label className="proxy-switch-row"><input type="checkbox" aria-label={t("缓存时后台预转码")} checked={settings.background_compat_transcode === true} disabled={instantSwitchSaving.background_compat_transcode} onChange={event => toggleInstantSwitch('background_compat_transcode', event.target.checked)} /><span className="proxy-switch-text">{t("缓存时后台预转码")}<em>{t("默认关闭。勾选立即生效：配合“缓存后续 2 集”，播放当前集时在后台把后续分集提前转为 H.264 兼容格式，切集直接播放（单任务低占用，不抢当前集）。")}</em></span></label>
              {stealthDeskEnabled && <label className="proxy-switch-row"><input type="checkbox" aria-label={t("关闭窗口最小化到系统托盘")} checked={settings.tray_enabled === true} disabled={instantSwitchSaving.tray_enabled} onChange={event => toggleInstantSwitch('tray_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("关闭窗口最小化到系统托盘")}<em>{t("勾选后，点击关闭按钮隐藏到系统托盘常驻，可通过托盘菜单随时恢复窗口或关闭鼠标穿透。")}</em></span></label>}
            </>
          )}
          {playbackEnhanceEnabled && <label className="proxy-switch-row"><input type="checkbox" aria-label={t("播完本季自动检索下一季")} checked={settings.auto_next_season !== false} disabled={instantSwitchSaving.auto_next_season} onChange={event => toggleInstantSwitch('auto_next_season', event.target.checked)} /><span className="proxy-switch-text">{t("播完本季自动检索下一季")}<em>{t("开启连播并看完最后一集时，自动检索同名续作并在播放区提示一键连看。")}</em></span></label>}
          {downloadSuiteEnabled && <label className="proxy-switch-row"><input type="checkbox" checked={settings.auto_delete_watched === true} onChange={event => update('auto_delete_watched', event.target.checked)} /><span className="proxy-switch-text">{t("看完自动删除")}<em>{t("看完一集后删除该集已下载的视频、在线播放缓存和转码缓存。下载文件会永久删除；需要时可重新下载。保存后生效。")}</em></span></label>}
          {searchResolveEnabled && <label className="proxy-switch-row"><input type="checkbox" aria-label={t("优先使用红果 App 搜索")} checked={settings.search_app_enabled !== false} onChange={event => update('search_app_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("优先使用红果 App 搜索")}<em>{t("失败或空结果自动回退官网；关闭此项时，官网无匹配或不可用仍会尝试 App 备用搜索。")}</em></span></label>}
        </div>
        {stealthDeskEnabled && window.electronAPI.platform !== 'android' && window.electronAPI?.setMousePassthroughKey && (
          <div className="settings-group">
            <label className="settings-label" htmlFor="mouse-passthrough-key">{t("鼠标穿透全局快捷键")}</label>
            <div className="preset-row">
              {PASSTHROUGH_KEY_PRESETS.map(preset => (
                <button key={preset} type="button" className={`btn-chip ${passthroughKeyDraft === preset ? 'btn-chip-primary' : ''}`}
                  onClick={() => { setPassthroughKeyDraft(preset); void applyPassthroughKey(preset); }}>{preset}</button>
              ))}
              <button type="button" className={`btn-chip ${passthroughKeyDraft === '' ? 'btn-chip-primary' : ''}`}
                onClick={() => { setPassthroughKeyDraft(''); void applyPassthroughKey(''); }}>{t("关闭快捷键")}</button>
            </div>
            <div className="folder-row mt8">
              <input id="mouse-passthrough-key" type="text" className="input-field" value={passthroughKeyDraft}
                onChange={event => { editedKeys.current.add('mouse_passthrough_key'); setPassthroughKeyDraft(event.target.value); }} placeholder={t("留空即关闭全局快捷键（例：CommandOrControl+Shift+T）")} />
              <button type="button" className="btn btn-outline" onClick={() => applyPassthroughKey()}>{t("应用快捷键")}</button>
            </div>
            <p className="settings-hint">{t("开启鼠标穿透后，窗口会忽略鼠标点击，可用此全局快捷键或系统托盘菜单随时恢复。")}{t("如担心误触，可点击「关闭快捷键」彻底禁用全局热键，仍可通过系统托盘菜单恢复。")}</p>
            {passthroughKeyNotice && <p className="settings-hint" role="status">{t(passthroughKeyNotice)}</p>}
          </div>
        )}

        {tasteFilterEnabled && window.electronAPI?.saveTastePreferences && (
          <div className="settings-group">
            <span className="settings-label">{t("刷剧口味偏好与屏蔽标签")}</span>
            <p className="settings-hint">{t("用于「沉浸刷剧」与「发现短剧」自动过滤不想看的题材并优先推荐偏好题材。")}</p>
            <label className="settings-hint" htmlFor="taste-prefer-input">{t("偏好标签（逗号分隔，优先排序）")}</label>
            <div className="preset-row">
              {TASTE_TAG_PRESETS.map(tag => (
                <button key={`prefer:${tag}`} type="button"
                  className={`btn-chip ${splitTagTokens(tastePreferDraft).includes(tag) ? 'btn-chip-primary' : ''}`}
                  onClick={() => togglePresetTag('prefer', tag)}>{t(tag)}</button>
              ))}
            </div>
            <input id="taste-prefer-input" type="text" className="input-field mt8" value={tastePreferDraft}
              placeholder={t("例如：甜宠，悬疑，古装")} onChange={event => { editedKeys.current.add('taste_prefer_tags'); setTastePreferDraft(event.target.value); }} />
            <label className="settings-hint mt8" htmlFor="taste-block-input">{t("屏蔽标签（逗号分隔，自动隐藏）")}</label>
            <div className="preset-row">
              {TASTE_TAG_PRESETS.map(tag => (
                <button key={`block:${tag}`} type="button"
                  className={`btn-chip ${splitTagTokens(tasteBlockDraft).includes(tag) ? 'btn-chip-primary' : ''}`}
                  onClick={() => togglePresetTag('block', tag)}>{t(tag)}</button>
              ))}
            </div>
            <input id="taste-block-input" type="text" className="input-field mt8" value={tasteBlockDraft}
              placeholder={t("例如：虐恋，战神")} onChange={event => { editedKeys.current.add('taste_block_tags'); setTasteBlockDraft(event.target.value); }} />
            <div className="preset-row mt8">
              <button type="button" className="btn btn-primary btn-sm" disabled={tasteSaving} onClick={() => saveTaste()}>
                {t(tasteSaving ? '保存中…' : '保存口味偏好')}
              </button>
              {(settings.disliked_series_ids?.length || 0) > 0 && (
                <button type="button" className="btn btn-outline btn-sm" disabled={tasteSaving} onClick={clearDislikedSeries}>
                  {t("清空不感兴趣列表（{0} 部）", [settings.disliked_series_ids.length])}
                </button>
              )}
            </div>
            {tasteNotice && <p className="settings-hint" role="status">{t(tasteNotice)}</p>}
          </div>
        )}

        {danmakuCommunityEnabled && (
        <>
        <div className="settings-group">
          <span className="settings-label">{t("弹幕按钮设置")}</span>
          <div className="settings-inline-save">
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("显示弹幕按钮")} checked={settings.show_danmaku_controls !== false} onChange={event => update('show_danmaku_controls', event.target.checked)} /><span className="proxy-switch-text">{t("显示弹幕按钮")}<em>{t("保存后生效。关闭时隐藏弹幕及弹幕设置按钮，并停用弹幕；再次开启会恢复原有弹幕偏好。")}</em></span></label>
            <button type="button" className="btn btn-primary" aria-label={t("保存当前设置")} onClick={save}>{t(saving ? '保存中…' : saved ? '已保存' : '保存')}</button>
          </div>
        </div>
        <div className="settings-group">
          <label className="settings-label" htmlFor="danmaku-source">{t("弹幕来源")}</label>
          <select id="danmaku-source" className="input-field select-field" value={danmakuSource} onChange={event => writeDanmakuSource(event.target.value)}>
            <option value="official">{t("时间轴弹幕")}</option><option value="comments">{t("本集评论（备用）")}</option>
          </select>
          <p className="settings-hint">{t("切换立即生效，仅请求所选来源。时间轴弹幕跟随视频进度；本集评论依次展示，与视频时间无对应。两种来源共用显示偏好。")}</p>
          <button type="button" className="btn btn-outline btn-sm" onClick={async () => {
            try {
              const result = await window.electronAPI.openExternalUrl('https://github.com/dawei233/hongguo-drama');
              if (result?.success === false) throw new Error(result.error || '来源链接打开失败');
            } catch (error) { setSaveError(error.message || '来源链接打开失败'); }
          }}>{t("弹幕实现参考 dawei233/hongguo-drama（GPL-3.0）")}</button>
        </div>
        </>
        )}
        {downloadSuiteEnabled && (
        <>
        <div className="settings-group">
          <label className="settings-label">{t("下载目录")}</label>
          <div className="folder-row">
            <input
              type="text"
              className="input-field"
              aria-label={t("下载目录")}
              value={settings.root || ''}
              onChange={(e) => update('root', e.target.value)}
              placeholder={t("选择下载保存目录")}
            />
            <button className="btn btn-outline" onClick={selectFolder}>
              <Folder size={16} />{t("选择文件夹")}</button>
          </div>
          <p className="settings-hint">{t("文件将保存到 ")}<code>{t("下载目录/红果短剧/剧名/")}</code>{t(" 下")}</p>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("普通下载保存整剧资料")} checked={settings.download_metadata === true}
            onChange={event => update('download_metadata', event.target.checked)} /><span className="proxy-switch-text">{t("普通下载保存整剧资料")}<em>{t("自动随视频保存封面、简介和 tvshow.nfo，不生成分集 NFO。可将下载目录设为已挂载的 NAS，程序会自动建剧名文件夹，无需再使用“下载到 NAS”。普通下载仍遵循看完自动删除设置。")}</em></span></label>
        </div>

        <div className="settings-group">
          <label className="settings-label">{t("文件命名规则")}</label>
          <div className="preset-row">
            {FORMAT_PRESETS.map((p) => (
              <button
                key={p.value}
                className={`btn-chip ${settings.name_format === p.value ? 'btn-chip-primary' : ''}`}
                onClick={() => update('name_format', p.value)}
              >
                {t(p.label)}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="input-field mt8"
            aria-label={t("文件命名规则")}
            value={settings.name_format || ''}
            onChange={(e) => update('name_format', e.target.value)}
          />
          <p className="settings-hint">{t("可用变量：")}<code>{t("剧名")}</code> · <code>{t("集数")}</code>{t("（如 001）· ")}<code>{t("标题")}</code>{t("。每集保留独立集号，避免同名覆盖。")}</p>
        </div>

        <div className="settings-group">
          <label className="settings-label" htmlFor="default-download-quality">{t("默认下载清晰度")}</label>
          <select id="default-download-quality" className="input-field select-field"
            value={normalizeSavedDownloadQuality(settings.download_quality)} aria-describedby="default-download-quality-hint"
            onChange={(event) => update('download_quality', event.target.value)}>
            {DOWNLOAD_QUALITY_OPTIONS.map(quality => <option key={quality} value={quality}>{t(downloadQualityLabel(quality))}</option>)}
          </select>
          <p className="settings-hint" id="default-download-quality-hint">{t("保存后用于新建下载任务，也可在下载时单独选择。红果片源所选清晰度不可用或下载失败时，自动尝试更低清晰度，并在下载管理中提示；已有文件不自动删除或覆盖。")}</p>
        </div>

        <div className="settings-group">
          <label className="settings-label" htmlFor="default-download-codec">{t("下载编码统一")}</label>
          <select id="default-download-codec" className="input-field select-field"
            value={['h264', 'hevc', 'auto'].includes(settings.download_codec) ? settings.download_codec : 'h264'}
            disabled={instantSwitchSaving.download_codec}
            aria-describedby="default-download-codec-hint"
            onChange={(event) => saveInstantField('download_codec', event.target.value, '编码设置保存失败')}>
            <option value="h264">{t("统一 H.264（推荐，支持全集无损合并与广泛兼容）")}</option>
            <option value="hevc">{t("统一 HEVC（H.265，体积更小，支持全集无损合并）")}</option>
            <option value="auto">{t("自动（保持片源原编码，不额外转码）")}</option>
          </select>
          <p className="settings-hint" id="default-download-codec-hint">{t("切换立即生效。默认统一为 H.264：优先直下目标编码片源，仅当个别分集编码不一致时自动本地补转，避免同剧混杂 H.264 与 HEVC 导致无法无损合并。Windows/Linux 内置组件默认仅含 H.264 编码器，如选「统一 HEVC」遇非 HEVC 片源需切换为统一 H.264 或关闭编码统一。")}</p>
        </div>

        {window.electronAPI.platform !== 'android' && (() => {
          const currentPlatform = appInfo?.platform || window.electronAPI.platform || (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? 'darwin' : typeof navigator !== 'undefined' && /Linux/i.test(navigator.platform) ? 'linux' : 'win32');
          const encoderValue = VALID_DOWNLOAD_ENCODERS.includes(settings.download_encoder) ? settings.download_encoder : 'auto';
          const gpuEnabled = encoderValue !== 'cpu';
          const gpuChoice = gpuEnabled ? encoderValue : lastGpuEncoder;
          const encoderOptions = downloadGpuOptionsForPlatform(currentPlatform, gpuChoice);
          const availableHw = (hwDetectResult?.encoders || []).filter(item => item.h264 || item.hevc);
          return (
            <div className="settings-group">
              <span className="settings-label">{t("下载显卡加速（GPU 编码）")}</span>
              <label className="proxy-switch-row">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("开启下载显卡加速")}
                  checked={gpuEnabled}
                  disabled={instantSwitchSaving.download_encoder}
                  onChange={event => saveDownloadEncoderNow(event.target.checked ? (lastGpuEncoder !== 'cpu' ? lastGpuEncoder : 'auto') : 'cpu')}
                />
                <span className="proxy-switch-text">
                  {t("开启下载显卡加速")}
                  <em>{t("勾选立即生效。开启后下载编码统一优先使用显卡硬件编码（支持 NVIDIA NVENC、AMD AMF、Apple VideoToolbox 等），不可用或出错时自动回退 CPU；关闭则仅使用 CPU 软件编码。")}</em>
                </span>
              </label>
              {gpuEnabled && (
                <div className="folder-row mt8">
                  <select
                    id="download-encoder"
                    className="input-field select-field"
                    aria-label={t("下载显卡编码器")}
                    aria-describedby="download-encoder-hint"
                    disabled={instantSwitchSaving.download_encoder}
                    value={encoderValue}
                    onChange={(event) => saveDownloadEncoderNow(event.target.value)}
                  >
                    {encoderOptions.map(item => {
                      const detected = hwDetectResult?.encoders?.find(e => e.id === item.value);
                      const suffix = detected
                        ? (detected.h264 || detected.hevc ? t(' · 可用') : t(' · 不可用'))
                        : '';
                      return <option key={item.value} value={item.value}>{t(item.label)}{suffix}</option>;
                    })}
                  </select>
                  {typeof window.electronAPI?.detectHardwareEncoders === 'function' && (
                    <button
                      type="button"
                      className="btn btn-outline"
                      disabled={hwDetecting}
                      onClick={() => detectEncoders(true)}
                    >
                      <RefreshCw size={15} className={hwDetecting ? 'spin' : ''} />
                      {t(hwDetecting ? '检测中…' : '检测显卡编码器')}
                    </button>
                  )}
                </div>
              )}
              <p className="settings-hint" id="download-encoder-hint">{t("切换立即生效并同步到下载管理顶部开关。如有多张显卡或驱动异常，可手动指定具体显卡编码器，或直接关闭开关退回 CPU 软编。")}</p>
              {hwDetectResult && (
                <p className="settings-hint" role="status">
                  {availableHw.length > 0
                    ? `${t("本机可用显卡编码器：")}${availableHw.map(item => `${item.label}（${[item.h264 && 'H.264', item.hevc && 'HEVC'].filter(Boolean).join(' / ')}）`).join('、')}`
                    : t("未检测到可用显卡硬件编码器，下载转码将自动使用 CPU 软件编码。")}
                </p>
              )}
              {hwDetectError && <p className="appearance-error" role="alert">{t(hwDetectError)}</p>}
              <label className="proxy-switch-row mt8">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("播放兼容与 ByteVC2 转换使用显卡加速")}
                  checked={settings.fast_conversion === true}
                  disabled={instantSwitchSaving.fast_conversion}
                  onChange={event => toggleInstantSwitch('fast_conversion', event.target.checked)}
                />
                <span className="proxy-switch-text">
                  {t("播放兼容与 ByteVC2 转换使用显卡加速")}
                  <em>{t("勾选立即生效。开启后在线兼容转码与 ByteVC2 解码后转换优先使用显卡加速，不支持时自动提示并回退 CPU（老电脑建议关闭）。")}</em>
                </span>
              </label>
            </div>
          );
        })()}

        <div className="settings-group">
          <label className="settings-label">{t("最大并发下载数")}</label>
          <select
            className="input-field select-field"
            aria-label={t("最大并发下载数")}
            value={settings.max_concurrent || 3}
            disabled={instantSwitchSaving.max_concurrent}
            onChange={(e) => saveInstantField('max_concurrent', parseInt(e.target.value, 10), '并发下载数保存失败')}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>{t(n)}{t(" 个同时下载")}</option>
            ))}
          </select>
          <p className="settings-hint">{t("同时下载 ")}<b>{settings.max_concurrent || 3}</b>{t(" 集（切换立即生效）。并发越高越快，但可能触发接口限流，建议 3~5。")}</p>
        </div>

        <div className="settings-group">
          <label className="settings-label" htmlFor="max-concurrent-transcode">{t("最大并发编码数")}</label>
          <select
            id="max-concurrent-transcode"
            className="input-field select-field"
            aria-label={t("最大并发编码数")}
            value={settings.max_concurrent_transcode || 1}
            disabled={instantSwitchSaving.max_concurrent_transcode}
            onChange={(e) => saveInstantField('max_concurrent_transcode', parseInt(e.target.value, 10), '并发编码数保存失败')}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>{t(n)}{t(" 个同时编码")}</option>
            ))}
          </select>
          <p className="settings-hint">{t("同时编码 ")}<b>{settings.max_concurrent_transcode || 1}</b>{t(" 个视频（切换立即生效）。多核 CPU 或显卡加速可适当调高以加快下载编码统一速度，建议 1~4；ByteVC2 片源因解码内存占用高固定单路转换。")}</p>
        </div>
        </>
        )}


        {watchHistoryEnabled && (
        <div className="settings-group">
          <span className="settings-label">{t("追剧提醒")}</span>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.watch_updates_enabled !== false} onChange={event => update('watch_updates_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("自动检查新集")}<em>{t("应用运行期间，每部剧约 6 小时检查一次；列表较多时分批检查")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.watch_sequels_enabled !== false} onChange={event => update('watch_sequels_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("查找疑似新一季")}<em>{t("约每天按剧名搜索一次，仅提示同名且季数更高的剧；可能遗漏或误报")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.watch_notifications_enabled === true} onChange={event => update('watch_notifications_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("发送系统通知")}<em>{t("默认关闭。开启后还需允许 macOS 通知；关闭不影响观看记录红点")}</em></span></label>
        </div>
        )}

        <div className="settings-group">
          <span className="settings-label">{t("配置文件位置")}</span>
          {settings.proxy_password_warning && <p className="alert alert-error" role="alert">{t(settings.proxy_password_warning)}</p>}
          <p className="settings-hint">{t("代理密码由本机系统安全存储加密；更换电脑后可能需要重新输入。")}</p>
          <p className="settings-hint settings-path"><code>{t(appInfo?.dataDir || '系统配置目录')}</code></p>
          {appInfo?.configNote
            ? <p className="settings-hint" role="status">{t(appInfo.configNote)}</p>
            : <p className="settings-hint">{t(appInfo?.configMode === 'portable'
              ? '便携版：设置、下载记录与界面数据保存在程序目录的 data 文件夹；从旧版本切换时，原系统目录里的搜索历史不会自动带入。移动或备份程序时请连同该文件夹一起保留。'
              : '设置、下载记录与界面数据保存在系统用户目录；更换电脑时可复制这个文件夹。')}</p>}
        </div>

        <div className="settings-group">
          <span className="settings-label">{t("缓存管理")}</span>
          <div className="cache-summary-row">
            <div className="cache-summary-main">
              <span className="cache-summary-label">{t("当前缓存占用")}</span>
              <strong className="cache-summary-size">{cacheLoading ? t("正在统计…") : formatCacheBytes(cacheStatus.totalBytes)}</strong>
            </div>
            <div className="cache-summary-actions">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={cacheLoading || !!cacheClearing}
                onClick={loadCacheStatus}
              >
                <RefreshCw size={14} className={cacheLoading ? 'spin' : ''} />
                {t("刷新")}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={cacheLoading || !!cacheClearing || cacheStatus.totalBytes === 0}
                onClick={() => handleClearCache('all')}
              >
                <Trash2 size={14} />
                {t(cacheClearing === 'all' ? '清理中…' : '清理全部缓存')}
              </button>
            </div>
          </div>
          <div className="cache-category-list">
            {CACHE_CATEGORY_META.map(meta => {
              const item = cacheStatus.categories.find(entry => entry.id === meta.id) || { id: meta.id, bytes: 0, files: 0 };
              const clearingThis = cacheClearing === meta.id;
              return (
                <div className="cache-category-item" key={meta.id}>
                  <div className="cache-category-info">
                    <span className="cache-category-title">{t(meta.label)}</span>
                    <span className="settings-hint">{t(meta.desc)}</span>
                  </div>
                  <div className="cache-category-meta">
                    <span className="cache-category-size">
                      {formatCacheBytes(item.bytes)}
                      {item.files > 0 ? ` · ${t('{0} 个文件', [item.files])}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={cacheLoading || !!cacheClearing || item.bytes === 0}
                      onClick={() => handleClearCache(meta.id)}
                    >
                      {t(clearingThis ? '清理中…' : '清理')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="settings-hint">{t("清理缓存不会删除已下载视频、观看记录、账号登录态或软件设置；部分运行中的浏览器缓存文件将在重启后完全释放。")}</p>
          {cacheNotice && <p className="settings-hint cache-status-ok" role="status">{cacheNotice}</p>}
          {cacheError && <p className="alert alert-error" role="alert">{t(cacheError)}</p>}
        </div>

        {preview ? <>
        <div className="settings-group">
          <span className="settings-label">{t("独立预览")}</span>
          <p className="settings-hint">{t("预览数据独立保存，不接收正式版更新，不会覆盖已安装的红果短剧。")}</p>
        </div>
        </> : updatesAnnouncementsEnabled ? <>
        <div className="settings-group">
          <span className="settings-label">{t("检测更新")}</span>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("自动检测更新")} checked={settings.app_updates_enabled !== false} onChange={event => update('app_updates_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("自动检测更新")}<em>{t("启动时及运行期间每 6 小时检查正式新版。保存后生效；下载和重启安装都由你点击确认。")}</em></span></label>
          <div className="update-concurrency-field">
            <div className="update-concurrency-row">
              <div className="update-concurrency-info">
                <label className="update-concurrency-label" htmlFor="app-update-concurrency">{t("更新下载并发线程")}</label>
                <span className="settings-hint">{t("应用内更新分块并发数（切换立即生效，默认 4 线程；不支持分块时自动回退单连接）。")}</span>
              </div>
              <select
                id="app-update-concurrency"
                className="input-field select-field update-concurrency-select"
                aria-label={t("更新下载并发线程")}
                value={settings.app_update_concurrency || 4}
                disabled={instantSwitchSaving.app_update_concurrency}
                onChange={(e) => saveInstantField('app_update_concurrency', parseInt(e.target.value, 10), '更新并发线程数保存失败')}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>{n === 1 ? t("1 线程（单连接）") : `${n}${t(" 线程并发")}`}</option>
                ))}
              </select>
            </div>
          </div>
          <button type="button" className="btn btn-outline" disabled={settings.app_updates_enabled === false} onClick={() => window.dispatchEvent(new CustomEvent('hongguo-check-app-update'))}><RefreshCw size={15} />{t("检查更新")}</button>
          <p className="settings-hint">{t("可重新打开已关闭的更新提醒、查看下载进度或安装已下载的新版。关闭检测后需重新开启并保存。")}</p>
        </div>
        </> : null}

        {!preview && updatesAnnouncementsEnabled && <AnnouncementSettings />}

        <div className={`settings-footer-bar${(dirty || saving || saved || (saveError && !proxyOpen)) ? ' is-sticky' : ''}`}>
          <div className="settings-footer">
            {dirty && <span className="settings-hint" role="status">{t("有未保存的修改")}</span>}
            <button className="btn btn-primary" onClick={save}>
              {t(saving ? '正在保存…' : saved ? <><Check size={16} />{t(" 已保存")}</> : '保存设置')}
            </button>
          </div>
          {saveError && !proxyOpen && <p className="alert alert-error" role="alert">{t(saveError)}</p>}
        </div>
      </fieldset>

      {proxyOpen && proxyDraft && (
        <div className="proxy-modal-mask" onClick={() => !saving && closeProxy()}>
          <div className="proxy-modal" role="dialog" aria-modal="true" aria-label={t("网络代理设置")} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="proxy-modal-head">
              <div className="proxy-modal-title">
                <Globe size={18} />
                <span>{t("网络代理设置")}</span>
              </div>
              <button className="icon-btn" title={t("关闭")} disabled={saving} onClick={closeProxy}>
                <X size={16} />
              </button>
            </div>

            <fieldset className="proxy-modal-body" disabled={saving}>
              <label className="proxy-switch-row">
                <input
                  type="checkbox"
                  checked={proxyDraft.proxy_enabled}
                  onChange={(e) => patchDraft('proxy_enabled', e.target.checked)}
                />
                <span className="proxy-switch-text">{t("启用代理")}<em>{t("关闭时代理不生效，所有请求直连")}</em>
                </span>
              </label>

              <div className={`proxy-fields ${proxyDraft.proxy_enabled ? '' : 'proxy-fields-disabled'}`}>
                <div className="settings-group">
                  <label className="settings-label">{t("代理模式")}</label>
                  <div className="proxy-mode-list">
                    {PROXY_MODES.map((m) => (
                      <label
                        key={m.value}
                        className={`proxy-mode-item ${mode === m.value ? 'active' : ''}`}
                      >
                        <input
                          type="radio"
                          name="proxy_mode"
                          value={m.value}
                          checked={mode === m.value}
                          disabled={!proxyDraft.proxy_enabled}
                          onChange={() => patchDraft('proxy_mode', m.value)}
                        />
                        <span className="proxy-mode-body">
                          <b>{t(m.label)}</b>
                          <em>{t(m.desc)}</em>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                {mode === 'custom' && (
                  <div className="settings-group">
                    <label className="settings-label">{t("代理地址")}</label>
                    <div className="proxy-host-row">
                      <input
                        type="text"
                        className="input-field"
                        aria-label={t("代理服务器地址")}
                        placeholder="127.0.0.1"
                        value={proxyDraft.proxy_host}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => patchDraft('proxy_host', e.target.value)}
                      />
                      <span className="proxy-colon">:</span>
                      <input
                        type="number"
                        className="input-field proxy-port"
                        aria-label={t("代理端口")}
                        placeholder="7890"
                        min="1"
                        max="65535"
                        value={proxyDraft.proxy_port}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => patchDraft('proxy_port', e.target.value)}
                      />
                    </div>
                    <div className="preset-row mt8">
                      {PORT_PRESETS.map((p) => (
                        <button
                          key={p.port}
                          type="button"
                          className="btn-chip"
                          disabled={!proxyDraft.proxy_enabled}
                          onClick={() => patchDraft('proxy_port', p.port)}
                        >
                          {t(p.label)} {t(p.port)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {mode === 'custom' && (
                  <div className="settings-group">
                    <label className="settings-label">{t("代理认证（可选）")}</label>
                    <div className="proxy-auth-row">
                      <input
                        type="text"
                        className="input-field"
                        aria-label={t("代理用户名")}
                        placeholder={t("用户名")}
                        autoComplete="off"
                        value={proxyDraft.proxy_username}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => patchDraft('proxy_username', e.target.value)}
                      />
                      <input
                        type="password"
                        className="input-field"
                        aria-label={t("代理密码")}
                        placeholder={t(settings.proxy_password_set ? '已保存，留空表示不修改' : '密码')}
                        autoComplete="new-password"
                        value={proxyDraft.proxy_password}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => {
                          patchDraft('proxy_password', e.target.value);
                          if (e.target.value) patchDraft('clear_proxy_password', false);
                        }}
                      />
                    </div>
                    <p className="settings-hint">{t(proxyDraft.clear_proxy_password ? '保存后将清除已保存的密码。' : settings.proxy_password_set ? '已保存密码。输入新密码可替换；留空则保持不变。' : '代理无需认证时留空即可')}</p>
                    {settings.proxy_password_set && <button type="button" className="btn btn-outline" disabled={!proxyDraft.proxy_enabled} onClick={() => { patchDraft('proxy_password', ''); patchDraft('clear_proxy_password', true); }}>{t("清除已保存密码")}</button>}
                  </div>
                )}
              </div>

              <p className="settings-hint">{t("测试仅检查接口与下载访问红果官网的连接，不代表发现页等浏览器请求的代理状态。")}</p>
              {testResult && (
                <div className={`proxy-test-result ${testResult.success ? 'ok' : 'fail'}`}>
                  {testResult.success ? <Check size={15} /> : <AlertCircle size={15} />}
                  <span>
                    {t(testResult.success ? testResult.message : testResult.error)}
                    {testResult.success && testResult.via ? t(' · 经由 {0}', [testResult.via === '(直连)' ? t('(直连)') : testResult.via]) : ''}
                  </span>
                </div>
              )}
              {saveError && <p className="alert alert-error" role="alert">{t(saveError)}</p>}
            </fieldset>

            <div className="proxy-modal-foot">
              <button className="btn btn-outline" onClick={runTest} disabled={testing || saving}>
                <RefreshCw size={15} />
                {t(testing ? '测试中...' : '测试连接')}
              </button>
              <div className="proxy-foot-right">
                <button className="btn btn-outline" disabled={saving} onClick={closeProxy}>{t("取消")}</button>
                <button className="btn btn-primary" disabled={saving} onClick={applyProxy}>
                  <Check size={15} />
                  {t(saving ? '正在保存…' : '保存并生效')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


export default SettingsPage;
