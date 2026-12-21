const { searchApp } = require('../src/native/hongguo-app-search');
const openhongguo = require('../src/native/openhongguo-source');
const cursors = new Map();
async function search(keyword, options) {
  const key = `${keyword}:${options.page}`, cached = cursors.get(key);
  const remember = (result, channel) => {
    if (result.hasMore) cursors.set(`${keyword}:${options.page + 1}`, {
      channel, cursor: result.cursor, expires: Date.now() + 300000,
    });
    while (cursors.size > 100) cursors.delete(cursors.keys().next().value);
    return result;
  };
  const usable = cached && cached.expires > Date.now();
  if (options.page > 1 && !usable) {
    throw Object.assign(new Error('搜索分页会话已失效，请从第一页重新搜索'), { status: 409 });
  }
  if (!usable || cached.channel === 'app') {
    try {
      const result = await searchApp(keyword, { ...options, cursor: usable ? cached.cursor : null });
      if (result.results?.length || options.page > 1) return remember(result, 'app');
    } catch {
      // Page one may switch to the signed SDK; a later page must keep its established channel.
    }
    if (options.page > 1) {
      throw Object.assign(new Error('搜索分页通道已失效，请从第一页重新搜索'), { status: 409 });
    }
  } else if (cached.channel !== 'openhongguo') {
    throw Object.assign(new Error('搜索分页通道无效，请从第一页重新搜索'), { status: 409 });
  }
  const result = await openhongguo.search(keyword, {
    page: options.page,
    cursor: usable && cached.channel === 'openhongguo' ? cached.cursor : null,
    deadline: options.deadline,
    signal: options.signal,
  });
  return remember(result, 'openhongguo');
}
module.exports = { search };
