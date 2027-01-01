import { t, tc as rawTc, matchesDramaQuery as rawMatchesDramaQuery, translateMetric, useLanguage, getLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
const matchesDramaQuery = (text, q) => (
  typeof rawMatchesDramaQuery === 'function'
    ? rawMatchesDramaQuery(text, q)
    : String(text || '').toLowerCase().includes(String(q || '').trim().toLowerCase())
);
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Play, RefreshCw, Clock, Search, X } from './icons';
import './WatchHistory.css';
import { groupHistory, historyGroupSuggestions } from './historyGroups.mjs';
import SeriesDetailDrawer from './SeriesDetailDrawer';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);
import { formatRatingText, formatHeatText, formatFavoriteText, formatPlayCountText } from './seriesMetrics.mjs';

const PREFERENCES_KEY = 'hongguo:watch-history-preferences';

export default function WatchHistory({ active = true, onNavigate }) {
  useLanguage();
  const discoverEnabled = useModuleEnabled('discover_browse');
  const accountEnabled = useModuleEnabled('hongguo_account');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [checkingRows, setCheckingRows] = useState(() => new Set());
  const [opening, setOpening] = useState('');
  const [removing, setRemoving] = useState('');
  const [detailSeries, setDetailSeries] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [expanded, setExpanded] = useState({});
  const [failedCovers, setFailedCovers] = useState({});
  const [decisions, setDecisions] = useState(() => {
    try { const value = JSON.parse(localStorage.getItem('hongguo:history-groups')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
  });
  const decide = (id, target) => {
    const next = { ...decisions };
    if (target === null) {
      const remaining = groupHistory(rows, decisions).find(items => items.some(row => row.series_id === id))?.filter(row => row.series_id !== id) || [];
      // Keep the new anchor manual so its automatic family cannot absorb other rows.
      for (const row of remaining) if (next[row.series_id] === id) next[row.series_id] = remaining[0].series_id;
    }
    if (target === undefined) delete next[id]; else next[id] = target;
    try { localStorage.setItem('hongguo:history-groups', JSON.stringify(next)); setDecisions(next); }
    catch { setError('分组未能保存，请检查本地存储后重试'); }
  };
  const [filter, setFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [preferences, setPreferences] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(PREFERENCES_KEY));
      return {
        scope: ['all', 'latest', 'unfinished', 'skip-completed-low'].includes(saved?.scope) ? saved.scope : 'all',
        hideLowSeasons: saved?.hideLowSeasons === true,
      };
    } catch { return { scope: 'all', hideLowSeasons: false }; }
  });
  const { scope, hideLowSeasons } = preferences;
  const [progress, setProgress] = useState(null);
  const request = useRef(0);
  const openingRef = useRef(false);
  const openingRequest = useRef(0);
  const mountedRef = useRef(true);
  const checkingRef = useRef(false);
  const checkingRowsRef = useRef(null);
  if (!checkingRowsRef.current) checkingRowsRef.current = new Set();
  const batchEpochRef = useRef(0);
  const memo = (fn, deps) => (typeof useMemo === 'function' ? useMemo(fn, deps) : fn());
  const groups = memo(() => groupHistory(rows, decisions), [rows, decisions]);
  const groupById = memo(() => new Map(groups.flatMap(items => items.map(row => [row.series_id, items]))), [groups]);
  const suggestionsByGroup = memo(() => new Map(groups.map(items => [items, historyGroupSuggestions(items)])), [groups]);
  const listedGroups = memo(
    () => groups.map(items => hideLowSeasons && !expanded[items[0].series_id] ? items.slice(0, 1) : items),
    [groups, hideLowSeasons, expanded],
  );
  const watchedIds = memo(() => new Set(rows.map(row => row.series_id)), [rows]);
  const isPendingRow = row => {
    if (row.unreadEpisodes > 0) return true;
    const group = groupById.get(row.series_id);
    if (!group || group[0].series_id !== row.series_id) return false;
    const suggestions = suggestionsByGroup.get(group);
    return !!suggestions?.sequels?.some(sequel => sequel.upcoming !== true && !watchedIds.has(sequel.series_id));
  };
  const trimmedQuery = String(searchQuery || '').trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const matchesSearch = row => {
    if (!trimmedQuery) return true;
    if (matchesDramaQuery(row.series_title || '', trimmedQuery)) return true;
    const group = groupById.get(row.series_id);
    if (group && group[0].series_id === row.series_id) {
      const suggestions = suggestionsByGroup.get(group);
      if (suggestions?.sequels?.some(item => matchesDramaQuery(item.series_title || '', trimmedQuery))) return true;
      if (suggestions?.upcomingSequels?.some(item => matchesDramaQuery(item.series_title || '', trimmedQuery))) return true;
      if (suggestions?.similarSeries?.some(item => matchesDramaQuery(item.series_title || '', trimmedQuery))) return true;
    }
    return false;
  };
  const listedRows = memo(() => listedGroups.flat(), [listedGroups]);
  const completedCount = memo(() => listedRows.filter(row => row.completed === true).length, [listedRows]);
  const pendingCount = memo(() => listedRows.filter(isPendingRow).length, [listedRows, groupById, suggestionsByGroup, watchedIds]);
  const visibleRows = memo(() => listedGroups.map(items => items
    .filter(row => {
      if (filter === 'unfinished' && row.completed === true) return false;
      if (filter === 'completed' && row.completed !== true) return false;
      if (filter === 'pending' && !isPendingRow(row)) return false;
      return matchesSearch(row);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt))
    .filter(items => items.length).sort((a, b) => b[0].updatedAt - a[0].updatedAt).flat(), [listedGroups, filter, trimmedQuery, groupById, suggestionsByGroup, watchedIds]);

  const savePreferences = next => {
    setPreferences(next);
    try { window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next)); }
    catch { setStatus('本次选择已生效，但未能保存；重启后可能恢复默认。'); }
  };

  const load = async () => {
    const version = ++request.current;
    try {
      const result = await window.electronAPI.getWatchHistory();
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '观看记录加载失败');
      setRows(result.results || []);
      setError('');
    } catch (failure) {
      if (version === request.current) setError(failure.message || '观看记录加载失败，请重试');
    } finally { if (version === request.current) setLoading(false); }
  };

  useLayoutEffect(() => {
    setOpening(''); openingRef.current = false;
    return () => { openingRequest.current++; openingRef.current = false; };
  }, [active]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    if (active) load();
    return () => { request.current++; };
  }, [active]);
  useEffect(() => window.electronAPI.onWatchHistoryUpdated?.(() => { if (active) load(); }), [active]);
  useEffect(() => window.electronAPI.onWatchHistoryProgress?.(data => { if (active) setProgress(data); }), [active]);

  const checkUpdates = async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    batchEpochRef.current += 1;
    setChecking(true); setStatus(''); setError(''); setProgress(null);
    try {
      const result = await window.electronAPI.refreshWatchHistory({ scope });
      if (!mountedRef.current) return;
      if (!result?.success) throw new Error(result?.error || '检查失败，请重试');
      await load();
      if (!mountedRef.current) return;
      setStatus(`已检查 ${result.checked} 部${result.failed ? `，${result.failed} 部未完成，可稍后重试` : ''}${result.remaining ? `；本次预算内还有 ${result.remaining} 部，点击继续检查` : ''}`);
    } catch (failure) {
      if (mountedRef.current) setError(failure.message || '检查失败，请重试');
    }
    finally {
      checkingRef.current = false;
      if (mountedRef.current) { setChecking(false); setProgress(null); }
    }
  };

  const checkRow = async (row) => {
    if (checkingRef.current || checking || checkingRowsRef.current.has(row.series_id) || checkingRows.has(row.series_id)) return;
    const epoch = batchEpochRef.current;
    checkingRowsRef.current.add(row.series_id);
    setCheckingRows(current => new Set(current).add(row.series_id)); setStatus(''); setError('');
    try {
      const result = await window.electronAPI.checkWatchHistoryItem(row.series_id);
      if (!mountedRef.current) return;
      if (!result?.success) throw new Error(result?.error || '检查失败，请重试');
      await load();
      if (!mountedRef.current) return;
      if (!checkingRef.current && epoch === batchEpochRef.current) {
        const displayTitle = tc(row.series_title);
        setStatus(result.error
          ? `《${displayTitle}》分集已检查；续作检查未完成：${result.error}`
          : `《${displayTitle}》${result.checked ? '已检测完成' : '没有可更新的记录'}。`);
      }
    } catch (failure) {
      if (mountedRef.current) {
        await load();
        if (mountedRef.current && !checkingRef.current && epoch === batchEpochRef.current) {
          setError(failure.message || '检查失败，请重试');
        }
      }
    }
    finally {
      checkingRowsRef.current.delete(row.series_id);
      if (mountedRef.current) {
        setCheckingRows(current => { const next = new Set(current); next.delete(row.series_id); return next; });
      }
    }
  };

  const remove = async (row) => {
    setRemoving(row.series_id); setError(''); setStatus('');
    try {
      let deleteCloud = false;
      const isHongguoId = /^\d{6,30}$/.test(String(row.series_id || ''));
      if (accountEnabled && isHongguoId && typeof window.confirm === 'function'
        && typeof window.electronAPI?.getAccountStatus === 'function'
        && typeof window.electronAPI?.getAccountHistory === 'function'
        && typeof window.electronAPI?.deleteAccountHistory === 'function') {
        try {
          const accountStatus = await window.electronAPI.getAccountStatus();
          if (accountStatus?.success && accountStatus.signedIn) {
            const cloudHistory = await window.electronAPI.getAccountHistory({ refresh: false });
            const hasCloud = Array.isArray(cloudHistory?.results)
              && cloudHistory.results.some(item => String(item.series_id) === String(row.series_id));
            if (hasCloud) {
              deleteCloud = window.confirm(
                t('《{0}》在红果账号云端也有观看记录，是否同时删除云端记录？（点“取消”仅移除本机记录）', [tc(row.series_title)]),
              );
            }
          }
        } catch {}
      }
      const result = await window.electronAPI.removeWatchHistory(row.series_id);
      if (!result?.success) throw new Error(result?.error || '移除失败，请重试');
      setRows(current => current.filter(item => item.series_id !== row.series_id));
      const displayTitle = tc(row.series_title);
      if (deleteCloud) {
        try {
          const cloudRes = await window.electronAPI.deleteAccountHistory([row.series_id]);
          if (cloudRes?.success) {
            setStatus(t('已移除《{0}》的本机与红果云端观看记录，视频文件不受影响。', [displayTitle]));
          } else {
            setStatus(t('已移除《{0}》的本机观看记录；云端记录未确认删除：{1}', [displayTitle, cloudRes?.error || t('请稍后在红果账号页重试')]));
          }
        } catch (cloudFailure) {
          setStatus(t('已移除《{0}》的本机观看记录；云端记录删除失败：{1}', [displayTitle, cloudFailure?.message || t('请稍后在红果账号页重试')]));
        }
      } else {
        setStatus(`已移除《${displayTitle}》的观看记录，视频文件不受影响。`);
      }
      void load();
    } catch (failure) { setError(failure.message || '移除失败，请重试'); }
    finally { setRemoving(''); }
  };

  const resume = async (row, sequel = null) => {
    if (!active || openingRef.current) return;
    const version = ++openingRequest.current;
    openingRef.current = true;
    setOpening(row.series_id); setError('');
    try {
      if (sequel) {
        let result = await window.electronAPI.playSeries({ seriesId: sequel.series_id, vidIndex: 1 });
        if (!result?.success && version !== openingRequest.current) return;
        if (!result?.success && result?.code === 'SERIES_NOT_FOUND') {
          const detail = await window.electronAPI.searchResolve(sequel.series_id);
          if (version !== openingRequest.current) return;
          if (!detail?.success) throw new Error(detail?.error || '续作详情暂不可用');
          const episode = detail.data?.episodes?.find(item => !item.locked);
          if (!episode) throw new Error('续作暂时没有可播放的分集');
          result = await window.electronAPI.playSeries({ seriesId: sequel.series_id, vidIndex: episode.vid_index });
        }
        if (!result?.success) throw new Error(result?.error || '打开播放器失败');
      } else {
        const result = await window.electronAPI.playSeries({ seriesId: row.series_id, vidIndex: row.vid_index, resume: true });
        if (!result?.success) throw new Error(result?.error || '打开播放器失败');
      }
      // An unconfirmed title match must not clear the original show's update markers.
      if (sequel && row.similarSeries?.some(item => item.series_id === sequel.series_id)) return;
      const group = groupById.get(row.series_id) || [row];
      const acknowledgedRows = sequel || visibleRows.find(item => groupById.get(item.series_id) === group) === row
        ? group.filter(item => item === row || item.sequels?.some(candidate => !sequel || candidate.series_id === sequel.series_id))
        : [row];
      for (const target of acknowledgedRows) {
        const resumedOriginal = !sequel && target === row;
        const snapshot = { total: resumedOriginal ? row.total : 0, sequelIds: sequel ? [sequel.series_id] : (target.sequels || []).map(item => item.series_id) };
        const acknowledged = await window.electronAPI.acknowledgeWatchUpdates(target.series_id, snapshot);
        if (!acknowledged?.success) throw new Error(acknowledged?.error || '更新标记保存失败');
        if (version === openingRequest.current) setRows(current => current.map(item => {
          if (item.series_id !== target.series_id) return item;
          const unreadEpisodes = resumedOriginal ? 0 : item.unreadEpisodes || 0;
          const unreadSequelIds = (item.unreadSequelIds || []).filter(id => !snapshot.sequelIds.includes(id));
          return { ...item, hasUpdates: unreadEpisodes > 0 || unreadSequelIds.length > 0, unreadEpisodes, unreadSequelIds };
        }));
      }
    } catch (failure) { if (version === openingRequest.current) setError(failure.message || '打开失败，请重试'); }
    finally { if (version === openingRequest.current) { setOpening(''); openingRef.current = false; } }
  };

  const emptyTitle = normalizedQuery
    ? '没有找到匹配的观看记录'
    : filter === 'pending'
      ? '暂无待观看的续作或新集'
      : hideLowSeasons
        ? filter === 'completed' ? '最高季里没有已看完的短剧' : '最高季里没有未看完的短剧'
        : filter === 'completed' ? '还没有已看完的短剧' : '没有未看完的短剧';

  return <section className="history-container" aria-labelledby="history-title">
    <div className="history-header">
      <div><h1 id="history-title">{t("观看记录")}</h1><p>{t("继续上次的故事。记录仅保存在这台电脑。")}</p></div>
      <div className="history-tools">
        <select className="history-scope" value={scope} onChange={event => savePreferences({ ...preferences, scope: event.target.value })} disabled={checking || loading} aria-label={t("批量检测范围")}>
          <option value="all">{t("全部记录")}</option>
          <option value="latest">{t("仅最高季")}</option>
          <option value="unfinished">{t("仅未看完")}</option>
          <option value="skip-completed-low">{t("排除已看完低季")}</option>
        </select>
        <button className="btn btn-outline" onClick={checkUpdates} disabled={checking || loading || !rows.length}>
          <RefreshCw size={15} className={checking ? 'spin' : ''} />{t(checking ? '正在检查更新…' : '检查更新')}
        </button>
      </div>
    </div>
    <p className="history-hint">{t("运行期间自动检查新集；同一部剧的多个季会共用一次续作搜索，已看完的低季每 24 小时检测一次。不同剧号的新一季标为“疑似续作”。批量检测范围只决定本次检查哪些记录，不会隐藏记录或清除已有红点。同组续作和疑似同剧汇总到组头，子级红点仅表示新增分集。可在设置中关闭检测或开启系统通知。")}</p>
    <div className="history-filter-bar">
      <div className="history-filter" role="group" aria-label={t("观看进度筛选")}>
        {[
          ['all', '全部', listedRows.length],
          ['unfinished', '未看完', listedRows.length - completedCount],
          ['completed', '已看完', completedCount],
          ['pending', '待观看', pendingCount],
        ].map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} disabled={loading} onClick={() => setFilter(value)}>{t(label)} {t(count)}</button>)}
      </div>
      <div className="history-filter-right">
        <label className="history-display-option" title={t("只调整当前列表；批量检测范围不变，也不会删除记录")}>
          <input type="checkbox" checked={hideLowSeasons} disabled={loading} onChange={event => savePreferences({ ...preferences, hideLowSeasons: event.target.checked })} />
          <span>{t("折叠同剧低季")}</span>
        </label>
        <div className="history-search">
          <Search size={14} className="history-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="history-search-input"
            value={searchQuery}
            disabled={loading}
            onChange={event => setSearchQuery(event.target.value)}
            placeholder={t("搜索剧名或续作…")}
            aria-label={t("搜索观看记录")}
          />
          {searchQuery && (
            <button
              type="button"
              className="history-search-clear"
              aria-label={t("清空搜索")}
              onClick={() => setSearchQuery('')}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
    </div>
    <p className="history-hint">{t("按最近观看时间排序，检查更新不改变观看顺序。同组提醒汇总到首个可见记录。")}{t("按当前最后一集的片尾进度判断；隐藏低季后，计数仅代表列表中的季，旧记录可能显示未看完。")}</p>
    {error && <div className="history-error" role="alert"><span>{t(error)}</span><button className="btn btn-outline btn-sm" onClick={load}>{t("重新加载")}</button></div>}
    {status && <p className="history-hint" role="status">{t(status)}</p>}
    {checking && progress?.total > 0 && <p className="history-hint" role="status">{t("正在检查 ")}{t((progress.checked || 0) + (progress.failed || 0) + (progress.skipped || 0))} / {t(progress.total)}{progress.current ? `：${tc(progress.current)}` : ''}
    </p>}
    {t(loading ? <p role="status">{t("正在读取观看记录…")}</p> : !rows.length ? <div className="history-empty">
      <Clock size={30} /><h2>{t("还没有观看记录")}</h2><p>{t("真正开始播放后，短剧和进度会出现在这里。")}</p>
      {discoverEnabled && <button className="btn btn-primary" onClick={() => onNavigate?.('browse')}>{t("去发现短剧")}</button>}
    </div> : !visibleRows.length ? <div className="history-empty" role="status">
      <Clock size={30} /><h2>{t(emptyTitle)}</h2>
      {normalizedQuery
        ? <button type="button" className="btn btn-outline" onClick={() => setSearchQuery('')}>{t("清空搜索")}</button>
        : <button type="button" className="btn btn-outline" onClick={() => setFilter('all')}>{t("查看全部")}</button>}
    </div> : <ul className="history-list">{visibleRows.map(row => {
      const group = groupById.get(row.series_id);
      const groupHeadId = group[0].series_id;
      const isHead = visibleRows.find(item => groupById.get(item.series_id) === group) === row;
      const { sequels, upcomingSequels = [], similarSeries: similar, hasUnreadSequels } = suggestionsByGroup.get(group);
      const hasUpdates = row.unreadEpisodes > 0 || (isHead && hasUnreadSequels);
      const progressPct = row.completed
        ? 100
        : (row.total > 0 ? Math.min(100, Math.max(0, Math.round(((Number(row.vid_index) || 0) / row.total) * 100))) : 0);
      return <li className={`history-row ${!isHead ? 'history-child' : ''}`} key={row.series_id}>
      <div className="history-main">
      <button className="history-resume" onClick={() => resume(row)} disabled={!active || !!opening || !!removing} aria-label={t(`继续观看 ${row.series_title} 第${row.vid_index}集${hasUpdates ? `，有更新${row.unreadEpisodes ? `，新增${row.unreadEpisodes}集` : '，发现疑似续作'}` : ''}`)}>
        {row.cover && !failedCovers[row.series_id] ? <img className="history-cover" src={row.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedCovers(prev => prev[row.series_id] ? prev : { ...prev, [row.series_id]: true })} /> : <span className="history-cover history-cover-empty"><Play size={20} /></span>}
        <span className="history-copy">
          <span className="history-name" title={tc(row.series_title)}>{hasUpdates && <span className="history-dot" role="img" aria-label={t("有更新")} />}{tc(row.series_title)}</span>
          <span className="history-progress">{t("看到第 ")}{t(row.vid_index)}{t(" 集 / 共 ")}{t(row.total)}{t(" 集 · ")}{t(Math.floor((row.currentTime || 0) / 60))}:{t(String(Math.floor((row.currentTime || 0) % 60)).padStart(2, '0'))}</span>
          {row.total > 0 && (
            <span className={`history-progress-bar${row.completed ? ' is-completed' : ''}`} aria-hidden="true">
              <span className="history-progress-fill" style={{ width: `${progressPct}%` }} />
            </span>
          )}
          {(formatRatingText(row.rating) || formatHeatText(row) || formatFavoriteText(row.favorite_count) || formatPlayCountText(row.play_count)) && (
            <span className="history-metrics">{[
              formatRatingText(row.rating) ? `★ ${translateMetric(formatRatingText(row.rating))}` : '',
              formatHeatText(row) ? translateMetric(formatHeatText(row)) : '',
              formatFavoriteText(row.favorite_count) ? translateMetric(formatFavoriteText(row.favorite_count)) : '',
              formatPlayCountText(row.play_count) ? translateMetric(formatPlayCountText(row.play_count)) : '',
            ].filter(Boolean).join(' · ')}</span>
          )}
          <span className="history-time">{t("最近观看 ")}{t(new Date(row.updatedAt).toLocaleString(getLanguage(), { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }))}{row.completed && <span className="history-completed">{t(" · 已看完")}</span>}</span>
          <span className="history-badges">
            {t(decisions[row.series_id] === null ? <span className="history-group-state">{t("独立显示 · 手动")}</span> : group.length > 1 && group.some(item => Object.hasOwn(decisions, item.series_id)) && <span className="history-group-state">{t("手动分组")}</span>)}
            {row.unreadEpisodes > 0 && <span className="history-update">{t("新增 ")}{t(row.unreadEpisodes)}{t(" 集")}</span>}
          </span>
        </span>
      </button>
      <div className="history-row-actions">
        <div className="history-maintenance-actions">
        <button type="button" className="btn btn-sm history-play-btn" onClick={() => resume(row)} disabled={!active || !!opening || !!removing}>
          <Play size={13} />{t(opening === row.series_id ? '打开中…' : '继续观看')}
        </button>
        <button type="button" className="btn btn-outline btn-sm history-check" disabled={checking || checkingRows.has(row.series_id) || !!removing || !!opening} aria-label={t(`检测《${row.series_title}》的更新`)} title={t("只检测这一条观看记录")} onClick={() => checkRow(row)}>
          <RefreshCw size={13} className={checkingRows.has(row.series_id) ? 'spin' : ''} />{t(checkingRows.has(row.series_id) ? '检测中…' : '检测')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!opening || !!removing} aria-label={t(`查看《${row.series_title}》详情`)} onClick={() => setDetailSeries({ series_id: row.series_id, series_title: row.series_title, cover: row.cover || '' })}>{t("详情")}</button>
        <button type="button" className="btn btn-outline btn-sm history-remove" disabled={!!removing || !!opening || checkingRows.has(row.series_id)} aria-label={t(`移除观看记录《${row.series_title}》`)} title={t("仅移除观看记录，不删除视频文件")} onClick={() => remove(row)}>{t(removing === row.series_id ? '移除中…' : '移除')}</button>
        </div>
        {(group.length > 1 || Object.hasOwn(decisions, row.series_id)) && (
          <div className="history-group-actions">
          {group.length > 1 && isHead && <button className="btn btn-outline btn-sm" aria-expanded={!hideLowSeasons || !!expanded[groupHeadId]} onClick={() => { if (!hideLowSeasons) savePreferences({ ...preferences, hideLowSeasons: true }); setExpanded(value => ({ ...value, [groupHeadId]: hideLowSeasons ? !value[groupHeadId] : false })); }}>{t(!hideLowSeasons || expanded[groupHeadId] ? '折叠组' : '展开组')}</button>}
          {group.length > 1 && <button className="btn btn-outline btn-sm" onClick={() => decide(row.series_id, null)}>{t("独立显示")}</button>}
          {Object.hasOwn(decisions, row.series_id) && <button className="btn btn-outline btn-sm" onClick={() => decide(row.series_id, undefined)}>{t("恢复自动分组")}</button>}
          </div>
        )}
      </div>
      </div>
      {isHead && !!sequels.length && <div className="history-sequels"><span>{t("疑似续作")}</span>{sequels.map(sequel => <button key={sequel.series_id} className="btn btn-outline btn-sm" disabled={!active || !!opening || !!removing} onClick={() => resume(sequel.origin, sequel)}>{tc(sequel.series_title)}</button>)}</div>}
      {isHead && !!upcomingSequels.length && <div className="history-sequels history-sequels-upcoming" title={t("尚未正式上线，仅作预约预告参考，不计入「待观看」")}>
        <span>{t("待上线预告")}</span>
        {upcomingSequels.map(sequel => (
          <button
            key={sequel.series_id}
            type="button"
            className="btn btn-outline btn-sm history-upcoming-btn"
            disabled={!active || !!opening || !!removing}
            onClick={() => setDetailSeries({
              series_id: sequel.series_id,
              series_title: sequel.series_title,
              upcoming: true,
              ...(sequel.schedule_text ? { schedule_text: sequel.schedule_text } : {}),
              ...(sequel.preview_badge ? { preview_badge: sequel.preview_badge } : {}),
            })}
          >
            <span className="history-upcoming-badge">{tc(t(sequel.preview_badge || '预告'))}</span>
            <span>{tc(sequel.series_title)}</span>
            {sequel.schedule_text && <span className="history-upcoming-schedule">{tc(t(sequel.schedule_text))}</span>}
          </button>
        ))}
      </div>}
      {isHead && !!similar.length && <div className="history-sequels" title={t("名称相近，仅供核对；不会用于隐藏低季或批量归组")}>
        <span>{t("疑似同剧（仅提示）")}</span>{similar.map(candidate => <button key={candidate.series_id} className="btn btn-outline btn-sm" disabled={!active || !!opening || !!removing} onClick={() => (candidate.upcoming ? setDetailSeries({ series_id: candidate.series_id, series_title: candidate.series_title, upcoming: true, ...(candidate.schedule_text ? { schedule_text: candidate.schedule_text } : {}), ...(candidate.preview_badge ? { preview_badge: candidate.preview_badge } : {}) }) : resume(candidate.origin, candidate))}>
          {candidate.upcoming && <span className="history-upcoming-badge">{tc(t(candidate.preview_badge || '预告'))}</span>}
          {tc(candidate.series_title)}
        </button>)}
        {similar.filter(candidate => rows.some(item => item.series_id === candidate.series_id)).map(candidate => <button key={`group:${candidate.series_id}`} className="btn btn-outline btn-sm" onClick={() => decide(candidate.series_id, row.series_id)}>{t("确认《")}{tc(candidate.series_title)}{t("》为同剧")}</button>)}
      </div>}
      {row.lastEpisodeCheckError && <p className="history-check-error">{t("分集更新检查未完成：")}{t(row.lastEpisodeCheckError)}</p>}
      {row.lastSequelCheckError && <p className="history-check-error">{t("续作检查未完成：")}{t(row.lastSequelCheckError)}</p>}
      {!row.lastEpisodeCheckError && !row.lastSequelCheckError && row.lastCheckError && <p className="history-check-error">{t("更新检查未完成：")}{t(row.lastCheckError)}</p>}
    </li>; })}</ul>)}
    <SeriesDetailDrawer
      series={detailSeries}
      onClose={() => setDetailSeries(null)}
      onNavigate={onNavigate}
      onToast={(text, type) => {
        if (type === 'error') setError(text);
        else setStatus(text);
      }}
    />
  </section>;
}
