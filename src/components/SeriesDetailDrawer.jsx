import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t, tc as rawTc, translateMetric, useLanguage, getLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import useDialogKeyboard from './useDialogKeyboard';
import useMediaSources from './useMediaSources';
import { mediaSourceLabel } from './mediaSourcesModel.mjs';
import { Film, RefreshCw, Download, Play, Check, X } from './icons';
import { isSubmitKey, parseEpisodeRange } from './episodeRange';
import SeriesQuickActions from './SeriesQuickActions';
import Synopsis from './SynopsisTranslation';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);
import {
  formatRatingText,
  formatRatingCountText,
  formatHeatText,
  formatFavoriteText,
  formatPlayCountText,
  mergeSeriesMetrics,
} from './seriesMetrics.mjs';
import './Browse.css';

function formatScheduleText(detail) {
  if (!detail) return '';
  if (detail.schedule_text) return tc(t(detail.schedule_text));
  if (detail.note) return tc(t(detail.note));
  const ts = Number(detail.schedule_publish_time || detail.publishAt) || 0;
  if (ts > 0) {
    const date = new Date(ts < 1e12 ? ts * 1000 : ts);
    if (!Number.isNaN(date.getTime())) {
      return t('预计上线：{0}', [date.toLocaleDateString(getLanguage())]);
    }
  }
  return '';
}

