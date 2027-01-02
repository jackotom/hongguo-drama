import { t, tc as rawTc, matchesDramaQuery as rawMatches, useLanguage, getLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
const matchesDramaQuery = (text, q) => (typeof rawMatches === 'function' ? rawMatches(text, q) : (!q?.trim() || String(text || '').includes(q.trim())));
import React, { useEffect, useRef, useState } from 'react';
import { Play, RefreshCw, Upload, User } from './icons';
import ReleaseCalendar from './ReleaseCalendar';
import SeriesDetailDrawer from './SeriesDetailDrawer';
import { ACCOUNT_QUICK_ACTIONS_SYNC_EVENT, syncAccountFollowsCache } from './SeriesQuickActions';
import { readLocalLibrary } from '../localLibrary';
import './AccountManagement.css';

const FOLLOWS_PAGE_SIZE = 20;

const LOGIN_REGION_STORAGE_KEY = 'hongguo.accountLoginRegion';
const DEFAULT_LOGIN_REGIONS = [
  { code: '86', name: '中国大陆', iso: 'cn', min: 11, max: 11 },
  { code: '852', name: '中国香港', iso: 'cn-hk', min: 8, max: 8 },
  { code: '853', name: '中国澳门', iso: 'cn-mo', min: 8, max: 8 },
  { code: '886', name: '中国台湾', iso: 'cn-tw', min: 9, max: 10 },
  { code: '60', name: '马来西亚', iso: 'my', min: 9, max: 10 },
  { code: '65', name: '新加坡', iso: 'sg', min: 8, max: 8 },
  { code: '62', name: '印度尼西亚', iso: 'id', min: 10, max: 13 },
  { code: '95', name: '缅甸', iso: 'mm', min: 9, max: 10 },
  { code: '63', name: '菲律宾', iso: 'ph', min: 7, max: 10 },
  { code: '84', name: '越南', iso: 'vn', min: 9, max: 10 },
  { code: '855', name: '柬埔寨', iso: 'kh', min: 8, max: 9 },
  { code: '81', name: '日本', iso: 'jp', min: 9, max: 11 },
  { code: '82', name: '韩国', iso: 'kr', min: 8, max: 11 },
  { code: '971', name: '阿拉伯联合酋长国', iso: 'ae', min: 9, max: 9 },
];

function readSavedRegionCode() {
  try {
    return window.localStorage?.getItem(LOGIN_REGION_STORAGE_KEY) || '86';
  } catch {
    return '86';
  }
}

export default function AccountManagement({ active = true, opening = '', onPlay, onNavigate }) {
  useLanguage();
  const [account, setAccount] = useState(null);
  const [detailSeries, setDetailSeries] = useState(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [progress, setProgress] = useState(null);
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState('');
  const [managingHistory, setManagingHistory] = useState(false);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState([]);
  const [deletingHistory, setDeletingHistory] = useState(false);
  const [qr, setQr] = useState(null);
  const [loginMode, setLoginMode] = useState('qr');
  const [regions, setRegions] = useState(DEFAULT_LOGIN_REGIONS);
  const [regionCode, setRegionCode] = useState(readSavedRegionCode);
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [smsCooldown, setSmsCooldown] = useState(0);
  const [smsSending, setSmsSending] = useState(false);
  const [smsLoggingIn, setSmsLoggingIn] = useState(false);
  const [showSmsGuide, setShowSmsGuide] = useState(false);
  const [mfa, setMfa] = useState(null);
  const [mfaVerifying, setMfaVerifying] = useState(false);
  const [copiedField, setCopiedField] = useState('');
  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [section, setSection] = useState('history');
  const sectionRef = useRef('history');
  sectionRef.current = section;
  const [likes, setLikes] = useState({ items: [], hasMore: false, nextOffset: 0, loading: false, loaded: false });
  const [likeQuery, setLikeQuery] = useState('');
  const [likeBusyId, setLikeBusyId] = useState('');
  const [follows, setFollows] = useState({ items: [], hasMore: false, nextOffset: 0, visibleCount: FOLLOWS_PAGE_SIZE, loading: false, loaded: false, loadMoreError: '' });
  const [followQuery, setFollowQuery] = useState('');
  const [followBusyId, setFollowBusyId] = useState('');
  const [reservations, setReservations] = useState({ online: false, items: [], hasMore: false, offset: 0, loading: false, loaded: false, onlineNoticeCount: 0, loadMoreError: '' });
  const reservationsOnlineRef = useRef(false);
  reservationsOnlineRef.current = reservations.online;
  const [messages, setMessages] = useState({ groupType: 10, items: [], hasMore: false, nextMaxMsgId: '', loading: false, loaded: false, unread: 0 });
  const messagesGroupRef = useRef(10);
  messagesGroupRef.current = messages.groupType;
  const request = useRef(0);
  const historyRequest = useRef(0);
  const followsRequest = useRef(0);
  const followsSentinelRef = useRef(null);
  const followsLoadingMoreRef = useRef(false);
  const likesRequest = useRef(0);
  const reservationsRequest = useRef(0);
  const reservationsSentinelRef = useRef(null);
  const reservationsLoadingMoreRef = useRef(false);
  const messagesRequest = useRef(0);
  const unreadRequest = useRef(0);
  const generation = useRef(0);
  const pollTimer = useRef(null);
  const mfaGeneration = useRef(0);
  const mfaPollTimer = useRef(null);
  const cooldownTimer = useRef(null);
  const visibleRows = rows.filter(row => matchesDramaQuery(row.series_title, query));
  const filteredFollows = follows.items.filter(row => matchesDramaQuery(row.series_title, followQuery));
  const visibleFollows = filteredFollows.slice(0, follows.visibleCount);
  const hasMoreFollows = visibleFollows.length < filteredFollows.length || follows.hasMore;
  const visibleLikes = likes.items.filter(row => matchesDramaQuery(row.series_title, likeQuery));
  const selectedHistorySet = new Set(selectedHistoryIds);
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every(row => selectedHistorySet.has(row.series_id));
  const supportsDeleteHistory = Boolean(window.electronAPI?.deleteAccountHistory);
  const currentRegion = regions.find(item => item.code === regionCode) || regions[0] || DEFAULT_LOGIN_REGIONS[0];
  let phoneDigits = phone.replace(/[\s\-().]/g, '');
  if (phoneDigits.startsWith(`+${currentRegion.code}`)) phoneDigits = phoneDigits.slice(currentRegion.code.length + 1);
  else if (phoneDigits.startsWith('+')) phoneDigits = phoneDigits.slice(1);
  const phoneValid = /^\d+$/.test(phoneDigits)
    && phoneDigits.length >= currentRegion.min
    && phoneDigits.length <= currentRegion.max
    && (currentRegion.code !== '86' || phoneDigits.startsWith('1'));
  const codeValid = /^\d{4,8}$/.test(smsCode.trim());
  const supportsSmsLogin = Boolean(window.electronAPI?.loginAccountSms);

  const loadHistory = async (refresh = false) => {
    const version = ++historyRequest.current;
    setHistoryLoading(true);
    try {
      const result = await window.electronAPI.getAccountHistory?.({ refresh });
      if (version !== historyRequest.current) return;
      if (!result?.success) throw new Error(result?.error || 'APP 观看记录加载失败');
      if (result.signedIn && result.account) setAccount(result.account);
      const nextRows = result.signedIn ? result.results || [] : [];
      setRows(nextRows);
      const validIds = new Set(nextRows.map(row => row.series_id));
      setSelectedHistoryIds(prev => prev.filter(id => validIds.has(id)));
      if (!nextRows.length) setManagingHistory(false);
      if (result.warning) setStatus(`已读取 APP 记录；${result.warning}`);
    } catch (failure) {
      if (version === historyRequest.current) setError(failure.message || 'APP 观看记录加载失败，请重试');
    } finally {
      if (version === historyRequest.current) setHistoryLoading(false);
    }
  };

  const loadUnreadAndOnline = async () => {
    const version = ++unreadRequest.current;
    try {
      const [unreadRes, onlineRes] = await Promise.all([
        window.electronAPI.getAccountMessageUnread?.().catch(() => null),
        window.electronAPI.getAccountReservations?.({ online: true, offset: 0, count: 20 }).catch(() => null),
      ]);
      if (version !== unreadRequest.current) return;
      if (unreadRes?.success && unreadRes.signedIn) {
        setMessages(prev => ({ ...prev, unread: Number(unreadRes.counts?.total) || 0 }));
      }
      if (onlineRes?.success && onlineRes.signedIn) {
        setReservations(prev => ({ ...prev, onlineNoticeCount: Number(onlineRes.onlineTotal) || (Array.isArray(onlineRes.items) ? onlineRes.items.length : 0) }));
      }
    } catch {}
  };

  const loadFollows = async (append = false) => {
    if (!window.electronAPI?.getAccountFollows) return;
    if (append && followsLoadingMoreRef.current) return;
    const version = ++followsRequest.current;
    const offset = append ? follows.nextOffset : 0;
    followsLoadingMoreRef.current = append;
    setFollows(prev => ({ ...prev, loading: true, loadMoreError: '' }));
    try {
      const res = append
        ? await window.electronAPI.getAccountFollows({ offset, limit: FOLLOWS_PAGE_SIZE })
        : await window.electronAPI.getAccountFollows();
      if (version !== followsRequest.current) return;
      if (!res?.success) throw new Error(res?.error || '追更列表加载失败');
      const incoming = Array.isArray(res.items) ? res.items : Array.isArray(res.results) ? res.results : [];
      if (res.signedIn === false) {
        setFollows({ items: [], hasMore: false, nextOffset: 0, visibleCount: FOLLOWS_PAGE_SIZE, loading: false, loaded: true, loadMoreError: '' });
        return;
      }
      setFollows(prev => {
        let nextItems;
        let freshCount = incoming.length;
        if (append) {
          const seen = new Set(prev.items.map(item => String(item.series_id)));
          const fresh = incoming.filter(item => !seen.has(String(item.series_id)));
          freshCount = fresh.length;
          nextItems = fresh.length ? [...prev.items, ...fresh] : prev.items;
        } else {
          nextItems = incoming;
        }
        syncAccountFollowsCache(nextItems);
        return {
          items: nextItems,
          hasMore: Boolean(res.hasMore) && (!append || freshCount > 0),
          nextOffset: Number(res.nextOffset) || nextItems.length,
          visibleCount: append ? Math.max(prev.visibleCount + FOLLOWS_PAGE_SIZE, nextItems.length) : FOLLOWS_PAGE_SIZE,
          loading: false,
          loaded: true,
          loadMoreError: '',
        };
      });
    } catch (failure) {
      if (version !== followsRequest.current) return;
      const msg = failure.message || '追更列表加载失败';
      setFollows(prev => ({ ...prev, loading: false, loaded: true, loadMoreError: append ? msg : '' }));
      setError(msg);
    } finally {
      if (version === followsRequest.current) {
        followsLoadingMoreRef.current = false;
      }
    }
  };

  const loadMoreFollows = () => {
    if (visibleFollows.length < filteredFollows.length) {
      setFollows(prev => ({ ...prev, visibleCount: prev.visibleCount + FOLLOWS_PAGE_SIZE, loadMoreError: '' }));
      return;
    }
    if (follows.hasMore && !follows.loading && !followsLoadingMoreRef.current) {
      void loadFollows(true);
    }
  };

  const cancelFollow = async item => {
    const updater = window.electronAPI?.setAccountFollow || window.electronAPI?.setAccountFavorite;
    if (!item?.series_id || busy || followBusyId || !updater) return;
    setFollowBusyId(item.series_id);
    setBusy(true);
    setError('');
    try {
      const res = await updater(item.series_id, false);
      if (!res?.success || res.signedIn === false) throw new Error(res?.error || '取消追更失败');
      const confirmedItems = Array.isArray(res.items) ? res.items : (window.electronAPI?.setAccountFollow && Array.isArray(res.results) ? res.results : null);
      setFollows(prev => {
        const nextItems = confirmedItems || prev.items.filter(row => row.series_id !== item.series_id);
        syncAccountFollowsCache(nextItems);
        return { ...prev, items: nextItems };
      });
      setStatus(t('已取消追更《{0}》', [tc(item.series_title)]));
    } catch (failure) {
      setError(failure.message || '取消追更失败');
    } finally {
      setFollowBusyId('');
      setBusy(false);
    }
  };

  const cancelLike = async item => {
    if (!item?.series_id || busy || likeBusyId || !window.electronAPI?.setSeriesLike) return;
    setLikeBusyId(item.series_id);
    setBusy(true);
    setError('');
    try {
      const res = await window.electronAPI.setSeriesLike({ seriesId: item.series_id, liked: false });
      if (!res?.success || res.signedIn === false) throw new Error(res?.error || '取消点赞失败');
      setLikes(prev => ({ ...prev, items: prev.items.filter(row => row.series_id !== item.series_id) }));
      setStatus(t('已取消点赞《{0}》', [tc(item.series_title)]));
    } catch (failure) {
      setError(failure.message || '取消点赞失败');
    } finally {
      setLikeBusyId('');
      setBusy(false);
    }
  };

  const loadLikes = async (append = false) => {
    if (!window.electronAPI?.getAccountLikes) return;
    const version = ++likesRequest.current;
    const offset = append ? likes.nextOffset : 0;
    setLikes(prev => ({ ...prev, loading: true }));
    try {
      const res = await window.electronAPI.getAccountLikes({ offset, count: 20 });
      if (version !== likesRequest.current) return;
      if (!res?.success) throw new Error(res?.error || '点赞列表加载失败');
      setLikes(prev => ({
        items: append ? [...prev.items, ...(res.items || [])] : (res.items || []),
        hasMore: Boolean(res.hasMore),
        nextOffset: Number(res.nextOffset) || 0,
        loading: false,
        loaded: true,
      }));
    } catch (failure) {
      if (version !== likesRequest.current) return;
      setLikes(prev => ({ ...prev, loading: false, loaded: true }));
      setError(failure.message || '点赞列表加载失败');
    }
  };

  const loadReservations = async (online = reservations.online, append = false) => {
    if (!window.electronAPI?.getAccountReservations) return;
    if (append && reservationsLoadingMoreRef.current) return;
    const version = ++reservationsRequest.current;
    const offset = append ? reservations.offset : 0;
    reservationsLoadingMoreRef.current = append;
    setReservations(prev => ({
      ...prev,
      online,
      ...(!append && prev.online !== online ? { items: [], offset: 0, hasMore: false } : {}),
      loading: true,
      loadMoreError: '',
    }));
    try {
      const res = await window.electronAPI.getAccountReservations({ online, offset, count: 20 });
      if (version !== reservationsRequest.current) return;
      if (!res?.success) throw new Error(res?.error || '预约列表加载失败');
      const items = res.items || [];
      setReservations(prev => {
        let nextItems;
        let freshCount = items.length;
        if (append) {
          const seen = new Set(prev.items.map(item => String(item.series_id)));
          const fresh = items.filter(item => !seen.has(String(item.series_id)));
          freshCount = fresh.length;
          nextItems = fresh.length ? [...prev.items, ...fresh] : prev.items;
        } else {
          nextItems = items;
        }
        return {
          ...prev,
          online,
          items: nextItems,
          hasMore: Boolean(res.hasMore) && (!append || freshCount > 0),
          offset: Number(res.nextOffset) || offset + items.length,
          loading: false,
          loaded: true,
          loadMoreError: '',
          onlineNoticeCount: online
            ? (Number.isFinite(Number(res.onlineTotal)) ? Number(res.onlineTotal) : (append ? prev.onlineNoticeCount : items.length))
            : prev.onlineNoticeCount,
        };
      });
    } catch (failure) {
      if (version !== reservationsRequest.current) return;
      const msg = failure.message || '预约列表加载失败';
      setReservations(prev => ({ ...prev, online, loading: false, loaded: true, loadMoreError: append ? msg : '' }));
      setError(msg);
    } finally {
      if (version === reservationsRequest.current) {
        reservationsLoadingMoreRef.current = false;
      }
    }
  };

  const cancelReservation = async item => {
    if (!item?.series_id || busy) return;
    setBusy(true); setError('');
    try {
      const isOnline = reservations.online;
      const res = isOnline && window.electronAPI?.deleteAccountReservations
        ? await window.electronAPI.deleteAccountReservations([item.reservationId || item.series_id])
        : await window.electronAPI.setSeriesReservation?.({ itemId: item.reservationId || item.series_id, reserved: false });
      if (!res?.success) throw new Error(res?.error || '取消预约失败');
      setReservations(prev => ({
        ...prev,
        items: prev.items.filter(row => row.series_id !== item.series_id),
        onlineNoticeCount: isOnline ? Math.max(0, prev.onlineNoticeCount - 1) : prev.onlineNoticeCount,
      }));
      setStatus(t('已移除预约《{0}》', [tc(item.series_title)]));
    } catch (failure) {
      setError(failure.message || '取消预约失败');
    } finally {
      setBusy(false);
    }
  };

  const loadMessages = async (groupType = messages.groupType, append = false) => {
    if (!window.electronAPI?.getAccountMessages) return;
    const version = ++messagesRequest.current;
    const cursor = append ? messages.nextMaxMsgId : '';
    setMessages(prev => ({
      ...prev,
      groupType,
      ...(!append && prev.groupType !== groupType ? { items: [], nextMaxMsgId: '', hasMore: false } : {}),
      loading: true,
    }));
    try {
      const res = await window.electronAPI.getAccountMessages({ groupType, cursor });
      if (version !== messagesRequest.current) return;
      if (!res?.success) throw new Error(res?.error || '消息列表加载失败');
      setMessages(prev => ({
        ...prev,
        groupType,
        items: append ? [...prev.items, ...(res.items || [])] : (res.items || []),
        hasMore: Boolean(res.hasMore),
        nextMaxMsgId: String(res.nextCursor || ''),
        loading: false,
        loaded: true,
        unread: !append && groupType === 10 ? 0 : prev.unread,
      }));
    } catch (failure) {
      if (version !== messagesRequest.current) return;
      setMessages(prev => ({ ...prev, groupType, loading: false, loaded: true }));
      setError(failure.message || '消息列表加载失败');
    }
  };

  const openCloudSeries = async seriesId => {
    if (!active || busy || !seriesId) return;
    setBusy(true); setError('');
    try {
      const result = await (window.electronAPI.playAccountFavorite
        ? window.electronAPI.playAccountFavorite(seriesId)
        : window.electronAPI.playSeries?.({ seriesId, vidIndex: 1 }));
      if (!result?.success) throw new Error(result?.error || '打开剧集失败');
    } catch (failure) { setError(failure.message || '打开剧集失败，请重试'); }
    finally { setBusy(false); }
  };

  const load = async () => {
    const version = ++request.current;
    try {
      const result = await window.electronAPI.getAccountStatus?.();
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '账号状态读取失败');
      setAccount(result.account || null);
      setProgress(result.progress || null);
      setError(result.error || '');
      setLoading(false);
      if (result.signedIn) {
        await loadHistory();
        void loadUnreadAndOnline();
        if (sectionRef.current === 'follows') void loadFollows(false);
        else if (sectionRef.current === 'likes') void loadLikes(false);
        else if (sectionRef.current === 'reservations') void loadReservations(reservationsOnlineRef.current, false);
        else if (sectionRef.current === 'messages') void loadMessages(messagesGroupRef.current, false);
      } else {
        historyRequest.current++;
        followsRequest.current++;
        likesRequest.current++;
        reservationsRequest.current++;
        messagesRequest.current++;
        unreadRequest.current++;
        setRows([]);
        setManagingHistory(false);
        setSelectedHistoryIds([]);
        setFollowQuery('');
        followsLoadingMoreRef.current = false;
        reservationsLoadingMoreRef.current = false;
        setFollows({ items: [], hasMore: false, nextOffset: 0, visibleCount: FOLLOWS_PAGE_SIZE, loading: false, loaded: false, loadMoreError: '' });
        setLikes({ items: [], hasMore: false, nextOffset: 0, loading: false, loaded: false });
        setReservations({ online: false, items: [], hasMore: false, offset: 0, loading: false, loaded: false, onlineNoticeCount: 0, loadMoreError: '' });
        setMessages({ groupType: 10, items: [], hasMore: false, nextMaxMsgId: '', loading: false, loaded: false, unread: 0 });
      }
    } catch (failure) {
      if (version === request.current) setError(failure.message || '账号状态读取失败，请重试');
    } finally {
      if (version === request.current) {
        setLoading(false);
      }
    }
  };

  const schedulePoll = (loginId, token) => {
    clearTimeout(pollTimer.current);
    pollTimer.current = setTimeout(async () => {
      if (token !== generation.current) return;
      try {
        const result = await window.electronAPI.pollAccountLogin?.(loginId);
        if (token !== generation.current) return;
        if (!result?.success) throw new Error(result?.error || '扫码状态读取失败');
        if (result.status === 'signed-in') {
          generation.current++;
          setBusy(false); setQr(null); setAccount(result.account || null); setProgress(null);
          setStatus(result.storageWarning || '登录成功');
          loadHistory();
          return;
        }
        if (result.status === 'cancelled') { setBusy(false); setQr(null); setStatus('扫码已取消'); return; }
        if (result.status === 'expired') {
          setBusy(false); setQr(null); setError('二维码已过期，请重新获取。');
          return;
        }
        setStatus('等待手机确认扫码登录…');
        schedulePoll(loginId, token);
      } catch (failure) {
        if (token === generation.current) {
          setBusy(false); setQr(null);
          setError(failure.message || '扫码登录未完成，请重试');
        }
      }
    }, 1000);
  };

  const beginLogin = async () => {
    const token = ++generation.current;
    setBusy(true); setError(''); setStatus('正在获取红果登录二维码…');
    try {
      const result = await window.electronAPI.startAccountLogin?.();
      if (token !== generation.current) return;
      if (!result?.success) throw new Error(result?.error || '二维码获取失败');
      setQr({ id: result.loginId, image: result.image });
      setStatus(`请用手机红果 App 扫码，并在手机上确认登录。二维码约 ${result.expiresIn} 秒有效。`);
      schedulePoll(result.loginId, token);
    } catch (failure) {
      if (token === generation.current) {
        setBusy(false);
        setError(failure.message || '二维码获取失败，请重试');
      }
    }
  };

  const cancelLogin = async () => {
    generation.current++;
    clearTimeout(pollTimer.current);
    const id = qr?.id;
    setQr(null); setBusy(false); setStatus('已取消扫码登录');
    if (id) await window.electronAPI.cancelAccountLogin?.(id).catch(() => {});
  };

  const stopMfaPolling = () => {
    mfaGeneration.current++;
    clearTimeout(mfaPollTimer.current);
    mfaPollTimer.current = null;
  };

  const startSmsCooldown = seconds => {
    clearInterval(cooldownTimer.current);
    const initial = Math.max(1, Math.round(Number(seconds) || 60));
    setSmsCooldown(initial);
    cooldownTimer.current = setInterval(() => {
      setSmsCooldown(prev => {
        if (prev <= 1) {
          clearInterval(cooldownTimer.current);
          cooldownTimer.current = null;
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleRegionChange = nextCode => {
    setRegionCode(nextCode);
    try { window.localStorage?.setItem(LOGIN_REGION_STORAGE_KEY, nextCode); } catch {}
  };

  const switchLoginMode = nextMode => {
    if (loginMode === nextMode) return;
    setError('');
    setStatus('');
    if (nextMode === 'sms') {
      generation.current++;
      clearTimeout(pollTimer.current);
      if (qr?.id) void window.electronAPI.cancelAccountLogin?.(qr.id).catch(() => {});
      setQr(null);
      setBusy(false);
    } else {
      stopMfaPolling();
      setMfa(null);
      void window.electronAPI.cancelAccountSmsLogin?.().catch(() => {});
    }
    setLoginMode(nextMode);
  };

  const sendSmsCode = async () => {
    if (!phoneValid || smsSending || smsCooldown > 0 || !window.electronAPI?.sendAccountSmsCode) return;
    setSmsSending(true);
    setError('');
    setStatus('正在发送短信验证码…');
    try {
      const result = await window.electronAPI.sendAccountSmsCode({ regionCode: currentRegion.code, phone: phoneDigits });
      if (result?.status === 'cancelled') {
        setStatus('');
        return;
      }
      if (!result?.success) {
        if (result?.retryAfter > 0) startSmsCooldown(result.retryAfter);
        if (result?.suggestAppCode || result?.captchaRequired) setShowSmsGuide(true);
        setStatus('');
        setError(result?.error || '发送验证码失败，可在手机红果 App 获取验证码后填回此处登录');
        return;
      }
      startSmsCooldown(result.retryAfter || 60);
      setStatus('短信验证码已发送，请查收并输入后点击登录。');
    } catch (failure) {
      setShowSmsGuide(true);
      setStatus('');
      setError(failure.message || '发送验证码失败，可在手机红果 App 获取验证码后填回此处登录');
    } finally {
      setSmsSending(false);
    }
  };

  const verifyMfaOnce = async (token, manual = false, failCount = 0) => {
    if (!window.electronAPI?.verifyAccountSmsMfa) return;
    clearTimeout(mfaPollTimer.current);
    mfaPollTimer.current = null;
    if (manual) setMfaVerifying(true);
    try {
      const result = await window.electronAPI.verifyAccountSmsMfa();
      if (token !== mfaGeneration.current) return;
      if (result?.status === 'cancelled') {
        stopMfaPolling();
        return;
      }
      if (!result?.success) {
        if (manual) {
          setError(result?.error || '上行短信验证尚未通过，请稍后重试');
          mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, failCount); }, 3000);
          return;
        }
        if (failCount < 5) {
          const delay = Math.min(12000, 3000 + (failCount + 1) * 2000);
          mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, failCount + 1); }, delay);
        } else {
          setError('自动检测遇到网络波动，请稍后手动点击验证按钮重试');
        }
        return;
      }
      if (result.status === 'signed-in') {
        stopMfaPolling();
        setMfa(null);
        setSmsCode('');
        setPhone('');
        setAccount(result.account || null);
        setProgress(null);
        setError('');
        setStatus(result.storageWarning || '登录成功');
        return;
      }
      if (result.status === 'expired') {
        stopMfaPolling();
        setMfa(null);
        setStatus('');
        setError('上行短信验证已过期，请重新登录。');
        return;
      }
      if (manual) setStatus('红果尚未确认短信，如已发送请稍等片刻系统会自动重试。');
      mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, 0); }, 3000);
    } catch (failure) {
      if (token !== mfaGeneration.current) return;
      if (manual) {
        setError(failure.message || '上行短信验证检查失败，请重试');
        mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, failCount); }, 4000);
      } else if (failCount < 5) {
        const delay = Math.min(12000, 4000 + (failCount + 1) * 2000);
        mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, failCount + 1); }, delay);
      } else {
        setError('自动检测遇到网络波动，请稍后手动点击验证按钮重试');
      }
    } finally {
      if (manual) setMfaVerifying(false);
    }
  };

  const submitSmsLogin = async event => {
    event?.preventDefault?.();
    if (!phoneValid || !codeValid || smsLoggingIn || !window.electronAPI?.loginAccountSms) return;
    stopMfaPolling();
    setSmsLoggingIn(true);
    setError('');
    setStatus('正在验证短信登录…');
    try {
      const result = await window.electronAPI.loginAccountSms({
        regionCode: currentRegion.code,
        phone: phoneDigits,
        code: smsCode.trim(),
      });
      if (!result?.success) {
        setStatus('');
        setError(result?.error || '手机号登录失败，请重试');
        return;
      }
      if (result.status === 'mfa_required' && result.verification) {
        const token = ++mfaGeneration.current;
        setMfa(result.verification);
        setStatus('请用本机手机号发送下方指定短信完成安全验证，发送后会自动检测。');
        mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false); }, 3000);
        return;
      }
      if (result.status === 'signed-in') {
        setMfa(null);
        setSmsCode('');
        setPhone('');
        setAccount(result.account || null);
        setProgress(null);
        setStatus(result.storageWarning || '登录成功');
      }
    } catch (failure) {
      setStatus('');
      setError(failure.message || '手机号登录失败，请重试');
    } finally {
      setSmsLoggingIn(false);
    }
  };

  const cancelSmsMfa = async () => {
    stopMfaPolling();
    setMfa(null);
    setStatus('已取消上行短信验证');
    await window.electronAPI.cancelAccountSmsLogin?.().catch(() => {});
  };

  const copyMfaValue = async (field, text) => {
    if (!text) return;
    try {
      await navigator.clipboard?.writeText?.(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(current => (current === field ? '' : current)), 1800);
    } catch {
      setStatus('无法自动复制，请手动选中复制。');
    }
  };

  const toggleProgress = async enabled => {
    setBusy(true); setError(''); setStatus('');
    try {
      const result = await window.electronAPI.setProgressSync(account.id, enabled);
      if (!result.success) throw new Error(result.error);
      setProgress(result.progress);
      await loadHistory();
    } catch (failure) { setError(failure.message || '无法更改同步设置'); }
    finally { setBusy(false); }
  };

  const uploadLocalHistory = async () => {
    if (!account?.id || busy || historyLoading) return;
    setBusy(true); setError(''); setStatus('');
    try {
      const localFavoriteIds = readLocalLibrary().items
        .filter(item => item?.favorite && /^\d{6,30}$/.test(String(item.id || '')))
        .map(item => String(item.id));
      const result = localFavoriteIds.length > 0
        ? await window.electronAPI.uploadLocalHistory?.(account.id, { favoriteIds: localFavoriteIds })
        : await window.electronAPI.uploadLocalHistory?.(account.id);
      if (!result?.success) throw new Error(result?.error || '上传本机观看记录失败');
      if (result.progress) setProgress(result.progress);
      const historyParts = [];
      if (result.total > 0) {
        if (result.uploaded > 0) historyParts.push(t('已上传 {0} 部', [result.uploaded]));
        if (result.skipped > 0) historyParts.push(t('跳过 {0} 部云端已是最新', [result.skipped]));
        if (result.unverified > 0) historyParts.push(t('保护跳过 {0} 部（云端记录超过 50 条，无法确认是否较新）', [result.unverified]));
        if (result.failed > 0) historyParts.push(t('{0} 部上传失败', [result.failed]));
      }
      const favParts = [];
      if (result.favoritesTotal > 0) {
        if (result.favoritesUploaded > 0) favParts.push(t('已上传 {0} 部', [result.favoritesUploaded]));
        if (result.favoritesSkipped > 0) favParts.push(t('跳过 {0} 部云端已收藏', [result.favoritesSkipped]));
        if (result.favoritesFailed > 0) favParts.push(t('{0} 部上传失败', [result.favoritesFailed]));
      }
      if (!result.total && !result.favoritesTotal) {
        setStatus('本机暂无可同步到红果账号的红果剧集观看记录或本机收藏。');
      } else {
        const segments = [];
        if (result.total > 0) segments.push(`本机观看记录：${historyParts.join('，') || t('无需要更新的记录')}`);
        if (result.favoritesTotal > 0) segments.push(`本机收藏：${favParts.join('，') || t('无需要更新的收藏')}`);
        setStatus(`${segments.join('；')}。`);
      }
      if (result.uploaded > 0) await loadHistory(true);
    } catch (failure) {
      setError(failure.message || '上传本机观看记录失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    setBusy(true); setError(''); setStatus('');
    try {
      const result = await window.electronAPI.logoutAccount?.();
      if (!result?.success) throw new Error(result?.error || '退出账号失败');
      historyRequest.current++;
      followsRequest.current++;
      likesRequest.current++;
      reservationsRequest.current++;
      messagesRequest.current++;
      unreadRequest.current++;
      setAccount(null); setProgress(null); setRows([]); setQuery(''); setFollowQuery(''); setManagingHistory(false); setSelectedHistoryIds([]);
      followsLoadingMoreRef.current = false;
      reservationsLoadingMoreRef.current = false;
      setFollows({ items: [], hasMore: false, nextOffset: 0, visibleCount: FOLLOWS_PAGE_SIZE, loading: false, loaded: false, loadMoreError: '' });
      setLikes({ items: [], hasMore: false, nextOffset: 0, loading: false, loaded: false });
      setReservations({ online: false, items: [], hasMore: false, offset: 0, loading: false, loaded: false, onlineNoticeCount: 0, loadMoreError: '' });
      setMessages({ groupType: 10, items: [], hasMore: false, nextMaxMsgId: '', loading: false, loaded: false, unread: 0 });
      setStatus(result.warning || '已退出红果账号，本机记录不受影响。');
    } catch (failure) { setError(failure.message || '退出账号失败，请重试'); }
    finally { setBusy(false); }
  };

  const toggleHistorySelection = seriesId => {
    setSelectedHistoryIds(prev => (
      prev.includes(seriesId) ? prev.filter(id => id !== seriesId) : [...prev, seriesId]
    ));
  };

  const toggleSelectAllVisibleHistory = () => {
    const visibleIds = visibleRows.map(row => row.series_id);
    if (!visibleIds.length) return;
    setSelectedHistoryIds(prev => {
      const next = new Set(prev);
      if (visibleIds.every(id => next.has(id))) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return [...next];
    });
  };

  const deleteHistoryItems = async (seriesIds, singleTitle = '') => {
    const ids = [...new Set((Array.isArray(seriesIds) ? seriesIds : [seriesIds]).filter(Boolean))];
    if (!ids.length || busy || deletingHistory || !window.electronAPI?.deleteAccountHistory) return;
    const confirmText = ids.length === 1 && singleTitle
      ? t('确定删除红果云端观看记录《{0}》吗？删除后将同步从官方 App 观看历史中移除。', [tc(singleTitle)])
      : t('确定删除选中的 {0} 条红果云端观看记录吗？删除后将同步从官方 App 观看历史中移除。', [ids.length]);
    if (typeof window.confirm === 'function' && !window.confirm(confirmText)) return;
    const version = ++historyRequest.current;
    setDeletingHistory(true);
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await window.electronAPI.deleteAccountHistory(ids);
      if (version !== historyRequest.current) return;
      if (Array.isArray(result?.results)) {
        setRows(result.results);
        const validIds = new Set(result.results.map(row => row.series_id));
        const confirmedDeleted = new Set(Array.isArray(result.deletedIds) ? result.deletedIds : []);
        setSelectedHistoryIds(prev => prev.filter(id => validIds.has(id) && !confirmedDeleted.has(id)));
        if (!result.results.length) setManagingHistory(false);
      }
      if (!result?.success) throw new Error(result?.error || '删除云端观看记录失败，请重试');
      setStatus(ids.length === 1 && singleTitle
        ? t('已删除云端观看记录《{0}》', [tc(singleTitle)])
        : t('已删除 {0} 条云端观看记录', [result.deleted || ids.length]));
    } catch (failure) {
      if (version === historyRequest.current) {
        setError(failure.message || '删除云端观看记录失败，请重试');
      }
    } finally {
      setDeletingHistory(false);
      setBusy(false);
    }
  };

  const open = async row => {
    if (!active || busy) return;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI.playAccountHistory?.(row.series_id);
      if (!result?.success) throw new Error(result?.error || '打开 APP 观看记录失败');
    } catch (failure) { setError(failure.message || '打开 APP 观看记录失败，请重试'); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (active) load();
    return () => {
      request.current++;
      historyRequest.current++;
      followsRequest.current++;
      likesRequest.current++;
      reservationsRequest.current++;
      messagesRequest.current++;
      unreadRequest.current++;
    };
  }, [active]);
  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined;
    const onQuickActionSync = (event) => {
      const detail = event?.detail;
      if (!detail || detail.kind !== 'follows') return;
      if (Array.isArray(detail.items)) {
        setFollows(prev => ({ ...prev, items: detail.items, loaded: true }));
      } else if (detail.following === false && detail.seriesId) {
        setFollows(prev => ({ ...prev, items: prev.items.filter(row => String(row.series_id) !== String(detail.seriesId)) }));
      } else if (detail.following === true && account) {
        if (sectionRef.current === 'follows') void loadFollows(false);
        else setFollows(prev => ({ ...prev, loaded: false }));
      }
    };
    window.addEventListener(ACCOUNT_QUICK_ACTIONS_SYNC_EVENT, onQuickActionSync);
    return () => window.removeEventListener(ACCOUNT_QUICK_ACTIONS_SYNC_EVENT, onQuickActionSync);
  }, [active, account]);
  useEffect(() => window.electronAPI.onAccountProgress?.(setProgress), []);
  useEffect(() => window.electronAPI.onAccountUpdated?.(result => {
    if (!active) return;
    if (result?.error) setError(result.error);
    else if (result?.profileOnly && result.account) setAccount(result.account);
    else load();
  }), [active]);
  useEffect(() => {
    if (!active || account || !window.electronAPI?.getAccountLoginRegions) return undefined;
    let cancelled = false;
    window.electronAPI.getAccountLoginRegions().then(result => {
      if (cancelled || !result?.success || !Array.isArray(result.regions) || !result.regions.length) return;
      setRegions(result.regions);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, account]);
  useEffect(() => () => {
    generation.current++;
    clearTimeout(pollTimer.current);
    stopMfaPolling();
    clearInterval(cooldownTimer.current);
    followsLoadingMoreRef.current = false;
    reservationsLoadingMoreRef.current = false;
  }, []);

  // 「我的追更」滚动触底自动加载更多（先展开本地切片，见底后再自动拉取下一页；加载中防重入、出错断开等待手动重试）
  useEffect(() => {
    if (!active || !account || section !== 'follows' || !hasMoreFollows || follows.loading || follows.loadMoreError || !visibleFollows.length) return undefined;
    const sentinel = followsSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      if (followsLoadingMoreRef.current) return;
      if (visibleFollows.length < filteredFollows.length) {
        setFollows(prev => ({ ...prev, visibleCount: prev.visibleCount + FOLLOWS_PAGE_SIZE }));
      } else if (follows.hasMore) {
        void loadFollows(true);
      }
    }, { rootMargin: '400px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, account, section, hasMoreFollows, follows.loading, follows.loadMoreError, follows.hasMore, visibleFollows.length, filteredFollows.length, followQuery]);

  // 「我的预约」（待上线 / 已上线）滚动触底自动加载更多
  useEffect(() => {
    if (!active || !account || section !== 'reservations' || !reservations.hasMore || reservations.loading || reservations.loadMoreError || !reservations.items.length) return undefined;
    const sentinel = reservationsSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      if (reservationsLoadingMoreRef.current) return;
      void loadReservations(reservations.online, true);
    }, { rootMargin: '400px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, account, section, reservations.online, reservations.hasMore, reservations.loading, reservations.loadMoreError, reservations.items.length]);

  useEffect(() => { setAvatarFailed(false); }, [account?.avatar, account?.id]);

  if (loading) return <div className="account-page"><p role="status">{t("正在读取红果账号…")}</p></div>;

  return <div className="account-page">
    <section className="account-shell" aria-label={t("红果账号")}>
      <header className="account-overview">
        <div className="account-heading">
          <User size={22} />
          <div><h2>{t("红果账号")}</h2><p>{t("账号、观看记录、本机收藏与官方收藏统一管理。")}</p></div>
        </div>
        {account && <div className="account-profile-summary">
          <span className="account-avatar">
            {account.avatar && !avatarFailed
              ? <img src={account.avatar} alt="" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} />
              : <User size={24} />}
          </span>
          <div className="account-profile-id">
            <strong>{tc(account.nickname)}</strong>
            <small>{t("已登录红果账号")}</small>
          </div>
          <div className="account-profile-count">
            <span>{t("观看")}</span>
            <strong>{t(historyLoading && !rows.length ? '读取中' : `${rows.length} 部`)}</strong>
          </div>
        </div>}
      </header>

      {account ? <div className="account-meta-row">
        {window.electronAPI.setProgressSync ? <div className="account-sync">
          <label><input type="checkbox" checked={!!progress?.syncId} disabled={busy}
            onChange={event => toggleProgress(event.target.checked)} />{t("同步此后观看进度")}</label>
          <p role="status">{!progress?.syncId ? t("开启后自动同步新播放的红果在线剧集；旧记录可点右侧「上传本机记录」手动同步。")
            : progress.uploading ? t("正在上传观看进度…")
            : progress.pending ? t("还有 {0} 部待同步，点击「刷新记录」重试。", [progress.pending])
            : progress.lastUpload ? t("最近上报成功 · 《{0}》第 {1} 集 {2} 秒",
              [tc(progress.lastUpload.title), progress.lastUpload.index, progress.lastUpload.seconds])
            : t("已开启，在线播放时每 15 秒及暂停时上报。")}</p>
        </div> : <p>{t("最近 50 部；不会批量导入本机记录")}</p>}
        <div className="account-page-actions">
          {window.electronAPI.uploadLocalHistory && <button className="btn btn-outline" type="button" disabled={busy || historyLoading}
            onClick={uploadLocalHistory}><Upload size={15} />{t("上传本机记录")}</button>}
          <button className="btn btn-outline" type="button" disabled={busy || historyLoading} onClick={async () => {
            setBusy(true); setError(''); setStatus('');
            try { await loadHistory(true); } finally { setBusy(false); }
          }}><RefreshCw size={15} />{t("刷新记录")}</button>
          <button className="btn btn-outline" type="button" disabled={busy} onClick={logout}>{t("退出账号")}</button>
        </div>
      </div> : <div className="account-login-row">
        {supportsSmsLogin && <div className="account-login-modes" role="tablist" aria-label={t("登录方式")}>
          <button type="button" role="tab" aria-selected={loginMode === 'qr'} onClick={() => switchLoginMode('qr')}>{t("扫码 / 官网登录")}</button>
          <button type="button" role="tab" aria-selected={loginMode === 'sms'} onClick={() => switchLoginMode('sms')}>{t("手机号登录")}</button>
        </div>}
        {loginMode === 'sms' && supportsSmsLogin ? <form className="account-sms-form" onSubmit={submitSmsLogin}>
          <div className="account-login-copy">
            <h3>{t("区号 + 手机号登录")}</h3>
            <p>{t("支持中国大陆及海外区号手机号短信登录；登录态由系统安全存储加密，普通资料备份不会包含账号凭据。")}</p>
          </div>
          <div className="account-sms-fields">
            <div className="account-sms-phone-row">
              <select className="input-field account-region-select" aria-label={t("国家或地区区号")} value={currentRegion.code}
                disabled={smsLoggingIn || Boolean(mfa)} onChange={event => handleRegionChange(event.target.value)}>
                {regions.map(item => <option key={item.code} value={item.code}>{t(item.name)} +{item.code}</option>)}
              </select>
              <input className="input-field account-phone-input" type="tel" value={phone}
                disabled={smsLoggingIn || Boolean(mfa)} maxLength={Math.max(24, currentRegion.max + 10)}
                placeholder={currentRegion.min === currentRegion.max
                  ? t("请输入 {0} 位手机号", [currentRegion.max])
                  : t("请输入 {0}~{1} 位手机号", [currentRegion.min, currentRegion.max])}
                onChange={event => setPhone(event.target.value)} />
            </div>
            <div className="account-sms-code-row">
              <input className="input-field account-code-input" type="text" inputMode="numeric" value={smsCode}
                disabled={smsLoggingIn || Boolean(mfa)} maxLength={8} placeholder={t("请输入短信验证码")}
                onChange={event => setSmsCode(event.target.value.replace(/[^\d]/g, ''))} />
              <button className="btn btn-outline" type="button"
                disabled={!phoneValid || smsSending || smsCooldown > 0 || smsLoggingIn || Boolean(mfa)}
                onClick={sendSmsCode}>
                {smsCooldown > 0 ? t("{0}s 后重试", [smsCooldown]) : smsSending ? t("发送中…") : t("获取验证码")}
              </button>
              <button className="btn btn-primary" type="submit"
                disabled={!phoneValid || !codeValid || smsLoggingIn || Boolean(mfa)}>
                {smsLoggingIn ? t("登录中…") : t("短信登录")}
              </button>
            </div>
          </div>
          <div className="account-sms-guide-wrap">
            <button className="account-sms-guide-toggle" type="button" onClick={() => setShowSmsGuide(value => !value)}>
              {t(showSmsGuide ? '收起手机 App 获取验证码说明' : '收不到验证码 / 遇到安全校验？')}
            </button>
            {showSmsGuide && <div className="account-sms-guide">
              <p><strong>{t("使用手机红果 App 获取验证码")}</strong></p>
              <ol>
                <li>{t("打开手机上的「红果短剧」App 进入登录页，区号选 +{0} 并输入同一手机号，点击获取验证码（若弹出滑块请在 App 内完成）。", [currentRegion.code])}</li>
                <li>{t("收到短信后不要在手机 App 里填写，直接把验证码输入上方输入框并点击「短信登录」。")}</li>
                <li>{t("验证码通常几分钟内有效，过期可在手机 App 重新获取。")}</li>
              </ol>
            </div>}
          </div>
          {mfa && <div className="account-mfa-box" role="region" aria-label={t("上行短信二次验证")}>
            <h4>{t("需要上行短信二次验证")}</h4>
            <p>{t("请使用本机手机号发送以下短信以确认身份。发送后系统每 3 秒自动检测，也可手动点击确认。")}</p>
            <div className="account-mfa-row">
              <span>{t("收件号码")}</span>
              <code>{mfa.destination}</code>
              <button className="btn btn-outline" type="button" onClick={() => copyMfaValue('dest', mfa.destination)}>
                {t(copiedField === 'dest' ? '已复制' : '复制')}
              </button>
            </div>
            <div className="account-mfa-row">
              <span>{t("短信内容")}</span>
              <code>{mfa.content}</code>
              <button className="btn btn-outline" type="button" onClick={() => copyMfaValue('content', mfa.content)}>
                {t(copiedField === 'content' ? '已复制' : '复制')}
              </button>
            </div>
            <div className="account-page-actions">
              <button className="btn btn-primary" type="button" disabled={mfaVerifying}
                onClick={() => verifyMfaOnce(mfaGeneration.current, true)}>
                {t(mfaVerifying ? '正在核验…' : '我已发送，立即验证')}
              </button>
              <button className="btn btn-outline" type="button" onClick={cancelSmsMfa}>{t("取消验证")}</button>
            </div>
          </div>}
        </form> : <>
          <div className="account-login-copy">
            <h3>{t("扫码登录")}</h3>
            <p>{t("使用手机红果 App 扫码并确认。登录态由系统安全存储加密，普通资料备份不会包含账号凭据。")}</p>
          </div>
          <div className="account-page-actions">
            <button className="btn btn-outline" type="button" disabled={busy} onClick={async () => {
              try {
                const result = await window.electronAPI.openAccountWebLogin();
                if (!result?.success) throw new Error(result?.error || '打开官网登录失败');
              } catch (failure) { setError(failure.message); }
            }}>{t("使用官网登录")}</button>
            {qr ? <button className="btn btn-outline" type="button" onClick={cancelLogin}>{t("取消扫码")}</button>
              : <button className="btn btn-primary" type="button" disabled={busy} onClick={beginLogin}>{t(busy ? '正在获取二维码…' : '获取登录二维码')}</button>}
          </div>
          {qr && <div className="account-qr"><img src={qr.image} alt={t("红果登录二维码")} /><span>{t("手机红果 App → 我的 → 扫一扫")}</span></div>}
        </>}
      </div>}

      {(status || error) && <div className="account-feedback">
        {status && <p className="account-page-status" role="status">{t(status)}</p>}
        {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
      </div>}

      {account && reservations.onlineNoticeCount > 0 && section !== 'reservations' && (
        <div className="account-online-banner" role="status">
          <span>{t("你预约的 {0} 部短剧已上线", [reservations.onlineNoticeCount])}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => { setSection('reservations'); void loadReservations(true, false); }}>
            {t("查看已上线预约")}
          </button>
        </div>
      )}

      <div className="account-workspace">
        <nav className="account-tabs" role="tablist" aria-label={t("红果账号内容")}>
          <button type="button" role="tab" aria-selected={section === 'history'} aria-controls="account-history-panel"
            onClick={() => setSection('history')}>{t("观看记录")}<span>{rows.length}</span></button>
          <button type="button" role="tab" aria-selected={section === 'favorites'} aria-controls="account-favorites-panel"
            onClick={() => setSection('favorites')}>{t("收藏与上新")}</button>
          {window.electronAPI?.getAccountFollows && <button type="button" role="tab" aria-selected={section === 'follows'} aria-controls="account-follows-panel"
            onClick={() => { setSection('follows'); if (account && !follows.loaded) void loadFollows(false); }}>{t("我的追更")}{follows.items.length > 0 && <span>{follows.items.length}</span>}</button>}
          {window.electronAPI?.getAccountLikes && <button type="button" role="tab" aria-selected={section === 'likes'} aria-controls="account-likes-panel"
            onClick={() => { setSection('likes'); if (account && !likes.loaded) void loadLikes(false); }}>{t("我的点赞")}{likes.items.length > 0 && <span>{likes.items.length}</span>}</button>}
          {window.electronAPI?.getAccountReservations && <button type="button" role="tab" aria-selected={section === 'reservations'} aria-controls="account-reservations-panel"
            onClick={() => { setSection('reservations'); if (account && !reservations.loaded) void loadReservations(false, false); }}>{t("我的预约")}{reservations.onlineNoticeCount > 0 && <span className="account-tab-badge">{reservations.onlineNoticeCount}</span>}</button>}
          {window.electronAPI?.getAccountMessages && <button type="button" role="tab" aria-selected={section === 'messages'} aria-controls="account-messages-panel"
            onClick={() => { setSection('messages'); if (account && !messages.loaded) void loadMessages(messages.groupType, false); }}>{t("我的消息")}{messages.unread > 0 && <span className="account-tab-badge">{messages.unread}</span>}</button>}
        </nav>

        <section id="account-history-panel" role="tabpanel" hidden={section !== 'history'} className="account-panel">
          <div className="account-history-heading">
            <h3>{t("观看记录")}</h3>
            <div className="account-history-tools">
              <label>{t("搜索")}<input className="input-field" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t("输入剧名")} /></label>
              {account && rows.length > 0 && supportsDeleteHistory && (
                <button type="button" className={`btn btn-sm ${managingHistory ? 'btn-primary' : 'btn-outline'}`}
                  disabled={busy || historyLoading || deletingHistory}
                  onClick={() => { setManagingHistory(value => { if (value) setSelectedHistoryIds([]); return !value; }); }}>
                  {t(managingHistory ? '完成管理' : '管理记录')}
                </button>
              )}
            </div>
          </div>
          {managingHistory && account && rows.length > 0 && supportsDeleteHistory && (
            <div className="account-history-batch-bar">
              <span className="account-history-batch-info">{t("已选 {0} / {1} 部", [selectedHistoryIds.length, rows.length])}</span>
              <div className="account-history-batch-actions">
                <button type="button" className="btn btn-outline btn-sm" disabled={busy || deletingHistory || !visibleRows.length}
                  onClick={toggleSelectAllVisibleHistory}>
                  {t(allVisibleSelected ? '取消全选' : '全选当前')}
                </button>
                <button type="button" className="btn btn-outline btn-sm official-favorite-remove"
                  disabled={busy || deletingHistory || !selectedHistoryIds.length}
                  onClick={() => deleteHistoryItems(selectedHistoryIds)}>
                  {t(deletingHistory ? '正在删除…' : '删除所选 ({0})', [selectedHistoryIds.length])}
                </button>
              </div>
            </div>
          )}
          {!account ? <div className="account-history-empty">{t("请先登录红果账号查看 APP 观看记录。")}</div>
            : historyLoading && !rows.length ? <div className="account-history-empty" role="status">{t("正在读取 APP 观看记录…")}</div>
            : !rows.length ? <div className="account-history-empty">{t("APP 还没有观看记录。")}</div>
            : !visibleRows.length ? <div className="account-history-empty">{t("没有匹配的 APP 记录。")}</div>
            : <ul className="account-drama-grid">{visibleRows.map(row => {
              const selected = selectedHistorySet.has(row.series_id);
              const progressText = `${t("看到第 ")}${row.vid_index || '?'}${t(" 集")}${row.total ? t(' / 共 {0} 集', [row.total]) : ''}`;
              const timeText = `${Math.floor((row.currentTime || 0) / 60)}:${String(Math.floor((row.currentTime || 0) % 60)).padStart(2, '0')}`;
              const updatedText = row.updatedAt
                ? new Date(row.updatedAt).toLocaleString(getLanguage(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : t('时间未知');
              return <li key={row.series_id} className={`account-drama-card${managingHistory && selected ? ' is-selected' : ''}`}>
                <button type="button" className="account-drama-card-open" disabled={busy || deletingHistory}
                  onClick={() => (managingHistory && supportsDeleteHistory ? toggleHistorySelection(row.series_id) : open(row))}
                  aria-label={managingHistory && supportsDeleteHistory
                    ? t("选择 {0}", [row.series_title])
                    : t(`继续观看 ${row.series_title} 第${row.vid_index}集`)}>
                  <span className="account-drama-card-cover">
                    {managingHistory && supportsDeleteHistory && (
                      <span className={`account-drama-card-check${selected ? ' is-checked' : ''}`} aria-hidden="true">{selected ? '✓' : ''}</span>
                    )}
                    {row.cover && <img src={row.cover} alt="" loading="lazy" onError={event => event.currentTarget.remove()} />}
                    <Play size={18} />
                  </span>
                  <span className="account-drama-card-body">
                    <strong className="account-drama-card-title" title={tc(row.series_title)}>{tc(row.series_title)}</strong>
                    <span className="account-drama-card-meta">
                      <span className="account-drama-badge">{progressText}</span>
                      <span className="account-drama-date">{timeText}</span>
                    </span>
                    <span className="account-drama-card-intro">{updatedText}</span>
                  </span>
                </button>
                {managingHistory && supportsDeleteHistory ? (
                  <div className="account-drama-card-actions">
                    <label className="account-drama-select-label">
                      <input type="checkbox" checked={selected} disabled={busy || deletingHistory}
                        aria-label={t("选择 {0}", [row.series_title])}
                        onChange={() => toggleHistorySelection(row.series_id)} />
                      <span>{t(selected ? '已选中' : '点击选中')}</span>
                    </label>
                  </div>
                ) : (
                  <div className="account-drama-card-actions">
                    <button type="button" className="btn btn-sm account-drama-btn-play" disabled={busy || deletingHistory} onClick={() => open(row)}>
                      <Play size={13} />{t("播放")}
                    </button>
                    <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={busy || deletingHistory}
                      aria-label={t(`查看《${row.series_title}》详情`)}
                      onClick={() => setDetailSeries({ series_id: row.series_id, series_title: row.series_title, cover: row.cover || '' })}>
                      {t("详情")}
                    </button>
                    {supportsDeleteHistory && (
                      <button type="button" className="btn btn-outline btn-sm account-drama-btn-danger" disabled={busy || deletingHistory}
                        onClick={() => deleteHistoryItems([row.series_id], row.series_title)}>
                        {t("删除记录")}
                      </button>
                    )}
                  </div>
                )}
              </li>;
            })}</ul>}
        </section>

        <section id="account-favorites-panel" role="tabpanel" hidden={section !== 'favorites'} className="account-panel account-favorites-panel">
          <ReleaseCalendar active={active && section === 'favorites'} opening={opening} onPlay={onPlay} onNavigate={onNavigate} onOpenDetail={setDetailSeries} embedded />
        </section>

        <section id="account-follows-panel" role="tabpanel" hidden={section !== 'follows'} className="account-panel">
          <div className="account-history-heading">
            <h3>{t("我的追更")}</h3>
            <div className="account-history-tools">
              <label>{t("搜索")}<input className="input-field" type="search" value={followQuery} onChange={event => { setFollowQuery(event.target.value); if (follows.loadMoreError) setFollows(prev => ({ ...prev, loadMoreError: '' })); }} placeholder={t("输入剧名")} /></label>
              <button className="btn btn-outline btn-sm" type="button" disabled={!account || follows.loading} onClick={() => loadFollows(false)}>
                <RefreshCw size={14} />{t("刷新")}
              </button>
            </div>
          </div>
          {!account ? <div className="account-history-empty">{t("请先登录红果账号查看追更列表。")}</div>
            : follows.loading && !follows.items.length ? <div className="account-history-empty" role="status">{t("正在读取追更列表…")}</div>
            : !follows.items.length ? <div className="account-history-empty">{t("还没有追更的短剧。")}</div>
            : !visibleFollows.length ? <div className="account-history-empty">{t("没有匹配的追更短剧。")}</div>
            : <>
              <ul className="account-drama-grid">{visibleFollows.map(row => <li key={row.series_id} className="account-drama-card">
                <button type="button" className="account-drama-card-open" disabled={busy} onClick={() => openCloudSeries(row.series_id)}>
                  <span className="account-drama-card-cover">
                    {row.cover && <img src={row.cover} alt="" loading="lazy" onError={event => event.currentTarget.remove()} />}
                    <Play size={18} />
                  </span>
                  <span className="account-drama-card-body">
                    <strong className="account-drama-card-title" title={tc(row.series_title)}>{tc(row.series_title)}</strong>
                    <span className="account-drama-card-meta">
                      <span className="account-drama-badge">{row.total ? t('共 {0} 集', [row.total]) : t('集数未知')}</span>
                      {row.collectedAt ? <span className="account-drama-date" title={t('追更时间：{0}', [new Date(row.collectedAt).toLocaleDateString(getLanguage())])}>{new Date(row.collectedAt).toLocaleDateString(getLanguage())}</span> : null}
                    </span>
                    {row.intro && <span className="account-drama-card-intro" title={tc(row.intro)}>{tc(row.intro)}</span>}
                  </span>
                </button>
                <div className="account-drama-card-actions">
                  <button type="button" className="btn btn-sm account-drama-btn-play" disabled={busy} onClick={() => openCloudSeries(row.series_id)}>
                    <Play size={13} />{t("播放")}
                  </button>
                  <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={busy}
                    aria-label={t(`查看《${row.series_title}》详情`)}
                    onClick={() => setDetailSeries({ series_id: row.series_id, series_title: row.series_title, cover: row.cover || '', description: row.intro || '' })}>
                    {t("详情")}
                  </button>
                  <button type="button" className="btn btn-outline btn-sm account-drama-btn-danger" disabled={busy || followBusyId === row.series_id} onClick={() => cancelFollow(row)}>
                    {t(followBusyId === row.series_id ? '处理中…' : '取消追更')}
                  </button>
                </div>
              </li>)}</ul>
              {hasMoreFollows && <div ref={followsSentinelRef} className="account-load-more">
                {follows.loadMoreError && <span className="account-load-more-error" role="alert">{t(follows.loadMoreError)}</span>}
                <button type="button" className="btn btn-outline btn-sm" disabled={follows.loading} onClick={loadMoreFollows}>{t(follows.loading ? '加载中…' : '加载更多')}</button>
              </div>}
            </>}
        </section>

        <section id="account-likes-panel" role="tabpanel" hidden={section !== 'likes'} className="account-panel">
          <div className="account-history-heading">
            <h3>{t("我的点赞")}</h3>
            <div className="account-history-tools">
              <label>{t("搜索")}<input className="input-field" type="search" value={likeQuery} onChange={event => setLikeQuery(event.target.value)} placeholder={t("输入剧名")} /></label>
              <button className="btn btn-outline btn-sm" type="button" disabled={!account || likes.loading} onClick={() => loadLikes(false)}>
                <RefreshCw size={14} />{t("刷新")}
              </button>
            </div>
          </div>
          {!account ? <div className="account-history-empty">{t("请先登录红果账号查看点赞记录。")}</div>
            : likes.loading && !likes.items.length ? <div className="account-history-empty" role="status">{t("正在读取点赞列表…")}</div>
            : !likes.items.length ? <div className="account-history-empty">{t("还没有点赞的短剧。")}</div>
            : !visibleLikes.length ? <div className="account-history-empty">{t("没有匹配的点赞短剧。")}</div>
            : <>
              <ul className="account-drama-grid">{visibleLikes.map(row => <li key={row.series_id} className="account-drama-card">
                <button type="button" className="account-drama-card-open" disabled={busy} onClick={() => openCloudSeries(row.series_id)}>
                  <span className="account-drama-card-cover">
                    {row.cover && <img src={row.cover} alt="" loading="lazy" onError={event => event.currentTarget.remove()} />}
                    <Play size={18} />
                  </span>
                  <span className="account-drama-card-body">
                    <strong className="account-drama-card-title" title={tc(row.series_title)}>{tc(row.series_title)}</strong>
                    <span className="account-drama-card-meta">
                      <span className="account-drama-badge">{row.total ? t('共 {0} 集', [row.total]) : t('集数未知')}</span>
                    </span>
                    {row.intro && <span className="account-drama-card-intro" title={tc(row.intro)}>{tc(row.intro)}</span>}
                  </span>
                </button>
                <div className="account-drama-card-actions">
                  <button type="button" className="btn btn-sm account-drama-btn-play" disabled={busy} onClick={() => openCloudSeries(row.series_id)}>
                    <Play size={13} />{t("播放")}
                  </button>
                  <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={busy}
                    aria-label={t(`查看《${row.series_title}》详情`)}
                    onClick={() => setDetailSeries({ series_id: row.series_id, series_title: row.series_title, cover: row.cover || '', description: row.intro || '' })}>
                    {t("详情")}
                  </button>
                  {window.electronAPI?.setSeriesLike && (
                    <button type="button" className="btn btn-outline btn-sm account-drama-btn-danger" disabled={busy || likeBusyId === row.series_id} onClick={() => cancelLike(row)}>
                      {t(likeBusyId === row.series_id ? '处理中…' : '取消点赞')}
                    </button>
                  )}
                </div>
              </li>)}</ul>
              {likes.hasMore && <div className="account-load-more">
                <button type="button" className="btn btn-outline btn-sm" disabled={likes.loading} onClick={() => loadLikes(true)}>{t(likes.loading ? '加载中…' : '加载更多')}</button>
              </div>}
            </>}
        </section>

        <section id="account-reservations-panel" role="tabpanel" hidden={section !== 'reservations'} className="account-panel">
          <div className="account-history-heading">
            <h3>{t("我的预约")}</h3>
            <div className="account-subtabs" role="group" aria-label={t("预约状态")}>
              <button type="button" className={`btn btn-sm ${!reservations.online ? 'btn-primary' : 'btn-outline'}`} disabled={!account || reservations.loading}
                onClick={() => loadReservations(false, false)}>{t("待上线")}</button>
              <button type="button" className={`btn btn-sm ${reservations.online ? 'btn-primary' : 'btn-outline'}`} disabled={!account || reservations.loading}
                onClick={() => loadReservations(true, false)}>{t("已上线")}</button>
            </div>
          </div>
          {!account ? <div className="account-history-empty">{t("请先登录红果账号查看预约列表。")}</div>
            : reservations.loading && !reservations.items.length ? <div className="account-history-empty" role="status">{t("正在读取预约列表…")}</div>
            : !reservations.items.length ? <div className="account-history-empty">{t(reservations.online ? '暂无已上线的预约短剧。' : '暂无待上线的预约短剧。')}</div>
            : <>
              <ul className="account-drama-grid">{reservations.items.map(row => {
                const statusNote = row.note
                  ? tc(t(row.note))
                  : (row.publishAt
                    ? t('预计上线：{0}', [new Date(row.publishAt).toLocaleDateString(getLanguage())])
                    : row.total ? t('共 {0} 集', [row.total]) : t('已预约'));
                const openDetail = () => setDetailSeries({
                  series_id: row.series_id,
                  series_title: row.series_title,
                  cover: row.cover || '',
                  description: row.intro || '',
                  online: reservations.online,
                  upcoming: !reservations.online,
                  note: row.note || '',
                  publishAt: row.publishAt || 0,
                });
                return <li key={row.series_id} className="account-drama-card">
                  <button type="button" className={`account-drama-card-open ${reservations.online ? '' : 'is-upcoming'}`} disabled={busy} onClick={() => (reservations.online ? openCloudSeries(row.series_id) : openDetail())}>
                    <span className="account-drama-card-cover">
                      {row.cover && <img src={row.cover} alt="" loading="lazy" onError={event => event.currentTarget.remove()} />}
                      <Play size={18} />
                    </span>
                    <span className="account-drama-card-body">
                      <strong className="account-drama-card-title" title={tc(row.series_title)}>{tc(row.series_title)}</strong>
                      <span className="account-drama-card-meta">
                        <span className={`account-drama-badge ${reservations.online ? 'is-online' : 'is-upcoming'}`}>
                          {t(reservations.online ? '已上线' : '待上线')}
                        </span>
                        <span className="account-drama-date" title={statusNote}>{statusNote}</span>
                      </span>
                      {row.intro && <span className="account-drama-card-intro" title={tc(row.intro)}>{tc(row.intro)}</span>}
                    </span>
                  </button>
                  <div className="account-drama-card-actions">
                    {reservations.online && (
                      <button type="button" className="btn btn-sm account-drama-btn-play" disabled={busy} onClick={() => openCloudSeries(row.series_id)}>
                        <Play size={13} />{t("播放")}
                      </button>
                    )}
                    <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={busy}
                      aria-label={t(`查看《${row.series_title}》详情`)}
                      onClick={openDetail}>
                      {t("详情")}
                    </button>
                    <button type="button" className="btn btn-outline btn-sm account-drama-btn-danger" disabled={busy} onClick={() => cancelReservation(row)}>
                      {t(reservations.online ? '删除记录' : '取消预约')}
                    </button>
                  </div>
                </li>;
              })}</ul>
              {reservations.hasMore && <div ref={reservationsSentinelRef} className="account-load-more">
                {reservations.loadMoreError && <span className="account-load-more-error" role="alert">{t(reservations.loadMoreError)}</span>}
                <button type="button" className="btn btn-outline btn-sm" disabled={reservations.loading} onClick={() => loadReservations(reservations.online, true)}>{t(reservations.loading ? '加载中…' : '加载更多')}</button>
              </div>}
            </>}
        </section>

        <section id="account-messages-panel" role="tabpanel" hidden={section !== 'messages'} className="account-panel">
          <div className="account-history-heading">
            <h3>{t("我的消息")}</h3>
            <div className="account-subtabs" role="group" aria-label={t("消息分类")}>
              {[[10, '全部'], [2, '评论与弹幕'], [3, '赞与收藏']].map(([group, label]) => (
                <button key={group} type="button" className={`btn btn-sm ${messages.groupType === group ? 'btn-primary' : 'btn-outline'}`}
                  disabled={!account || messages.loading} onClick={() => loadMessages(group, false)}>{t(label)}</button>
              ))}
            </div>
          </div>
          {!account ? <div className="account-history-empty">{t("请先登录红果账号查看互动消息。")}</div>
            : messages.loading && !messages.items.length ? <div className="account-history-empty" role="status">{t("正在读取互动消息…")}</div>
            : !messages.items.length ? <div className="account-history-empty">{t("暂时没有新的互动消息。")}</div>
            : <>
              <ul className="account-message-grid">{messages.items.map(msg => <li key={msg.id || `${msg.createdAt}:${msg.content}`} className="account-message-card">
                <div className="account-message-card-main">
                  <div className="account-message-head">
                    <strong>{msg.senderName ? tc(msg.senderName) : t('红果用户')}</strong>
                    <small>{msg.createdAt ? new Date(msg.createdAt).toLocaleString(getLanguage(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small>
                  </div>
                  {msg.content && <p className="account-message-body">{tc(msg.content)}</p>}
                  {msg.quote && <p className="account-message-quote">{tc(msg.quote)}</p>}
                </div>
                {msg.seriesId && (
                  <div className="account-drama-card-actions">
                    <button type="button" className="btn btn-sm account-drama-btn-play" disabled={busy} onClick={() => openCloudSeries(msg.seriesId)}>
                      <Play size={13} />{t("播放")}
                    </button>
                    <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={busy}
                      onClick={() => setDetailSeries({ series_id: msg.seriesId, series_title: msg.seriesTitle || msg.quote || t('短剧详情'), cover: msg.cover || '' })}>
                      {t("详情")}
                    </button>
                  </div>
                )}
              </li>)}</ul>
              {messages.hasMore && <div className="account-load-more">
                <button type="button" className="btn btn-outline btn-sm" disabled={messages.loading} onClick={() => loadMessages(messages.groupType, true)}>{t(messages.loading ? '加载中…' : '加载更多')}</button>
              </div>}
            </>}
        </section>
      </div>
    </section>
    <SeriesDetailDrawer
      series={detailSeries}
      onClose={() => setDetailSeries(null)}
      onNavigate={onNavigate}
      onToast={(text, type) => {
        if (type === 'error') setError(text);
        else setStatus(text);
      }}
    />
  </div>;
}
