import React, { useEffect, useState } from 'react';
import { t, useLanguage } from '../i18n';
import {
  APP_MODULES,
  CORE_BASE_MODULES,
  MODULE_GROUPS,
  MODULE_PRESETS,
  MODULES_CHANGED_EVENT,
  normalizeDisabledModules,
  readDisabledModulesMirror,
  resolvePresetFromDisabled,
  writeDisabledModulesMirror,
  writeHiddenSidebarItems,
  writePureWatchMode,
} from '../sidebarModules.mjs';
import { setActiveModuleState } from '../moduleContext';

export default function SidebarModulesSettings({ settings = null, onModulesSaved }) {
  useLanguage();
  const [disabledList, setDisabledList] = useState(() => (
    Array.isArray(settings?.disabled_modules)
      ? normalizeDisabledModules(settings.disabled_modules)
      : readDisabledModulesMirror()
  ));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [showCoreBase, setShowCoreBase] = useState(false);

  useEffect(() => {
    if (Array.isArray(settings?.disabled_modules)) {
      setDisabledList(normalizeDisabledModules(settings.disabled_modules));
    }
  }, [settings?.disabled_modules]);

  useEffect(() => {
    const onChanged = (event) => {
      const detail = event?.detail;
      if (detail && Array.isArray(detail.disabledModules)) {
        setDisabledList(normalizeDisabledModules(detail.disabledModules));
      } else {
        setDisabledList(readDisabledModulesMirror());
      }
    };
    window.addEventListener?.(MODULES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener?.(MODULES_CHANGED_EVENT, onChanged);
  }, []);

  const disabledSet = new Set(disabledList);
  const activePreset = resolvePresetFromDisabled(disabledList);
  const enabledCount = APP_MODULES.length - disabledSet.size;
  const activePresetLabel = activePreset === 'custom'
    ? t('自定义')
    : t(MODULE_PRESETS.find((p) => p.id === activePreset)?.label || '全功能默认');

  const confirmDisableDownloadSuiteIfBusy = async (nextDisabledSet) => {
    if (disabledSet.has('download_suite') || !nextDisabledSet.has('download_suite')) return true;
    try {
      const [queueRes, mergeRes] = await Promise.all([
        window.electronAPI?.getQueueStatus?.().catch(() => null),
        window.electronAPI?.getMergeBatchStatus?.().catch(() => null),
      ]);
      const activeDownloads = (Number(queueRes?.active) || 0) + (Number(queueRes?.pending) || 0);
      const activeMerges = mergeRes?.running ? 1 : 0;
      const totalBusy = activeDownloads + activeMerges;
      if (totalBusy > 0 && typeof window.confirm === 'function') {
        const ok = window.confirm(
          t('当前有 {0} 个进行中的下载或合并任务，关闭「下载与本地整理套件」将先暂停下载任务，进行中的合并任务将在后台收尾（已下载视频不会被删除）。确定关闭吗？', [totalBusy]),
        );
        if (!ok) return false;
      }
    } catch {}
    return true;
  };

  const applyDisabledModules = async (nextList, { presetId, successMessage = '' } = {}) => {
    if (saving) return;
    const nextNorm = normalizeDisabledModules(nextList);
    const nextSet = new Set(nextNorm);
    const confirmed = await confirmDisableDownloadSuiteIfBusy(nextSet);
    if (!confirmed) return;

    const nextPreset = presetId || resolvePresetFromDisabled(nextNorm);
    const previous = disabledList;
    setSaving(true);
    setError('');
    setNotice('');
    setDisabledList(nextNorm);
    writeDisabledModulesMirror(nextNorm, nextPreset);
    setActiveModuleState(nextNorm, nextPreset);
    try {
      const patch = {
        disabled_modules: nextNorm,
        module_preset: nextPreset,
        pure_watch_mode: false,
      };
      if (typeof window.electronAPI?.saveSettings === 'function') {
        const res = await window.electronAPI.saveSettings(patch);
        if (!res?.success) throw new Error(res?.error || '模块配置保存失败，请重试');
      }
      writePureWatchMode(false);
      writeHiddenSidebarItems([]);
      window.dispatchEvent?.(new CustomEvent('hongguo-playback-settings', { detail: patch }));
      onModulesSaved?.(patch);
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setDisabledList(previous);
      const prevPreset = resolvePresetFromDisabled(previous);
      writeDisabledModulesMirror(previous, prevPreset);
      setActiveModuleState(previous, prevPreset);
      setError(err?.message || '模块配置保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleSelectPreset = (preset) => {
    void applyDisabledModules(preset.disabled, {
      presetId: preset.id,
      successMessage: t('已切换至「{0}」预设', [t(preset.label)]),
    });
  };

  const handleToggleModule = (moduleId) => {
    const next = new Set(disabledSet);
    if (next.has(moduleId)) next.delete(moduleId);
    else next.add(moduleId);
    void applyDisabledModules([...next]);
  };

  const handleReset = () => {
    void applyDisabledModules([], {
      presetId: 'full',
      successMessage: t('已恢复全功能默认（17 个模块全部开启）'),
    });
  };

  return (
    <div className="settings-group module-center-group">
      <div className="sidebar-modules-header">
        <div className="module-center-title-wrap">
          <label className="settings-label">{t('功能模块中心（按需 DIY）')}</label>
          <span className="module-center-summary">
            {t('当前：{0} · 已开启 {1} / {2}', [activePresetLabel, enabledCount, APP_MODULES.length])}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={saving || disabledSet.size === 0}
          onClick={handleReset}
        >
          {t('恢复全功能默认')}
        </button>
      </div>
      <p className="settings-hint">
        {t('按需开启或关闭任意模块：关闭后同步隐藏侧边栏与跨页入口，并自动停用对应后台轮询、全局快捷键与本地服务；所有已下载视频、观看记录、登录态与本地配置均完整保留，随时重开即恢复。')}
      </p>

      <div className="module-preset-grid" role="group" aria-label={t('一键场景预设')}>
        {MODULE_PRESETS.map((preset) => {
          const selected = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`module-preset-card ${selected ? 'is-active' : ''}`}
              aria-pressed={selected}
              disabled={saving}
              onClick={() => handleSelectPreset(preset)}
            >
              <span className="module-preset-head">
                <strong>{t(preset.label)}</strong>
                <span className="module-preset-count">
                  {preset.disabled.length === 0
                    ? t('全部开启')
                    : t('关闭 {0} 项', [preset.disabled.length])}
                </span>
              </span>
              <span className="module-preset-desc">{t(preset.desc)}</span>
            </button>
          );
        })}
      </div>

      <div className="module-groups-wrap">
        {MODULE_GROUPS.map((group) => {
          const items = APP_MODULES.filter((mod) => mod.group === group.id);
          return (
            <div key={group.id} className="module-group-block">
              <h3 className="module-group-title">{t(group.label)}</h3>
              <div className="module-cards-grid">
                {items.map((mod) => {
                  const enabled = !disabledSet.has(mod.id);
                  return (
                    <label
                      key={mod.id}
                      className={`module-toggle-card ${enabled ? 'is-on' : 'is-off'}`}
                    >
                      <span className="module-toggle-head">
                        <input
                          type="checkbox"
                          checked={enabled}
                          disabled={saving}
                          aria-label={t(mod.label)}
                          onChange={() => handleToggleModule(mod.id)}
                        />
                        <span className="module-toggle-name">{t(mod.label)}</span>
                        <span className="module-toggle-badge">{t(enabled ? '开启' : '已关闭')}</span>
                      </span>
                      <span className="module-toggle-desc">{t(mod.desc)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="module-core-footer">
        <button
          type="button"
          className="module-core-toggle"
          aria-expanded={showCoreBase}
          onClick={() => setShowCoreBase((v) => !v)}
        >
          {t(showCoreBase ? '收起始终常驻核心底座（5 项不可关闭）' : '查看始终常驻核心底座（5 项不可关闭）')}
        </button>
        {showCoreBase && (
          <ul className="module-core-list">
            {CORE_BASE_MODULES.map((core) => (
              <li key={core.id}>
                <strong>{t(core.label)}</strong>
                <span>{t(core.desc)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {notice && <p className="settings-hint cache-status-ok" role="status">{notice}</p>}
      {error && <p className="alert alert-error" role="alert">{t(error)}</p>}
    </div>
  );
}
