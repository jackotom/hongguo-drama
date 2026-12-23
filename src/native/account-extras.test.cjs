const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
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
} = require('./account-extras');
const { createAccountService } = require('./account-session');

test('folder CRUD payload builders preserve 19-digit folder IDs as raw JSON integers', () => {
  assert.deepEqual(buildCreateFolderPayload('追剧清单'), {
    operate_type: 1,
    operate_data: { folder_name: '追剧清单' },
  });
  const renameJson = buildRenameFolderPayload('7499999999999999123', '已看清单');
  assert.ok(renameJson.includes('"folder_id":7499999999999999123'));
  assert.ok(renameJson.includes('"operate_type":3'));

  const delJson = buildDeleteFoldersPayload(['7499999999999999123', '7499999999999999124']);
  assert.equal(delJson, '{"operate_type":2,"operate_data":{"folder_ids":[7499999999999999123,7499999999999999124]}}');
});

test('interaction payload builders validate lengths, types, and offsets', () => {
  const comment = buildPublishPayload({
    kind: 'comments',
    seriesId: '7412345678901234567',
    videoId: '7412345678901234999',
    text: '这部剧节奏很快',
  });
  assert.equal(comment.path, '/novel/commentapi/comment/add/v1/');
  assert.equal(comment.body.data_type, 4);

  const dm = buildPublishPayload({
    kind: 'danmaku',
    seriesId: '7412345678901234567',
    videoId: '7412345678901234999',
    text: '前方高能',
    offsetMs: 12500,
    durationMs: 60000,
  });
  assert.equal(dm.body.data_type, 20);
  assert.equal(dm.body.business_param.offset, 12500);

  assert.throws(() => buildPublishPayload({
    kind: 'danmaku',
    seriesId: '7412345678901234567',
    videoId: '7412345678901234999',
    text: 'a'.repeat(55),
  }), /1–50 字/);

  const reply = buildPublishPayload({
    kind: 'replies',
    seriesId: '7412345678901234567',
    videoId: '7412345678901234999',
    text: '同感',
    replyTarget: { commentId: '7512345678901234567' },
  });
  assert.equal(reply.path, '/novel/commentapi/reply/add/v1/');
  assert.equal(reply.body.reply_to_comment_id, '7512345678901234567');

  assert.equal(buildCommentLikePayload({ kind: 'comments', commentId: '7512345678901234567', liked: true }).action_type, 8);
  assert.equal(buildDeleteCommentPayload({ kind: 'danmaku', commentId: '7512345678901234567' }).service_id, 20);
  assert.equal(buildSeriesLikePayload({ seriesId: '7412345678901234567', liked: false }).action_type, 4);
  assert.equal(buildReservationPayload({ itemId: '7412345678901234567', reserved: true }).op_type, 1);
  assert.equal(buildFollowUserPayload({ userId: '9876543210', following: true }).action_type, 25);
});

test('response parsers normalize likes, reservations, unread messages, and creator profiles', () => {
  const likes = parseLikesPage({
    code: 0,
    data: {
      has_more: true,
      next_offset: 20,
      mixed_data_list: [{
        video_data: {
          video_detail: { series_id_str: '7412345678901234567', series_title: '测试点赞剧', episode_cnt: 60 },
        },
      }],
    },
  });
  assert.equal(likes.items.length, 1);
  assert.equal(likes.items[0].total, 60);
  assert.equal(likes.hasMore, true);

  const resv = parseReservationsPage({
    code: 0,
    data: {
      online_total_count: 1,
      subscribe_items: [{
        item_id: '7412345678901234567',
        is_online: true,
        subscribe_data: { series_id: '7412345678901234567', title: '预约上新剧' },
      }],
    },
  }, true);
  assert.equal(resv.items.length, 1);
  assert.equal(resv.onlineTotal, 1);

  const unread = parseMessageUnread({
    code: 0,
    data: { msg_group_list: [{ msg_group_type: 2, unread_count: 3 }, { msg_group_type: 3, unread_count: 4 }] },
  });
  assert.equal(unread.total, 7);
  assert.equal(unread.comment, 3);
  assert.equal(unread.like, 4);

  const msgs = parseMessagesPage({
    code: 0,
    data: {
      has_more: false,
      next_max_msg_id: '888888',
      msg_list: [{ msg_id_str: '999001', content: '赞了你的评论', from_user: { name: '观众A', user_id_str: '123456' }, create_time: 1700000000 }],
    },
  });
  assert.equal(msgs.items[0].id, '999001');
  assert.equal(msgs.items[0].senderName, '观众A');

  const creator = parseCreatorProfile({
    code: 0,
    data: { user_info: { user_id_str: '123456', name: '创作者甲', followers_count: 500, is_following: true } },
  });
  assert.equal(creator.name, '创作者甲');
  assert.equal(creator.following, true);

  const ugcCreator = parseCreatorProfile({
    code: 0,
    data: {
      ugc_user: {
        user_id: '654321',
        base_info: { user_name: '创作者乙', user_avatar: 'https://p26.douyinpic.com/avatar.jpg' },
        user_relation: { fans_num: 88, follow_num: 12, relation_type: 1 },
      },
    },
  }, url => url);
  assert.equal(ugcCreator.userId, '654321');
  assert.equal(ugcCreator.name, '创作者乙');
  assert.equal(ugcCreator.avatar, 'https://p26.douyinpic.com/avatar.jpg');
  assert.equal(ugcCreator.followersCount, 88);
  assert.equal(ugcCreator.following, true);

  const works = parseCreatorWorks({
    code: 0,
    data: { data_list: [{ series_id_str: '7412345678901234567', series_title: '代表作', episode_cnt: 80 }] },
  });
  assert.equal(works.items[0].series_title, '代表作');
});

