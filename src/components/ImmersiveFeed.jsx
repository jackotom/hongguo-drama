import { getLanguage, t, tc as rawTc, useLanguage, formatCompactCount } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Player from './Player';
import Synopsis from './SynopsisTranslation';
import useMediaSources from './useMediaSources';
import { readLocalLibrary, saveLocalSeries, subscribeLocalLibrary } from '../localLibrary';
import { feedCacheKey, readFeedCache, writeFeedCache } from './feedCache.mjs';
import { playRecommendedDrama, waitForRequest } from './randomDramaModel.mjs';
import {
  filterHiddenItems,
  IMMERSIVE_TABS,
  normalizeImmersiveItems,
  officialShareUrl,
  randomFeedIndex,
  selectFeedBatch,
  stepFeedIndex,
  wheelFeedAction,
} from './immersiveFeedModel.mjs';
import { Bookmark, Download, Film, Heart, Maximize2, MessageSquare, Minimize2, RefreshCw, Search, Share2, Sparkles, X } from './icons';
import { applyTasteFilter } from './tasteFilter.mjs';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);
import { SHORTCUT_ACTIONS, readShortcuts, shortcutKey } from '../shortcuts';
import './ImmersiveFeed.css';

const HIDDEN_KEY = 'hongguo:immersive-hidden:v1';
const IMMERSIVE_AUTO_SKIP_LIMIT = 2;

function summarizeImmersiveError(message) {
  const text = String(message || '').trim();
  if (!text) return '打开沉浸播放失败，请重试';
  if (/获取分集失败|匿名设备暂时受限|接口暂时拒绝请求|logid=/i.test(text)) {
    return '当前短剧分集接口暂时受限，可稍后重试或直接换一部';
  }
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}
const SERIES_LOCK_KEY = 'hongguo:immersive-lock-series:v1';
const CATALOG_CHANNEL_KEY = 'hongguo.feed.catalog.channel.v1';
const FEED_BATCH_SIZE = 25;
const FEED_MAX_PAGES = 4;
const noop = () => {};

const readHiddenIds = () => {
  try {
    const value = JSON.parse(window.localStorage.getItem(HIDDEN_KEY));
    return new Set(Array.isArray(value) ? value.map(String) : []);
  } catch {
    return new Set();
  }
};

const writeHiddenIds = ids => {
  try { window.localStorage.setItem(HIDDEN_KEY, JSON.stringify([...ids])); } catch {}
};

const readCatalogChannel = () => {
  try { return window.localStorage.getItem(CATALOG_CHANNEL_KEY) === 'web' ? 'web' : 'app'; }
  catch { return 'app'; }
};

const readSeriesLock = () => {
  try { return window.localStorage.getItem(SERIES_LOCK_KEY) === 'true'; }
  catch { return false; }
};

const formatCount = value => {
  if (!Number.isFinite(value) || value < 0) return '';
  const compact = formatCompactCount(value);
  if (compact) return compact;
  if (value >= 100000000) return t('{0}亿', [(value / 100000000).toFixed(value >= 1000000000 ? 0 : 1).replace(/\.0$/, '')]);
  if (value >= 10000) return t('{0}万', [(value / 10000).toFixed(value >= 100000 ? 0 : 1).replace(/\.0$/, '')]);
  return value.toLocaleString(getLanguage());
};

const formatCommentDate = value => {
  if (!value) return '';
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(getLanguage(), { timeZone: 'Asia/Shanghai' });
};

