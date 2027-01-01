import { t, tc as rawTc, matchesDramaQuery as rawMatchesDramaQuery, translateMetric, useLanguage, getLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
const matchesDramaQuery = (text, q) => (
  typeof rawMatchesDramaQuery === 'function'
    ? rawMatchesDramaQuery(text, q)
    : String(text || '').toLowerCase().includes(String(q || '').trim().toLowerCase())
);
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Folder, Play, RefreshCw, X } from './icons';
import {
  favoriteFolderNames,
  filterOfficialFavorites,
  groupFavoriteSeasons,
  mergeFolderFavorites,
  sortOfficialFavorites,
} from './officialFavoritesModel.mjs';
import { formatRatingText, formatHeatText, formatFavoriteText, formatPlayCountText } from './seriesMetrics.mjs';
import './AccountManagement.css';

/**
 * 官方「我的 → 收藏」（红果账号云端书架 + 官方收藏夹）。
 * 独立组件，供「收藏与上新」页嵌入；与本机收藏（localLibrary）是两套数据。
 */
export default function OfficialFavorites({ active = true, onCountChange, onNavigate, onOpenDetail }) {
  useLanguage();
  const [account, setAccount] = useState(null);
  const [favorites, setFavorites] = useState([]);
  const [folders, setFolders] = useState([]);
  const [favoriteQuery, setFavoriteQuery] = useState('');
  const [favoriteFolder, setFavoriteFolder] = useState('all');
  const [sortMode, setSortMode] = useState('recent');
  const [groupSeasons, setGroupSeasons] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyRow, setBusyRow] = useState('');
  const [folderEditor, setFolderEditor] = useState(null); // { mode: 'create' | 'rename', folderId?: string, name: string }
  const [folderBusy, setFolderBusy] = useState(false);
  const [loadingFolderId, setLoadingFolderId] = useState('');
  const [folderErrors, setFolderErrors] = useState({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef(0);
  const favoritesRequest = useRef(0);
  const folderLoadRequest = useRef(0);
  const autoTriedFolders = useRef(new Set());

  useEffect(() => { onCountChange?.(favorites.length); }, [favorites, onCountChange]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  const availableFolders = useMemo(() => {
    const byId = new Map();
    for (const folder of folders) {
      if (folder?.folder_id && folder?.folder_name) byId.set(String(folder.folder_id), { ...folder });
    }
    for (const row of favorites) {
      const ids = Array.isArray(row.folderIds) ? row.folderIds : [];
      favoriteFolderNames(row).forEach((name, index) => {
        const id = String(ids[index] || '');
        if (id && !byId.has(id)) byId.set(id, { folder_id: id, folder_name: name });
      });
    }
    return [...byId.values()].sort((a, b) => String(a.folder_name).localeCompare(String(b.folder_name), 'zh-CN'));
  }, [favorites, folders]);
  const hasUnfiledFavorites = favorites.some(row => favoriteFolderNames(row).length === 0);
  const visibleFavorites = sortOfficialFavorites(
    filterOfficialFavorites(favorites, { folder: favoriteFolder, query: favoriteQuery, matcher: matchesDramaQuery }),
    sortMode,
  );
  const favoriteGroups = groupFavoriteSeasons(visibleFavorites);

  const applyResult = result => {
    if (!result?.success) throw new Error(result?.error || '官方收藏操作失败');
    folderLoadRequest.current++;
    autoTriedFolders.current.clear();
    setLoadingFolderId('');
    setFolderErrors({});
    if (Array.isArray(result.results)) setFavorites(result.results);
    if (Array.isArray(result.folders)) setFolders(result.folders);
  };

  const loadFavorites = useCallback(async () => {
    const version = ++favoritesRequest.current;
    folderLoadRequest.current++;
    autoTriedFolders.current.clear();
    setLoadingFolderId('');
    setFolderErrors({});
    try {
      const result = await window.electronAPI.getAccountFavorites?.();
      if (version !== favoritesRequest.current) return;
      if (!result?.success) throw new Error(result?.error || '官方收藏加载失败');
      setFavorites(result.signedIn ? result.results || [] : []);
      setFolders(result.signedIn && Array.isArray(result.folders) ? result.folders : []);
      setError(result.warning || '');
    } catch (failure) {
      if (version === favoritesRequest.current) setError(failure.message || '官方收藏加载失败，请重试');
    }
  }, []);

  const loadSingleFolder = useCallback(async folderObj => {
    const id = String(folderObj?.folder_id || '');
    if (!id || !window.electronAPI?.getAccountFolderFavorites) return;
    const version = ++folderLoadRequest.current;
    autoTriedFolders.current.add(id);
    setLoadingFolderId(id);
    setFolderErrors(prev => ({ ...prev, [id]: '' }));
    try {
      const result = await window.electronAPI.getAccountFolderFavorites(id, folderObj.folder_name || '');
      if (version !== folderLoadRequest.current) return;
      if (result?.signedIn === false) return;
      const incoming = Array.isArray(result?.results) ? result.results : [];
      const complete = result?.complete === true;
      if (incoming.length > 0 || complete) {
        setFavorites(prev => mergeFolderFavorites(prev, incoming, result?.folder || folderObj, { complete }));
      }
      if (result?.folder) {
        setFolders(prev => prev.map(item => (
          String(item.folder_id) === id ? { ...item, ...result.folder } : item
        )));
      }
      if (!result?.success) {
        setFolderErrors(prev => ({ ...prev, [id]: result?.error || '收藏夹读取失败，请稍后重试' }));
      } else if (result?.warning) {
        setFolderErrors(prev => ({ ...prev, [id]: result.warning }));
      } else if (!complete) {
        setFolderErrors(prev => ({ ...prev, [id]: '收藏夹读取未完成，请重试' }));
      }
    } catch (failure) {
      if (version === folderLoadRequest.current) {
        setFolderErrors(prev => ({ ...prev, [id]: failure.message || '收藏夹读取失败，请稍后重试' }));
      }
    } finally {
      if (version === folderLoadRequest.current) setLoadingFolderId('');
    }
  }, []);

  useEffect(() => {
    if (!folders.length || folders.some(item => item.loaded === false)) return;
    setError(currentError => {
      if (!currentError || !currentError.includes('收藏夹读取超时')) return currentError;
      const parts = currentError.split('；').filter(part => !part.includes('收藏夹读取超时'));
      return parts.join('；');
    });
  }, [folders]);

  const load = useCallback(async () => {
    const version = ++request.current;
    try {
      const result = await window.electronAPI.getAccountStatus?.();
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '账号状态读取失败');
      setAccount(result.account || null);
      setError(result.error || '');
      if (result.signedIn) await loadFavorites();
      else {
        favoritesRequest.current++;
        folderLoadRequest.current++;
        autoTriedFolders.current.clear();
        setLoadingFolderId('');
        setFolderErrors({});
        setFavorites([]);
        setFolders([]);
      }
    } catch (failure) {
      if (version === request.current) setError(failure.message || '账号状态读取失败，请重试');
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, [loadFavorites]);

  useEffect(() => {
    if (active) load();
    return () => {
      request.current++;
      favoritesRequest.current++;
      folderLoadRequest.current++;
    };
  }, [active, load]);
  useEffect(() => {
    if (!active) return undefined;
    return window.electronAPI.onAccountUpdated?.(result => {
      if (result?.error) setError(result.error);
      else load();
    });
  }, [active, load]);

  const runRowAction = async (row, action, successMessage) => {
    if (!active || busyRow) return;
    setBusyRow(row.series_id);
    setError('');
    setNotice('');
    try {
      applyResult(await action());
      setNotice(successMessage);
    }
    catch (failure) { setError(failure.message || '官方收藏操作失败，请重试'); }
    finally { setBusyRow(''); }
  };

  const openFavorite = async row => {
    if (!active || busy) return;
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI.playAccountFavorite?.(row.series_id);
      if (!result?.success) throw new Error(result?.error || '打开官方收藏失败');
    } catch (failure) { setError(failure.message || '打开官方收藏失败，请重试'); }
    finally { setBusy(false); }
  };

  const removeFavorite = async row => {
    if (window.confirm && !window.confirm(t('确定取消收藏《{0}》吗？', [tc(row.series_title)]))) return;
    await runRowAction(
      row,
      () => window.electronAPI.setAccountFavorite?.(row.series_id, false),
      t('已取消收藏《{0}》', [tc(row.series_title)]),
    );
  };

  const sourceMembership = row => {
    const selectedId = favoriteFolder.startsWith('folder:') ? favoriteFolder.slice(7) : '';
    const selected = selectedId
      ? availableFolders.find(folder => String(folder.folder_id) === selectedId)
      : availableFolders.find(folder => folder.folder_name === favoriteFolder);
    const memberships = Array.isArray(row.folderMemberships) ? row.folderMemberships : [];
    if (selected) return memberships.find(item => String(item.folderId) === String(selected.folder_id)) || null;
    return memberships.length === 1 ? memberships[0] : null;
  };

  const moveFavorite = async (row, targetFolderId) => {
    if (!targetFolderId) return;
    const membership = sourceMembership(row);
    if (!membership) return;
    const target = availableFolders.find(folder => String(folder.folder_id) === String(targetFolderId));
    if (window.confirm && !window.confirm(t('确定将《{0}》移动到“{1}”吗？', [tc(row.series_title), tc(target?.folder_name || '')]))) return;
    await runRowAction(row, () => window.electronAPI.moveAccountFavorite?.({
      itemId: membership.itemId || row.itemId || row.series_id,
      sourceFolderId: membership.folderId,
      targetFolderId,
      content_type: membership.contentType || row.contentType || 1,
      book_type: membership.bookType || row.bookType || 2,
    }), t('已将《{0}》移动到“{1}”', [tc(row.series_title), tc(target?.folder_name || '')]));
  };

  const refresh = async () => {
    setBusy(true); setError('');
    try { await loadFavorites(); } finally { setBusy(false); }
  };

  const selectedFolderObj = useMemo(() => {
    if (!favoriteFolder.startsWith('folder:')) return null;
    const id = favoriteFolder.slice(7);
    return availableFolders.find(folder => String(folder.folder_id) === id) || null;
  }, [availableFolders, favoriteFolder]);

  const selectedFolderId = selectedFolderObj ? String(selectedFolderObj.folder_id) : '';
  const selectedFolderLoading = Boolean(selectedFolderId && loadingFolderId === selectedFolderId);
  const selectedFolderIncomplete = Boolean(selectedFolderObj && selectedFolderObj.loaded === false);
  const selectedFolderError = selectedFolderId ? (folderErrors[selectedFolderId] || '') : '';

  useEffect(() => {
    if (!active || busy || !selectedFolderObj || selectedFolderObj.loaded !== false) return;
    const id = String(selectedFolderObj.folder_id);
    if (loadingFolderId === id || folderErrors[id] || autoTriedFolders.current.has(id)) return;
    loadSingleFolder(selectedFolderObj);
  }, [active, busy, selectedFolderObj, loadingFolderId, folderErrors, loadSingleFolder]);

  const submitFolderEditor = async event => {
    event?.preventDefault?.();
    const name = String(folderEditor?.name || '').trim();
    if (!folderEditor || !name || folderBusy) return;
    setFolderBusy(true);
    setError('');
    setNotice('');
    try {
      const result = folderEditor.mode === 'rename'
        ? await window.electronAPI.renameAccountFolder?.(folderEditor.folderId, name)
        : await window.electronAPI.createAccountFolder?.(name);
      if (!result?.success) throw new Error(result?.error || '收藏夹操作失败');
      setFolderEditor(null);
      if (Array.isArray(result.results) || Array.isArray(result.folders)) applyResult(result);
      else await loadFavorites();
      setNotice(folderEditor.mode === 'rename' ? t('已重命名收藏夹“{0}”', [tc(name)]) : t('已新建收藏夹“{0}”', [tc(name)]));
    } catch (failure) {
      setError(failure.message || '收藏夹操作失败，请重试');
    } finally {
      setFolderBusy(false);
    }
  };

  const deleteSelectedFolder = async () => {
    if (!selectedFolderObj || folderBusy) return;
    if (window.confirm && !window.confirm(t('确定删除收藏夹“{0}”吗？删除后其中的短剧会移出该收藏夹。', [tc(selectedFolderObj.folder_name)]))) return;
    setFolderBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await window.electronAPI.deleteAccountFolders?.([selectedFolderObj.folder_id]);
      if (!result?.success) throw new Error(result?.error || '删除收藏夹失败');
      setFavoriteFolder('all');
      setFolderEditor(null);
      if (Array.isArray(result.results) || Array.isArray(result.folders)) applyResult(result);
      else await loadFavorites();
      setNotice(t('已删除收藏夹“{0}”', [tc(selectedFolderObj.folder_name)]));
    } catch (failure) {
      setError(failure.message || '删除收藏夹失败，请重试');
    } finally {
      setFolderBusy(false);
    }
  };

  const renderRow = row => {
    const folderNames = favoriteFolderNames(row);
    const membership = sourceMembership(row);
    const originFolderId = String(membership?.folderId || '');
    const currentFolderIds = new Set([
      ...(Array.isArray(row.folderIds) ? row.folderIds : []).map(String),
      ...(Array.isArray(row.folderMemberships) ? row.folderMemberships.map(item => item.folderId) : []).map(String),
    ].filter(Boolean));
    const targets = availableFolders.filter(folder => !currentFolderIds.has(String(folder.folder_id)));
    const parsed = row.seasonExplicit ? `第 ${row.season} 季` : '';
    const metricsText = [
      formatRatingText(row.rating) ? `★ ${translateMetric(formatRatingText(row.rating))}` : '',
      formatHeatText(row) ? translateMetric(formatHeatText(row)) : '',
      formatFavoriteText(row.favorite_count) ? translateMetric(formatFavoriteText(row.favorite_count)) : '',
      formatPlayCountText(row.play_count) ? translateMetric(formatPlayCountText(row.play_count)) : '',
    ].filter(Boolean).join(' · ');
    const dateText = row.collectedAt
      ? new Date(row.collectedAt).toLocaleDateString(getLanguage())
      : '';
    return <li key={row.series_id} className="account-drama-card">
      <button type="button" className="account-drama-card-open" disabled={busy || !!busyRow} onClick={() => openFavorite(row)} aria-label={t(`打开收藏的 ${row.series_title}`)}>
        <span className="account-drama-card-cover">
          {row.cover && <img src={row.cover} alt="" loading="lazy" onError={event => event.currentTarget.remove()} />}
          <Play size={18} />
        </span>
        <span className="account-drama-card-body">
          <strong className="account-drama-card-title" title={tc(row.series_title)}>{tc(row.series_title)}{parsed ? ` · ${t(parsed)}` : ''}</strong>
          <span className="account-drama-card-meta">
            <span className="account-drama-badge">{row.total ? t('共 {0} 集', [row.total]) : t('集数未知')}</span>
            <span className="account-drama-date" title={folderNames.length ? folderNames.map(tc).join(' / ') : t('书架')}>
              {folderNames.length ? folderNames.map(tc).join(' / ') : t('书架')}
            </span>
          </span>
          {(metricsText || row.intro || dateText) && (
            <span className="account-drama-card-intro" title={tc(row.intro || metricsText || dateText)}>
              {tc(row.intro || metricsText || dateText)}
            </span>
          )}
        </span>
      </button>
      {originFolderId && targets.length > 0 && (
        <div className="account-drama-card-move">
          <Folder size={13} />
          <select className="input-field" aria-label={t("移动到")} value="" disabled={!!busyRow} onChange={event => moveFavorite(row, event.target.value)}>
            <option value="">{t("移动到收藏夹…")}</option>
            {targets.map(folder => <option key={folder.folder_id} value={folder.folder_id}>{tc(folder.folder_name)}</option>)}
          </select>
        </div>
      )}
      <div className="account-drama-card-actions">
        <button type="button" className="btn btn-sm account-drama-btn-play" disabled={busy || !!busyRow} onClick={() => openFavorite(row)}>
          <Play size={13} />{t("播放")}
        </button>
        {onOpenDetail && (
          <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={!!busyRow}
            aria-label={t(`查看《${row.series_title}》详情`)}
            onClick={() => onOpenDetail({ series_id: row.series_id, series_title: row.series_title, cover: row.cover || '', description: row.intro || '' })}>
            {t("详情")}
          </button>
        )}
        <button type="button" className="btn btn-outline btn-sm account-drama-btn-danger" disabled={!!busyRow} onClick={() => removeFavorite(row)}>
          <X size={13} />{t(busyRow === row.series_id ? '处理中…' : '取消收藏')}
        </button>
      </div>
    </li>;
  };

  if (loading) return <section className="account-column official-favorites"><p role="status">{t("正在读取红果账号…")}</p></section>;

  if (!account) return <section className="account-column official-favorites">
    <div className="account-history-empty">{t("请先在「红果账号」页扫码登录后查看官方收藏。")}</div>
    {onNavigate && <div className="account-page-actions"><button className="btn btn-primary" type="button" onClick={() => onNavigate('account')}>{t("去红果账号登录")}</button></div>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
  </section>;

  return <section className="account-column official-favorites">
    <div className="account-history-heading official-favorite-heading">
      <h3>{t("官方收藏夹")}</h3>
      {availableFolders.length > 0 && <label>{t("收藏夹")}<select className="input-field" value={favoriteFolder} onChange={event => setFavoriteFolder(event.target.value)}>
        <option value="all">{t("全部")}</option>
        {hasUnfiledFavorites && <option value="unfiled">{t("未分类")}</option>}
        {availableFolders.map(folder => <option key={folder.folder_id} value={`folder:${folder.folder_id}`}>{tc(folder.folder_name)}{folder.loaded === false ? t('（待加载）') : ''}</option>)}
      </select></label>}
      <label>{t("排序")}<select className="input-field" value={sortMode} onChange={event => setSortMode(event.target.value)}>
        <option value="recent">{t("最近收藏")}</option>
        <option value="title">{t("剧名")}</option>
        <option value="folder">{t("收藏夹")}</option>
        <option value="episodes">{t("集数")}</option>
      </select></label>
      <label>{t("搜索")}<input className="input-field" type="search" value={favoriteQuery} onChange={event => setFavoriteQuery(event.target.value)} placeholder={t("输入剧名")} /></label>
      <label className="official-favorite-group-toggle"><input type="checkbox" checked={groupSeasons} onChange={event => setGroupSeasons(event.target.checked)} />{t("归并同剧不同季")}</label>
      {window.electronAPI?.createAccountFolder && <button className="btn btn-outline" type="button" disabled={busy || folderBusy}
        onClick={() => setFolderEditor({ mode: 'create', name: '' })}>{t("新建收藏夹")}</button>}
      {selectedFolderObj && window.electronAPI?.renameAccountFolder && <button className="btn btn-outline" type="button" disabled={busy || folderBusy}
        onClick={() => setFolderEditor({ mode: 'rename', folderId: selectedFolderObj.folder_id, name: selectedFolderObj.folder_name })}>{t("重命名")}</button>}
      {selectedFolderObj && window.electronAPI?.deleteAccountFolders && <button className="btn btn-outline" type="button" disabled={busy || folderBusy}
        onClick={deleteSelectedFolder}>{t("删除收藏夹")}</button>}
      <button className="btn btn-outline" type="button" disabled={busy || !!busyRow} onClick={refresh}><RefreshCw size={15} />{t("刷新收藏")}</button>
    </div>
    {folderEditor && <form className="official-folder-editor" onSubmit={submitFolderEditor}>
      <input className="input-field" type="text" maxLength={20} value={folderEditor.name} disabled={folderBusy}
        placeholder={t(folderEditor.mode === 'rename' ? '输入新收藏夹名称' : '输入收藏夹名称')}
        onChange={event => setFolderEditor(prev => (prev ? { ...prev, name: event.target.value } : prev))} />
      <button className="btn btn-primary btn-sm" type="submit" disabled={folderBusy || !folderEditor.name.trim()}>
        {t(folderBusy ? '处理中…' : folderEditor.mode === 'rename' ? '保存名称' : '创建')}
      </button>
      <button className="btn btn-outline btn-sm" type="button" disabled={folderBusy} onClick={() => setFolderEditor(null)}>{t("取消")}</button>
    </form>}
    {selectedFolderLoading ? <p role="status">{t("正在读取收藏夹…")}</p>
      : selectedFolderIncomplete && !favoriteQuery.trim() && !visibleFavorites.length ? <div className="account-history-empty">
        <p>{t(selectedFolderError || selectedFolderObj?.error || "该收藏夹暂未读取完整，请点击重试。")}</p>
        {window.electronAPI?.getAccountFolderFavorites && <button className="btn btn-outline btn-sm" type="button" disabled={busy || selectedFolderLoading}
          onClick={() => loadSingleFolder(selectedFolderObj)}><RefreshCw size={14} />{t("重新读取该收藏夹")}</button>}
      </div>
      : !favorites.length ? <div className="account-history-empty">{t(error ? "官方收藏夹读取失败，请点击「刷新收藏」重试。" : "红果账号的收藏夹是空的。")}</div>
      : !visibleFavorites.length ? <>
        {selectedFolderIncomplete && window.electronAPI?.getAccountFolderFavorites && <div className="history-error" role="status">
          <span>{t(selectedFolderError || "该收藏夹仅读取了部分内容")}</span>
          <button className="btn btn-outline btn-sm" type="button" disabled={busy || selectedFolderLoading}
            onClick={() => loadSingleFolder(selectedFolderObj)}><RefreshCw size={14} />{t("重新读取该收藏夹")}</button>
        </div>}
        <div className="account-history-empty">{t("没有匹配的收藏。")}</div>
      </>
      : <>
        {selectedFolderIncomplete && window.electronAPI?.getAccountFolderFavorites && <div className="history-error" role="status">
          <span>{t(selectedFolderError || "该收藏夹仅读取了部分内容")}</span>
          <button className="btn btn-outline btn-sm" type="button" disabled={busy || selectedFolderLoading}
            onClick={() => loadSingleFolder(selectedFolderObj)}><RefreshCw size={14} />{t("重新读取该收藏夹")}</button>
        </div>}
        {groupSeasons
          ? <div className="official-favorite-groups">{favoriteGroups.map(group => <section key={group.key} className="official-favorite-group">
            <h4>{tc(group.title)}<span>{t(`${group.items.length} 部`)}</span></h4>
            <ul className="account-drama-grid">{group.items.map(renderRow)}</ul>
          </section>)}</div>
          : <ul className="account-drama-grid">{visibleFavorites.map(renderRow)}</ul>}
      </>}
    {selectedFolderError && !selectedFolderIncomplete && <div className="history-error" role="alert"><span>{t(selectedFolderError)}</span></div>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
    {notice && <p className="official-favorite-notice" role="status">{t(notice)}</p>}
  </section>;
}
