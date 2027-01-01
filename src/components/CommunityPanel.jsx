import { t, tc as rawTc, useLanguage, getLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);
import React, { useEffect, useId, useRef, useState } from 'react';
import { readLocalLibrary, saveLocalSeries, subscribeLocalLibrary, publicDateKey } from '../localLibrary';
import SeriesQuickActions from './SeriesQuickActions';
import * as moduleCtx from '../moduleContext';
const useModuleEnabled = id => (typeof moduleCtx?.useModuleEnabled === 'function' ? moduleCtx.useModuleEnabled(id) : true);
import './CommunityPanel.css';

const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value.toLocaleString(getLanguage()) : '暂无数据';
const reviewDate = value => {
  if (!value) return '';
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(getLanguage(), { timeZone: 'Asia/Shanghai' });
};

export default function CommunityPanel({ seriesId, episodeId, title, cover, children, trailingAction }) {
  useLanguage();
  const accountEnabled = useModuleEnabled('hongguo_account');
  const id = String(seriesId || '');
  const panelId = useId();
  const [openedSeries, setOpenedSeries] = useState('');
  const opened = !!id && openedSeries === id;
  const [scope, setScope] = useState('series');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [shareStatus, setShareStatus] = useState('');
  const [officialLiked, setOfficialLiked] = useState(false);
  const [officialLikeBusy, setOfficialLikeBusy] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [replyTarget, setReplyTarget] = useState(null); // { commentId, author }
  const [replyText, setReplyText] = useState('');
  const [localComments, setLocalComments] = useState([]);
  const [likedCommentIds, setLikedCommentIds] = useState(() => new Set());
  const [deletedCommentIds, setDeletedCommentIds] = useState(() => new Set());
  const [creatorModal, setCreatorModal] = useState(null); // { userId, name, loading, profile, works, followBusy, error }
  const [library, setLibrary] = useState(readLocalLibrary);
  const requestKey = `${id}:${episodeId || ''}:${retry}`;
  const detail = result?.key === requestKey ? result.data : null;
  const favorite = library.items.some(item => item.id === id && item.favorite);
  const currentEpisodeId = String(episodeId || '');
  const contextRef = useRef({ id, episodeId: currentEpisodeId });
  contextRef.current = { id, episodeId: currentEpisodeId };
  const likedEpisodeIds = library.items.find(item => item.id === id)?.liked_episode_ids || [];
  const episodeLiked = !!currentEpisodeId && likedEpisodeIds.includes(currentEpisodeId);

  useEffect(() => subscribeLocalLibrary(setLibrary), []);
  useEffect(() => {
    setScope('series');
    setOfficialLiked(false);
    setCommentText('');
    setShareStatus('');
    setLocalComments([]);
    setLikedCommentIds(new Set());
    setDeletedCommentIds(new Set());
    setReplyTarget(null);
    setReplyText('');
    setCreatorModal(null);
  }, [id]);
  useEffect(() => {
    setOfficialLiked(false);
    setReplyTarget(null);
    setReplyText('');
  }, [currentEpisodeId]);
  useEffect(() => {
    if (!creatorModal) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setCreatorModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [creatorModal]);
  useEffect(() => {
    if (!opened) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        if (!window.electronAPI?.getPublicDetails) throw new Error('当前环境暂不支持读取公开剧评');
        const data = await window.electronAPI.getPublicDetails(id, episodeId || undefined);
        if (!data?.success) throw new Error(data?.error || '公开剧评暂时无法加载');
        if (cancelled) return;
        setResult({ key: requestKey, data });
        setLibrary(saveLocalSeries({ id, title, cover, published_at: data.published_at }));
      } catch (failure) {
        if (!cancelled) setError(failure.message || '公开剧评暂时无法加载');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [opened, id, episodeId, title, cover, requestKey]);

  if (!id) return null;
  const episodeScope = scope === 'episode' && !!episodeId;
  const reviews = episodeScope ? detail?.episode_reviews : detail?.reviews;
  const rawItems = Array.isArray(reviews?.items) ? reviews.items.filter(item => item && typeof item.content === 'string') : [];
  const items = [...localComments.filter(item => (
    episodeScope
      ? item.scope === 'episode' && item.episodeId === currentEpisodeId
      : item.scope === 'series'
  )), ...rawItems]
    .filter(item => !deletedCommentIds.has(String(item.comment_id || item.id || '')));
  const publishedDate = publicDateKey(detail?.published_at);

  const shareOfficial = async () => {
    try {
      let text = `https://hongguoduanju.com/detail?series_id=${encodeURIComponent(id)}`;
      if (window.electronAPI?.generateShareLink) {
        const res = await window.electronAPI.generateShareLink({ seriesId: id, seriesTitle: title });
        if (res?.success && res.url) text = title ? `《${title}》 ${res.url}` : res.url;
      }
      await navigator.clipboard.writeText(text);
      setShareStatus('官方分享链接已复制');
    } catch {
      setShareStatus('复制失败，请重试');
    }
  };

  const toggleOfficialLike = async () => {
    if (!window.electronAPI?.setSeriesLike || officialLikeBusy) return;
    const reqSeriesId = id;
    const reqEpisodeId = currentEpisodeId;
    setOfficialLikeBusy(true);
    setShareStatus('');
    try {
      const next = !officialLiked;
      const res = await window.electronAPI.setSeriesLike({ seriesId: reqSeriesId, videoId: reqEpisodeId, liked: next });
      if (contextRef.current.id !== reqSeriesId || contextRef.current.episodeId !== reqEpisodeId) return;
      if (!res?.success) throw new Error(res?.error || '点赞失败，请先登录红果账号');
      setOfficialLiked(next);
      setShareStatus(next ? '已同步点赞到红果账号' : '已取消红果账号点赞');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId && contextRef.current.episodeId === reqEpisodeId) {
        setShareStatus(failure.message || '点赞失败，请先登录红果账号');
      }
    } finally {
      setOfficialLikeBusy(false);
    }
  };

  const submitComment = async event => {
    event?.preventDefault?.();
    const content = commentText.trim();
    if (!content || commentBusy || !window.electronAPI?.publishAccountInteraction) return;
    const reqSeriesId = id;
    const reqEpisodeId = currentEpisodeId;
    const reqScope = episodeScope ? 'episode' : 'series';
    setCommentBusy(true);
    setShareStatus('');
    try {
      const res = await window.electronAPI.publishAccountInteraction({
        kind: 'comments',
        seriesId: reqSeriesId,
        videoId: reqEpisodeId || reqSeriesId,
        text: content,
      });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '发表评论失败，请先登录红果账号');
      setLocalComments(prev => [{
        localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        comment_id: res.commentId || '',
        kind: 'comments',
        author: t('我'),
        content,
        created_at: Date.now(),
        likes: 0,
        mine: true,
        scope: reqScope,
        episodeId: reqEpisodeId,
      }, ...prev]);
      setCommentText('');
      setShareStatus('评论已发送');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) {
        setShareStatus(failure.message || '发表评论失败，请先登录红果账号');
      }
    } finally {
      setCommentBusy(false);
    }
  };

  const submitReply = async event => {
    event?.preventDefault?.();
    const content = replyText.trim();
    if (!replyTarget?.commentId || !content || commentBusy || !window.electronAPI?.publishAccountInteraction) return;
    const reqSeriesId = id;
    const reqEpisodeId = currentEpisodeId;
    const reqScope = episodeScope ? 'episode' : 'series';
    const targetAuthor = replyTarget.author;
    const targetCommentId = replyTarget.commentId;
    setCommentBusy(true);
    setShareStatus('');
    try {
      const res = await window.electronAPI.publishAccountInteraction({
        kind: 'replies',
        seriesId: reqSeriesId,
        videoId: reqEpisodeId || reqSeriesId,
        replyTarget: { commentId: targetCommentId },
        text: content,
      });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '回复失败，请先登录红果账号');
      setLocalComments(prev => [{
        localKey: `local-reply-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        comment_id: res.commentId || '',
        kind: 'replies',
        author: t('我'),
        content: `@${targetAuthor} ${content}`,
        created_at: Date.now(),
        likes: 0,
        mine: true,
        scope: reqScope,
        episodeId: reqEpisodeId,
      }, ...prev]);
      setReplyTarget(null);
      setReplyText('');
      setShareStatus('回复已发送');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) {
        setShareStatus(failure.message || '回复失败，请先登录红果账号');
      }
    } finally {
      setCommentBusy(false);
    }
  };

  const toggleCommentLike = async review => {
    const cid = String(review.comment_id || review.id || '');
    if (!cid || !window.electronAPI?.likeAccountInteraction) return;
    const reqSeriesId = id;
    const nextLiked = !likedCommentIds.has(cid);
    try {
      const res = await window.electronAPI.likeAccountInteraction({ commentId: cid, liked: nextLiked });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '操作失败，请先登录红果账号');
      setLikedCommentIds(prev => {
        const next = new Set(prev);
        if (nextLiked) next.add(cid); else next.delete(cid);
        return next;
      });
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) {
        setShareStatus(failure.message || '操作失败，请先登录红果账号');
      }
    }
  };

  const deleteOwnComment = async review => {
    const cid = String(review.comment_id || review.id || '');
    if (!cid || !window.electronAPI?.deleteAccountInteraction) return;
    if (window.confirm && !window.confirm(t('确定删除这条评论吗？'))) return;
    const reqSeriesId = id;
    try {
      const res = await window.electronAPI.deleteAccountInteraction({
        commentId: cid,
        kind: review.kind === 'replies' ? 'replies' : 'comments',
      });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '删除评论失败');
      setDeletedCommentIds(prev => new Set(prev).add(cid));
      setShareStatus('评论已删除');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) {
        setShareStatus(failure.message || '删除评论失败');
      }
    }
  };

  const openCreatorProfile = async (userId, name) => {
    if (!userId || !window.electronAPI?.getCreatorProfile) return;
    setCreatorModal({ userId: String(userId), name: name || t('红果作者'), loading: true, profile: null, works: [], followBusy: false, error: '' });
    try {
      const [profRes, worksRes] = await Promise.all([
        window.electronAPI.getCreatorProfile(String(userId)),
        window.electronAPI.getCreatorWorks?.(String(userId), '').catch(() => null),
      ]);
      if (!profRes?.success) throw new Error(profRes?.error || '作者主页读取失败');
      setCreatorModal(prev => (prev && prev.userId === String(userId) ? {
        ...prev,
        loading: false,
        profile: profRes.creator || null,
        works: Array.isArray(worksRes?.items) ? worksRes.items : [],
      } : prev));
    } catch (failure) {
      setCreatorModal(prev => (prev && prev.userId === String(userId) ? {
        ...prev,
        loading: false,
        error: failure.message || '作者主页读取失败',
      } : prev));
    }
  };

  const toggleFollowCreator = async () => {
    if (!creatorModal?.profile || creatorModal.followBusy || !window.electronAPI?.setFollowCreator) return;
    const targetUserId = creatorModal.userId;
    const nextFollow = !creatorModal.profile.following;
    setCreatorModal(prev => (prev && prev.userId === targetUserId ? { ...prev, followBusy: true, error: '' } : prev));
    try {
      const res = await window.electronAPI.setFollowCreator({ userId: targetUserId, following: nextFollow });
      if (!res?.success) throw new Error(res?.error || '关注操作失败，请先登录红果账号');
      setCreatorModal(prev => (prev && prev.userId === targetUserId && prev.profile ? {
        ...prev,
        followBusy: false,
        profile: { ...prev.profile, following: nextFollow },
      } : prev));
    } catch (failure) {
      setCreatorModal(prev => (prev && prev.userId === targetUserId ? { ...prev, followBusy: false, error: failure.message || '关注操作失败' } : prev));
    }
  };
  const emptyText = episodeScope
    ? reviews ? '本次未返回公开评论。' : '当前来源暂未提供单集评论。'
    : reviews ? '本次未返回公开评论。' : '当前来源暂未提供整剧剧评。';
  const partialText = reviews?.total != null && reviews.total > items.length
    ? `本次展示 ${items.length} 条公开评论，公开总数 ${count(reviews.total)}；更多评论可在红果 App 查看。`
    : `本次展示 ${items.length} 条公开评论；更多评论可在红果 App 查看。`;

  return <section className="community-panel" aria-label={t("公开剧评与本机收藏")}>
    <div className="community-heading">
      <div><h3>{t("剧评与收藏")}</h3><p>{t("登录红果账号可发表评论、点赞和互动；本机收藏仅保存在本机。")}</p></div>
      <div className="community-actions">
        {t(children)}
        <button type="button" className="btn btn-outline" onClick={shareOfficial}>{t("复制分享链接")}</button>
        {accountEnabled && window.electronAPI?.setSeriesLike && <button type="button" className={`btn ${officialLiked ? 'community-favorited' : 'btn-outline'}`}
          aria-pressed={officialLiked} disabled={officialLikeBusy} onClick={toggleOfficialLike}>
          <span className="community-heart" aria-hidden="true">{officialLiked ? '♥' : '♡'}</span>{t(officialLiked ? '已赞（账号）' : '点赞（账号）')}
        </button>}
        <button type="button" className={`btn ${favorite ? 'community-favorited' : 'btn-outline'}`} aria-pressed={favorite} onClick={() => setLibrary(saveLocalSeries({ id, title, cover, favorite: !favorite }))}>{t(favorite ? '已收藏到本机' : '收藏到本机')}</button>
        <SeriesQuickActions
          seriesId={id}
          title={title}
          cover={cover}
          showLocalFavorite={false}
          showAccountFollow
          showAccountReserve={false}
          size="md"
          onFeedback={(text) => setShareStatus(text)}
        />
        <button type="button" className={`btn community-episode-like ${episodeLiked ? 'community-favorited' : 'btn-outline'}`} aria-pressed={episodeLiked} disabled={!episodeId} onClick={() => {
          if (!currentEpisodeId) return;
          const next = episodeLiked ? likedEpisodeIds.filter(value => value !== currentEpisodeId) : [...likedEpisodeIds, currentEpisodeId];
          setLibrary(saveLocalSeries({ id, title, cover, liked_episode_ids: next }));
        }}><span className="community-heart" aria-hidden="true">{t(episodeLiked ? '♥' : '♡')}</span>{t(episodeLiked ? '已点小红心（本机）' : '本集小红心（本机）')}</button>
        {episodeId && <button type="button" className="btn btn-outline community-episode-button" aria-expanded={opened && episodeScope} aria-controls={panelId} onClick={() => {
          if (opened && episodeScope) setOpenedSeries('');
          else { setScope('episode'); setOpenedSeries(id); }
        }}>{t(opened && episodeScope ? '收起当前集评论' : '当前集评论')}</button>}
        <button type="button" className="btn btn-outline" aria-expanded={opened && !episodeScope} aria-controls={panelId} onClick={() => {
          if (opened && !episodeScope) setOpenedSeries('');
          else { setScope('series'); setOpenedSeries(id); }
        }}>{t(opened && !episodeScope ? '收起剧评' : '查看公开剧评')}</button>
        {trailingAction && <div className="community-action-trailing">{t(trailingAction)}</div>}
      </div>
    </div>
    {library.error && <p className="community-error" role="alert">{t(library.error)}</p>}
    {shareStatus && <p className="community-note" role="status">{t(shareStatus)}</p>}
    {opened && <div id={panelId} className="community-content" aria-busy={loading}>
      {loading && <p className="community-status" role="status">{t("正在读取公开评分与评论…")}</p>}
      {!loading && error && <div className="community-error" role="alert"><p>{t(error)}</p><button type="button" className="btn btn-sm" onClick={() => setRetry(value => value + 1)}>{t("重试")}</button></div>}
      {!loading && !error && detail && <>
        <dl className="community-metrics">
          <div><dt>{t("公开评分")}</dt><dd>{t(count(detail.rating))}</dd></div>
          <div><dt>{t("评分人数")}</dt><dd>{t(count(detail.rating_count))}</dd></div>
          <div><dt>{t("公开点赞")}</dt><dd>{t(count(detail.like_count))}</dd></div>
          <div><dt>{t("公开收藏")}</dt><dd>{t(count(detail.favorite_count))}</dd></div>
        </dl>
        {publishedDate && <p className="community-date">{t("首次公开：")}{t(publishedDate)}{t("（北京时间）")}</p>}
        <div className="community-review-heading">
          <div className="community-switch" role="group" aria-label={t("评论范围")}>
            <button type="button" aria-pressed={!episodeScope} onClick={() => setScope('series')}>{t("整剧剧评")}</button>
            <button type="button" aria-pressed={episodeScope} disabled={!episodeId} onClick={() => setScope('episode')}>{t("当前集评论")}</button>
          </div>
          <span>{t(reviews?.total != null ? `公开总数 ${count(reviews.total)} · ` : '')}{t("本次返回 ")}{t(items.length)}{t(" 条")}</span>
        </div>
        {window.electronAPI?.publishAccountInteraction && <form className="community-composer" onSubmit={submitComment}>
          <input className="input-field" type="text" maxLength={500} value={commentText} disabled={commentBusy}
            placeholder={t(episodeScope ? '发表当前集评论（需已登录红果账号）…' : '发表整剧剧评（需已登录红果账号）…')}
            onChange={event => setCommentText(event.target.value)} />
          <button className="btn btn-primary btn-sm" type="submit" disabled={commentBusy || !commentText.trim()}>
            {t(commentBusy ? '发送中…' : '发表评论')}
          </button>
        </form>}
        {items.length ? <ul className="community-reviews">{items.map((review, index) => {
          const cid = String(review.comment_id || review.id || '');
          const authorName = typeof review.author === 'string' && review.author.trim() ? review.author.trim() : t('公开用户');
          const authorId = String(review.user_id || review.author_id || '');
          const isLiked = cid && likedCommentIds.has(cid);
          const likesCount = (Number.isFinite(review.likes) ? review.likes : 0) + (isLiked ? 1 : 0);
          return <li key={`${review.localKey || cid || review.created_at || ''}:${index}`}>
            <div className="community-review-meta">
              {authorId && window.electronAPI?.getCreatorProfile
                ? <button type="button" className="community-author-link" onClick={() => openCreatorProfile(authorId, authorName)}>{authorName}</button>
                : <strong>{authorName}</strong>}
              <span>{t(reviewDate(review.created_at))}</span>
            </div>
            <p>{tc(review.content)}</p>
            <div className="community-review-foot">
              {review.rating != null && <span>{t("评分 ")}{t(count(review.rating))}</span>}
              {review.likes != null && <span>{t("公开点赞 ")}{t(count(likesCount))}</span>}
              {cid && window.electronAPI?.likeAccountInteraction && <button type="button" className="community-inline-btn" onClick={() => toggleCommentLike(review)}>
                {isLiked ? '♥ ' : '♡ '}{t(isLiked ? '已赞' : '点赞')}
              </button>}
              {cid && window.electronAPI?.publishAccountInteraction && <button type="button" className="community-inline-btn"
                onClick={() => { setReplyTarget({ commentId: cid, author: authorName }); setReplyText(''); }}>{t("回复")}</button>}
              {cid && review.mine && window.electronAPI?.deleteAccountInteraction && <button type="button" className="community-inline-btn is-danger"
                onClick={() => deleteOwnComment(review)}>{t("删除")}</button>}
            </div>
            {replyTarget?.commentId === cid && <form className="community-reply-form" onSubmit={submitReply}>
              <input className="input-field" type="text" maxLength={500} value={replyText} disabled={commentBusy}
                placeholder={t('回复 @{0}…', [replyTarget.author])} onChange={event => setReplyText(event.target.value)} />
              <button className="btn btn-primary btn-sm" type="submit" disabled={commentBusy || !replyText.trim()}>{t("发送回复")}</button>
              <button className="btn btn-outline btn-sm" type="button" onClick={() => setReplyTarget(null)}>{t("取消")}</button>
            </form>}
          </li>;
        })}</ul> : <p className="community-status">{t(emptyText)}</p>}
        {items.length > 0 && <p className="community-note">{t(partialText)}</p>}
      </>}
    </div>}
    {creatorModal && <div className="community-creator-mask" onClick={() => setCreatorModal(null)}>
      <div className="community-creator-modal" role="dialog" aria-modal="true" aria-label={t("作者主页")} onClick={event => event.stopPropagation()}>
        <div className="community-creator-head">
          <div>
            <strong>{creatorModal.profile?.name || creatorModal.name}</strong>
            {creatorModal.profile?.bio && <p>{tc(creatorModal.profile.bio)}</p>}
          </div>
          <div className="community-creator-actions">
            {creatorModal.profile && window.electronAPI?.setFollowCreator && (
              <button type="button" className={`btn btn-sm ${creatorModal.profile.following ? 'btn-outline' : 'btn-primary'}`}
                disabled={creatorModal.followBusy} onClick={toggleFollowCreator}>
                {t(creatorModal.profile.following ? '已关注' : '关注')}
              </button>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setCreatorModal(null)}>{t("关闭")}</button>
          </div>
        </div>
        {creatorModal.loading && <p className="community-status" role="status">{t("正在读取作者信息…")}</p>}
        {creatorModal.error && <p className="community-error" role="alert">{t(creatorModal.error)}</p>}
        {creatorModal.profile && <div className="community-creator-stats">
          <span>{t("粉丝：{0}", [count(creatorModal.profile.followersCount)])}</span>
          <span>{t("关注：{0}", [count(creatorModal.profile.followingCount)])}</span>
          <span>{t("获赞：{0}", [count(creatorModal.profile.likesCount)])}</span>
        </div>}
        {creatorModal.works.length > 0 && <div className="community-creator-works">
          <h4>{t("相关作品")}</h4>
          <ul>{creatorModal.works.map(work => <li key={work.series_id}>
            <span>{tc(work.series_title)}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={async () => {
              setCreatorModal(null);
              try {
                let res = window.electronAPI.playAccountFavorite
                  ? await window.electronAPI.playAccountFavorite(work.series_id)
                  : await window.electronAPI.playSeries?.({ seriesId: work.series_id, resume: true });
                if (!res?.success && res?.code === 'SERIES_NOT_FOUND' && window.electronAPI.searchResolve) {
                  const resolved = await window.electronAPI.searchResolve(work.series_id);
                  if (resolved?.success) {
                    const ep = resolved.data?.episodes?.find(item => !item.locked);
                    if (ep) res = await window.electronAPI.playSeries?.({ seriesId: work.series_id, vidIndex: ep.vid_index });
                  }
                }
                if (!res?.success) setShareStatus(res?.error || '打开剧集失败');
              } catch (failure) {
                setShareStatus(failure?.message || '打开剧集失败');
              }
            }}>{t("播放")}</button>
          </li>)}</ul>
        </div>}
      </div>
    </div>}
  </section>;
}
