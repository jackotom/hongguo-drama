import React, { useEffect, useState } from 'react';
import { t, tc as rawTc, useLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import { readLocalLibrary, saveLocalSeries, subscribeLocalLibrary } from '../localLibrary';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);

const ACCOUNT_CACHE_TTL_MS = 60_000;
export const ACCOUNT_QUICK_ACTIONS_SYNC_EVENT = 'hongguo:series-quick-actions-changed';

const accountState = {
  signedIn: null,
  follows: new Set(),
  followsAt: 0,
  followsPending: null,
  reservations: new Set(),
  reservationsAt: 0,
  reservationsPending: null,
  accountListenerAttached: false,
};

function notifySync(detail = null) {
  if (typeof window !== 'undefined') {
    const event = detail && typeof CustomEvent === 'function'
      ? new CustomEvent(ACCOUNT_QUICK_ACTIONS_SYNC_EVENT, { detail })
      : new Event(ACCOUNT_QUICK_ACTIONS_SYNC_EVENT);
    window.dispatchEvent(event);
  }
}

export function syncAccountFollowsCache(items) {
  if (!Array.isArray(items)) return;
  accountState.signedIn = true;
  accountState.follows = new Set(items.map(item => String(item?.series_id || '')).filter(Boolean));
  accountState.followsAt = Date.now();
  notifySync({ kind: 'follows-cache', items });
}

function attachAccountListener() {
  if (accountState.accountListenerAttached || typeof window === 'undefined') return;
  if (typeof window.electronAPI?.onAccountUpdated !== 'function') return;
  accountState.accountListenerAttached = true;
  window.electronAPI.onAccountUpdated((payload) => {
    accountState.followsAt = 0;
    accountState.reservationsAt = 0;
    if (payload?.signedIn === false) {
      accountState.signedIn = false;
      accountState.follows = new Set();
      accountState.reservations = new Set();
    } else {
      accountState.signedIn = null;
    }
    notifySync();
  });
}

async function ensureAccountFollows(force = false) {
  const fetcher = window.electronAPI?.getAccountFollows || window.electronAPI?.getAccountFavorites;
  if (!fetcher) return;
  if (!force && accountState.followsAt > 0 && Date.now() - accountState.followsAt < ACCOUNT_CACHE_TTL_MS) return;
  if (accountState.followsPending) return accountState.followsPending;
  const usesFollowsApi = Boolean(window.electronAPI?.getAccountFollows);
  accountState.followsPending = fetcher().then((res) => {
    accountState.followsAt = Date.now();
    const list = Array.isArray(res?.items) ? res.items : Array.isArray(res?.results) ? res.results : null;
    if (res?.success && res.signedIn && list) {
      accountState.signedIn = true;
      const shelfOnly = usesFollowsApi ? list : list.filter(item => item?.onShelf !== false);
      accountState.follows = new Set(shelfOnly.map(item => String(item.series_id || '')).filter(Boolean));
    } else if (res?.signedIn === false) {
      accountState.signedIn = false;
      accountState.follows = new Set();
    }
    notifySync();
  }).catch(() => {}).finally(() => {
    accountState.followsPending = null;
  });
  return accountState.followsPending;
}

async function ensureAccountReservations(force = false) {
  if (!window.electronAPI?.getAccountReservations) return;
  if (!force && accountState.reservationsAt > 0 && Date.now() - accountState.reservationsAt < ACCOUNT_CACHE_TTL_MS) return;
  if (accountState.reservationsPending) return accountState.reservationsPending;
  accountState.reservationsPending = window.electronAPI.getAccountReservations({ online: false, offset: 0 }).then((res) => {
    accountState.reservationsAt = Date.now();
    if (res?.success && res.signedIn && Array.isArray(res.items)) {
      accountState.signedIn = true;
      accountState.reservations = new Set(res.items.map(item => String(item.series_id || item.reservationId || '')).filter(Boolean));
    } else if (res?.signedIn === false) {
      accountState.signedIn = false;
      accountState.reservations = new Set();
    }
    notifySync();
  }).catch(() => {}).finally(() => {
    accountState.reservationsPending = null;
  });
  return accountState.reservationsPending;
}

