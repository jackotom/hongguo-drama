import React, { useEffect, useMemo, useRef, useState } from 'react';
import { t, tc as rawTc, translateSeasonLabel, useLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import './SeasonSwitcher.css';

const SUPPORTS_SEASON_RE = /^(?:\d{6,30}|xifan:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|hema:\d+)$/;
// 模块级缓存：在搜索页和「我的剧库」之间切换同一系列时直接秒显，不重复联网。
const seasonCache = new Map();

const seasonLabelOf = (item) => (item?.season_label ? tc(translateSeasonLabel(item.season_label)) : '') || t("第 {0} 季", [item?.season]);

export default function SeasonSwitcher({
  seriesId,
  active = true,
  switchingId = '',
  hintText = '共 {0} 季，点击直接切换',
  variant = 'card',
  disableUpcoming = false,
  onSelectSeason,
  onBatchDownloadSeasons,
  onCancelBatchDownload,
  batchDownloading = false,
  batchStatusText = '',
}) {
  useLanguage();
  const sid = String(seriesId || '');
  const supported = SUPPORTS_SEASON_RE.test(sid);
  const [state, setState] = useState({ seriesId: sid, items: [], loading: false });
  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [rangeStart, setRangeStart] = useState(0);
  const [rangeEnd, setRangeEnd] = useState(0);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const reqSeq = ++requestSeqRef.current;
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
        if (cancelled || requestSeqRef.current !== reqSeq) return;
        if (local?.success && Array.isArray(local.results) && local.results.length > 1) {
          setState({ seriesId: sid, items: local.results, loading: true });
        }
        const remote = await window.electronAPI.findSeriesSequels(sid, { direction: 'all' });
        if (cancelled || requestSeqRef.current !== reqSeq) return;
        const merged = new Map();
        for (const item of [...(local?.results || []), ...(remote?.results || [])]) {
          if (item?.series_id) merged.set(String(item.series_id), { ...item, current: String(item.series_id) === sid });
        }
        const list = [...merged.values()].sort(
          (a, b) => (Number(a.season) - Number(b.season)) || (a.current === b.current ? 0 : a.current ? -1 : 1)
        );
        if (list.length > 1 && list.some(item => String(item.series_id) === sid)) {
          for (const item of list) seasonCache.set(String(item.series_id), list);
        }
        setState({ seriesId: sid, items: list, loading: false });
      } catch {
        if (!cancelled && requestSeqRef.current === reqSeq) {
          setState(prev => (prev.seriesId === sid ? { ...prev, loading: false } : prev));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [active, sid, supported]);

  const downloadableItems = useMemo(
    () => state.items.filter(item => item && item.upcoming !== true),
    [state.items]
  );

  useEffect(() => {
    setBatchOpen(false);
    setSelectedIds(new Set());
    setRangeStart(0);
    setRangeEnd(0);
  }, [sid]);

  useEffect(() => {
    if (!downloadableItems.length) return;
    setRangeStart(prev => Math.max(0, Math.min(prev, downloadableItems.length - 1)));
    setRangeEnd(prev => {
      if (prev <= 0 || prev >= downloadableItems.length) return Math.min(downloadableItems.length - 1, Math.max(0, downloadableItems.length - 1));
      return prev;
    });
  }, [downloadableItems.length]);

  if (!active || !sid || state.seriesId !== sid || state.items.length <= 1) return null;

  const canBatchDownload = typeof onBatchDownloadSeasons === 'function' && downloadableItems.length > 1;
  const openBatchPanel = () => {
    setBatchOpen(prev => {
      const next = !prev;
      if (next && selectedIds.size === 0 && downloadableItems.length > 0) {
        setRangeStart(0);
        setRangeEnd(downloadableItems.length - 1);
        setSelectedIds(new Set(downloadableItems.map(item => String(item.series_id))));
      }
      return next;
    });
  };
  const applySeasonRange = () => {
    if (!downloadableItems.length) return;
    const from = Math.max(0, Math.min(rangeStart, rangeEnd));
    const to = Math.min(downloadableItems.length - 1, Math.max(rangeStart, rangeEnd));
    const next = new Set();
    for (let i = from; i <= to; i += 1) {
      next.add(String(downloadableItems[i].series_id));
    }
    setSelectedIds(next);
  };
  const toggleSeasonPick = (itemId) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };
  const selectedSeasons = downloadableItems.filter(item => selectedIds.has(String(item.series_id)));

  const isSection = variant === 'section';
  const isPopover = variant === 'popover';
  return (
    <section
      className={`season-switcher ${isSection ? 'season-switcher-section' : ''} ${isPopover ? 'season-switcher-popover' : ''}`}
      aria-label={t("同系列多季切换")}
    >
      {isSection ? (
        <div className="season-switcher-section-head">
          <div className="season-switcher-section-meta">
            <h3 className="season-switcher-heading">{t("多季切换")}</h3>
            <p className="season-switcher-desc">
              {t(hintText, [state.items.length])}
              {state.loading ? ` · ${t("补充查找中…")}` : ''}
            </p>
          </div>
          {canBatchDownload && (
            <button
              type="button"
              className={`btn-chip season-batch-toggle ${batchOpen ? 'btn-chip-primary' : ''}`}
              aria-expanded={batchOpen}
              disabled={!!switchingId}
              onClick={openBatchPanel}
            >
              {t(batchOpen ? '收起按季批量下载' : '按季批量下载')}
            </button>
          )}
        </div>
      ) : (
        <div className="season-switcher-header">
          <span className="season-switcher-title">{t("多季切换")}</span>
          <span className="season-switcher-count">{t(hintText, [state.items.length])}</span>
          {state.loading && <span className="season-switcher-loading">{t("补充查找中…")}</span>}
          {!isPopover && canBatchDownload && (
            <button
              type="button"
              className={`btn-chip season-batch-toggle ${batchOpen ? 'btn-chip-primary' : ''}`}
              aria-expanded={batchOpen}
              disabled={!!switchingId}
              onClick={openBatchPanel}
            >
              {t(batchOpen ? '收起按季批量下载' : '按季批量下载')}
            </button>
          )}
        </div>
      )}
      <div className="season-switcher-list">
        {state.items.map(item => {
          const itemId = String(item.series_id);
          const isCurrent = itemId === sid;
          const isSwitching = String(switchingId) === itemId;
          const isUpcomingDisabled = disableUpcoming && item.upcoming === true;
          const label = seasonLabelOf(item);
          const displayTitle = tc(item.series_title);
          const tooltip = isUpcomingDisabled
            ? (item.schedule_text
              ? t('{0}（尚未上线 · {1}）', [displayTitle, item.schedule_text])
              : t('{0}（尚未上线，暂不可播放）', [displayTitle]))
            : displayTitle;
          return (
            <button
              key={itemId}
              type="button"
              className={`season-pill ${isSection ? 'season-pill-btn' : ''} ${isPopover ? 'season-pill-popover' : ''} ${isCurrent ? 'active' : ''} ${isUpcomingDisabled ? 'is-upcoming-disabled' : ''}`}
              aria-current={isCurrent ? 'true' : undefined}
              aria-disabled={isUpcomingDisabled ? 'true' : undefined}
              disabled={isCurrent || isUpcomingDisabled || !!switchingId || batchDownloading}
              title={tooltip}
              onClick={() => {
                if (isUpcomingDisabled) return;
                onSelectSeason?.(item);
              }}
            >
              <span>{label}</span>
              {item.upcoming && <span className="season-pill-upcoming">{t(item.preview_badge || '预告')}</span>}
              {isSwitching && <span className="season-pill-state">{t("切换中…")}</span>}
            </button>
          );
        })}
      </div>
      {canBatchDownload && (batchOpen || batchDownloading) && (
        <div className="season-batch-panel" role="region" aria-label={t("按季批量下载")}>
          <div className="season-batch-range-row">
            <span className="season-batch-label">{t("季区间")}</span>
            <select
              className="input-field season-batch-select"
              aria-label={t("起始季")}
              value={rangeStart}
              disabled={batchDownloading}
              onChange={(event) => setRangeStart(Number(event.target.value))}
            >
              {downloadableItems.map((item, idx) => (
                <option key={`start:${item.series_id}`} value={idx}>{seasonLabelOf(item)}</option>
              ))}
            </select>
            <span className="season-batch-sep">—</span>
            <select
              className="input-field season-batch-select"
              aria-label={t("结束季")}
              value={rangeEnd}
              disabled={batchDownloading}
              onChange={(event) => setRangeEnd(Number(event.target.value))}
            >
              {downloadableItems.map((item, idx) => (
                <option key={`end:${item.series_id}`} value={idx}>{seasonLabelOf(item)}</option>
              ))}
            </select>
            <button type="button" className="btn-chip" disabled={batchDownloading} onClick={applySeasonRange}>{t("选中区间")}</button>
            <button
              type="button"
              className="btn-chip"
              disabled={batchDownloading}
              onClick={() => setSelectedIds(new Set(downloadableItems.map(item => String(item.series_id))))}
            >
              {t("全选可下载季")}
            </button>
            <button
              type="button"
              className="btn-chip"
              disabled={batchDownloading}
              onClick={() => setSelectedIds(new Set())}
            >
              {t("清空")}
            </button>
          </div>
          <div className="season-batch-checks">
            {state.items.map(item => {
              const itemId = String(item.series_id);
              const disabled = batchDownloading || item.upcoming === true;
              const checked = !item.upcoming && selectedIds.has(itemId);
              return (
                <label key={`pick:${itemId}`} className={`season-batch-check ${checked ? 'is-checked' : ''} ${item.upcoming ? 'is-upcoming' : ''}`} title={tc(item.series_title)}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleSeasonPick(itemId)}
                  />
                  <span>{seasonLabelOf(item)}</span>
                  {item.upcoming && <em>{t("未上线")}</em>}
                </label>
              );
            })}
          </div>
          <div className="season-batch-footer">
            <span className="season-batch-summary">
              {batchStatusText || t("已选 {0} / {1} 季（将按当前清晰度把各季全部可下载集数加入队列）", [selectedSeasons.length, downloadableItems.length])}
            </span>
            <div className="season-batch-actions">
              {batchDownloading && typeof onCancelBatchDownload === 'function' && (
                <button type="button" className="btn btn-outline btn-sm" onClick={onCancelBatchDownload}>{t("停止加入")}</button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={batchDownloading || selectedSeasons.length === 0}
                onClick={() => onBatchDownloadSeasons(selectedSeasons)}
              >
                {batchDownloading ? t("正在加入队列…") : t("下载所选 {0} 季全集", [selectedSeasons.length])}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
