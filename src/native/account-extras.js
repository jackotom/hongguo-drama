/**
 * 红果账号扩展能力模块（基于已登录会话的官方 App 接口）：
 * - 官方收藏夹完整增删改（新建 / 重命名 / 删除）
 * - 剧集点赞与「我的点赞」列表
 * - 新剧预约管理（列表 / 预约 / 取消 / 批量删除）
 * - 创作者 / 演员主页资料、作品与关注/取关
 * - 评论/弹幕发布、回复、点赞/取消赞、删除本人内容
 * - 消息未读数与我的消息列表
 */

function validNumericId(value, minLen = 5, maxLen = 30) {
  const text = String(value ?? '').trim();
  const re = new RegExp(`^[1-9][0-9]{${minLen - 1},${maxLen - 1}}$`);
  return re.test(text) ? text : '';
}

function cleanText(value, limit = 500) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim().slice(0, limit);
}

function checkNoControlChars(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code < 32 && code !== 10) || (code >= 127 && code < 160)) {
      throw new Error('内容包含不支持的控制字符');
    }
  }
}

function assertOkCode(payload, fallback) {
  if (!payload || typeof payload !== 'object') throw new Error(`${fallback}：响应格式异常`);
  const data = payload.data;
  const code = (data && typeof data === 'object' && data.error_code !== undefined && data.error_code !== null && String(data.error_code) !== '0')
    ? data.error_code
    : (payload.code ?? payload.error_code);
  if (code !== undefined && code !== null && String(code) !== '0') {
    const safeCode = /^-?\d{1,6}$/.test(String(code)) ? String(code) : '';
    throw new Error(`${fallback}${safeCode ? `（错误码 ${safeCode}）` : ''}`);
  }
  return data;
}

function buildCreateFolderPayload(name) {
  const trimmed = cleanText(name, 20);
  if (!trimmed) throw new Error('收藏夹名称不能为空');
  return { operate_type: 1, operate_data: { folder_name: trimmed } };
}

function buildRenameFolderPayload(folderId, name) {
  const fid = validNumericId(folderId, 1, 30);
  const trimmed = cleanText(name, 20);
  if (!fid) throw new Error('收藏夹编号无效');
  if (!trimmed) throw new Error('收藏夹名称不能为空');
  return `{"operate_type":3,"operate_data":{"folder_id":${fid},"folder_name":${JSON.stringify(trimmed)}}}`;
}

function buildDeleteFoldersPayload(folderIds) {
  const ids = [...new Set((Array.isArray(folderIds) ? folderIds : [folderIds]).map(id => validNumericId(id, 1, 30)).filter(Boolean))];
  if (!ids.length || ids.length > 20) throw new Error('请选择要删除的收藏夹');
  return `{"operate_type":2,"operate_data":{"folder_ids":[${ids.join(',')}]}}`;
}

function buildSeriesLikePayload({ seriesId, videoId = '', liked = true }) {
  const sid = validNumericId(seriesId, 6, 30);
  if (!sid) throw new Error('剧集编号无效');
  const vid = videoId ? validNumericId(videoId, 6, 30) : '';
  return {
    action_type: liked ? 3 : 4,
    object_type: 6,
    object_id: vid || sid,
    book_id: sid,
    video_id: vid || sid,
    action_category: 0,
    action_reason_remark: '',
    has_aigc_content: false,
    modify_count: 1,
    business_param: {
      shark_param: {
        enter_from: 'ShortSeriesDetailActivity',
        previous_page: 'MainFragmentActivity',
        page_list: 'MainFragmentActivity,ShortSeriesDetailActivity',
      },
    },
  };
}

function buildReservationPayload({ itemId, reserved = true }) {
  const id = validNumericId(itemId, 6, 30);
  if (!id) throw new Error('预约剧集编号无效');
  return {
    item_id: id,
    item_type: 1,
    op_type: reserved ? 1 : 2,
    wish_list_all_del: 0,
    shark_param: {
      enter_from: 'BulletActivity',
      previous_page: 'MainFragmentActivity',
      page_list: 'MainFragmentActivity,BulletActivity',
    },
  };
}

