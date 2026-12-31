import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatMonthDay, t, translateMetric, translateSeasonLabel, useLanguage } from '../i18n';
import { Calendar, Film, Play, RefreshCw } from './icons';
import SeriesDetailDrawer from './SeriesDetailDrawer';
import {
  formatRatingText,
  formatHeatText,
  formatFavoriteText,
  formatPlayCountText,
  formatEpisodeText,
  patchCardPublicMetrics,
} from './seriesMetrics.mjs';
import './Browse.css';
import './NewDramas.css';

const TABS = [
  { id: 'recommend', label: '新剧推荐' },
  { id: 'calendar', label: '上新日历' },
  { id: 'reservations', label: '新剧预约' },
];

const GENDER_OPTIONS = [
  { id: 'all', label: '全部' },
  { id: '1', label: '男频' },
  { id: '0', label: '女频' },
];

const REC_GENRES = [
  { id: 'all', label: '全部类型' },
  { id: 'short_play', label: '真人剧' },
  { id: 'comic_series', label: '漫剧' },
  { id: 'ai_series', label: 'AI剧' },
];

const RES_CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'human', label: '真人剧' },
  { id: 'comic', label: '漫剧' },
  { id: 'ai', label: 'AI剧' },
];

const CALENDAR_DAY_INITIAL_VISIBLE = 36;
const CALENDAR_DAY_PAGE_STEP = 48;