export default function SeriesQuickActions({
  seriesId,
  title = '',
  cover = '',
  upcoming = false,
  showLocalFavorite = true,
  showAccountFollow = true,
  showAccountReserve = false,
  size = 'sm',
  className = '',
  onFeedback,
}) {
  useLanguage();
  const accountEnabled = useModuleEnabled('hongguo_account');
  const effectiveShowFollow = showAccountFollow && accountEnabled;
  const effectiveShowReserve = showAccountReserve && accountEnabled;
  const id = String(seriesId || '').trim();
  const isHongguoId = /^\d{6,30}$/.test(id);
  const [library, setLibrary] = useState(readLocalLibrary);
  const [, setTick] = useState(0);
  const [followBusy, setFollowBusy] = useState(false);
  const [reserveBusy, setReserveBusy] = useState(false);

  useEffect(() => subscribeLocalLibrary(setLibrary), []);

  useEffect(() => {
    if (!accountEnabled) return undefined;
    attachAccountListener();
    const bump = () => setTick(n => n + 1);
    window.addEventListener(ACCOUNT_QUICK_ACTIONS_SYNC_EVENT, bump);
    return () => window.removeEventListener(ACCOUNT_QUICK_ACTIONS_SYNC_EVENT, bump);
  }, [accountEnabled]);

  useEffect(() => {
    if (!id || !isHongguoId || !accountEnabled) return;
    if (effectiveShowFollow) void ensureAccountFollows();
    if (effectiveShowReserve || upcoming) void ensureAccountReservations();
  }, [id, isHongguoId, accountEnabled, effectiveShowFollow, effectiveShowReserve, upcoming]);

  if (!id) return null;

  const localFavorite = library.items.some(item => String(item.id) === id && item.favorite);
  const accountFollowed = isHongguoId && accountState.follows.has(id);
  const accountReserved = isHongguoId && accountState.reservations.has(id);
  const sizeClass = size === 'sm' ? ' btn-sm' : '';

  const emitFeedback = (text, type = 'success') => {
    onFeedback?.(text, type);
  };

  const toggleLocalFavorite = () => {
    const next = !localFavorite;
    setLibrary(saveLocalSeries({ id, title: title || `剧集 ${id}`, cover, favorite: next }));
    emitFeedback(next ? t('已收藏到本机') : t('已取消本机收藏'), 'success');
  };

  const toggleAccountFollow = async () => {
    const updater = window.electronAPI?.setAccountFollow || window.electronAPI?.setAccountFavorite;
    if (!isHongguoId || followBusy || !updater) return;
    const next = !accountFollowed;
    setFollowBusy(true);
    try {
      const res = await updater(id, next);
      if (!res?.success || res.signedIn === false) {
        throw new Error(res?.error || '请先登录红果账号后再追更');
      }
      accountState.signedIn = true;
      const list = Array.isArray(res.items) ? res.items : (window.electronAPI?.setAccountFollow && Array.isArray(res.results) ? res.results : null);
      if (list) {
        accountState.follows = new Set(list.map(item => String(item?.series_id || '')).filter(Boolean));
      } else if (next) {
        accountState.follows.add(id);
      } else {
        accountState.follows.delete(id);
      }
      accountState.followsAt = Date.now();
      notifySync({ kind: 'follows', seriesId: id, following: next, ...(list ? { items: list } : {}) });
      emitFeedback(next ? t('已追更到红果账号') : t('已取消账号追更'), 'success');
    } catch (error) {
      emitFeedback(error?.message || '追更操作失败，请先登录红果账号', 'error');
    } finally {
      setFollowBusy(false);
    }
  };

  const toggleAccountReserve = async () => {
    if (!isHongguoId || reserveBusy || !window.electronAPI?.setSeriesReservation) return;
    const next = !accountReserved;
    setReserveBusy(true);
    try {
      const res = await window.electronAPI.setSeriesReservation({ itemId: id, reserved: next });
      if (!res?.success || res.signedIn === false) {
        throw new Error(res?.error || '预约操作失败，请先登录红果账号');
      }
      accountState.signedIn = true;
      if (next) accountState.reservations.add(id);
      else accountState.reservations.delete(id);
      accountState.reservationsAt = Date.now();
      notifySync();
      emitFeedback(next ? t('已预约《{0}》', [tc(title || id)]) : t('已取消预约《{0}》', [tc(title || id)]), 'success');
    } catch (error) {
      emitFeedback(error?.message || '预约操作失败，请先登录红果账号', 'error');
    } finally {
      setReserveBusy(false);
    }
  };

  const canFollow = effectiveShowFollow && isHongguoId && (
    typeof window.electronAPI?.setAccountFollow === 'function'
    || typeof window.electronAPI?.setAccountFavorite === 'function'
  );
  const canReserve = (effectiveShowReserve || (upcoming && accountEnabled)) && isHongguoId && typeof window.electronAPI?.setSeriesReservation === 'function';

  if (!showLocalFavorite && !canFollow && !canReserve) return null;

  return (
    <div className={`series-quick-actions ${className}`.trim()}>
      {showLocalFavorite && (
        <button
          type="button"
          className={`btn${sizeClass} ${localFavorite ? 'community-favorited' : 'btn-outline'}`}
          aria-pressed={localFavorite}
          onClick={toggleLocalFavorite}
        >
          {t(localFavorite ? '已收藏' : '收藏')}
        </button>
      )}
      {canFollow && (
        <button
          type="button"
          className={`btn${sizeClass} ${accountFollowed ? 'community-favorited' : 'btn-outline'}`}
          aria-pressed={accountFollowed}
          disabled={followBusy}
          onClick={toggleAccountFollow}
        >
          {t(followBusy ? '处理中…' : accountFollowed ? '已追更(账号)' : '追更(账号)')}
        </button>
      )}
      {canReserve && (
        <button
          type="button"
          className={`btn${sizeClass} ${accountReserved ? 'community-favorited' : 'btn-outline'}`}
          aria-pressed={accountReserved}
          disabled={reserveBusy}
          onClick={toggleAccountReserve}
        >
          {t(reserveBusy ? '处理中…' : accountReserved ? '已预约(账号)' : '预约(账号)')}
        </button>
      )}
    </div>
  );
}