function buildPublishPayload({ kind, seriesId, videoId, text, offsetMs = 0, durationMs = 0, replyTarget = null }) {
  const allowed = ['comments', 'danmaku', 'replies', 'danmaku-replies'];
  if (!allowed.includes(kind)) throw new Error('不支持的发送类型');
  const sid = validNumericId(seriesId, 6, 30);
  const vid = validNumericId(videoId, 6, 30);
  if (!sid || !vid) throw new Error('剧集或分集编号无效，请重新打开播放器');
  const raw = String(text ?? '');
  checkNoControlChars(raw);
  const trimmed = raw.trim();
  const maxLen = kind === 'danmaku' || kind === 'danmaku-replies' ? 50 : 500;
  if (!trimmed || trimmed.length > maxLen) {
    throw new Error(maxLen === 50 ? '弹幕需为 1–50 字' : '评论需为 1–500 字');
  }
  const rawOffset = Math.max(0, Math.floor(Number(offsetMs) || 0));
  const duration = Math.max(0, Math.floor(Number(durationMs) || 0));
  if ((kind === 'danmaku' || kind === 'danmaku-replies') && duration > 0 && rawOffset > duration + 5000) {
    throw new Error('弹幕时间位置超出本集时长');
  }
  const offset = (kind === 'danmaku' || kind === 'danmaku-replies') && duration > 0 && rawOffset >= duration
    ? Math.max(0, duration - 1)
    : rawOffset;
  if (kind === 'replies' || kind === 'danmaku-replies') {
    const commentId = validNumericId(replyTarget?.commentId, 5, 30);
    if (!commentId) throw new Error('回复对象无效');
    const dmReply = kind === 'danmaku-replies';
    const body = {
      aid: 8662,
      group_id: vid,
      group_type: 30,
      data_type: dmReply ? 20 : 4,
      commit_source: dmReply ? 1501 : 9,
      text: trimmed,
      reply_to_comment_id: commentId,
      business_param: {
        book_id: sid,
        ignore_urge_rule: false,
        text_feature: {},
        has_aigc_content: false,
        offset: dmReply ? offset : 0,
        log_extra: {},
        ...(dmReply ? { shark_param: { enter_from: 'MainFragmentActivity', previous_page: '', page_list: 'MainFragmentActivity' } } : {}),
      },
    };
    const replyId = replyTarget?.replyId ? validNumericId(replyTarget.replyId, 5, 30) : '';
    const userId = replyTarget?.userId ? validNumericId(replyTarget.userId, 5, 30) : '';
    if (!dmReply && replyId) body.reply_to_reply_id = replyId;
    if (userId) body.reply_to_userid = userId;
    return { path: '/novel/commentapi/reply/add/v1/', body };
  }
  const isDm = kind === 'danmaku';
  const business = {
    book_id: sid,
    ignore_urge_rule: false,
    offset: isDm ? offset : 0,
    ...(!isDm ? { text_feature: {}, has_aigc_content: false, preset_text_id: '', log_extra: {} } : {}),
  };
  return {
    path: '/novel/commentapi/comment/add/v1/',
    body: {
      aid: 8662,
      group_id: vid,
      group_type: 30,
      data_type: isDm ? 20 : 4,
      commit_source: isDm ? 1500 : 3,
      text: trimmed,
      business_param: business,
    },
  };
}

function buildCommentLikePayload({ kind = 'comments', commentId, videoId = '', liked = true }) {
  const cid = validNumericId(commentId, 5, 30);
  if (!cid) throw new Error('评论或弹幕编号无效');
  if (kind === 'danmaku') {
    const vid = validNumericId(videoId, 6, 30);
    if (!vid) throw new Error('缺少本集标识，无法点赞弹幕');
    return {
      object_id: cid,
      object_type: 2,
      action_type: liked ? 8 : 9,
      comment_type: 20,
      aid: 8662,
      business_param: {
        shark_param: {
          enter_from: 'MainFragmentActivity',
          previous_page: '',
          page_list: 'MainFragmentActivity',
          target: cid,
          section_id: vid,
          action_source: 'default_digg_source',
        },
      },
    };
  }
  return {
    object_id: cid,
    object_type: 8,
    action_type: liked ? 8 : 9,
    comment_type: 4,
    business_param: {
      shark_param: {
        enter_from: 'MainFragmentActivity',
        previous_page: '',
        page_list: 'MainFragmentActivity',
      },
    },
  };
}

function buildDeleteCommentPayload({ kind = 'comments', commentId }) {
  const cid = validNumericId(commentId, 5, 30);
  if (!cid) throw new Error('评论编号无效');
  const map = { comments: [4, 4], replies: [4, 9], danmaku: [20, 4] };
  const pair = map[kind];
  if (!pair) throw new Error('不支持的删除类型');
  return {
    comment_id: cid,
    service_id: pair[0],
    data_type: pair[1],
    ...(kind === 'danmaku' ? { aid: 8662 } : {}),
  };
}