export default function SeriesDetailDrawer({
  series = null,
  onClose,
  onNavigate,
  onToast,
  onDownloaded,
  onPublicDetails,
}) {
  useLanguage();
  const downloadSuiteEnabled = useModuleEnabled('download_suite');
  const mobile = window.electronAPI?.platform === 'android';
  const { sources: mediaSources } = useMediaSources();
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [rangeInput, setRangeInput] = useState('');
  const [rangeError, setRangeError] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(new Set());
  const [selectingDownloads, setSelectingDownloads] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const requestIdRef = useRef(0);

  const onPublicDetailsRef = useRef(onPublicDetails);
  onPublicDetailsRef.current = onPublicDetails;
  const open = Boolean(series?.series_id);
  const handleClose = useCallback(() => {
    requestIdRef.current++;
    setDetail(null);
    setLoading(false);
    setLoadError('');
    setActionNotice('');
    onClose?.();
  }, [onClose]);

  useDialogKeyboard(open, handleClose, '.browse-drawer');

  useEffect(() => {
    if (!series?.series_id) {
      requestIdRef.current++;
      setDetail(null);
      setLoading(false);
      setLoadError('');
      setActionNotice('');
      return;
    }
    const request = ++requestIdRef.current;
    const seriesId = String(series.series_id);
    const fallbackCover = series.cover || '';
    const fallbackTitle = series.series_title || series.title || `剧集 ${seriesId}`;
    const fallbackDescription = [series.description, series.intro, series.series_intro]
      .find(v => typeof v === 'string' && v.trim())?.trim() || '';
    const isMarkedUpcoming = series.upcoming === true || series.online === false;

    setLoading(true);
    setDetail(null);
    setLoadError('');
    setRangeInput('');
    setRangeError('');
    setSelectedIdx(new Set());
    setSelectingDownloads(false);
    setActionNotice('');

    (async () => {
      const fetchPublicMetrics = () => {
        if (!/^\d{6,30}$/.test(seriesId) || typeof window.electronAPI?.getPublicDetails !== 'function') return;
        window.electronAPI.getPublicDetails(seriesId).then((pub) => {
          if (request !== requestIdRef.current || !pub?.success) return;
          setDetail(prev => (prev && String(prev.series_id) === seriesId ? mergeSeriesMetrics(prev, pub) : prev));
          onPublicDetailsRef.current?.(seriesId, pub);
        }).catch(() => {});
      };
      try {
        if (isMarkedUpcoming) {
          if (request !== requestIdRef.current) return;
          setDetail(mergeSeriesMetrics(series, {
            series_id: seriesId,
            series_title: fallbackTitle,
            cover: fallbackCover,
            description: fallbackDescription,
            total: 0,
            completedCount: 0,
            episodes: [],
            upcoming: true,
            schedule_text: series.schedule_text || series.note || '',
            schedule_publish_time: series.schedule_publish_time || series.publishAt || 0,
          }));
          setLoading(false);
          fetchPublicMetrics();
          return;
        }
        const res = await window.electronAPI.searchResolve(seriesId, { contentType: series.content_type });
        if (request !== requestIdRef.current) return;
        if (!res?.success || !res.data) {
          setDetail(mergeSeriesMetrics(series, {
            series_id: seriesId,
            series_title: fallbackTitle,
            cover: fallbackCover,
            description: fallbackDescription,
            total: 0,
            completedCount: 0,
            episodes: [],
            upcoming: true,
            schedule_text: series.schedule_text || series.note || '',
            schedule_publish_time: series.schedule_publish_time || series.publishAt || 0,
          }));
          setLoadError(res?.error || '');
          fetchPublicMetrics();
          return;
        }
        const data = res.data;
        const epRes = await window.electronAPI.getSeriesEpisodes?.(seriesId);
        if (request !== requestIdRef.current) return;
        const statusMap = {};
        if (epRes?.success && Array.isArray(epRes.data?.episodes)) {
          for (const ep of epRes.data.episodes) statusMap[ep.vid_index] = ep;
        }
        const rawEps = Array.isArray(data.episodes) ? data.episodes : [];
        const episodes = rawEps.map((ep) => ({
          ...ep,
          status: statusMap[ep.vid_index] ? statusMap[ep.vid_index].status : 'missing',
          progress: statusMap[ep.vid_index] ? statusMap[ep.vid_index].progress : 0,
          fileUrl: statusMap[ep.vid_index] ? statusMap[ep.vid_index].fileUrl : null,
        }));
        const total = Number(data.total) || episodes.length;
        setDetail(mergeSeriesMetrics(series, {
          ...data,
          series_id: seriesId,
          series_title: data.series_title || fallbackTitle,
          cover: data.cover || fallbackCover,
          description: [data.description, data.intro, data.series_intro, fallbackDescription]
            .find(v => typeof v === 'string' && v.trim())?.trim() || '',
          episodes,
          total,
          completedCount: episodes.filter(e => e.status === 'completed').length,
          upcoming: total === 0 || episodes.length === 0,
        }));
        setSelectedIdx(new Set(episodes.filter(e => e.status !== 'completed' && !e.locked && !e.account_locked).map(e => e.vid_index)));
        fetchPublicMetrics();
      } catch (error) {
        if (request !== requestIdRef.current) return;
        setDetail(mergeSeriesMetrics(series, {
          series_id: seriesId,
          series_title: fallbackTitle,
          cover: fallbackCover,
          description: fallbackDescription,
          total: 0,
          completedCount: 0,
          episodes: [],
          upcoming: true,
        }));
        setLoadError(error?.message || '拉取剧集详情失败');
        fetchPublicMetrics();
      } finally {
        if (request === requestIdRef.current) setLoading(false);
      }
    })();
  }, [series]);

  if (!open) return null;

  const isUpcoming = Boolean(detail && (detail.upcoming || detail.total === 0 || !detail.episodes?.length));
  const scheduleText = formatScheduleText(detail);

  const toggleIdx = (idx) => {
    if (!detail?.episodes.some((ep) => ep.vid_index === idx && !ep.locked)) return;
    setSelectedIdx((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const applyRange = (expr, skipAccountLocked = false) => {
    if (!detail) return;
    try {
      const nums = parseEpisodeRange(expr, detail.episodes.length);
      setSelectedIdx(new Set(detail.episodes.filter((e) => !e.locked && (!skipAccountLocked || !e.account_locked) && nums.has(e.vid_index)).map((e) => e.vid_index)));
      setRangeError('');
    } catch (error) {
      setRangeError(error.message);
    }
  };

  const playNow = async (vidIndex) => {
    if (!detail) return;
    const first = detail.episodes.find((e) => !e.locked && (typeof vidIndex !== 'number' || e.vid_index === vidIndex));
    if (!first) {
      const msg = t('该剧暂未开放可播放集数');
      setActionNotice(msg);
      onToast?.(msg, 'error');
      return;
    }
    try {
      const payload = typeof vidIndex === 'number'
        ? { seriesId: detail.series_id, vidIndex: first.vid_index }
        : { seriesId: detail.series_id, resume: true };
      const res = await window.electronAPI.playSeries(payload);
      if (res?.success) handleClose();
      else {
        const msg = res?.error || t('打开播放器失败，请重试');
        setActionNotice(msg);
        onToast?.(msg, 'error');
      }
    } catch (e) {
      const msg = '打开播放器失败: ' + e.message;
      setActionNotice(msg);
      onToast?.(msg, 'error');
    }
  };

  const downloadSelected = async () => {
    if (!detail || selectedIdx.size === 0 || submitting) return;
    setSubmitting(true);
    try {
      const picked = detail.episodes.filter(e => selectedIdx.has(e.vid_index) && !e.locked);
      const res = await window.electronAPI.hongguoDownloadBatch({
        seriesId: detail.series_id,
        seriesTitle: detail.series_title,
        episodes: picked,
      });
      if (res?.success) {
        onToast?.(`已加入下载队列：${res.count ?? picked.length} 集`, 'success');
        onDownloaded?.(detail.series_id);
        handleClose();
        onNavigate?.('manager');
      } else {
        const msg = res?.error || '提交下载失败';
        setActionNotice(msg);
        onToast?.(msg, 'error');
      }
    } catch (e) {
      const msg = '提交失败: ' + e.message;
      setActionNotice(msg);
      onToast?.(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleActionFeedback = (text, type) => {
    setActionNotice(text);
    onToast?.(text, type);
  };

  return (
    <div className="browse-drawer-mask" onClick={handleClose}>
      <div className="browse-drawer" role="dialog" aria-modal="true" aria-label={t("剧集详情")} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="browse-drawer-head">
          <div className="browse-drawer-title">
            <Film size={18} />
            <span>{detail ? `《${tc(detail.series_title)}》` : series?.series_title ? `《${tc(series.series_title)}》` : t("加载中…")}</span>
            {isUpcoming && <span className="badge-preview">{t("预告")}</span>}
          </div>
          <button className="icon-btn" onClick={handleClose} title={t("关闭")}>
            <X size={16} />
          </button>
        </div>

        {loading && (
          <div className="browse-loading">
            <RefreshCw size={18} className="spin" />
            <span>{t("正在拉取全集…")}</span>
          </div>
        )}

        {detail && (
          <>
            <div className="browse-drawer-body">
              <div className="browse-drawer-info">
                {detail.cover && (
                  <img
                    key={detail.cover}
                    src={detail.cover}
                    alt=""
                    className="browse-drawer-cover"
                    referrerPolicy="no-referrer"
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                  />
                )}
                <div className="browse-drawer-meta">
                  <div className="browse-drawer-count">
                    {t(mediaSourceLabel(detail.series_id, mediaSources))}
                    {isUpcoming
                      ? <> · {t("待上线预告")}{scheduleText ? ` · ${scheduleText}` : ''}</>
                      : <>{t(" · 共 ")}{t(detail.total)}{t(" 集 · 已下载 ")}<b>{t(detail.completedCount)}</b>{t(" 集")}</>}
                  </div>
                  {(formatRatingText(detail.rating) || formatHeatText(detail) || formatFavoriteText(detail.favorite_count) || formatPlayCountText(detail.play_count) || detail.reservation_text) && (
                    <div className="series-metrics-bar">
                      {formatRatingText(detail.rating) && (
                        <span className="series-metric-rating">
                          <strong>★ {translateMetric(formatRatingText(detail.rating))}</strong>
                          {formatRatingCountText(detail.rating_count) && <small>{translateMetric(formatRatingCountText(detail.rating_count))}</small>}
                        </span>
                      )}
                      {formatHeatText(detail) && <span className="series-metric-item series-metric-heat">🔥 {translateMetric(formatHeatText(detail))}</span>}
                      {formatFavoriteText(detail.favorite_count) && <span className="series-metric-item">{translateMetric(formatFavoriteText(detail.favorite_count))}</span>}
                      {formatPlayCountText(detail.play_count) && <span className="series-metric-item">{translateMetric(formatPlayCountText(detail.play_count))}</span>}
                      {detail.reservation_text && <span className="series-metric-item">{translateMetric(detail.reservation_text)}</span>}
                    </div>
                  )}
                  {Array.isArray(detail.tags) && detail.tags.length > 0 && (
                    <div className="series-metric-tags">
                      {detail.tags.slice(0, 8).map(tag => <span key={tag} className="series-metric-tag">{translateMetric(tag)}</span>)}
                    </div>
                  )}
                  <SeriesQuickActions
                    seriesId={detail.series_id}
                    title={detail.series_title}
                    cover={detail.cover}
                    upcoming={isUpcoming}
                    showLocalFavorite
                    showAccountFollow
                    showAccountReserve={isUpcoming}
                    className="browse-drawer-quick-actions"
                    onFeedback={handleActionFeedback}
                  />
                  {actionNotice && <div className="browse-drawer-sub" role="status">{actionNotice}</div>}
                  {loadError && isUpcoming && (
                    <div className="browse-drawer-sub">{t("该剧尚未上线或暂无公开分集，可先收藏、追更或预约。")}</div>
                  )}
                  {detail.description && (
                    <Synopsis className="browse-drawer-desc" text={detail.description} />
                  )}
                  {detail.web_accessible_episodes != null && detail.web_accessible_episodes < detail.total && (
                    <div className="browse-drawer-sub">{t("网页源提供前 ")}{t(detail.web_accessible_episodes)}{t(" 集，后续集数自动尝试 App 片源。")}</div>
                  )}
                  {detail.episodes.some((ep) => ep.locked) && (
                    <div className="browse-drawer-sub">{t("标记“锁定”的集数需在来源平台解锁，本应用不提供解锁。")}</div>
                  )}
                  {/^(reelshort|dramabox):/.test(String(detail.series_id || '')) && (
                    <div className="browse-drawer-sub builtin-source-risk-inline" role="note">{t("风险提示：如已登录个人会员账号，请仅按正常观看需求使用，切勿拼命下载或批量抓取付费视频，高频请求极易触发平台风控导致封号，请勿滥用。")}</div>
                  )}
                  {!isUpcoming && (!mobile || selectingDownloads) && (
                    <>
                      <div className="browse-drawer-sub">{t("选中 ")}{t(selectedIdx.size)}{t(" 集待下载")}</div>
                      <div className="browse-range-row">
                        <input
                          type="text"
                          className="input-field"
                          aria-label={t("选择集数范围")}
                          placeholder={t("区间，如 1-50 或 1,3,5")}
                          value={rangeInput}
                          onChange={(e) => { setRangeInput(e.target.value); setRangeError(''); }}
                          onKeyDown={(e) => isSubmitKey(e) && applyRange(rangeInput)}
                        />
                        <button className="btn btn-outline btn-sm" onClick={() => applyRange(rangeInput)}>{t("应用")}</button>
                      </div>
                      {rangeError && <p className="alert alert-error" role="alert">{t(rangeError)}</p>}
                      <div className="preset-row mt8">
                        <button className="btn-chip" onClick={() => applyRange(`1-${Math.min(10, detail.total)}`, true)}>{t("前10集")}</button>
                        <button className="btn-chip" onClick={() => applyRange(`1-${Math.min(30, detail.total)}`, true)}>{t("前30集")}</button>
                        <button className="btn-chip" onClick={() => applyRange(`${Math.max(1, detail.total - 29)}-${detail.total}`, true)}>{t("后30集")}</button>
                        <button className="btn-chip" onClick={() => setSelectedIdx(new Set(detail.episodes.filter((e) => !e.locked && !e.account_locked).map((e) => e.vid_index)))}>{t("全选")}</button>
                        <button className="btn-chip" onClick={() => setSelectedIdx(new Set())}>{t("清空")}</button>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {!isUpcoming && mobile && (
                <p className="browse-drawer-sub">{t(selectingDownloads ? '点选需要下载的集数' : '点选集数直接播放，已下载视频优先从本机播放')}</p>
              )}

              {!isUpcoming && (
                <div className="browse-eps">
                  {detail.episodes.map((ep) => (
                    <button
                      disabled={ep.locked === true}
                      aria-pressed={(!mobile || selectingDownloads) && selectedIdx.has(ep.vid_index)}
                      key={ep.vid_index}
                      className={`ep-chip ep-${ep.status} ${(!mobile || selectingDownloads) && selectedIdx.has(ep.vid_index) ? 'ep-picked' : ''}`}
                      onClick={() => (mobile && !selectingDownloads ? playNow(ep.vid_index) : toggleIdx(ep.vid_index))}
                      title={ep.locked ? t('需在来源平台解锁') : ep.title ? tc(ep.title) : t(`第 ${ep.vid_index} 集`)}
                    >
                      <span className="ep-num">{t(ep.vid_index)}</span>
                      {ep.locked && <span className="ep-lock-label">{t("锁定")}</span>}
                      {ep.status === 'completed' && <Check size={11} className="ep-badge" />}
                      {(!mobile || selectingDownloads) && selectedIdx.has(ep.vid_index) && <span className="ep-pick-dot" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="browse-drawer-foot">
              <button
                className={`btn ${mobile && !selectingDownloads ? 'btn-primary' : 'btn-outline'}`}
                disabled={isUpcoming || !detail.episodes.some((ep) => !ep.locked)}
                onClick={mobile && selectingDownloads ? () => setSelectingDownloads(false) : () => playNow()}
              >
                <Play size={15} />
                {t(mobile && selectingDownloads ? '返回播放' : '立即播放')}
              </button>
              <div className="browse-foot-right">
                {!isUpcoming && downloadSuiteEnabled && (
                  <button
                    className={`btn ${mobile && !selectingDownloads ? 'btn-outline' : 'btn-primary'}`}
                    disabled={submitting || ((!mobile || selectingDownloads) && selectedIdx.size === 0)}
                    onClick={mobile && !selectingDownloads ? () => { setSelectedIdx(new Set()); setSelectingDownloads(true); } : downloadSelected}
                  >
                    <Download size={15} />
                    {t(mobile && !selectingDownloads ? '选集下载' : `下载选中 (${selectedIdx.size})`)}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