export default function NewDramas({ active = true, onNavigate }) {
  useLanguage();
  const [tab, setTab] = useState('recommend');
  const [detailSeries, setDetailSeries] = useState(null);
  const [notice, setNotice] = useState(null); // { text, type: 'info' | 'error', showLogin?: boolean }
  const [openingId, setOpeningId] = useState('');

  // 账号预约状态
  const [signedIn, setSignedIn] = useState(false);
  const [reservedIds, setReservedIds] = useState(() => new Set());
  const [reserveBusyId, setReserveBusyId] = useState('');

  // Tab 1: 新剧推荐
  const [gender, setGender] = useState('all');
  const [recGenre, setRecGenre] = useState('all');
  const [recItems, setRecItems] = useState([]);
  const [recPage, setRecPage] = useState(1);
  const [recHasMore, setRecHasMore] = useState(false);
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState('');
  const recReqRef = useRef(0);

  // Tab 2: 上新日历
  const [calDays, setCalDays] = useState([]);
  const [calUnscheduled, setCalUnscheduled] = useState([]);
  const [calUndatedReleased, setCalUndatedReleased] = useState([]);
  const [calTodayKey, setCalTodayKey] = useState('');
  const [selectedDateKey, setSelectedDateKey] = useState('');
  const [calLoading, setCalLoading] = useState(false);
  const [calLoadingMore, setCalLoadingMore] = useState(false);
  const [calSyncing, setCalSyncing] = useState(false);
  const [calHasMore, setCalHasMore] = useState(false);
  const [calPartial, setCalPartial] = useState(false);
  const [calPartialError, setCalPartialError] = useState('');
  const [calTotalLoaded, setCalTotalLoaded] = useState(0);
  const [calDateQuery, setCalDateQuery] = useState('');
  const [calDateQueryHint, setCalDateQueryHint] = useState('');
  const [calVisibleCount, setCalVisibleCount] = useState(CALENDAR_DAY_INITIAL_VISIBLE);
  const [showAllUnscheduled, setShowAllUnscheduled] = useState(false);
  const [showAllUndated, setShowAllUndated] = useState(false);
  const [calError, setCalError] = useState('');
  const [calLoaded, setCalLoaded] = useState(false);
  const calReqRef = useRef(0);
  const calSyncReqIdRef = useRef(0);
  const activeDateBtnRef = useRef(null);
  const calListSentinelRef = useRef(null);

  // Tab 3: 新剧预约榜
  const [resCategory, setResCategory] = useState('all');
  const [resItems, setResItems] = useState([]);
  const [resPage, setResPage] = useState(1);
  const [resHasMore, setResHasMore] = useState(false);
  const [resLoading, setResLoading] = useState(false);
  const [resError, setResError] = useState('');
  const resReqRef = useRef(0);
  const resListSentinelRef = useRef(null);
  const resLoadingMoreRef = useRef(false);

  const showNotice = useCallback((text, type = 'info', showLogin = false) => {
    setNotice(text ? { text, type, showLogin } : null);
  }, []);

  const handlePublicDetails = useCallback((seriesId, pub) => {
    const targetId = String(seriesId || '');
    if (!targetId || !pub?.success) return;
    const patchList = (list) => {
      let changed = false;
      const next = list.map((row) => {
        if (String(row?.series_id) !== targetId) return row;
        const updated = patchCardPublicMetrics(row, pub);
        if (updated !== row) changed = true;
        return updated;
      });
      return changed ? next : list;
    };
    setRecItems(prev => patchList(prev));
    setResItems(prev => patchList(prev));
    setCalUnscheduled(prev => patchList(prev));
    setCalUndatedReleased(prev => patchList(prev));
    setCalDays(prev => {
      let changed = false;
      const next = prev.map((day) => {
        if (!Array.isArray(day?.items)) return day;
        const patched = patchList(day.items);
        if (patched === day.items) return day;
        changed = true;
        return { ...day, items: patched };
      });
      return changed ? next : prev;
    });
  }, []);

  // 进入「新剧查询」页即静默预热设备身份（保海外直连且消除上新日历冷启注册等待）
  useEffect(() => {
    if (!active) return undefined;
    window.electronAPI?.prewarmNewDramas?.().catch?.(() => {});
    return undefined;
  }, [active]);

  // 同步当前登录态与已预约集合
  useEffect(() => {
    if (!active || !window.electronAPI?.getAccountReservations) return undefined;
    let cancelled = false;
    const syncReservations = () => {
      window.electronAPI.getAccountReservations({ online: false, offset: 0, count: 100 }).then((res) => {
        if (cancelled) return;
        if (res?.success && res.signedIn && Array.isArray(res.items)) {
          setSignedIn(true);
          setReservedIds(new Set(res.items.map(item => String(item.series_id || item.reservationId || '')).filter(Boolean)));
        } else {
          setSignedIn(false);
          setReservedIds(new Set());
        }
      }).catch(() => {});
    };
    syncReservations();
    const off = window.electronAPI.onAccountUpdated?.((payload) => {
      if (cancelled) return;
      if (payload?.signedIn === false) {
        setSignedIn(false);
        setReservedIds(new Set());
      } else {
        syncReservations();
      }
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [active]);

  const loadRecommendations = useCallback(async ({ page = 1, append = false, forceRefresh = false, nextGender = gender, nextGenre = recGenre } = {}) => {
    if (!window.electronAPI?.getNewDramaRecommendations) return;
    const req = ++recReqRef.current;
    setRecLoading(true);
    setRecError('');
    try {
      const res = await window.electronAPI.getNewDramaRecommendations({
        gender: nextGender,
        genre: nextGenre,
        page,
        forceRefresh,
      });
      if (req !== recReqRef.current) return;
      if (!res?.success) throw new Error(res?.error || '新剧推荐加载失败，请重试');
      const incoming = Array.isArray(res.items) ? res.items : [];
      setRecItems(prev => {
        if (!append) return incoming;
        const seen = new Set(prev.map(i => String(i.series_id)));
        return [...prev, ...incoming.filter(i => !seen.has(String(i.series_id)))];
      });
      setRecPage(res.page || page);
      setRecHasMore(Boolean(res.hasMore));
    } catch (error) {
      if (req === recReqRef.current) setRecError(error?.message || '新剧推荐加载失败，请重试');
    } finally {
      if (req === recReqRef.current) setRecLoading(false);
    }
  }, [gender, recGenre]);

  const applyCalendarPayload = useCallback((res, { targetDateKey = '' } = {}) => {
    const days = Array.isArray(res?.days) ? res.days : [];
    const unscheduled = Array.isArray(res?.unscheduled) ? res.unscheduled : [];
    const undatedReleased = Array.isArray(res?.undatedReleased) ? res.undatedReleased : [];
    setCalDays(days);
    setCalUnscheduled(unscheduled);
    setCalUndatedReleased(undatedReleased);
    setCalTodayKey(res?.todayKey || '');
    setCalHasMore(Boolean(res?.hasMore));
    setCalSyncing(Boolean(res?.syncing));
    setCalPartial(Boolean(res?.partial));
    setCalPartialError(res?.partial ? (res?.partialError || '部分数据加载失败，当前展示的剧集或日期可能不完整，请重试。') : '');
    setCalTotalLoaded(Number(res?.totalLoaded) || 0);
    setCalLoaded(true);
    if (targetDateKey) {
      if (days.some(d => d.dateKey === targetDateKey)) {
        setSelectedDateKey(targetDateKey);
        setCalDateQueryHint('');
      } else {
        setCalDateQueryHint(targetDateKey);
      }
    } else {
      setSelectedDateKey(prev => {
        if (prev && days.some(d => d.dateKey === prev)) return prev;
        const today = days.find(d => d.isToday);
        if (today) return today.dateKey;
        const future = days.find(d => d.isFuture);
        if (future) return future.dateKey;
        return days[days.length - 1]?.dateKey || '';
      });
    }
  }, []);

  // 订阅后台 Phase 2 / SSR 渐进更新（按 requestId 代次严格隔离，不串台、不覆盖新刷新）
  useEffect(() => {
    if (!window.electronAPI?.onNewDramaCalendarUpdate) return undefined;
    const off = window.electronAPI.onNewDramaCalendarUpdate((payload) => {
      if (!payload || !payload.success) return;
      if (payload.requestId !== calSyncReqIdRef.current) return;
      applyCalendarPayload(payload);
    });
    return () => { off?.(); };
  }, [applyCalendarPayload]);

  const loadCalendar = useCallback(async ({ forceRefresh = false, loadMore = false, targetDateKey = '' } = {}) => {
    if (!window.electronAPI?.getNewDramaCalendar) return;
    const req = ++calReqRef.current;
    const supportsProgressive = typeof window.electronAPI?.onNewDramaCalendarUpdate === 'function';
    if (loadMore) {
      setCalLoadingMore(true);
    } else {
      calSyncReqIdRef.current = req;
      setCalLoading(true);
      setCalSyncing(false);
      setCalError('');
      if (forceRefresh) {
        setShowAllUnscheduled(false);
        setShowAllUndated(false);
        setCalDateQueryHint('');
        setCalVisibleCount(CALENDAR_DAY_INITIAL_VISIBLE);
      }
    }
    try {
      const res = await window.electronAPI.getNewDramaCalendar({
        forceRefresh,
        loadMore,
        ...(targetDateKey ? { targetDateKey } : {}),
        ...(!loadMore && supportsProgressive ? { progressive: true, requestId: req } : {}),
      });
      if (req !== calReqRef.current) return;
      if (!res?.success) throw new Error(res?.error || '上新日历加载失败，请重试');
      applyCalendarPayload(res, { targetDateKey });
    } catch (error) {
      if (req === calReqRef.current) {
        if (loadMore) {
          setCalPartial(true);
          setCalPartialError(error?.message || '部分数据加载失败，未能加载更多排期，请重试。');
        } else {
          setCalSyncing(false);
          setCalError(error?.message || '上新日历加载失败，请重试');
        }
      }
    } finally {
      if (req === calReqRef.current) {
        setCalLoading(false);
        setCalLoadingMore(false);
      }
    }
  }, [applyCalendarPayload]);

  const handleDateQueryChange = (dateValue) => {
    setCalDateQuery(dateValue);
    if (!dateValue) {
      setCalDateQueryHint('');
      return;
    }
    if (calDays.some(d => d.dateKey === dateValue)) {
      setSelectedDateKey(dateValue);
      setCalDateQueryHint('');
    } else if (calHasMore) {
      void loadCalendar({ loadMore: true, targetDateKey: dateValue });
    } else {
      setCalDateQueryHint(dateValue);
    }
  };

  const handleJumpToday = () => {
    if (!calTodayKey || !calDays.some(d => d.dateKey === calTodayKey)) return;
    setSelectedDateKey(calTodayKey);
    setCalDateQuery('');
    setCalDateQueryHint('');
  };

  const loadReservations = useCallback(async ({ page = 1, append = false, forceRefresh = false, nextCategory = resCategory } = {}) => {
    if (!window.electronAPI?.getNewDramaReservations) return;
    if (append && resLoadingMoreRef.current) return;
    const req = ++resReqRef.current;
    resLoadingMoreRef.current = true;
    setResLoading(true);
    setResError('');
    try {
      const res = await window.electronAPI.getNewDramaReservations({
        category: nextCategory,
        page,
        forceRefresh,
      });
      if (req !== resReqRef.current) return;
      if (!res?.success) throw new Error(res?.error || '新剧预约榜加载失败，请重试');
      const incoming = Array.isArray(res.items) ? res.items : [];
      setResItems(prev => {
        if (!append) return incoming;
        const seen = new Set(prev.map(i => String(i.series_id)));
        const fresh = incoming.filter(i => !seen.has(String(i.series_id)));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
      setResPage(res.page || page);
      setResHasMore(Boolean(res.hasMore) && (!append || incoming.length > 0));
    } catch (error) {
      if (req === resReqRef.current) setResError(error?.message || '新剧预约榜加载失败，请重试');
    } finally {
      if (req === resReqRef.current) {
        resLoadingMoreRef.current = false;
        setResLoading(false);
      }
    }
  }, [resCategory]);

  // 首次激活按当前标签拉取数据
  useEffect(() => {
    if (!active) return;
    if (tab === 'recommend' && !recItems.length && !recLoading && !recError) {
      void loadRecommendations({ page: 1, append: false });
    } else if (tab === 'calendar' && !calLoaded && !calLoading && !calError) {
      void loadCalendar();
    } else if (tab === 'reservations' && !resItems.length && !resLoading && !resError) {
      void loadReservations({ page: 1, append: false });
    }
  }, [active, tab, recItems.length, recLoading, recError, calLoaded, calLoading, calError, resItems.length, resLoading, resError, loadRecommendations, loadCalendar, loadReservations]);

  const handleRefresh = () => {
    showNotice('');
    if (tab === 'recommend') void loadRecommendations({ page: 1, append: false, forceRefresh: true });
    else if (tab === 'calendar') void loadCalendar({ forceRefresh: true });
    else {
      resLoadingMoreRef.current = false;
      void loadReservations({ page: 1, append: false, forceRefresh: true });
    }
  };

  const switchGender = (next) => {
    if (next === gender) return;
    setGender(next);
    void loadRecommendations({ page: 1, append: false, nextGender: next, nextGenre: recGenre });
  };

  const switchRecGenre = (next) => {
    if (next === recGenre) return;
    setRecGenre(next);
    void loadRecommendations({ page: 1, append: false, nextGender: gender, nextGenre: next });
  };

  const switchResCategory = (next) => {
    if (next === resCategory) return;
    resLoadingMoreRef.current = false;
    setResCategory(next);
    setResItems([]);
    setResPage(1);
    setResHasMore(false);
    setResError('');
    void loadReservations({ page: 1, append: false, nextCategory: next });
  };

  const toggleReserve = async (item) => {
    if (!item?.series_id || reserveBusyId) return;
    if (!window.electronAPI?.setSeriesReservation) {
      showNotice(t('当前环境暂不支持新剧预约'), 'error');
      return;
    }
    const id = String(item.series_id);
    const nextReserved = !reservedIds.has(id);
    setReserveBusyId(id);
    showNotice('');
    try {
      const res = await window.electronAPI.setSeriesReservation({ itemId: id, reserved: nextReserved });
      if (!res?.success || res.signedIn === false) {
        const msg = res?.error || '请先登录红果账号后再预约新剧';
        showNotice(msg, 'error', true);
        return;
      }
      setSignedIn(true);
      setReservedIds(prev => {
        const next = new Set(prev);
        if (nextReserved) next.add(id);
        else next.delete(id);
        return next;
      });
      showNotice(nextReserved ? t('已预约《{0}》', [item.series_title]) : t('已取消预约《{0}》', [item.series_title]), 'info');
    } catch (error) {
      showNotice(error?.message || '预约操作失败，请先登录红果账号', 'error', true);
    } finally {
      setReserveBusyId('');
    }
  };

  const playNow = async (item) => {
    if (!item?.series_id || openingId) return;
    const id = String(item.series_id);
    setOpeningId(id);
    showNotice('');
    try {
      let res = await window.electronAPI.playSeries?.({ seriesId: id, resume: true });
      if (!res?.success && res?.code === 'SERIES_NOT_FOUND') {
        const resolved = await window.electronAPI.searchResolve?.(id, { contentType: item.content_type });
        if (!resolved?.success) throw new Error(resolved?.error || '拉取分集失败，请重试');
        res = await window.electronAPI.playSeries?.({ seriesId: id, resume: true });
      }
      if (!res?.success) throw new Error(res?.error || '打开播放器失败，请重试');
    } catch (error) {
      showNotice(error?.message || '打开播放器失败，请重试', 'error');
    } finally {
      setOpeningId('');
    }
  };

  useEffect(() => {
    if (!active || tab !== 'calendar' || !selectedDateKey) return;
    activeDateBtnRef.current?.scrollIntoView?.({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [active, tab, selectedDateKey]);

  useEffect(() => {
    setCalVisibleCount(CALENDAR_DAY_INITIAL_VISIBLE);
  }, [selectedDateKey]);

  const activeDay = calDays.find(d => d.dateKey === selectedDateKey) || calDays[0] || null;
  const activeDayTotal = Array.isArray(activeDay?.items) ? activeDay.items.length : 0;
  const visibleActiveItems = activeDayTotal > 0 ? activeDay.items.slice(0, calVisibleCount) : [];
  const remainingActiveItems = Math.max(0, activeDayTotal - visibleActiveItems.length);
  const activeDayCanFetchMore = Boolean(activeDay?.hasMore);

  // 主日历列表滚动触底自动分批追加（先展开本地切片，本地见底且当日仍有远程分页时自动拉取下一批）
  useEffect(() => {
    if (!active || tab !== 'calendar' || (remainingActiveItems <= 0 && !activeDayCanFetchMore)) return undefined;
    const sentinel = calListSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      if (remainingActiveItems > 0) {
        setCalVisibleCount(prev => prev + CALENDAR_DAY_PAGE_STEP);
      } else if (activeDay?.dateKey && activeDay.hasMore && !calLoading && !calLoadingMore && !calSyncing) {
        void loadCalendar({ loadMore: true, targetDateKey: activeDay.dateKey });
      }
    }, { rootMargin: '400px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, tab, remainingActiveItems, activeDayCanFetchMore, activeDay?.dateKey, activeDay?.hasMore, calLoading, calLoadingMore, calSyncing, loadCalendar]);

  // 「新剧预约」滚动触底自动加载更多（加载中防重入、无更多数据或加载失败时停止自动触发，切页/切筛选后正常重置）
  useEffect(() => {
    if (!active || tab !== 'reservations' || !resHasMore || resLoading || resError || !resItems.length) return undefined;
    const sentinel = resListSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      if (resLoadingMoreRef.current) return;
      void loadReservations({ page: resPage + 1, append: true });
    }, { rootMargin: '400px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, tab, resHasMore, resLoading, resError, resItems.length, resPage, loadReservations]);

  const renderHorizontalRow = (item, { showRank = false } = {}) => {
    const id = String(item.series_id);
    const isReserved = reservedIds.has(id);
    const isUpcoming = item.upcoming === true || !(Number(item.episode_count) > 0);
    const ratingText = formatRatingText(item.rating);
    const heatText = formatHeatText(item);
    const favText = formatFavoriteText(item.favorite_count);
    const playText = formatPlayCountText(item.play_count);
    const epText = formatEpisodeText(item);
    const scheduleLabel = isUpcoming
      ? [
          t('待上线'),
          item.publish_time_text ? t('预计 {0} 上线', [formatMonthDay(item.publish_time_text)]) : (item.schedule_text ? t(item.schedule_text) : ''),
        ].filter(Boolean).join(' · ')
      : [
          t('已上线'),
          formatMonthDay(item.publish_time_text),
        ].filter(Boolean).join(' · ');

    return (
      <li key={id} className="new-drama-row">
        {showRank && (
          <span className={`new-drama-rank ${item.rank >= 1 && item.rank <= 3 ? 'is-top' : ''}`}>
            {item.rank > 0 ? item.rank : '·'}
          </span>
        )}
        <button type="button" className="new-drama-row-cover" onClick={() => setDetailSeries(item)} aria-label={t(`查看《${item.series_title}》详情`)}>
          {item.cover ? (
            <img src={item.cover} alt={item.series_title} loading="lazy" />
          ) : (
            <div className="cover-placeholder"><Film size={20} /></div>
          )}
        </button>
        <div className="new-drama-row-body">
          <h3 className="new-drama-row-title">
            <button type="button" onClick={() => setDetailSeries(item)}>{item.series_title}</button>
            {isUpcoming ? <span className="badge-preview">{t('待上线')}</span> : <span className="badge">{t('已上线')}</span>}
          </h3>
          {Array.isArray(item.tags) && item.tags.length > 0 && (
            <div className="new-drama-row-tags">{item.tags.map(tag => translateMetric(tag)).join(' · ')}</div>
          )}
          {item.description && <p className="new-drama-row-desc">{item.description}</p>}
          <div className="new-drama-row-meta">
            <span className="new-drama-schedule">{scheduleLabel}</span>
            {item.reservation_text && <span>{translateMetric(item.reservation_text)}</span>}
            {epText && <span>{t(epText)}</span>}
            {ratingText && <span className="browse-metric-rating">★ {translateMetric(ratingText)}</span>}
            {heatText && <span className="series-metric-heat">{translateMetric(heatText)}</span>}
            {favText && <span>{translateMetric(favText)}</span>}
            {!isUpcoming && playText && <span>{translateMetric(playText)}</span>}
          </div>
        </div>
        <div className="new-drama-row-actions">
          {isUpcoming ? (
            <>
              <button
                type="button"
                className={`btn btn-sm new-drama-reserve-btn ${isReserved ? 'btn-outline is-reserved' : 'btn-primary'}`}
                disabled={reserveBusyId === id}
                aria-pressed={isReserved}
                onClick={() => toggleReserve(item)}
              >
                {reserveBusyId === id ? t('处理中…') : t(isReserved ? '× 取消预约' : '预约')}
              </button>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setDetailSeries(item)}>{t('详情')}</button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={openingId === id}
                onClick={() => playNow(item)}
              >
                <Play size={13} />
                {t(openingId === id ? '打开中…' : '立即播放')}
              </button>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setDetailSeries(item)}>{t('详情')}</button>
            </>
          )}
        </div>
      </li>
    );
  };

  const isBusy = tab === 'recommend' ? recLoading : tab === 'calendar' ? (calLoading || calLoadingMore) : resLoading;

  return (
    <section className="new-dramas-page" aria-label={t('新剧查询')}>
      <header className="new-dramas-header">
        <div className="new-dramas-title-row">
          <h2>{t('新剧查询')}</h2>
          <div className="new-dramas-tabs" role="tablist" aria-label={t('新剧分区')}>
            {TABS.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`new-dramas-tab ${tab === item.id ? 'active' : ''}`}
                onClick={() => setTab(item.id)}
              >
                {t(item.label)}
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="btn btn-outline btn-sm" disabled={isBusy} onClick={handleRefresh}>
          <RefreshCw size={15} className={isBusy ? 'spin' : ''} />
          {t('刷新')}
        </button>
      </header>

      {notice && (
        <div className={`new-dramas-notice ${notice.type === 'error' ? 'is-error' : ''}`} role={notice.type === 'error' ? 'alert' : 'status'}>
          <span>{t(notice.text)}</span>
          {notice.showLogin && onNavigate && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('account')}>{t('去红果账号登录')}</button>
          )}
        </div>
      )}

      {/* 子标签 1：新剧推荐 */}
      {tab === 'recommend' && (
        <>
          <div className="new-dramas-toolbar">
            <div className="new-dramas-pills" role="group" aria-label={t('新剧类型筛选')}>
              {REC_GENRES.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={recGenre === opt.id}
                  className={`new-dramas-pill ${recGenre === opt.id ? 'active' : ''}`}
                  onClick={() => switchRecGenre(opt.id)}
                >
                  {t(opt.label)}
                </button>
              ))}
            </div>
            <div className="new-dramas-pills" role="group" aria-label={t('频道筛选')}>
              {GENDER_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={gender === opt.id}
                  className={`new-dramas-pill ${gender === opt.id ? 'active' : ''}`}
                  onClick={() => switchGender(opt.id)}
                >
                  {t(opt.label)}
                </button>
              ))}
            </div>
          </div>

          {recLoading && !recItems.length && (
            <div className="new-dramas-state" role="status">
              <RefreshCw size={22} className="spin" />
              <p>{t('正在加载近期新剧…')}</p>
            </div>
          )}

          {!recLoading && recError && !recItems.length && (
            <div className="new-dramas-state" role="alert">
              <Film size={28} />
              <h3>{t('新剧推荐加载失败')}</h3>
              <p>{t(recError)}</p>
              <button type="button" className="btn btn-primary" onClick={() => loadRecommendations({ page: 1, append: false, forceRefresh: true })}>{t('重试')}</button>
            </div>
          )}

          {recItems.length > 0 && (
            <>
              <div className="new-dramas-grid">
                {recItems.map(item => {
                  const heatText = formatHeatText(item);
                  const playText = formatPlayCountText(item.play_count);
                  const ratingText = formatRatingText(item.rating);
                  const favText = formatFavoriteText(item.favorite_count);
                  const epText = formatEpisodeText(item);
                  const coverMetric = heatText || playText;
                  const topBadge = (item.season_badge ? translateSeasonLabel(item.season_badge) : '') || (item.released_today ? t('今日上新') : '');
                  return (
                    <div className="new-drama-card-item" key={item.series_id}>
                      <button type="button" className="new-drama-card" onClick={() => setDetailSeries(item)} title={item.series_title}>
                        <div className="browse-cover">
                          {topBadge && (
                            <span className={`new-drama-season-badge ${!item.season_badge && item.released_today ? 'is-today' : ''}`}>
                              {topBadge}
                            </span>
                          )}
                          {item.cover ? (
                            <img src={item.cover} alt={item.series_title} loading="lazy" />
                          ) : (
                            <div className="cover-placeholder"><Film size={22} /></div>
                          )}
                          {coverMetric && (
                            <span className="browse-cover-metric">{heatText ? `🔥 ${translateMetric(coverMetric)}` : translateMetric(coverMetric)}</span>
                          )}
                          {epText && <span className="browse-ep-badge">{t(epText)}</span>}
                          <div className="browse-hover">
                            <span className="browse-hover-play"><Play size={16} />{t('查看')}</span>
                          </div>
                        </div>
                        <div className="browse-card-title">{item.series_title}</div>
                        {Array.isArray(item.tags) && item.tags.length > 0 && (
                          <div className="browse-card-tags">
                            {item.tags.slice(0, 2).map(tag => <span key={tag} className="browse-tag">{translateMetric(tag)}</span>)}
                          </div>
                        )}
                        {(ratingText || favText || (playText && heatText)) && (
                          <div className="browse-card-metrics">
                            {ratingText && <span className="browse-metric-rating">★ {translateMetric(ratingText)}</span>}
                            {favText && <span className="browse-metric-item">{translateMetric(favText)}</span>}
                            {playText && heatText && <span className="browse-metric-item">{translateMetric(playText)}</span>}
                          </div>
                        )}
                      </button>
                      <div className="browse-card-quick-actions">
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => setDetailSeries(item)}>{t('查看')}</button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={openingId === String(item.series_id)}
                          onClick={() => playNow(item)}
                        >
                          <Play size={13} />
                          {t(openingId === String(item.series_id) ? '打开中…' : '播放')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {recHasMore && (
                <div className="new-dramas-more">
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={recLoading}
                    onClick={() => loadRecommendations({ page: recPage + 1, append: true })}
                  >
                    {t(recLoading ? '加载中…' : '加载更多')}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* 子标签 2：上新日历 */}
      {tab === 'calendar' && (
        <>
          {calLoading && !calLoaded && (
            <div className="new-dramas-state" role="status">
              <RefreshCw size={22} className="spin" />
              <p>{t('正在整理上新日历与待上线排期…')}</p>
            </div>
          )}

          {!calLoading && calError && !calLoaded && (
            <div className="new-dramas-state" role="alert">
              <Calendar size={28} />
              <h3>{t('上新日历加载失败')}</h3>
              <p>{t(calError)}</p>
              <button type="button" className="btn btn-primary" onClick={() => loadCalendar({ forceRefresh: true })}>{t('重试')}</button>
            </div>
          )}

          {calLoaded && (
            <>
              {calPartial && (
                <div className="new-calendar-warning" role="alert">
                  <span>{t(calPartialError || '部分数据加载失败，当前展示的剧集或日期可能不完整，请重试。')}</span>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={calLoading || calLoadingMore}
                    onClick={() => loadCalendar({ forceRefresh: true })}
                  >
                    {t('重试')}
                  </button>
                </div>
              )}

              <div className="new-calendar-toolbar">
                <div className="new-calendar-stat-group">
                  <span className="browse-stat">
                    {t('已加载 {0} 个日期 · 共 {1} 部', [
                      calDays.length,
                      calTotalLoaded || calDays.reduce((sum, day) => sum + (Number(day.count) || 0), 0) + calUnscheduled.length + calUndatedReleased.length,
                    ])}
                  </span>
                  {calSyncing && (
                    <span className="new-calendar-syncing" role="status">
                      <RefreshCw size={12} className="spin" />
                      {t('正在同步全量排期…')}
                    </span>
                  )}
                </div>
                <div className="new-calendar-controls">
                  <label className="new-calendar-date-query">
                    <span>{t('按日期查看')}</span>
                    <input
                      type="date"
                      value={calDateQuery}
                      onChange={(e) => handleDateQueryChange(e.target.value)}
                      aria-label={t('按日期查看')}
                    />
                  </label>
                  {calTodayKey && calDays.some(d => d.dateKey === calTodayKey) && activeDay?.dateKey !== calTodayKey && (
                    <button type="button" className="btn btn-outline btn-sm" onClick={handleJumpToday}>
                      {t('回到今天')}
                    </button>
                  )}
                </div>
              </div>

              {calDateQueryHint && (
                <div className="new-calendar-query-hint" role="status">
                  <span>{t('暂无 {0} 的已加载排期', [calDateQueryHint])}</span>
                  {calHasMore && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={calLoading || calLoadingMore}
                      onClick={() => loadCalendar({ loadMore: true, targetDateKey: calDateQueryHint })}
                    >
                      {t(calLoadingMore ? '加载中…' : '继续加载更多排期')}
                    </button>
                  )}
                </div>
              )}

              {calDays.length > 0 ? (
                <>
                  <div className="new-calendar-dates" role="tablist" aria-label={t('选择上新日期')}>
                    {calDays.map(day => {
                      const label = day.isToday ? t('今天') : day.isTomorrow ? t('明天') : t(day.weekday);
                      return (
                        <button
                          key={day.dateKey}
                          ref={activeDay?.dateKey === day.dateKey ? activeDateBtnRef : null}
                          type="button"
                          role="tab"
                          aria-selected={activeDay?.dateKey === day.dateKey}
                          className={`new-calendar-date-btn ${activeDay?.dateKey === day.dateKey ? 'active' : ''}`}
                          onClick={() => {
                            setSelectedDateKey(day.dateKey);
                            setCalDateQueryHint('');
                            if ((!Array.isArray(day.items) || day.items.length === 0) && (calHasMore || calSyncing) && !calLoading && !calLoadingMore) {
                              void loadCalendar({ loadMore: true, targetDateKey: day.dateKey });
                            }
                          }}
                        >
                          <span className="day-week">{label}</span>
                          <span className="day-md">{formatMonthDay(day.md)}</span>
                          <span className="day-count">{t('{0} 部', [day.count])}</span>
                        </button>
                      );
                    })}
                  </div>
                  {activeDay && (
                    <>
                      <ul className="new-dramas-list">
                        {visibleActiveItems.map(item => renderHorizontalRow(item))}
                      </ul>
                      {(remainingActiveItems > 0 || activeDayCanFetchMore) && (
                        <div ref={calListSentinelRef} className="new-dramas-more">
                          {remainingActiveItems > 0 ? (
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              onClick={() => setCalVisibleCount(prev => prev + CALENDAR_DAY_PAGE_STEP)}
                            >
                              {t('显示更多（剩余 {0} 部）', [remainingActiveItems])}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              disabled={calLoading || calLoadingMore || calSyncing}
                              onClick={() => loadCalendar({ loadMore: true, targetDateKey: activeDay.dateKey })}
                            >
                              {t(calLoadingMore ? '加载中…' : '加载更多排期')}
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </>
              ) : (
                <div className="new-dramas-state">
                  <Calendar size={28} />
                  <h3>{t('暂无按日期归档的上新排期')}</h3>
                  <p>{t('可切换到「新剧推荐」或「新剧预约」查看最新剧集。')}</p>
                </div>
              )}

              {calHasMore && !activeDayCanFetchMore && (
                <div className="new-dramas-more">
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={calLoading || calLoadingMore}
                    onClick={() => loadCalendar({ loadMore: true })}
                  >
                    {t(calLoadingMore ? '加载中…' : '加载更多排期')}
                  </button>
                </div>
              )}

              {calUnscheduled.length > 0 && (
                <section className="new-dramas-unscheduled">
                  <h3>{t('待定档预约新剧（{0} 部）', [calUnscheduled.length])}</h3>
                  <ul className="new-dramas-list">
                    {(showAllUnscheduled ? calUnscheduled : calUnscheduled.slice(0, 12)).map(item => renderHorizontalRow(item))}
                  </ul>
                  {calUnscheduled.length > 12 && (
                    <div className="new-dramas-more">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setShowAllUnscheduled(prev => !prev)}
                      >
                        {showAllUnscheduled ? t('收起') : t('展开全部（{0} 部）', [calUnscheduled.length])}
                      </button>
                    </div>
                  )}
                </section>
              )}

              {calUndatedReleased.length > 0 && (
                <section className="new-dramas-unscheduled">
                  <h3>{t('近期已上线（暂无精确日期，{0} 部）', [calUndatedReleased.length])}</h3>
                  <ul className="new-dramas-list">
                    {(showAllUndated ? calUndatedReleased : calUndatedReleased.slice(0, 12)).map(item => renderHorizontalRow(item))}
                  </ul>
                  {calUndatedReleased.length > 12 && (
                    <div className="new-dramas-more">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setShowAllUndated(prev => !prev)}
                      >
                        {showAllUndated ? t('收起') : t('展开全部（{0} 部）', [calUndatedReleased.length])}
                      </button>
                    </div>
                  )}
                </section>
              )}
              <p className="browse-source-note">{t('按北京时间整理近期上新与待上线排期；部分剧集暂未公布具体上线时间。')}{calTodayKey ? t('（今日 {0}）', [calTodayKey]) : ''}</p>
            </>
          )}
        </>
      )}

      {/* 子标签 3：新剧预约 */}
      {tab === 'reservations' && (
        <>
          <div className="new-dramas-toolbar">
            <div className="new-dramas-pills" role="group" aria-label={t('预约榜类型筛选')}>
              {RES_CATEGORIES.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={resCategory === opt.id}
                  className={`new-dramas-pill ${resCategory === opt.id ? 'active' : ''}`}
                  onClick={() => switchResCategory(opt.id)}
                >
                  {t(opt.label)}
                </button>
              ))}
            </div>
            <span className="browse-stat">
              {signedIn ? t('已预约 {0} 部', [reservedIds.size]) : t('登录后可同步红果账号预约状态')}
            </span>
          </div>

          {resLoading && !resItems.length && (
            <div className="new-dramas-state" role="status">
              <RefreshCw size={22} className="spin" />
              <p>{t('正在加载新剧预约榜…')}</p>
            </div>
          )}

          {!resLoading && resError && !resItems.length && (
            <div className="new-dramas-state" role="alert">
              <Film size={28} />
              <h3>{t('新剧预约榜加载失败')}</h3>
              <p>{t(resError)}</p>
              <button type="button" className="btn btn-primary" onClick={() => loadReservations({ page: 1, append: false, forceRefresh: true })}>{t('重试')}</button>
            </div>
          )}

          {resItems.length > 0 && (
            <>
              <ul className="new-dramas-list">
                {resItems.map(item => renderHorizontalRow(item, { showRank: true }))}
              </ul>
              {resHasMore ? (
                <div ref={resListSentinelRef} className="new-dramas-more">
                  {resError ? (
                    <div className="new-dramas-more-error" role="alert">
                      <span>{t(resError)}</span>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={resLoading}
                        onClick={() => loadReservations({ page: resPage + 1, append: true })}
                      >
                        {t('重试')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-outline"
                      disabled={resLoading}
                      onClick={() => loadReservations({ page: resPage + 1, append: true })}
                    >
                      {t(resLoading ? '正在加载更多…' : '加载更多')}
                    </button>
                  )}
                </div>
              ) : (
                <div className="new-dramas-more" role="status">
                  <span className="browse-stat">{t('已加载全部 {0} 部预约新剧', [resItems.length])}</span>
                </div>
              )}
            </>
          )}
        </>
      )}

      <SeriesDetailDrawer
        series={detailSeries}
        onClose={() => setDetailSeries(null)}
        onNavigate={onNavigate}
        onToast={(text, type) => showNotice(text, type === 'error' ? 'error' : 'info')}
        onPublicDetails={handlePublicDetails}
      />
    </section>
  );
}
