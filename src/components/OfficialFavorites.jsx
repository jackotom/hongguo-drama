import { t, useLanguage, getLanguage } from '../i18n';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RefreshCw } from './icons';
import './AccountManagement.css';

/**
 * 官方「我的 → 收藏」（红果账号云端书架 + 官方收藏夹）。
 * 独立组件，供「收藏与上新」页嵌入；与本机收藏（localLibrary）是两套数据。
 */
export default function OfficialFavorites({ active = true, onCountChange, onNavigate }) {
  useLanguage();
  const [account, setAccount] = useState(null);
  const [favorites, setFavorites] = useState([]);
  const [favoriteQuery, setFavoriteQuery] = useState('');
  const [favoriteFolder, setFavoriteFolder] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const favoritesRequest = useRef(0);

  useEffect(() => { onCountChange?.(favorites.length); }, [favorites, onCountChange]);

  const favoriteFolders = [...new Set(favorites.map(row => row.folderName).filter(Boolean))];
  const hasUnfiledFavorites = favorites.some(row => !row.folderName);
  const visibleFavorites = favorites.filter(row => {
    const folderOk = favoriteFolder === 'all'
      || (favoriteFolder === 'unfiled' ? !row.folderName : row.folderName === favoriteFolder);
    return folderOk && (!favoriteQuery.trim() || row.series_title.includes(favoriteQuery.trim()));
  });

  const loadFavorites = useCallback(async () => {
    const version = ++favoritesRequest.current;
    try {
      const result = await window.electronAPI.getAccountFavorites?.();
      if (version !== favoritesRequest.current) return;
      if (!result?.success) throw new Error(result?.error || '官方收藏加载失败');
      setFavorites(result.signedIn ? result.results || [] : []);
    } catch (failure) {
      if (version === favoritesRequest.current) setError(failure.message || '官方收藏加载失败，请重试');
    }
  }, []);

  const load = useCallback(async () => {
    const version = ++request.current;
    try {
      const result = await window.electronAPI.getAccountStatus?.();
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '账号状态读取失败');
      setAccount(result.account || null);
      setError(result.error || '');
      if (result.signedIn) await loadFavorites();
      else { favoritesRequest.current++; setFavorites([]); }
    } catch (failure) {
      if (version === request.current) setError(failure.message || '账号状态读取失败，请重试');
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, [loadFavorites]);

  useEffect(() => {
    if (active) load();
    return () => { request.current++; };
  }, [active, load]);
  useEffect(() => {
    if (!active) return undefined;
    return window.electronAPI.onAccountUpdated?.(result => {
      if (result?.error) setError(result.error);
      else load();
    });
  }, [active, load]);

  const openFavorite = async row => {
    if (!active || busy) return;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI.playAccountFavorite?.(row.series_id);
      if (!result?.success) throw new Error(result?.error || '打开官方收藏失败');
    } catch (failure) { setError(failure.message || '打开官方收藏失败，请重试'); }
    finally { setBusy(false); }
  };

  const refresh = async () => {
    setBusy(true); setError('');
    try { await loadFavorites(); } finally { setBusy(false); }
  };

  if (loading) return <section className="account-column official-favorites"><p role="status">{t("正在读取红果账号…")}</p></section>;

  if (!account) return <section className="account-column official-favorites">
    <div className="account-history-empty">{t("请先在「红果账号」页扫码登录后查看官方收藏。")}</div>
    {onNavigate && <div className="account-page-actions"><button className="btn btn-primary" type="button" onClick={() => onNavigate('account')}>{t("去红果账号登录")}</button></div>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
  </section>;

  return <section className="account-column official-favorites">
    <div className="account-history-heading">
      <h3>{t("官方收藏夹")}</h3>
      {(favoriteFolders.length > 0 || hasUnfiledFavorites) && <label>{t("收藏夹")}<select className="input-field" value={favoriteFolder} onChange={event => setFavoriteFolder(event.target.value)}>
        <option value="all">{t("全部")}</option>
        {hasUnfiledFavorites && <option value="unfiled">{t("未分类")}</option>}
        {favoriteFolders.map(name => <option key={name} value={name}>{name}</option>)}
      </select></label>}
      <label>{t("搜索")}<input className="input-field" type="search" value={favoriteQuery} onChange={event => setFavoriteQuery(event.target.value)} placeholder={t("输入剧名")} /></label>
      <button className="btn btn-outline" type="button" disabled={busy} onClick={refresh}><RefreshCw size={15} />{t("刷新收藏")}</button>
    </div>
    {!favorites.length ? <div className="account-history-empty">{t("红果账号的收藏夹是空的。")}</div>
      : !visibleFavorites.length ? <div className="account-history-empty">{t("没有匹配的收藏。")}</div>
      : <ul className="account-history-list">{visibleFavorites.map(row => <li key={row.series_id}>
        <button type="button" disabled={busy} onClick={() => openFavorite(row)} aria-label={t(`打开收藏的 ${row.series_title}`)}>
          <span className="account-history-cover">
            {row.cover && <img src={row.cover} alt="" loading="lazy" onError={event => event.currentTarget.remove()} />}
            <Play size={18} />
          </span>
          <span className="account-history-copy">
            <strong>{row.series_title}</strong>
            <small>{row.folderName ? `${row.folderName} · ` : ''}{row.total ? t(`共 ${row.total} 集`) : t('集数未知')}{row.intro ? ` · ${row.intro}` : ''}</small>
            <small>{t(row.collectedAt ? new Date(row.collectedAt).toLocaleString(getLanguage(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '收藏时间未知')}</small>
          </span>
          <span className="account-history-action"><Play size={14} />{t("打开")}</span>
        </button>
      </li>)}</ul>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
  </section>;
}