test('createAccountService executes folder CRUD, likes, reservations, interactions, and creator APIs over signed session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-acc-extras-'));
  const filePath = path.join(dir, 'account-session.bin');
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: s => Buffer.from(s, 'utf8'),
    decryptString: b => b.toString('utf8'),
  };
  const calls = [];
  const service = createAccountService({
    filePath,
    safeStorage,
    identityRequest: async () => ({
      device_id: '7412345678901234567',
      iid: '7412345678901234568',
      cdid: '11111111-2222-3333-4444-555555555555',
    }),
    passportRequest: async () => ({
      status: 200,
      headers: { 'set-cookie': ['sessionid=test_sess; Path=/', 'passport_csrf_token=csrf123; Path=/'] },
      data: JSON.stringify({ message: 'success', data: { user_id_str: '555555', name: '测试号' } }),
    }),
    accountRequest: async (url, opts) => {
      const parsed = new URL(url);
      calls.push({ path: parsed.pathname, method: opts.method, headers: opts.headers });
      if (parsed.pathname === '/reading/distribution/bookshelf_folder/update/v1/') return { code: 0, data: {} };
      if (parsed.pathname.includes('/bookshelf/')) return { code: 0, data: null };
      if (parsed.pathname.includes('/bookshelf_folder/list/')) return { code: 0, data: { folder_list: [], has_more: false } };
      if (parsed.pathname === '/novel/articleapi/do_action/v1/') return { code: 0, data: {} };
      if (parsed.pathname === '/reading/ugc/action/mget/v') {
        return { code: 0, data: { has_more: false, next_offset: 0, mixed_data_list: [] } };
      }
      if (parsed.pathname === '/reading/msgapi/getnewmsggroupcount/v') {
        return { code: 0, data: { msg_group_list: [{ msg_group_type: 2, unread_count: 2 }] } };
      }
      if (parsed.pathname === '/novel/commentapi/comment/add/v1/') {
        return { code: 0, data: { comment: { comment_id: '7654321098765432100' } } };
      }
      if (parsed.pathname === '/reading/user/profile/get/v') {
        return { code: 0, data: { user_info: { user_id_str: '123456', name: '测试作者', followers_count: 10 } } };
      }
      return { code: 0, data: {} };
    },
  });

  try {
    const login = await service.loginWithSms({ regionCode: '86', phone: '13800138000', code: '123456' });
    assert.equal(login.status, 'signed-in');

    const created = await service.createFolder('新建目录');
    assert.equal(created.success, true);

    const liked = await service.setSeriesLike({ seriesId: '7412345678901234567', liked: true });
    assert.equal(liked.success, true);

    const unread = await service.getMessageUnread();
    assert.equal(unread.counts.total, 2);

    const posted = await service.publishInteraction({
      kind: 'comments',
      seriesId: '7412345678901234567',
      videoId: '7412345678901234999',
      text: '测试评论',
    });
    assert.equal(posted.success, true);
    assert.equal(posted.commentId, '7654321098765432100');

    const creator = await service.getUserProfile('123456');
    assert.equal(creator.creator.name, '测试作者');

    assert.ok(calls.some(c => c.path === '/novel/commentapi/comment/add/v1/' && c.headers['comment-source'] === '4'));
    assert.ok(calls.some(c => c.headers['x-tt-passport-csrf-token'] === 'csrf123'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