export default function ImmersiveFeed({ active = true, target, onNavigate, onTargetChange, onStageChange }) {
  useLanguage();
  const discoverEnabled = useModuleEnabled('discover_browse');
  const { revision } = useMediaSources();
  const [catalogChannel] = useState(readCatalogChannel);
  const [category, setCategory] = useState('hot-drama');
  const [tab, setTab] = useState('hot-drama');
  const [guessSeed, setGuessSeed] = useState(0);
  const [items, setItems] = useState([]);
  const [index, setIndex] = useState(0);
  const [hiddenIds, setHiddenIds] = useState(readHiddenIds);
  const [library, setLibrary] = useState(readLocalLibrary);
  const [loading, setLoading] = useState(true);
  const [resolving, setResolving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [autoTransitioning, setAutoTransitioning] = useState(false);
  const [holdSpeedActive, setHoldSpeedActive] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState('comments');
  const [stageMode, setStageMode] = useState(false);
  const [lockSeries, setLockSeries] = useState(readSeriesLock);
  const lockSeriesRef = useRef(lockSeries);
  lockSeriesRef.current = lockSeries;
  const [chromeVisible, setChromeVisible] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [playbackState, setPlaybackState] = useState(null);
  const [publicResult, setPublicResult] = useState(null);
  const [publicLoading, setPublicLoading] = useState(false);
  const [publicError, setPublicError] = useState('');
  const [commentRetry, setCommentRetry] = useState(0);
  const [commentDraft, setCommentDraft] = useState('');
  const [commentSending, setCommentSending] = useState(false);
  const [localComments, setLocalComments] = useState([]);
  const [tastePrefs, setTastePrefs] = useState({ preferTags: [], blockTags: [], dislikedIds: [] });
  const [contextMenu, setContextMenu] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchSearched, setSearchSearched] = useState(false);
  const [pinnedItem, setPinnedItem] = useState(null);
  const [seasonOverride, setSeasonOverride] = useState(null);
  const [switchingSeasonId, setSwitchingSeasonId] = useState('');
  const listController = useRef(null);
  const playController = useRef(null);
  const searchController = useRef(null);
  const searchInputRef = useRef(null);
  const feedRef = useRef(null);
  const switchLock = useRef(false);
  const autoStartKey = useRef('');
  const pendingRandom = useRef(false);
  const lastWheelAt = useRef(0);
  const lastWheelEventAt = useRef(0);
  const wheelInertiaLocked = useRef(false);
  const chromeTimer = useRef(null);
  const itemsRef = useRef([]);
  const loadedListKey = useRef('');
  const episodeNavigatorRef = useRef(null);

  const cacheKey = useMemo(
    () => feedCacheKey(revision, 'hongguo', tab === 'ranking' ? 'ranking:hot-drama' : category, catalogChannel),
    [revision, category, catalogChannel, tab],
  );
  const followedItems = useMemo(() => library.items
    .filter(item => item.favorite && /^\d{6,30}$/.test(String(item.id)))
    .map(item => ({ series_id: String(item.id), series_title: item.title, cover: item.cover })), [library.items]);
  const orderedItems = useMemo(() => {
    if (tab !== 'guess' || items.length < 2) return items;
    const offset = ((guessSeed % items.length) + items.length) % items.length;
    return [...items.slice(offset), ...items.slice(0, offset)];
  }, [guessSeed, items, tab]);
  const baseVisibleItems = useMemo(() => {
    const base = filterHiddenItems(tab === 'follow' ? followedItems : orderedItems, hiddenIds);
    const filtered = tab === 'follow' ? base : applyTasteFilter(base, tastePrefs);
    if (pinnedItem && !filtered.some(item => item.series_id === pinnedItem.series_id)) {
      return [pinnedItem, ...filtered];
    }
    return filtered;
  }, [followedItems, hiddenIds, orderedItems, pinnedItem, tab, tastePrefs]);
  const visibleItems = useMemo(() => {
    if (!seasonOverride?.item?.series_id) return baseVisibleItems;
    if (baseVisibleItems.some(item => item.series_id === seasonOverride.item.series_id)) {
      return baseVisibleItems;
    }
    const anchorIdx = baseVisibleItems.findIndex(item => item.series_id === seasonOverride.anchorId);
    if (anchorIdx >= 0) {
      const next = baseVisibleItems.slice();
      next[anchorIdx] = seasonOverride.item;
      return next;
    }
    return [seasonOverride.item, ...baseVisibleItems];
  }, [baseVisibleItems, seasonOverride]);
  const currentIndex = playing ? visibleItems.findIndex(item => item.series_id === target?.seriesId) : -1;
  const selected = visibleItems[currentIndex >= 0 ? currentIndex : index] || null;
  const favorite = !!selected && library.items.some(item => item.id === selected.series_id && item.favorite);
  const episodeIndex = playbackState?.currentIndex || 1;
  const episodeId = playbackState?.episodeId || '';
  const totalEpisodes = playbackState?.total || selected?.episode_count || 0;
  const publicKey = selected ? `${selected.series_id}:${episodeId}` : '';
  const publicDetails = publicResult?.key === publicKey ? publicResult.data : null;
  const commentReviews = publicDetails?.[episodeId ? 'episode_reviews' : 'reviews'];
  const commentItems = Array.isArray(commentReviews?.items)
    ? commentReviews.items.filter(item => item && typeof item.content === 'string')
    : [];
  const commentTotal = Number.isFinite(commentReviews?.total) ? commentReviews.total : commentItems.length;
  const seriesReviews = publicDetails?.reviews;
  const seriesReviewItems = Array.isArray(seriesReviews?.items)
    ? seriesReviews.items.filter(item => item && typeof item.content === 'string')
    : [];
  const seriesReviewTotal = Number.isFinite(seriesReviews?.total) ? seriesReviews.total : seriesReviewItems.length;
  const seriesRating = Number.isFinite(publicDetails?.rating) && publicDetails.rating > 0
    ? publicDetails.rating
    : (Number.isFinite(selected?.score) && selected.score > 0 ? selected.score : null);
  const seriesRatingCount = Number.isFinite(publicDetails?.rating_count) && publicDetails.rating_count > 0
    ? publicDetails.rating_count
    : null;
  const seriesFavoriteCount = Number.isFinite(publicDetails?.favorite_count) && publicDetails.favorite_count > 0
    ? publicDetails.favorite_count
    : null;
  const episodeLiked = !!episodeId && !!library.items.find(item => item.id === selected?.series_id)?.liked_episode_ids?.includes(episodeId);
  const selectedLikeCount = [selected?.episode_like_count, selected?.like_count, selected?.series_like_count, selected?.digg_count]
    .find(v => Number.isFinite(v) && v >= 0);
  const publicLikeCount = Number.isFinite(publicDetails?.episode_like_count) ? publicDetails.episode_like_count
    : Number.isFinite(publicDetails?.like_count) ? publicDetails.like_count
    : Number.isFinite(selectedLikeCount) ? selectedLikeCount : null;
  const likeCount = publicLikeCount == null ? (episodeLiked ? 1 : null) : publicLikeCount + (episodeLiked ? 1 : 0);

  useEffect(() => subscribeLocalLibrary(setLibrary), []);
  useEffect(() => {
    let cancelled = false;
    const applySettings = s => {
      if (!s || typeof s !== 'object' || cancelled) return;
      const hasPrefer = Object.hasOwn(s, 'taste_prefer_tags');
      const hasBlock = Object.hasOwn(s, 'taste_block_tags');
      const hasDisliked = Object.hasOwn(s, 'disliked_series_ids');
      if (!hasPrefer && !hasBlock && !hasDisliked) return;
      setTastePrefs(prev => ({
        preferTags: hasPrefer ? (Array.isArray(s.taste_prefer_tags) ? s.taste_prefer_tags : []) : prev.preferTags,
        blockTags: hasBlock ? (Array.isArray(s.taste_block_tags) ? s.taste_block_tags : []) : prev.blockTags,
        dislikedIds: hasDisliked ? (Array.isArray(s.disliked_series_ids) ? s.disliked_series_ids : []) : prev.dislikedIds,
      }));
    };
    window.electronAPI?.getSettings?.().then(applySettings).catch(() => {});
    const onSettings = event => {
      const detail = event?.detail;
      applySettings(detail);
      if (detail?.__clearedDisliked) setHiddenIds(new Set());
    };
    window.addEventListener('hongguo-playback-settings', onSettings);
    return () => { cancelled = true; window.removeEventListener('hongguo-playback-settings', onSettings); };
  }, []);
  useEffect(() => { setCommentDraft(''); setContextMenu(null); }, [selected?.series_id]);
  useEffect(() => {
    if (!playing) setHoldSpeedActive(false);
  }, [playing]);
  useEffect(() => {
    if (!contextMenu) return undefined;
    const close = () => setContextMenu(null);
    const onKey = (event) => { if (event.key === 'Escape') setContextMenu(null); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('wheel', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);
  useEffect(() => { onStageChange?.(stageMode); }, [onStageChange, stageMode]);
  useEffect(() => () => onStageChange?.(false), [onStageChange]);
  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 2800);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!error || !playing) return undefined;
    const timer = setTimeout(() => setError(''), 5000);
    return () => clearTimeout(timer);
  }, [error, playing]);
  useEffect(() => {
    setIndex(value => Math.min(value, Math.max(0, visibleItems.length - 1)));
  }, [visibleItems.length]);
  useEffect(() => {
    if (!playing) return;
    if (currentIndex >= 0) {
      if (index !== currentIndex) setIndex(currentIndex);
      return;
    }
    // The current favorite may disappear from another page or window.
    playController.current?.abort();
    switchLock.current = false;
    autoStartKey.current = '';
    setSwitchingSeasonId('');
    setResolving(false);
    setPlaying(false);
    setPlaybackState(null);
    setCommentsOpen(false);
    onTargetChange?.(null);
  }, [currentIndex, index, onTargetChange, playing]);
  useEffect(() => {
    if (!active || !selected || (playing && !episodeId)) return undefined;
    const controller = new AbortController();
    setPublicLoading(true);
    setPublicError('');
    (async () => {
      try {
        const data = await waitForRequest(window.electronAPI.getPublicDetails(selected.series_id, episodeId || undefined), {
          signal: controller.signal,
          message: '公开评论加载超时，请重试',
        });
        if (controller.signal.aborted) return;
        if (!data?.success) throw new Error(data?.error || '公开评论暂时无法加载');
        setPublicResult({ key: publicKey, data });
        setLibrary(saveLocalSeries({
          id: selected.series_id,
          title: selected.series_title,
          cover: selected.cover,
          published_at: data.published_at,
        }));
      } catch (cause) {
        if (!controller.signal.aborted) setPublicError(cause.message || '公开评论暂时无法加载');
      } finally {
        if (!controller.signal.aborted) setPublicLoading(false);
      }
    })();
    return () => controller.abort();
  }, [active, commentRetry, episodeId, playing, publicKey, selected?.series_id, selected?.series_title, selected?.cover]);

  const loadList = useCallback(async (forceRefresh = false) => {
    if (!active || tab === 'follow') return;
    if (forceRefresh) {
      autoStartKey.current = '';
      playController.current?.abort();
      switchLock.current = false;
      setSwitchingSeasonId('');
      setSeasonOverride(null);
      setResolving(false);
      setPlaying(false);
      setPlaybackState(null);
      setCommentsOpen(false);
    }
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    setLoading(true);
    setError('');
    try {
      const previousIds = itemsRef.current.map(item => item.series_id);
      const first = await waitForRequest(window.electronAPI.browseList({
        source: 'hongguo', category, page: 1, forceRefresh, catalogChannel,
      }), { signal: controller.signal, message: '沉浸片单加载超时，请重试' });
      if (controller.signal.aborted) return;
      if (!first?.success) throw new Error(first?.error || '沉浸片单暂时不可用');
      let pool = normalizeImmersiveItems(first.results);
      let last = first;
      const previous = new Set(previousIds.map(String));
      const isRanking = tab === 'ranking';
      for (let page = 2; page <= FEED_MAX_PAGES && last.hasMore !== false; page += 1) {
        if (isRanking ? pool.length >= FEED_BATCH_SIZE : pool.filter(item => !previous.has(String(item.series_id))).length >= FEED_BATCH_SIZE) break;
        let result;
        try {
          result = await waitForRequest(window.electronAPI.browseList({
            source: 'hongguo', category, page, forceRefresh: false, catalogChannel,
          }), { signal: controller.signal, message: '沉浸片单加载超时，请重试' });
        } catch (cause) {
          if (controller.signal.aborted) return;
          break;
        }
        if (!result?.success) break;
        pool = normalizeImmersiveItems([...pool, ...(result.results || [])]);
        last = result;
      }
      const nextItems = isRanking
        ? pool.slice(0, FEED_BATCH_SIZE)
        : selectFeedBatch(pool, { size: FEED_BATCH_SIZE, previousIds });
      if (!nextItems.length) throw new Error('这个榜单暂时没有可刷的短剧');
      writeFeedCache(cacheKey, nextItems, Date.now());
      setItems(nextItems);
      loadedListKey.current = `${tab}:${cacheKey}`;
      setIndex(!isRanking && (forceRefresh || pendingRandom.current) ? randomFeedIndex(nextItems.length) : 0);
      pendingRandom.current = false;
    } catch (cause) {
      pendingRandom.current = false;
      if (!controller.signal.aborted) setError(cause.message || '沉浸片单加载失败，请重试');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [active, cacheKey, category, catalogChannel, tab]);

  useEffect(() => {
    const cached = readFeedCache(cacheKey)?.items;
    setItems(normalizeImmersiveItems(cached));
    setIndex(0);
  }, [cacheKey]);
  useEffect(() => {
    if (!active || tab === 'follow' || loadedListKey.current === `${tab}:${cacheKey}`) return undefined;
    loadList(false);
    return () => listController.current?.abort();
  }, [active, loadList, tab]);
  useEffect(() => () => { playController.current?.abort(); searchController.current?.abort(); }, []);
  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => searchInputRef.current?.focus?.(), 0);
    }
  }, [searchOpen]);

  const startItem = useCallback(async (item, nextIndex, { silentError = false, force = false } = {}) => {
    if (!item || (!force && (resolving || switchLock.current))) return false;
    switchLock.current = true;
    playController.current?.abort();
    const controller = new AbortController();
    playController.current = controller;
    setSwitchingSeasonId('');
    setResolving(true);
    setError('');
    setCommentsOpen(false);
    try {
      const playback = await playRecommendedDrama(window.electronAPI, item, { signal: controller.signal, navigate: false });
      controller.signal.throwIfAborted();
      if (playController.current !== controller) return false;
      onTargetChange?.(playback);
      if (Number.isSafeInteger(nextIndex)) setIndex(nextIndex);
      setPlaybackState({ currentIndex: playback.vidIndex, total: item.episode_count || 0, episodeId: '' });
      setPlaying(true);
      return true;
    } catch (cause) {
      if (!controller.signal.aborted && !silentError) {
        setError(summarizeImmersiveError(cause?.message));
      }
      return false;
    } finally {
      if (playController.current === controller) {
        setResolving(false);
        switchLock.current = false;
      }
    }
  }, [onTargetChange, resolving]);

  useEffect(() => {
    if (!active || loading || playing || resolving || !selected) return;
    const key = `${tab}:${category}:${index}:${selected.series_id}`;
    if (autoStartKey.current === key) return;
    autoStartKey.current = key;
    startItem(selected, index);
  }, [active, category, index, loading, playing, resolving, selected, startItem, tab]);

  const switchToSeason = useCallback(async (seasonItem) => {
    const targetId = String(seasonItem?.series_id || '').trim();
    if (!targetId) return false;
    if (seasonItem?.upcoming) {
      setNotice(t('该季尚未上线，暂不可播放'));
      return false;
    }
    if (selected && targetId === String(selected.series_id)) return false;
    switchLock.current = true;
    playController.current?.abort();
    const controller = new AbortController();
    playController.current = controller;
    setSwitchingSeasonId(targetId);
    setResolving(true);
    setError('');
    const nextItem = {
      series_id: targetId,
      series_title: String(seasonItem?.series_title || '').trim() || selected?.series_title || targetId,
      cover: seasonItem?.cover || selected?.cover || '',
      episode_count: Number(seasonItem?.episode_count || seasonItem?.total || 0) || 0,
      ...(Array.isArray(seasonItem?.tags) ? { tags: seasonItem.tags } : {}),
    };
    try {
      const playback = await playRecommendedDrama(window.electronAPI, nextItem, { signal: controller.signal, navigate: false });
      controller.signal.throwIfAborted();
      if (playController.current !== controller) return false;
      const existingBaseIndex = baseVisibleItems.findIndex(item => item.series_id === targetId);
      let nextIndex = index;
      if (existingBaseIndex >= 0) {
        setSeasonOverride(null);
        nextIndex = existingBaseIndex;
      } else if (pinnedItem && selected?.series_id === pinnedItem.series_id) {
        setSeasonOverride(null);
        setPinnedItem(nextItem);
        nextIndex = 0;
      } else {
        const anchorId = seasonOverride?.item?.series_id === selected?.series_id
          ? seasonOverride.anchorId
          : String(selected?.series_id || '');
        const anchorIndex = baseVisibleItems.findIndex(item => item.series_id === anchorId);
        setSeasonOverride({ anchorId, item: nextItem });
        nextIndex = anchorIndex >= 0 ? anchorIndex : 0;
      }
      onTargetChange?.(playback);
      setIndex(nextIndex);
      setPlaybackState({ currentIndex: playback.vidIndex, total: nextItem.episode_count || 0, episodeId: '' });
      setPlaying(true);
      setNotice(t('已切换至《{0}》', [nextItem.series_title]));
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(summarizeImmersiveError(cause?.message));
      }
      return false;
    } finally {
      if (playController.current === controller) {
        setSwitchingSeasonId('');
        setResolving(false);
        switchLock.current = false;
      }
    }
  }, [baseVisibleItems, index, onTargetChange, pinnedItem, seasonOverride, selected]);

  const moveBy = useCallback(async delta => {
    if (resolving || visibleItems.length < 2) return;
    const step = delta >= 0 ? 1 : -1;
    let candidateIndex = stepFeedIndex(index, visibleItems.length, step);
    if (candidateIndex === index) return;
    if (!playing) {
      setPlaybackState(null);
      setCommentsOpen(false);
      setIndex(candidateIndex);
      return;
    }
    const maxTries = Math.min(IMMERSIVE_AUTO_SKIP_LIMIT + 1, visibleItems.length - 1);
    for (let attempt = 0; attempt < maxTries; attempt += 1) {
      const candidate = visibleItems[candidateIndex];
      if (!candidate) break;
      const isLast = attempt === maxTries - 1;
      const ok = await startItem(candidate, candidateIndex, { silentError: !isLast });
      if (ok) {
        if (attempt > 0) setNotice(t('前一部短剧接口受限，已自动切换下一部'));
        return;
      }
      candidateIndex = stepFeedIndex(candidateIndex, visibleItems.length, step);
      if (candidateIndex === index) break;
    }
  }, [index, playing, resolving, startItem, visibleItems]);

  const handleImmersiveEpisodeEnded = useCallback(() => {
    if (lockSeriesRef.current) return;
    moveBy(1);
  }, [moveBy]);

  const navigate = useCallback(delta => {
    if (lockSeries && playing) {
      episodeNavigatorRef.current?.(delta);
      return;
    }
    moveBy(delta);
  }, [lockSeries, moveBy, playing]);

  const scheduleChromeHide = useCallback(() => {
    clearTimeout(chromeTimer.current);
    if (active && playing && !commentsOpen && !searchOpen && !resolving) {
      chromeTimer.current = setTimeout(() => setChromeVisible(false), 2500);
    }
  }, [active, commentsOpen, playing, resolving, searchOpen]);
  const revealChrome = useCallback(() => {
    clearTimeout(chromeTimer.current);
    setChromeVisible(true);
    if (!paused) scheduleChromeHide();
  }, [paused, scheduleChromeHide]);
  const handlePlaybackPausedChange = useCallback((value, details = {}) => {
    setPaused(value);
    if (value) {
      clearTimeout(chromeTimer.current);
      if (!details.automatic) setChromeVisible(true);
      return;
    }
    scheduleChromeHide();
  }, [scheduleChromeHide]);
  const handlePlaybackTransitionChange = useCallback(value => {
    setAutoTransitioning(value);
    clearTimeout(chromeTimer.current);
    if (value) setChromeVisible(false);
    else scheduleChromeHide();
  }, [scheduleChromeHide]);
  const recommendRandom = useCallback(async () => {
    if (resolving || visibleItems.length < 1) return;
    const nextIndex = randomFeedIndex(visibleItems.length, index);
    const nextItem = visibleItems[nextIndex];
    if (!nextItem) return;
    revealChrome();
    await startItem(nextItem, nextIndex);
  }, [index, resolving, revealChrome, startItem, visibleItems]);
  const refreshFeed = useCallback(() => {
    setPinnedItem(null);
    setSeasonOverride(null);
    setSwitchingSeasonId('');
    if (tab !== 'follow') {
      loadList(true);
      return;
    }
    const next = readLocalLibrary();
    setLibrary(next);
    setError(next.error || '');
    setIndex(0);
    if (!next.error) setNotice(t('已刷新关注列表'));
  }, [loadList, tab]);
  const retryCurrent = useCallback(() => {
    if (selected) {
      startItem(selected, index);
      return;
    }
    if (tab !== 'follow') loadList(true);
  }, [index, loadList, selected, startItem, tab]);
  useEffect(() => {
    clearTimeout(chromeTimer.current);
    if (!active) return undefined;
    if (!playing || resolving || commentsOpen || searchOpen) {
      setChromeVisible(true);
      return undefined;
    }
    if (!paused) scheduleChromeHide();
    return () => clearTimeout(chromeTimer.current);
  }, [active, commentsOpen, paused, playing, resolving, scheduleChromeHide, searchOpen]);
  useEffect(() => {
    const node = feedRef.current;
    if (!active || !node) return undefined;
    const wake = () => revealChrome();
    node.addEventListener('pointermove', wake, { passive: true });
    node.addEventListener('pointerdown', wake, { passive: true });
    return () => {
      node.removeEventListener('pointermove', wake);
      node.removeEventListener('pointerdown', wake);
    };
  }, [active, revealChrome]);

  useEffect(() => {
    if (!active) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || event.repeat || searchOpen || resolving
        || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
        || event.target?.closest?.('input, textarea, select, [contenteditable="true"]')
        || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const boundKey = shortcutKey(event);
      const activeShortcuts = boundKey ? readShortcuts() : null;
      if (activeShortcuts && SHORTCUT_ACTIONS.some(item => item.id !== 'previous' && item.id !== 'next' && activeShortcuts[item.id] === boundKey)) return;
      event.preventDefault();
      event.stopPropagation();
      revealChrome();
      navigate(event.key === 'ArrowDown' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, navigate, resolving, revealChrome, searchOpen]);

  useEffect(() => {
    if (!active) return undefined;
    const onEscape = event => {
      if (event.key !== 'Escape' || (!commentsOpen && !searchOpen && !stageMode)) return;
      event.preventDefault();
      event.stopPropagation();
      if (searchOpen) setSearchOpen(false);
      else if (commentsOpen) setCommentsOpen(false);
      else setStageMode(false);
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [active, commentsOpen, searchOpen, stageMode]);

  const onWheel = useCallback(event => {
    if (!active || searchOpen || resolving
      || event.target?.closest?.('.player-controls, .immersive-comments, .immersive-search-panel, button, input, select, textarea, a')) return;
    const now = Date.now();
    const action = wheelFeedAction({
      now,
      deltaY: event.deltaY,
      lastEventAt: lastWheelEventAt.current,
      lastNavigationAt: lastWheelAt.current,
      locked: wheelInertiaLocked.current,
    });
    lastWheelEventAt.current = action.lastEventAt;
    wheelInertiaLocked.current = action.locked;
    if (action.preventDefault) event.preventDefault();
    if (!action.navigate) return;
    revealChrome();
    lastWheelAt.current = action.lastNavigationAt;
    navigate(event.deltaY > 0 ? 1 : -1);
  }, [active, navigate, resolving, revealChrome, searchOpen]);
  useEffect(() => {
    const node = feedRef.current;
    if (!active || !node) return undefined;
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [active, onWheel]);

  const switchTab = next => {
    setSearchOpen(false);
    setPinnedItem(null);
    setSeasonOverride(null);
    setSwitchingSeasonId('');
    if (next === 'follow') {
      if (tab === 'follow') return;
      autoStartKey.current = '';
      playController.current?.abort();
      listController.current?.abort();
      switchLock.current = false;
      setResolving(false);
      setLoading(false);
      setPlaying(false);
      setPlaybackState(null);
      setCommentsOpen(false);
      setError('');
      setIndex(0);
      setTab('follow');
      return;
    }
    const nextCategory = (next === 'guess' || next === 'ranking') ? 'hot-drama' : next;
    if (next === 'hot-drama' && tab === 'hot-drama' && category === 'hot-drama') {
      recommendRandom();
      return;
    }
    if (next === 'ranking' && tab === 'ranking') {
      setIndex(0);
      return;
    }
    autoStartKey.current = '';
    playController.current?.abort();
    switchLock.current = false;
    setResolving(false);
    setPlaying(false);
    setPlaybackState(null);
    setCommentsOpen(false);
    setError('');
    setIndex(0);
    setTab(next);
    if (next === 'guess') setGuessSeed(Math.floor(Math.random() * 1e9));
    pendingRandom.current = next === 'hot-drama';
    if (next === 'ranking' || tab === 'ranking' || nextCategory !== category) {
      setLoading(true);
    }
    if (nextCategory !== category) setCategory(nextCategory);
  };

  const runImmersiveSearch = async event => {
    event?.preventDefault?.();
    const keyword = searchQuery.trim();
    if (!keyword || !window.electronAPI?.searchSeries) return;
    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = controller;
    setSearchLoading(true);
    setSearchError('');
    setSearchSearched(true);
    try {
      const res = await waitForRequest(window.electronAPI.searchSeries(keyword, { source: 'hongguo' }), {
        signal: controller.signal,
        message: '搜索超时，请重试',
      });
      if (controller.signal.aborted) return;
      if (!res?.success) throw new Error(res?.error || '搜索失败，请重试');
      setSearchResults(normalizeImmersiveItems(res.results).slice(0, 50));
    } catch (cause) {
      if (!controller.signal.aborted) {
        setSearchResults([]);
        setSearchError(cause?.message || '搜索失败，请重试');
      }
    } finally {
      if (!controller.signal.aborted) setSearchLoading(false);
    }
  };

  const playSearchResult = async item => {
    if (!item) return;
    setSearchOpen(false);
    setSeasonOverride(null);
    const existingIndex = baseVisibleItems.findIndex(row => row.series_id === item.series_id);
    if (existingIndex >= 0) {
      await startItem(baseVisibleItems[existingIndex], existingIndex, { force: true });
      return;
    }
    setPinnedItem(item);
    await startItem(item, 0, { force: true });
  };

  const toggleFavorite = () => {
    if (!selected) return;
    const result = saveLocalSeries({
      id: selected.series_id,
      title: selected.series_title,
      cover: selected.cover,
      favorite: !favorite,
    });
    setLibrary(result);
    setNotice(result.error ? t(result.error) : t(favorite ? '已取消收藏' : '已收藏到本机'));
  };

  const toggleSeriesLock = () => {
    const next = !lockSeries;
    lockSeriesRef.current = next;
    setLockSeries(next);
    try { window.localStorage.setItem(SERIES_LOCK_KEY, String(next)); } catch {}
    setNotice(t(next ? '已锁定本剧：滚轮和方向键切换上下集' : '已解锁：滚轮和方向键恢复切换短剧'));
  };

  const toggleLike = () => {
    if (!selected || !episodeId) return;
    const likedIds = library.items.find(item => item.id === selected.series_id)?.liked_episode_ids || [];
    const next = episodeLiked ? likedIds.filter(value => value !== episodeId) : [...likedIds, episodeId];
    const result = saveLocalSeries({
      id: selected.series_id,
      title: selected.series_title,
      cover: selected.cover,
      liked_episode_ids: next,
    });
    setLibrary(result);
    setNotice(result.error ? t(result.error) : t(episodeLiked ? '已取消点赞' : '已点赞'));
  };

  const copyShare = async () => {
    if (!selected) return;
    try {
      let text = officialShareUrl(selected.series_id);
      if (window.electronAPI?.generateShareLink) {
        const res = await window.electronAPI.generateShareLink({
          seriesId: selected.series_id,
          seriesTitle: selected.series_title,
          vidIndex: episodeIndex,
        });
        if (res?.success && res.url) text = selected.series_title ? `《${selected.series_title}》 ${res.url}` : res.url;
      }
      await navigator.clipboard.writeText(text);
      setNotice('分享链接已复制');
    } catch {
      setNotice('复制失败，请重试');
    }
  };

  const submitImmersiveComment = async event => {
    event?.preventDefault?.();
    const content = commentDraft.trim();
    if (!selected || !content || commentSending || !window.electronAPI?.publishAccountInteraction) return;
    setCommentSending(true);
    try {
      const res = await window.electronAPI.publishAccountInteraction({
        kind: 'comments',
        seriesId: selected.series_id,
        videoId: episodeId || selected.series_id,
        text: content,
      });
      if (!res?.success) throw new Error(res?.error || '发表评论失败，请先登录红果账号');
      setLocalComments(prev => [{
        series_id: selected.series_id,
        author: t('我'),
        content,
        created_at: Date.now(),
        likes: 0,
      }, ...prev]);
      setCommentDraft('');
      setNotice('评论已发送');
    } catch (failure) {
      setNotice(failure.message || '发表评论失败，请先登录红果账号');
    } finally {
      setCommentSending(false);
    }
  };

  const downloadCurrent = async () => {
    if (!selected || !playing) return;
    try {
      const result = await window.electronAPI.downloadSingleEpisode(selected.series_id, episodeIndex, 'auto');
      setNotice(result?.success ? t('第 {0} 集已加入下载队列', [episodeIndex]) : result?.error || t('加入下载失败'));
    } catch (cause) {
      setNotice(cause.message || t('加入下载失败'));
    }
  };

  const hideCurrent = async () => {
    if (!selected || resolving || switchLock.current) return;
    const id = String(selected.series_id);
    const nextHidden = new Set(hiddenIds);
    nextHidden.add(id);
    const nextDislikedIds = [...new Set([id, ...(tastePrefs.dislikedIds || [])])].slice(0, 300);
    const nextTastePrefs = { ...tastePrefs, dislikedIds: nextDislikedIds };
    const sourceItems = tab === 'follow' ? followedItems : orderedItems;
    const filteredBase = filterHiddenItems(sourceItems, nextHidden);
    const nextItems = tab === 'follow' ? filteredBase : applyTasteFilter(filteredBase, nextTastePrefs);
    const nextIndex = Math.min(index, Math.max(0, nextItems.length - 1));
    const nextItem = nextItems[nextIndex];
    if (nextItem && playing && !await startItem(nextItem, nextIndex)) return;
    if (seasonOverride?.item?.series_id === id || seasonOverride?.anchorId === id) {
      setSeasonOverride(null);
    }
    setHiddenIds(nextHidden);
    writeHiddenIds(nextHidden);
    window.electronAPI?.dislikeSeries?.(id, true).catch(() => {});
    setTastePrefs(nextTastePrefs);
    window.dispatchEvent(new CustomEvent('hongguo-playback-settings', {
      detail: {
        taste_prefer_tags: nextTastePrefs.preferTags,
        taste_block_tags: nextTastePrefs.blockTags,
        disliked_series_ids: nextDislikedIds,
      },
    }));
    setIndex(nextIndex);
    if (!nextItem) {
      setPlaying(false);
      setPlaybackState(null);
      setCommentsOpen(false);
      onTargetChange?.(null);
    }
    setNotice(t('已隐藏《{0}》', [selected.series_title]));
  };

  const restoreHidden = () => {
    const next = new Set();
    setHiddenIds(next);
    writeHiddenIds(next);
    setTastePrefs(prev => ({ ...prev, dislikedIds: [] }));
    window.electronAPI?.saveSettings?.({ disliked_series_ids: [] }).catch(() => {});
    window.dispatchEvent(new CustomEvent('hongguo-playback-settings', {
      detail: {
        taste_prefer_tags: tastePrefs.preferTags,
        taste_block_tags: tastePrefs.blockTags,
        disliked_series_ids: [],
        __clearedDisliked: true,
      },
    }));
    setIndex(0);
  };

  const selectedTags = [
    totalEpisodes > 0 ? t('{0} 集', [totalEpisodes]) : '',
    ...(selected?.tags || []),
  ].filter(Boolean).join(' · ');
  const playbackMeta = playing && totalEpisodes > 0
    ? t('第 {0} 集 / 共 {1} 集', [episodeIndex, totalEpisodes])
    : selectedTags;
  const selectedIntro = publicDetails?.description || selected?.intro || selected?.series_intro || selected?.description || '';

  const openDrawer = useCallback((nextTab = 'comments') => {
    if (!selected) return;
    if (commentsOpen && drawerTab === nextTab) {
      setCommentsOpen(false);
      revealChrome();
      return;
    }
    setSearchOpen(false);
    setDrawerTab(nextTab);
    setCommentsOpen(true);
    revealChrome();
    if (!publicLoading && (publicError || !publicDetails)) setCommentRetry(value => value + 1);
  }, [commentsOpen, drawerTab, publicDetails, publicError, publicLoading, revealChrome, selected]);

  const handleVideoContextMenu = (event) => {
    if (!playing || !selected) return;
    if (event.target?.closest?.('.player-controls, .immersive-comments, .immersive-context-menu, button, input, select, textarea, a')) return;
    event.preventDefault();
    const rect = feedRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = Math.max(12, Math.min(event.clientX - rect.left, rect.width - 148));
    const y = Math.max(12, Math.min(event.clientY - rect.top, rect.height - 56));
    setContextMenu({ x, y });
  };

  return <section ref={feedRef} onContextMenu={handleVideoContextMenu} className={`immersive-feed ${stageMode ? 'is-stage' : ''} ${playing ? 'is-playing' : ''} ${commentsOpen ? 'has-comments' : ''} ${playing && !commentsOpen && !searchOpen && (autoTransitioning || holdSpeedActive || !chromeVisible) ? 'chrome-hidden' : ''}`} aria-label={t('沉浸刷剧')}>
    <div className="immersive-backdrop" aria-hidden="true">
      {selected?.cover && <img src={selected.cover} alt="" />}
    </div>
    <div className="immersive-shade" aria-hidden="true" />

    {playing && currentIndex >= 0 && selected && <div className="immersive-player">
      <Player immersive target={target} active={active} reserveVerticalNavigation
        episodesOpen={false} setEpisodesOpen={noop}
        episodeNavigatorRef={episodeNavigatorRef}
        seriesLocked={lockSeries} onToggleSeriesLock={toggleSeriesLock}
        onSelectSeason={switchToSeason} switchingSeasonId={switchingSeasonId}
        onImmersiveEpisodeEnded={handleImmersiveEpisodeEnded}
        onNavigate={onNavigate} onPlaybackStateChange={setPlaybackState} onPlaybackPausedChange={handlePlaybackPausedChange}
        onPlaybackTransitionChange={handlePlaybackTransitionChange} onHoldSpeedChange={setHoldSpeedActive} />
    </div>}

    <div className="immersive-overlay">
      <header className="immersive-top">
        <div className="immersive-brand">
          <Sparkles size={18} />
          <span>
            {selected ? (
              <button
                type="button"
                className="immersive-title-trigger"
                title={t('查看评分与剧评')}
                onClick={() => openDrawer('details')}
              >
                <strong>{tc(selected.series_title)}</strong>
              </button>
            ) : (
              <strong>{t('沉浸刷剧')}</strong>
            )}
            {playing && <small>{t('第 {0} 集', [episodeIndex])}</small>}
          </span>
        </div>
        <div className="immersive-categories" role="group" aria-label={t('选择沉浸片单')}>
          {IMMERSIVE_TABS.map(([value, label]) => <button key={value} type="button"
            aria-pressed={tab === value} aria-label={value === 'hot-drama' ? t('推荐，随机播放一部短剧') : t(label)}
            className={tab === value ? 'active' : ''} onClick={() => switchTab(value)}>
            {t(label)}
          </button>)}
          <button type="button" className={`immersive-search-trigger ${searchOpen ? 'active' : ''}`}
            aria-label={t('搜索短剧')} title={t('搜索短剧')} aria-expanded={searchOpen}
            onClick={() => {
              setSearchOpen(value => !value);
              setCommentsOpen(false);
              revealChrome();
            }}>
            <Search size={15} />
          </button>
        </div>
        <div className="immersive-top-actions">
          <button type="button" className="immersive-refresh" disabled={loading || resolving}
            onClick={refreshFeed}><RefreshCw size={16} className={loading ? 'spin' : ''} />{t('刷新')}</button>
          <button type="button" className="immersive-stage-toggle" aria-pressed={stageMode}
            onClick={() => setStageMode(value => !value)}>
            {stageMode ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            {t(stageMode ? '退出沉浸' : '沉浸')}
          </button>
        </div>
      </header>

      {searchOpen && <div className="immersive-search-panel" role="dialog" aria-label={t('搜索短剧')} onPointerDown={event => event.stopPropagation()}>
        <form className="immersive-search-form" onSubmit={runImmersiveSearch}>
          <Search size={16} className="immersive-search-icon" />
          <input ref={searchInputRef} type="search" value={searchQuery}
            placeholder={t('输入剧名搜索并直接播放…')}
            aria-label={t('输入剧名搜索')}
            onChange={event => setSearchQuery(event.target.value)} />
          {searchQuery && <button type="button" className="immersive-search-clear" aria-label={t('清空')}
            onClick={() => { setSearchQuery(''); setSearchResults([]); setSearchError(''); setSearchSearched(false); searchInputRef.current?.focus?.(); }}>
            <X size={14} />
          </button>}
          <button type="submit" className="immersive-search-submit" disabled={searchLoading || !searchQuery.trim()}>
            {t(searchLoading ? '搜索中…' : '搜索')}
          </button>
          <button type="button" className="immersive-search-close" aria-label={t('关闭')} onClick={() => setSearchOpen(false)}>
            <X size={16} />
          </button>
        </form>
        <div className="immersive-search-body">
          {searchLoading && <p className="immersive-search-status" role="status"><RefreshCw size={15} className="spin" />{t('正在搜索…')}</p>}
          {!searchLoading && searchError && <p className="immersive-search-status is-error" role="alert">{t(searchError)}</p>}
          {!searchLoading && !searchError && searchSearched && !searchResults.length && (
            <p className="immersive-search-status">{t('未找到相关红果短剧')}</p>
          )}
          {!searchLoading && searchResults.length > 0 && (
            <div className="immersive-search-results">
              {searchResults.map(item => (
                <button key={item.series_id} type="button" className="immersive-search-item" onClick={() => playSearchResult(item)}>
                  {item.cover ? <img src={item.cover} alt="" /> : <span className="immersive-search-thumb-fallback"><Film size={16} /></span>}
                  <span className="immersive-search-item-meta">
                    <strong>{tc(item.series_title)}</strong>
                    <small>{item.episode_count > 0 ? t('{0} 集', [item.episode_count]) : tc(item.intro || item.series_intro || '')}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
          {onNavigate && discoverEnabled && (
            <div className="immersive-search-foot">
              <button type="button" className="immersive-search-full-link" onClick={() => { setSearchOpen(false); onNavigate('browse'); }}>
                {t('前往完整搜索页')}
              </button>
            </div>
          )}
        </div>
      </div>}

      {!playing && <div className="immersive-start">
        {(loading || resolving) ? <div className="immersive-loading" role="status">
          <RefreshCw size={24} className="spin" />{t(resolving ? '正在打开…' : '正在加载片单…')}
        </div> : !selected ? <div className="immersive-empty">
            <Film size={30} />
            <p>{t(tab === 'follow' ? '还没有关注的短剧，点右侧收藏后会出现在这里' : error || '还没有可刷的短剧')}</p>
            {hiddenIds.size > 0 && <button type="button" className="btn btn-outline" onClick={restoreHidden}>{t('恢复不想看的剧')}</button>}
            {tab !== 'follow' && <button type="button" className="btn btn-outline" onClick={() => loadList(true)}>{t('重新加载')}</button>}
          </div> : null}
      </div>}

      {playing && selected && <aside className="immersive-actions" aria-label={t('沉浸刷剧操作')}>
        <button type="button" className={episodeLiked ? 'active' : ''} aria-label={t(episodeLiked ? '已点赞' : '点赞')} title={t(episodeLiked ? '已点赞' : '点赞')} aria-pressed={episodeLiked} disabled={!episodeId} onClick={toggleLike}>
          <Heart size={22} />{likeCount > 0 && <small>{formatCount(likeCount)}</small>}
        </button>
        <button type="button" aria-label={t('评论')} title={t('评论')} onClick={() => openDrawer('comments')}>
          <MessageSquare size={22} />{commentTotal > 0 && <small>{formatCount(commentTotal)}</small>}
        </button>
        <button type="button" aria-label={t('下载')} onClick={downloadCurrent} disabled={!playing || resolving} title={playing ? t('下载当前集') : t('播放后可下载当前集')}>
          <Download size={22} />
        </button>
        <button type="button" aria-label={t('分享')} title={t('分享')} onClick={copyShare}><Share2 size={22} /></button>
        <button type="button" className={favorite ? 'active' : ''} aria-label={t(favorite ? '已收藏' : '收藏')} title={t(favorite ? '已收藏' : '收藏')} aria-pressed={favorite} onClick={toggleFavorite}>
          <Bookmark size={22} />
        </button>
      </aside>}

      {contextMenu && playing && selected && (
        <div
          className="immersive-context-menu"
          role="menu"
          aria-label={t('视频操作')}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onPointerDown={event => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            disabled={resolving}
            onClick={() => { setContextMenu(null); hideCurrent(); }}
          >
            <X size={15} />
            <span>{t('不喜欢')}</span>
          </button>
        </div>
      )}

      {playing && selected && <footer className="immersive-bottom">
        <div>
          <p className="immersive-title-row">
            <button
              type="button"
              className="immersive-title-trigger"
              title={t('点击查看评分与剧评')}
              onClick={() => openDrawer('details')}
            >
              <strong>{tc(selected.series_title)}</strong>
            </button>
            <span>{tab === 'ranking' && selected.series_id !== pinnedItem?.series_id ? t('榜单第 {0} 名', [index + 1]) : t('第 {0} / {1} 部', [index + 1, visibleItems.length])}</span>
          </p>
          {playbackMeta && <p className="immersive-tags">{playbackMeta}</p>}
          {selectedIntro && <p className="immersive-bottom-intro">{selectedIntro}</p>}
        </div>
        <p className="immersive-hint">{t(lockSeries ? '本剧已锁定 · 滚轮或 ↑ ↓ 切换上下集' : '滚轮或 ↑ ↓ 切换 · 空格播放 / 暂停')}</p>
      </footer>}

      {error && <div className="immersive-error" role="alert">
        <span>{t(error)}</span>
        <button type="button" onClick={retryCurrent}>{t('重试')}</button>
        {visibleItems.length > 1 && <button type="button" onClick={() => moveBy(1)}>{t('换一部')}</button>}
      </div>}
      {notice && <div className="immersive-notice" role="status">{t(notice)}</div>}
    </div>

    {commentsOpen && selected && <aside className="immersive-comments" aria-label={t(drawerTab === 'details' ? '剧集详情与剧评' : '评论')}>
      <div className="immersive-comments-head">
        <div className="immersive-drawer-tabs" role="tablist" aria-label={t('剧集信息与评论切换')}>
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'details'}
            className={drawerTab === 'details' ? 'active' : ''}
            onClick={() => setDrawerTab('details')}
          >
            {t('剧集详情')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawerTab === 'comments'}
            className={drawerTab === 'comments' ? 'active' : ''}
            onClick={() => setDrawerTab('comments')}
          >
            {t('评论')}{commentTotal > 0 ? ` · ${formatCount(commentTotal)}` : ''}
          </button>
        </div>
        <button type="button" aria-label={t('关闭')} onClick={() => setCommentsOpen(false)}><X size={18} /></button>
      </div>
      {drawerTab === 'details' ? (
        <div className="immersive-comment-list immersive-details-panel" aria-busy={publicLoading}>
          <div className="immersive-detail-hero">
            {selected.cover && <img className="immersive-detail-cover" src={selected.cover} alt="" referrerPolicy="no-referrer" />}
            <div className="immersive-detail-summary">
              <h3>{tc(selected.series_title)}</h3>
              <div className="immersive-detail-metrics">
                {seriesRating != null && (
                  <span className="immersive-detail-score">
                    <strong>{seriesRating}</strong>
                    <small>{t('分')}{seriesRatingCount ? ` · ${formatCount(seriesRatingCount)}${t('人评')}` : ''}</small>
                  </span>
                )}
                {totalEpisodes > 0 && <span className="immersive-detail-chip">{t('{0} 集', [totalEpisodes])}</span>}
                {seriesFavoriteCount != null && <span className="immersive-detail-chip">{t('收藏 {0}', [formatCount(seriesFavoriteCount)])}</span>}
              </div>
              {!!selected.tags?.length && (
                <div className="immersive-detail-tags">
                  {selected.tags.slice(0, 6).map(tag => <span key={tag}>{tc(t(tag))}</span>)}
                </div>
              )}
            </div>
          </div>
          {selectedIntro && <Synopsis className="immersive-detail-intro" text={selectedIntro} />}
          <div className="immersive-detail-section-head">
            <strong>{t('剧评')}{seriesReviewTotal > 0 ? ` · ${formatCount(seriesReviewTotal)}` : ''}</strong>
          </div>
          {publicLoading && !seriesReviewItems.length && <p className="immersive-comment-status" role="status">{t('正在加载剧评…')}</p>}
          {!publicLoading && publicError && <div className="immersive-comment-status" role="alert">
            <span>{t(publicError)}</span>
            <button type="button" onClick={() => setCommentRetry(value => value + 1)}>{t('重试')}</button>
          </div>}
          {!publicLoading && !publicError && !seriesReviewItems.length && <p className="immersive-comment-status">{t('暂无可显示的公开剧评')}</p>}
          {seriesReviewItems.map((item, itemIndex) => {
            const author = typeof item.author === 'string' && item.author.trim() ? item.author.trim() : t('公开用户');
            const likes = Number.isFinite(item.likes) ? item.likes : Number.isFinite(item.like_count) ? item.like_count : null;
            const rating = Number.isFinite(item.rating) && item.rating > 0 ? item.rating : null;
            return <article className="immersive-comment" key={`review:${item.created_at || ''}:${itemIndex}`}>
              <span className="immersive-comment-avatar" aria-hidden="true">{author.slice(0, 1)}</span>
              <div>
                <div className="immersive-comment-meta">
                  <strong>{author}{rating != null ? ` · ${rating}${t('分')}` : ''}</strong>
                  {likes != null && <span><Heart size={14} />{formatCount(likes)}</span>}
                </div>
                <p>{tc(item.content)}</p>
                <small>{formatCommentDate(item.created_at)}{item.reply_count > 0 ? ` · ${t('回复 {0}', [item.reply_count])}` : ''}</small>
              </div>
            </article>;
          })}
        </div>
      ) : (
      <>
      <div className="immersive-comment-list" aria-busy={publicLoading}>
        {publicLoading && !commentItems.length && <p className="immersive-comment-status" role="status">{t('正在加载评论…')}</p>}
        {!publicLoading && publicError && <div className="immersive-comment-status" role="alert">
          <span>{t(publicError)}</span>
          <button type="button" onClick={() => setCommentRetry(value => value + 1)}>{t('重试')}</button>
        </div>}
        {!publicLoading && !publicError && !commentItems.length && !localComments.some(item => item.series_id === selected.series_id) && <p className="immersive-comment-status">{t('本集暂无可显示的公开评论')}</p>}
        {[...localComments.filter(item => item.series_id === selected.series_id), ...commentItems].map((item, itemIndex) => {
          const author = typeof item.author === 'string' && item.author.trim() ? item.author.trim() : t('公开用户');
          const likes = Number.isFinite(item.likes) ? item.likes : Number.isFinite(item.like_count) ? item.like_count : null;
          return <article className="immersive-comment" key={`${item.created_at || ''}:${itemIndex}`}>
            <span className="immersive-comment-avatar" aria-hidden="true">{author.slice(0, 1)}</span>
            <div>
              <div className="immersive-comment-meta"><strong>{author}</strong>{likes != null && <span><Heart size={14} />{formatCount(likes)}</span>}</div>
              <p>{tc(item.content)}</p>
              <small>{formatCommentDate(item.created_at)}{item.reply_count > 0 ? ` · ${t('回复 {0}', [item.reply_count])}` : ''}</small>
            </div>
          </article>;
        })}
        {commentItems.length > 0 && commentTotal > commentItems.length && <p className="immersive-comment-limit">
          {t('官网仅展示部分公开评论，更多评论请到红果 App 查看。')}
        </p>}
      </div>
      <form className="immersive-comment-compose" onSubmit={submitImmersiveComment}>
        <textarea aria-label={t('评论输入')} maxLength={500} value={commentDraft} disabled={commentSending || !window.electronAPI?.publishAccountInteraction}
          placeholder={t(window.electronAPI?.publishAccountInteraction ? '发表评论（需已登录红果账号）…' : '公开评论只读')}
          onChange={event => setCommentDraft(event.target.value)} />
        <button type="submit" disabled={commentSending || !commentDraft.trim() || !window.electronAPI?.publishAccountInteraction}>
          {t(commentSending ? '发送中…' : '发送')}
        </button>
      </form>
      </>
      )}
    </aside>}
  </section>;
}
