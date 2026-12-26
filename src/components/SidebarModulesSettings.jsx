import React, { useEffect, useState } from 'react';
import { t, useLanguage } from '../i18n';
import {
  SIDEBAR_MODULE_ITEMS,
  SIDEBAR_VISIBILITY_EVENT,
  isPureWatchHiddenPage,
  readHiddenSidebarItems,
  toggleSidebarItemVisibility,
  resetHiddenSidebarItems,
} from '../sidebarModules.mjs';

export default function SidebarModulesSettings({ pureWatchMode = false }) {
  useLanguage();
  const [hiddenItems, setHiddenItems] = useState(() => readHiddenSidebarItems());

  useEffect(() => {
    const sync = () => setHiddenItems(readHiddenSidebarItems());
    window.addEventListener(SIDEBAR_VISIBILITY_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SIDEBAR_VISIBILITY_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const handleToggle = (id) => {
    setHiddenItems(toggleSidebarItemVisibility(id));
  };

  const handleReset = () => {
    setHiddenItems(resetHiddenSidebarItems());
  };

  return (
    <div className="settings-group sidebar-modules-group">
      <div className="sidebar-modules-header">
        <label className="settings-label">{t('侧边栏功能模块')}</label>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={hiddenItems.size === 0}
          onClick={handleReset}
        >
          {t('恢复默认')}
        </button>
      </div>
      <div className="sidebar-modules-grid">
        {SIDEBAR_MODULE_ITEMS.map((item) => {
          const lockedByPure = pureWatchMode && isPureWatchHiddenPage(item.id);
          const visible = !lockedByPure && !hiddenItems.has(item.id);
          return (
            <label
              key={item.id}
              className={`sidebar-module-item ${lockedByPure ? 'sidebar-module-locked' : visible ? 'sidebar-module-on' : 'sidebar-module-off'}`}
            >
              <input
                type="checkbox"
                checked={visible}
                disabled={lockedByPure}
                onChange={() => !lockedByPure && handleToggle(item.id)}
              />
              <span className="sidebar-module-name">{t(item.label)}</span>
              <span className="sidebar-module-state">{t(lockedByPure ? '纯刷剧隐藏' : visible ? '显示' : '隐藏')}</span>
            </label>
          );
        })}
      </div>
      <p className="settings-hint">
        {pureWatchMode
          ? t('当前已开启“纯刷剧模式”，热播推荐、沉浸刷剧与红果账号入口已隐藏；关闭上方“纯刷剧模式”即可恢复显示。')
          : t('自由开启或关闭侧边栏功能入口，立即生效并记住；“软件设置”始终保留。')}
      </p>
    </div>
  );
}
