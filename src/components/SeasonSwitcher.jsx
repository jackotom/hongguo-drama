import React, { useEffect, useState } from 'react';
import { t, translateSeasonLabel, useLanguage } from '../i18n';
import './SeasonSwitcher.css';

const SUPPORTS_SEASON_RE = /^(?:\d{6,30}|xifan:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|hema:\d+)$/;
// 模块级缓存：在搜索页和「我的剧库」之间切换同一系列时直接秒显，不重复联网。
const seasonCache = new Map();

export default function SeasonSwitcher({
  seriesId,
  active = true,
  switchingId = '',
  hintText = '共 {0} 季，点击直接切换',
  variant = 'card',
  onSelectSeason,
}) {
  useLanguage();
  const sid = String(seriesId || '');
  const supported = SUPPORTS_SEASON_RE.test(sid);
  const [state, setState] = useState({ seriesId: sid, items: [], loading: false });

  useEffect(() => {
    if (!active || !sid || !supported || !window.electronAPI?.findSeriesSequels) {
      setState({ seriesId: sid, items: [], loading: false });
      return;
    }
    const cached = seasonCache.get(sid);
    if (cached && cached.length > 1) {
      setState({
        seriesId: sid,
        items: cached.map(item => ({ ...item, current: String(item.series_id) === sid })),
        loading: false,
      });
      return;
    }
    let cancelled = false;
    setState({ seriesId: sid, items: [], loading: true });
    (async () => {
      try {
        const local = await window.electronAPI.findSeriesSequels(sid, { localOnly: true, direction: 'all' });
        if (cancelled) return;
        if (local?.success && Array.isArray(local.results) && local.results.length > 1) {
          setState({ seriesId: sid, items: local.results, loading: true });
        }
        const remote = await window.electronAPI.findSeriesSequels(sid, { direction: 'all' });
        if (cancelled) return;
        const merged = new Map();
        for (const item of [...(local?.results || []), ...(remote?.results || [])]) {
          if (item?.series_id) merged.set(String(item.series_id), { ...item, current: String(item.series_id) === sid });
        }
        const list = [...merged.values()].sort(
          (a, b) => (Number(a.season) - Number(b.season)) || (a.current === b.current ? 0 : a.current ? -1 : 1)
        );
        if (list.length > 1) {
          for (const item of list) seasonCache.set(String(item.series_id), list);
        }
        setState({ seriesId: sid, items: list, loading: false });
      } catch {
        if (!cancelled) setState(prev => (prev.seriesId === sid ? { ...prev, loading: false } : prev));
      }
    })();
    return () => { cancelled = true; };
  }, [active, sid, supported]);

  if (!active || !sid || state.seriesId !== sid || state.items.length <= 1) return null;

  const isSection = variant === 'section';
  return (
    <section className={`season-switcher ${isSection ? 'season-switcher-section' : ''}`} aria-label={t("同系列多季切换")}>
      {isSection ? (
        <>
          <h3 className="season-switcher-heading">{t("多季切换")}</h3>
          <p className="season-switcher-desc">
            {t(hintText, [state.items.length])}
            {state.loading ? ` · ${t("补充查找中…")}` : ''}
          </p>
        </>
      ) : (
        <div className="season-switcher-header">
          <span className="season-switcher-title">{t("多季切换")}</span>
          <span className="season-switcher-count">{t(hintText, [state.items.length])}</span>
          {state.loading && <span className="season-switcher-loading">{t("补充查找中…")}</span>}
        </div>
      )}
      <div className="season-switcher-list">
        {state.items.map(item => {
          const itemId = String(item.series_id);
          const isCurrent = itemId === sid;
          const isSwitching = String(switchingId) === itemId;
          const label = (item.season_label ? translateSeasonLabel(item.season_label) : '') || t("第 {0} 季", [item.season]);
          return (
            <button
              key={itemId}
              type="button"
              className={`season-pill ${isSection ? 'season-pill-btn' : ''} ${isCurrent ? 'active' : ''}`}
              aria-current={isCurrent ? 'true' : undefined}
              disabled={isCurrent || !!switchingId}
              title={item.series_title}
              onClick={() => onSelectSeason?.(item)}
            >
              <span>{label}</span>
              {isSwitching && <span className="season-pill-state">{t("切换中…")}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