function buildFollowUserPayload({ userId, following = true }) {
  const uid = validNumericId(userId, 5, 30);
  if (!uid) throw new Error('创作者编号无效');
  return {
    object_id: uid,
    object_type: 1,
    action_type: following ? 25 : 26,
    aid: 8662,
    business_param: {
      shark_param: {
        enter_from: 'ShortSeriesDetailActivity',
        previous_page: 'MainFragmentActivity',
        page_list: 'MainFragmentActivity,ShortSeriesDetailActivity',
      },
    },
  };
}

function parseLikesPage(payload, cleanCover) {
  const data = assertOkCode(payload, '读取我的点赞失败') || {};
  const rows = Array.isArray(data.mixed_data_list) ? data.mixed_data_list : [];
  const items = [];
  const seen = new Set();
  for (const row of rows) {
    const video = row?.video_data;
    if (!video || typeof video !== 'object') continue;
    const detail = video.video_detail && typeof video.video_detail === 'object' ? video.video_detail : {};
    const sid = validNumericId(detail.series_id_str || video.series_id || detail.series_id, 6, 30);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    items.push({
      series_id: sid,
      series_title: cleanText(detail.series_title || video.title || `剧集 ${sid}`, 120),
      cover: cleanCover ? cleanCover(detail.series_cover || video.cover || '') : '',
      intro: cleanText(detail.series_intro || video.video_desc || '', 300),
      total: Math.max(0, Number(detail.episode_cnt ?? video.episode_cnt) || 0),
    });
  }
  return { items, hasMore: data.has_more === true, nextOffset: Number(data.next_offset) || 0 };
}

function parseReservationsPage(payload, online, cleanCover) {
  const data = assertOkCode(payload, '读取我的预约失败') || {};
  const rows = Array.isArray(data.subscribe_items) ? data.subscribe_items : [];
  const items = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.has_subscribed === false) continue;
    const detail = row.subscribe_data && typeof row.subscribe_data === 'object' ? row.subscribe_data : {};
    const videoDetail = detail.video_detail && typeof detail.video_detail === 'object' ? detail.video_detail : {};
    const sid = validNumericId(detail.series_id || row.item_id, 6, 30);
    const reservationId = validNumericId(row.item_id || detail.series_id, 6, 30);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    const publishAt = Number(row.schedule_publish_time || row.expected_publish_time) || 0;
    items.push({
      series_id: sid,
      reservationId: reservationId || sid,
      series_title: cleanText(videoDetail.series_title || detail.title || row.name || `剧集 ${sid}`, 120),
      cover: cleanCover ? cleanCover(videoDetail.series_cover || detail.cover || row.cover || '') : '',
      intro: cleanText(videoDetail.series_intro || detail.video_desc || row.item_desc || '', 300),
      total: Math.max(0, Number(videoDetail.episode_cnt ?? detail.episode_cnt) || 0),
      online: Boolean(row.is_online ?? online),
      note: cleanText(row.expected_rec_text || '', 120),
      publishAt: publishAt > 0 && publishAt < 10_000_000_000 ? publishAt * 1000 : publishAt,
    });
  }
  return {
    items,
    hasMore: data.has_more === true,
    nextOffset: Number(data.next_offset) || 0,
    onlineTotal: Number(data.online_total_count) || 0,
    offlineTotal: Number(data.offline_total_count) || 0,
  };
}

function parseMessageUnread(payload) {
  const data = assertOkCode(payload, '读取未读消息数失败') || {};
  const groups = Array.isArray(data.msg_group_list) ? data.msg_group_list
    : Array.isArray(data.group_list) ? data.group_list : [];
  const counts = { total: 0, mention: 0, comment: 0, like: 0, fan: 0, system: 0 };
  for (const item of groups) {
    const type = Number(item?.msg_group_type ?? item?.type);
    const num = Math.max(0, Number(item?.unread_count ?? item?.count) || 0);
    if (type === 1) counts.mention += num;
    else if (type === 2) counts.comment += num;
    else if (type === 3) counts.like += num;
    else if (type === 4) counts.fan += num;
    else if (type === 5) counts.system += num;
  }
  counts.total = counts.mention + counts.comment + counts.like + counts.fan + counts.system;
  return counts;
}

