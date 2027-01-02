import { t, tc as rawTc, translateMetric, useLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import React, { useEffect, useMemo, useState } from 'react';
import { publicDateKey, readLocalLibrary, removeLocalSeries, saveLocalSeries, subscribeLocalLibrary } from '../localLibrary';
import { Play } from './icons';
import OfficialFavorites from './OfficialFavorites';
import SeriesDetailDrawer from './SeriesDetailDrawer';
import { formatEpisodeText, formatRatingText, formatHeatText, formatFavoriteText, formatPlayCountText } from './seriesMetrics.mjs';
import './ReleaseCalendar.css';

export default function ReleaseCalendar({ onPlay, onNavigate, onOpenDetail, opening = '', active = true, embedded = false }) {
  useLanguage();
  // 三种来源并列筛选：全部已浏览（本机）/ 本机收藏 / 官方收藏（红果账号云端）。
  const [filter, setFilter] = useState('all');
  const [officialCount, setOfficialCount] = useState(0);
  const [library, setLibrary] = useState(readLocalLibrary);
  const [chosenMonth, setChosenMonth] = useState('');
  const [catalogCovers, setCatalogCovers] = useState(() => new Map());
  const [reservedIds, setReservedIds] = useState(() => new Set());
  const [reserveNotice, setReserveNotice] = useState('');
  const [reserveBusyId, setReserveBusyId] = useState('');
  const [detailSeries, setDetailSeries] = useState(null);
  const openDetail = onOpenDetail || setDetailSeries;
  useEffect(() => subscribeLocalLibrary(setLibrary), []);
  useEffect(() => {
    if (!active || !window.electronAPI?.getAccountReservations) return undefined;
    let cancelled = false;
    const syncReservations = () => {
      window.electronAPI.getAccountReservations({ online: false, offset: 0 }).then(res => {
        if (cancelled) return;
        if (!res?.success || !res.signedIn || !Array.isArray(res.items)) {
          setReservedIds(new Set());
          return;
        }
        setReservedIds(new Set(res.items.map(item => String(item.series_id || item.reservationId || '')).filter(Boolean)));
      }).catch(() => {});
    };
    syncReservations();
    const unsub = window.electronAPI?.onAccountUpdated?.(payload => {
      if (cancelled) return;
      if (payload?.signedIn === false) setReservedIds(new Set());
      else syncReservations();
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [active]);
  useEffect(() => {
    if (!library.items.some(item => !item.cover) || !window.electronAPI?.getSeriesList) return;
    let cancelled = false;
    window.electronAPI.getSeriesList().then(items => {
      if (!cancelled && Array.isArray(items)) setCatalogCovers(new Map(items.map(item => [String(item.series_id), item.cover || ''])));
    }).catch(() => {}); // Missing local metadata leaves the poster placeholder available.
    return () => { cancelled = true; };
  }, []);
  const rows = useMemo(() => library.items.map(item => ({ ...item, cover: item.cover || catalogCovers.get(item.id) || '', date: publicDateKey(item.published_at) })), [library.items, catalogCovers]);
  const dated = rows.filter(item => item.date).sort((a, b) => b.date.localeCompare(a.date));
  const filtered = rows.filter(item => filter !== 'favorite' || item.favorite);
  const months = [...new Set(filtered.filter(item => item.date).map(item => item.date.slice(0, 7)))].sort().reverse();
  const month = months.includes(chosenMonth) ? chosenMonth : months[0] || '';
  const monthItems = filtered.filter(item => item.date.startsWith(`${month}-`)).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'zh-CN'));
  const days = [...new Set(monthItems.map(item => item.date))];
  const undated = filtered.filter(item => !item.date);
  const favoritesCount = rows.filter(item => item.favorite).length;
  const toggleReserve = async item => {
    if (!window.electronAPI?.setSeriesReservation || reserveBusyId) return;
    const id = String(item.id);
    const nextReserved = !reservedIds.has(id);
    setReserveBusyId(id);
    setReserveNotice('');
    try {
      const res = await window.electronAPI.setSeriesReservation({ itemId: id, reserved: nextReserved });
      if (!res?.success) throw new Error(res?.error || '预约操作失败，请先登录红果账号');
      setReservedIds(prev => {
        const next = new Set(prev);
        if (nextReserved) next.add(id); else next.delete(id);
        return next;
      });
      setReserveNotice(nextReserved ? t('已预约《{0}》', [tc(item.title)]) : t('已取消预约《{0}》', [tc(item.title)]));
    } catch (failure) {
      setReserveNotice(failure.message || '预约操作失败，请先登录红果账号');
    } finally {
      setReserveBusyId('');
    }
  };

  const row = item => {
    const epLabel = formatEpisodeText(item) ? t(formatEpisodeText(item)) : '';
    const dateLabel = t(item.date ? `首次公开 ${item.date}` : '暂无首次公开时间');
    const metricsBits = [
      formatRatingText(item.rating) ? `★ ${translateMetric(formatRatingText(item.rating))}` : '',
      formatHeatText(item) ? translateMetric(formatHeatText(item)) : '',
      formatFavoriteText(item.favorite_count) ? translateMetric(formatFavoriteText(item.favorite_count)) : '',
      formatPlayCountText(item.play_count) ? translateMetric(formatPlayCountText(item.play_count)) : '',
    ].filter(Boolean).join(' · ');
    const isReserved = reservedIds.has(String(item.id));
    return <li key={item.id} className="account-drama-card release-drama-card">
      <button type="button" className="account-drama-card-open" disabled={!onPlay || !!opening || !active}
        aria-label={t(`播放《${item.title}》`)}
        onClick={() => onPlay?.({ seriesId: item.id, title: item.title })}>
        <span className="account-drama-card-cover">
          {item.cover && <img key={item.cover} src={item.cover} alt="" loading="lazy" onError={event => { event.currentTarget.style.display = 'none'; }} />}
          <Play size={18} />
        </span>
        <span className="account-drama-card-body">
          <strong className="account-drama-card-title" title={tc(item.title)}>{tc(item.title)}</strong>
          <span className="account-drama-card-meta">
            {epLabel && <span className="account-drama-badge">{epLabel}</span>}
            <span className="account-drama-date" title={dateLabel}>{dateLabel}</span>
          </span>
          {metricsBits && <span className="account-drama-card-intro" title={metricsBits}>{metricsBits}</span>}
        </span>
      </button>
      <div className="account-drama-card-actions release-card-actions">
        <button type="button" className="btn btn-sm account-drama-btn-play" disabled={!onPlay || !!opening || !active}
          aria-label={t(`播放《${item.title}》`)} onClick={() => onPlay?.({ seriesId: item.id, title: item.title })}>
          <Play size={13} />{t(opening === item.id ? '打开中…' : '播放')}
        </button>
        <button type="button" className="btn btn-outline btn-sm account-drama-btn" disabled={!active}
          aria-label={t(`查看《${item.title}》详情`)} onClick={() => openDetail({ series_id: item.id, series_title: item.title, cover: item.cover || '' })}>
          {t("详情")}
        </button>
        <button type="button" className={`btn btn-outline btn-sm account-drama-btn${item.favorite ? ' is-favorited' : ''}`}
          aria-label={t(`${item.favorite ? '取消收藏' : '收藏'}《${item.title}》`)} aria-pressed={item.favorite}
          onClick={() => setLibrary(saveLocalSeries({ id: item.id, title: item.title, favorite: !item.favorite }))}>
          {t(item.favorite ? '已收藏' : '收藏')}
        </button>
        {/^\d{6,30}$/.test(String(item.id)) && window.electronAPI?.setSeriesReservation && (
          <button type="button" className={`btn btn-outline btn-sm account-drama-btn${isReserved ? ' is-favorited' : ''}`}
            disabled={reserveBusyId === String(item.id)} aria-pressed={isReserved}
            onClick={() => toggleReserve(item)}>{t(isReserved ? '已预约' : '预约')}</button>
        )}
        <button type="button" className="btn btn-outline btn-sm account-drama-btn-danger"
          aria-label={t(`移除《${item.title}》`)} title={t("仅移除本机收藏与日历记录，不删除视频文件")}
          onClick={() => setLibrary(removeLocalSeries(item.id))}>{t("移除")}</button>
      </div>
    </li>;
  };

  return <section className={`release-calendar${embedded ? ' is-embedded' : ''}`}>
    {!embedded && <header><h2>{t("收藏与上新")}</h2><p className="page-description">{t("按已浏览剧集的首播日期整理；也可查看本机收藏与红果账号的官方收藏。")}</p></header>}
    <div className="release-toolbar">
      <div className="release-filter" role="group" aria-label={t("收藏与上新")}>
        <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{t("全部已浏览")}</button>
        <button type="button" aria-pressed={filter === 'favorite'} onClick={() => setFilter('favorite')}>{t("本机收藏 ")}{t(favoritesCount)}</button>
        <button type="button" aria-pressed={filter === 'official'} onClick={() => setFilter('official')}>{t("官方收藏 ")}{t(officialCount)}</button>
      </div>
      {filter !== 'official' && months.length > 0 && <label className="release-month">{t("月份")}<select value={month} onChange={event => setChosenMonth(event.target.value)}>{months.map(value => <option key={value} value={value}>{t(value.slice(0, 4))}{t(" 年 ")}{t(Number(value.slice(5)))}{t(" 月")}</option>)}</select></label>}
    </div>
    {/* 官方收藏常驻挂载：页面激活即预加载并回传数量，其它筛选下隐藏，避免“先显示 0 再跳变”。 */}
    <div style={{ display: filter === 'official' ? undefined : 'none' }}>
      <OfficialFavorites active={active} onCountChange={setOfficialCount} onNavigate={onNavigate} onOpenDetail={openDetail} />
    </div>
    {filter !== 'official' && <>
        <p className="release-coverage">{t("本机收录 ")}{t(rows.length)}{t(" 部 · 有公开日期 ")}{t(dated.length)}{t(" 部")}{dated.length > 0 ? t(` · ${dated[dated.length - 1].date} 至 ${dated[0].date}`) : ''}{t("。按北京时间显示，不是完整上新排期。")}</p>
        {reserveNotice && <p className="release-coverage" role="status">{t(reserveNotice)}</p>}
        {library.error && <div className="release-error" role="alert"><p>{t(library.error)}</p><button type="button" className="btn btn-sm" onClick={() => setLibrary(readLocalLibrary())}>{t("重新读取")}</button></div>}
        {!library.error && !filtered.length && <div className="release-empty"><h3>{t(filter === 'favorite' ? '还没有本机收藏' : '还没有可展示的剧集')}</h3><p>{t("前往「发现短剧」打开官方短剧，展开「公开剧评」读取首次公开日期；也可以点「收藏到本机」，留待下次观看。")}</p></div>}
        {days.map(day => <section className="release-day" key={day} aria-label={t(`${day} 首次公开`)}><h3 className="release-day-heading"><span>{t(Number(day.slice(8)))}</span><small>{t(Number(day.slice(5, 7)))}{t(" 月")}</small></h3><ul className="account-drama-grid">{monthItems.filter(item => item.date === day).map(row)}</ul></section>)}
        {undated.length > 0 && <section className="release-undated"><h3>{t("公开日期待提供 ")}<span>{t(undated.length)}{t(" 部")}</span></h3><p>{t("这些剧集已保存在本机，但服务尚未返回首次公开日期。")}</p><ul className="account-drama-grid">{undated.map(row)}</ul></section>}
      </>}
    {!onOpenDetail && (
      <SeriesDetailDrawer
        series={detailSeries}
        onClose={() => setDetailSeries(null)}
        onNavigate={onNavigate}
        onToast={(text) => setReserveNotice(text)}
      />
    )}
  </section>;
}