function parseMessagesPage(payload, cleanCover) {
  const data = assertOkCode(payload, '读取我的消息失败') || {};
  const rows = Array.isArray(data.msg_list) ? data.msg_list
    : Array.isArray(data.message_list) ? data.message_list
    : Array.isArray(data.list) ? data.list : [];
  const items = rows.map(row => {
    if (!row || typeof row !== 'object') return null;
    const id = String(row.msg_id_str || row.msg_id || row.id || '').trim();
    const sender = row.from_user || row.user_info || {};
    const rawTime = Number(row.create_time || row.timestamp) || 0;
    return {
      id: id || `${rawTime}-${Math.random().toString(36).slice(2, 8)}`,
      type: Number(row.msg_group_type ?? row.msg_type ?? 0),
      senderName: cleanText(sender.name || sender.screen_name || row.from_user_name || '红果用户', 60),
      senderId: validNumericId(sender.user_id_str || sender.user_id || row.from_user_id, 5, 30),
      senderAvatar: cleanCover ? cleanCover(sender.avatar_url || '') : '',
      content: cleanText(row.content || row.text || row.desc || row.title || '', 240),
      quote: cleanText(row.quote_content || row.origin_content || row.series_title || '', 120),
      seriesId: validNumericId(row.book_id_str || row.book_id || row.series_id, 6, 30),
      createdAt: rawTime > 0 && rawTime < 10_000_000_000 ? rawTime * 1000 : rawTime,
    };
  }).filter(Boolean);
  return {
    items,
    hasMore: data.has_more === true,
    nextCursor: String(data.next_max_msg_id || data.cursor || ''),
  };
}

function parseCreatorProfile(payload, cleanCover) {
  const data = assertOkCode(payload, '读取创作者主页失败') || {};
  const ugc = data.ugc_user && typeof data.ugc_user === 'object' ? data.ugc_user : null;
  const user = ugc?.base_info || ugc || data.user_info?.base_info || data.user_info || data.profile || data;
  const relation = ugc?.user_relation && typeof ugc.user_relation === 'object' ? ugc.user_relation : {};
  const uid = validNumericId(user.user_id_str || user.user_id || ugc?.user_id || data.user_id, 5, 30);
  if (!uid) throw new Error('未找到该创作者主页');
  return {
    userId: uid,
    name: cleanText(user.user_name || user.name || user.screen_name || user.nickname || '红果创作者', 80),
    avatar: cleanCover ? cleanCover(user.user_avatar || user.expand_user_avatar || user.avatar_url || user.avatar || '') : '',
    bio: cleanText(user.description || user.intro || user.signature || '', 300),
    following: user.is_following === true || Number(user.follow_status ?? relation.relation_type) === 1 || Number(user.follow_status ?? relation.relation_type) === 2,
    followersCount: Math.max(0, Number(user.followers_count ?? user.fans_count ?? relation.fans_num) || 0),
    followingCount: Math.max(0, Number(user.followings_count ?? user.follow_count ?? relation.follow_num) || 0),
    likesCount: Math.max(0, Number(user.digg_count ?? user.likes_count) || 0),
  };
}

function parseCreatorWorks(payload, cleanCover) {
  const data = assertOkCode(payload, '读取创作者作品失败') || {};
  const rows = Array.isArray(data.data_list) ? data.data_list
    : Array.isArray(data.book_list) ? data.book_list
    : Array.isArray(data.series_list) ? data.series_list
    : Array.isArray(data.items) ? data.items : [];
  const items = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const book = row.video_data || row.book_info || row.series_info || row;
    const detail = book.video_detail && typeof book.video_detail === 'object' ? book.video_detail : book;
    const sid = validNumericId(detail.series_id_str || detail.series_id || detail.book_id_str || detail.book_id || row.series_id || row.book_id, 6, 30);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    items.push({
      series_id: sid,
      series_title: cleanText(detail.series_title || detail.book_name || detail.title || `剧集 ${sid}`, 120),
      cover: cleanCover ? cleanCover(detail.series_cover || detail.thumb_url || detail.cover || '') : '',
      intro: cleanText(detail.series_intro || detail.abstract || detail.video_desc || '', 240),
      total: Math.max(0, Number(detail.episode_cnt ?? detail.episode_count ?? detail.total) || 0),
    });
  }
  return { items, hasMore: data.has_more === true, nextCursor: String(data.cursor || data.next_cursor || '') };
}

module.exports = {
  validNumericId,
  assertOkCode,
  buildCreateFolderPayload,
  buildRenameFolderPayload,
  buildDeleteFoldersPayload,
  buildSeriesLikePayload,
  buildReservationPayload,
  buildPublishPayload,
  buildCommentLikePayload,
  buildDeleteCommentPayload,
  buildFollowUserPayload,
  parseLikesPage,
  parseReservationsPage,
  parseMessageUnread,
  parseMessagesPage,
  parseCreatorProfile,
  parseCreatorWorks,
};
