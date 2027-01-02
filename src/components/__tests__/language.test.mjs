import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLanguage, systemLocale, readPreference, savePreference } from '../../i18n/language.mjs';
test('Chinese and Vietnamese systems resolve to their own language; all other or unknown locales use English', () => {
  for (const locale of ['zh', 'zh-CN', 'zh_CN.UTF-8', 'zh-Hans', 'zh-SG']) assert.equal(resolveLanguage('system', locale), 'zh-CN');
  for (const locale of ['zh-TW', 'zh_TW.UTF-8', 'zh-Hant', 'zh-Hant-TW', 'zh-Hant-HK', 'zh_HK', 'zh_MO']) assert.equal(resolveLanguage('system', locale), 'zh-TW');
  for (const locale of ['vi', 'vi-VN', 'vi_VN.UTF-8']) assert.equal(resolveLanguage('system', locale), 'vi');
  for (const locale of ['en-US', 'vim', 'ja-JP', 'de_DE.UTF-8', 'C', '', undefined]) assert.equal(resolveLanguage('system', locale), 'en');
});
test('saved selection overrides system; unknown preferences follow system', () => {
  assert.equal(resolveLanguage('en', 'zh-CN'), 'en');
  assert.equal(resolveLanguage('zh-CN', 'fr-FR'), 'zh-CN');
  assert.equal(resolveLanguage('zh-TW', 'en-US'), 'zh-TW');
  assert.equal(resolveLanguage('vi', 'zh-CN'), 'vi');
  assert.equal(resolveLanguage('bad', 'en-US'), 'en');
  assert.equal(resolveLanguage('bad', 'zh-TW'), 'zh-TW');
});
test('Linux locale priority follows LC_ALL, LC_MESSAGES, LANG', () => {
  assert.equal(systemLocale({LC_ALL:'en_US.UTF-8',LC_MESSAGES:'zh_CN',LANG:'zh_CN'}, 'zh-CN', 'linux'), 'en_US.UTF-8');
  assert.equal(systemLocale({LC_MESSAGES:'zh_TW', LANG:'en_US'}, 'en-US', 'linux'), 'zh_TW');
  assert.equal(systemLocale({LANG:'zh_CN'}, 'en-US', 'linux'), 'zh_CN');
  assert.equal(systemLocale({LANG:'en_US'}, 'zh-CN', 'darwin'), 'zh-CN');
});
test('preference survives new reads and failed writes do not change it', () => {
  const values = new Map(); const storage = {getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
  assert.equal(readPreference(storage),'system');
  savePreference('en',storage); assert.equal(readPreference(storage),'en');
  assert.throws(()=>savePreference('ja',storage)); assert.equal(readPreference(storage),'en');
  assert.throws(()=>savePreference('zh-CN',{setItem(){throw Error('disk full')}}));
  savePreference('system',storage); assert.equal(readPreference(storage),'system');
  assert.equal(readPreference({getItem(){throw Error('unavailable')}}),'system');
});

import { readFileSync } from 'node:fs';
import { createTranslator } from '../../i18n/translator.mjs';
const dictionary = JSON.parse(readFileSync(new URL('../../i18n/en.json', import.meta.url)));
const templates = JSON.parse(readFileSync(new URL('../../i18n/templates.json', import.meta.url)));
const translate = createTranslator(dictionary, templates);
test('English UI translates messages while preserving dynamic source titles and non-text nodes', () => {
  assert.equal(translate('设置'), 'Settings');
  assert.equal(translate('继续观看 重生 第1集'), 'Continue 重生, episode 1');
  assert.equal(translate('未知的来源原文'), '未知的来源原文');
  const element = {type: 'span'}; assert.equal(translate(element), element);
  assert.equal(translate(49), 49);
});
test('English fragments preserve separation from adjacent numbers', () => {
  assert.equal(translate('共') + 49 + translate('集'), 'Total 49 episodes ');
  assert.match(translate(' 正在下载…'), /^ /);
});

import { formatMessage } from '../../i18n/translator.mjs';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
function loadModule(entryPoint, globals = {}) {
  const { outputFiles } = buildSync({ entryPoints: [entryPoint], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'] });
  const module = { exports: {} };
  runInNewContext(outputFiles[0].text, { module, exports: module.exports, require, ...globals });
  return module.exports;
}

test('complete messages distinguish page, rank and episode labels without changing source values', () => {
  assert.equal(translate('第 {0} 页', [1]), 'Page 1');
  assert.equal(translate('第 {0} / {1} 页', [2, 8]), 'Page 2 of 8');
  assert.equal(translate('榜单第 {0} 名', [3]), 'Rank 3');
  assert.equal(translate('第 {0} 集 / 共 {1} 集', [7, 49]), 'Episode 7 of 49');
  const title = '重生  《逆袭》 {1} $&';
  assert.equal(translate('《{0}》第 {1} 集', [title, 7]), `“${title}” · Episode 7`);
  assert.equal(formatMessage('《{0}》第 {1} 集', [title, 7]), `《${title}》第 7 集`);
  const path = '/下载  目录/重生/{0}.mp4';
  assert.equal(translate('未知消息：{0}', [path]), `未知消息：${path}`);
  assert.equal(translate('来源原文（保持  空格）'), '来源原文（保持  空格）');
  assert.equal(translate('剧名'), '剧名');
  assert.equal(translate('集数'), '集数');
  assert.equal(translate('标题'), '标题');
});

test('observed discovery filters and comment controls have English labels', () => {
  for (const label of ['漫画', '综合热播榜', '真人热播榜', '漫剧热播榜', 'AI 热播榜', '宫斗', '脑洞', '青春', '动作', '喜剧', '古言', '抗战', '灵异', '仙侠', '奇幻', '现言', '年代爱情', '民国爱情', '志怪', '权谋', '女性成长', '科幻', '法律', '刑侦', '求生', '武侠', '种田', '恐怖', '商战', '家国情怀', '民国传奇', '冒险', '魔幻', '爱情', '家族', '成长', '传奇', '年代', '灾难', '战争', '综艺', '剧情', '惊悚', '宫廷谋略', '古灵精怪', '古代言情', '亲情', '规则怪谈', '神话', '开启时间轴弹幕', '关闭时间轴弹幕', '开启本集评论', '关闭本集评论']) {
    assert.doesNotMatch(translate(label), /[\u4e00-\u9fff]/, label);
  }
});

test('immersive navigation, empty states, and lock help have English labels', () => {
  for (const label of [
    '关注', '排行榜', '推荐', '猜你喜欢', '推荐，随机播放一部短剧', '搜索短剧', '前往完整搜索页',
    '还没有关注的短剧，点右侧收藏后会出现在这里', '还没有可刷的短剧',
    '滚轮和方向键切换本剧上下集', '锁定后滚轮和方向键切换本剧上下集',
  ]) assert.doesNotMatch(translate(label), /[\u4e00-\u9fff]/, label);
});

test('account overview and section navigation have English labels', () => {
  assert.equal(translate('账号、观看记录、本机收藏与官方收藏统一管理。'),
    'Manage your account, app watch history, local favorites, and official favorites in one place.');
  assert.equal(translate('红果账号内容'), 'Hongguo account sections');
});

test('download fallback and proxy results preserve quality, status and raw error codes', () => {
  assert.equal(translate('已下载更低质量片源：720P（原选 1080P）'), 'Downloaded at lower quality: 720P (requested 1080P)');
  assert.equal(translate('正在下载更低质量片源：720P（原选 1080P）'), 'Downloading at lower quality: 720P (requested 1080P)');
  assert.equal(translate('红果官网连接正常（HTTP 200，耗时 13ms）'), 'Connected to the official Hongguo website (HTTP 200, 13 ms)');
  assert.equal(translate('请求返回 HTTP 503（耗时 13ms）'), 'Request returned HTTP 503 (13 ms)');
  const certificate = translate('测试站点证书校验失败，连接已拒绝；请检查系统时间、证书链或代理的 HTTPS 配置（UNABLE_TO_VERIFY_LEAF_SIGNATURE）（耗时 13ms）');
  assert.doesNotMatch(certificate, /[\u4e00-\u9fff]/);
  assert.match(certificate, /UNABLE_TO_VERIFY_LEAF_SIGNATURE/);
  assert.equal(translate(' · 经由 {0}', [translate('(直连)')]), ' · Via Direct connection');
  assert.equal(translate('删除《重生》第 1 集任务'), 'Delete task for 重生, episode 1');
  assert.equal(translate('更新分集状态失败，当前显示上次结果：'), 'Could not refresh episode status. Showing the previous result: ');
});

test('shortcut labels translate each key and action, including Shift combinations', () => {
  const shortcuts = loadModule('src/shortcuts.js');
  assert.equal(shortcuts.formatShortcut('space'), '空格');
  assert.equal(shortcuts.formatShortcut('space', translate), 'Space');
  assert.equal(shortcuts.formatShortcut('shift+arrowright', translate), 'Shift + →');
  assert.equal(shortcuts.formatShortcut('equal', translate), '=');
  assert.equal(shortcuts.formatShortcut('minus', translate), '-');
  assert.equal(shortcuts.formatShortcut('numpadadd', translate), 'Num +');
  assert.equal(shortcuts.formatShortcut('numpadsubtract', translate), 'Num -');
  const hint = shortcuts.SHORTCUT_ACTIONS.map(action => `${shortcuts.formatShortcut(action.key, translate)} ${translate(action.label)}`).join(' · ');
  assert.doesNotMatch(hint, /[\u4e00-\u9fff]/);
  assert.equal(translate('音量 {0}%', [75]), 'Volume 75%');
  assert.equal(translate('音量（减小 {0} / 增大 {1}）', ['-', '=']), 'Volume (down - / up =)');
  assert.equal(translate('全屏（{0}）', [shortcuts.formatShortcut('space', translate)]), 'Fullscreen (Space)');
  assert.equal(translate(shortcuts.validateShortcuts({ ...shortcuts.DEFAULT_SHORTCUTS, next: 'arrowup' }, translate)), 'Conflicts with Previous episode; choose another key');
});

test('language changes update the native bridge; bridge failure cannot undo UI or preference', async () => {
  const values = new Map();
  const calls = [];
  const document = { documentElement: {}, title: '' };
  const window = { localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }, addEventListener() {}, electronAPI: {
    getAppInfo: async () => ({ systemLocale: 'zh-CN' }),
    setInterfaceLanguage: language => { calls.push(language); return Promise.reject(new Error('native bridge unavailable')); },
  } };
  const language = loadModule('src/i18n/index.js', { window, document, navigator: { language: 'en-US' } });
  await language.initializeLanguage();
  assert.equal(language.getLanguage(), 'zh-CN');
  language.setLanguagePreference('en');
  await Promise.resolve();
  assert.equal(language.getLanguage(), 'en');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.title, 'Hongguo Drama');
  assert.equal(values.get('hongguo:language'), 'en');
  assert.deepEqual(calls, ['zh-CN', 'en']);
  assert.equal(language.t('《{0}》第 {1} 集', ['重生  {1}', 7]), '“重生  {1}” · Episode 7');
  assert.equal(language.translateMetric('734.7万播放'), '7.3M plays');
  assert.equal(language.translateMetric('12万在看'), '120K watching');
  assert.equal(language.translateMetric('50万推荐'), '500K recommendations');
  assert.equal(language.t('（今日 {0}）', ['2026-12-30']), ' (Today 2026-12-30)');
  assert.equal(language.t('预计 {0} 上线', ['1/5 12:00']), 'Expected 1/5 12:00');
  assert.equal(language.translateSeasonLabel('第2季'), 'Season 2');
  assert.equal(language.translateSeasonLabel('第二部'), 'Part 2');
  assert.equal(language.translateSeasonLabel('爱情'), '爱情');
  assert.equal(language.translateSeasonLabel('逆命归来'), '逆命归来');
  language.setLanguagePreference('zh-TW');
  assert.equal(language.getLanguage(), 'zh-TW');
  assert.equal(document.documentElement.lang, 'zh-TW');
  assert.equal(document.title, '紅果短劇');
  assert.equal(language.t('画中画'), '子母畫面');
  assert.equal(language.t('下载目录'), '下載資料夾');
  assert.equal(language.t('正在下载更低质量片源：{0}（原选 {1}）', ['720P', '1080P']), '正在下載較低畫質片源：720P（原選 1080P）');
  assert.equal(language.t('（今日 {0}）', ['2026-12-30']), '（今日 2026-12-30）');
  assert.equal(language.t('预计 {0} 上线', ['1/5 12:00']), '預計 1/5 12:00 上線');
  language.setLanguagePreference('vi');
  assert.equal(language.getLanguage(), 'vi');
  assert.equal(document.documentElement.lang, 'vi');
  assert.equal(document.title, 'Hồng Quả');
  assert.equal(language.t('下载目录'), 'Thư mục tải');
  assert.equal(language.translateMetric('5837万'), '58,4 triệu');
  assert.equal(language.translateMetric('1.2亿赞'), '120 triệu lượt thích');
  assert.equal(language.translateMetric('9.4分'), '9,4 điểm');
  assert.equal(language.translateMetric('1.8万人预约'), '18 nghìn lượt đặt trước');
  assert.equal(language.t('预计1月1日上线'), 'Dự kiến chiếu ngày 1 tháng 1');
  assert.equal(language.t('预计1月上线'), 'Dự kiến chiếu trong tháng 1');
  assert.equal(language.t('预计3天内上架'), 'Dự kiến chiếu trong 3 ngày tới');
  assert.equal(language.t('官网预约榜返回 HTTP 500'), 'Trang chính thức trả về HTTP 500 khi lấy bảng đặt trước');
  assert.equal(language.translateMetric('734.7万播放'), '7,3 triệu lượt xem');
  assert.equal(language.translateMetric('12万在看'), '120 nghìn người đang xem');
  assert.equal(language.translateMetric('50万推荐'), '500 nghìn lượt đề xuất');
  assert.equal(language.formatMonthDay('1/5 12:00'), '5/1 12:00');
  assert.equal(language.t('（今日 {0}）', ['2026-12-30']), ' (hôm nay 2026-12-30)');
  assert.equal(language.t('第二季'), 'Phần 2');
  assert.equal(language.translateSeasonLabel('第2季'), 'Phần 2');
  assert.equal(language.translateSeasonLabel('爱情'), '爱情');
  assert.equal(language.t('共7集'), 'Tổng 7 tập');
  assert.equal(language.translateMetric('爱情'), 'Tình yêu');
  window.electronAPI.setInterfaceLanguage = () => { throw new Error('sync failure'); };
  language.setLanguagePreference('zh-CN');
  assert.equal(language.translateMetric('5837万'), '5837万');
  assert.equal(language.formatMonthDay('1/5 12:00'), '1/5 12:00');
  assert.equal(language.t('第 {0} 页', [1]), '第 1 页');
  assert.equal(document.title, '红果短剧');
});

test('Traditional Chinese dictionary covers all English keys and templates with Taiwan localized terms', () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  for (const key of Object.keys(dictionary)) assert.ok(Object.hasOwn(twDict, key), `missing zh-TW key: ${key}`);
  for (const key of Object.keys(templates)) assert.ok(Object.hasOwn(twTemplates, key), `missing zh-TW template: ${key}`);
  const translateTw = createTranslator(twDict, twTemplates);
  assert.equal(translateTw('设置'), '設定');
  assert.equal(translateTw('画中画'), '子母畫面');
  assert.equal(translateTw('空格'), '空白鍵');
  assert.equal(translateTw('全屏（{0}）', ['空白鍵']), '全螢幕（空白鍵）');
  assert.equal(translateTw('刷新片单'), '重新整理片單');
  assert.equal(translateTw('剧名'), '劇名');
  assert.equal(translateTw('集数'), '集數');
});

test('Vietnamese dictionary covers all English keys and templates and keeps every placeholder', () => {
  const viDict = JSON.parse(readFileSync(new URL('../../i18n/vi.json', import.meta.url)));
  const viTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.vi.json', import.meta.url)));
  const placeholders = text => (text.match(/\{\w+\}/g) || []).sort();
  for (const [source, target] of [[dictionary, viDict], [templates, viTemplates]]) {
    // Vietnamese also covers native error messages that have no English entry yet.
    assert.deepEqual(Object.keys(source).filter(key => !Object.hasOwn(target, key)), []);
    for (const [key, value] of Object.entries(target)) {
      assert.ok(value.trim(), `empty vi value: ${key}`);
      assert.deepEqual(placeholders(value), placeholders(key), `vi placeholders differ: ${key}`);
    }
  }
  const translateVi = createTranslator(viDict, viTemplates);
  assert.equal(translateVi('设置'), 'Cài đặt');
  assert.equal(translateVi('第 {0} 集 / 共 {1} 集', [7, 49]), 'Tập 7 / 49');
  assert.equal(translateVi('继续观看 重生 第1集'), 'Xem tiếp 重生 tập 1');
  assert.equal(translateVi('共') + 49 + translateVi('集'), 'Tổng 49 tập ');
  assert.equal(translateVi('未知的来源原文'), '未知的来源原文');
});

test('nested translation covers messages inside messages and leaves unknown text alone', () => {
  const messages = { '请求超时': 'Quá lâu', '；文件已保留': '; đã giữ tệp' };
  const patterns = { '搜索失败：{0}': 'Tìm thất bại: {0}', '；共 {0} 集': '; tổng {0} tập' };
  const nested = createTranslator(messages, patterns, { nested: true });
  assert.equal(nested('搜索失败：请求超时'), 'Tìm thất bại: Quá lâu');
  assert.equal(nested('搜索失败：请求超时；共 3 集'), 'Tìm thất bại: Quá lâu; tổng 3 tập');
  assert.equal(nested('请求超时；文件已保留'), 'Quá lâu; đã giữ tệp');
  assert.equal(nested('末世；重生：归来、逆袭'), '末世；重生：归来、逆袭');
  assert.equal(nested('；；：、；'), '；；：、；');
  assert.equal(createTranslator(messages, patterns)('搜索失败：请求超时'), 'Tìm thất bại: 请求超时');
});

test('Vietnamese covers messages the interface joins at run time', () => {
  const load = name => JSON.parse(readFileSync(new URL(`../../i18n/${name}`, import.meta.url)));
  const translateVi = createTranslator(load('vi.json'), load('templates.vi.json'), { nested: true });
  for (const message of [
    '加载失败，仍显示切换前片单：分页记录已失效，请点击“刷新片单”返回第一页。',
    '刷新失败，仍显示上次片单：请重试',
    '西饭：来源暂时不可用；河马：加载更多超时，请重试',
    '文字导出结果：弹幕 7 份，120 条（空数据1份）（跳过2），来源未开放3集（未生成文件），失败1，部分2（仅保存已获取数据）、评论 7 份（跳过1）（评论/剧评受官网限制，仅公开可读部分）',
    '红果首发',
    '批量合并结束：成功 3 部，失败 1 部',
    '本机观看记录：无需要更新的记录；本机收藏：无需要更新的收藏。',
  ]) assert.doesNotMatch(translateVi(message), /[\u4e00-\u9fff]/, message);
  assert.equal(translateVi('，未知甲，未知乙'), '，未知甲，未知乙');
});

test('dictionary keys written with surrounding spaces still match', () => {
  const spaced = createTranslator({ ' · 可用': ' · Available' }, {});
  assert.equal(spaced(' · 可用'), ' · Available');
  assert.equal(spaced('可用'), '可用');
});

test('known proxy failures translate with elapsed time while unknown raw errors stay unchanged', () => {
  for (const hint of ['连接超时，请检查代理地址/端口或代理是否可用', '代理端口拒绝连接，请确认代理软件已启动、端口填写正确', '无法解析代理地址，请检查主机名', '代理需要认证，请填写用户名与密码']) {
    assert.doesNotMatch(translate(hint), /[\u4e00-\u9fff]/);
    const result = translate(`${hint}（耗时 12000ms）`);
    assert.doesNotMatch(result, /[\u4e00-\u9fff]/);
    assert.match(result, /12000 ms/);
  }
  const unknown = '未知代理报错 ECONNRESET（耗时 123ms）';
  assert.equal(translate(unknown), unknown);
  assert.equal(translate('红果'), 'Hongguo');
});

test('named placeholders interpolate safely across Simplified Chinese, Traditional Chinese and English', () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  const translateTw = createTranslator(twDict, twTemplates);
  assert.equal(formatMessage('当前 v{version}，已是最新版本', { version: '10.1' }), '当前 v10.1，已是最新版本');
  assert.equal(translate('当前 v{version}，已是最新版本', { version: '10.1' }), 'Current v10.1, up to date.');
  assert.equal(translateTw('当前 v{version}，已是最新版本', { version: '10.1' }), '目前 v10.1，已是最新版本');
  assert.equal(formatMessage('safe {toString} {missing}', { version: '10.1' }), 'safe {toString} {missing}');
});

test('nested translation keeps titles, search terms, names and paths as written', () => {
  const nested = createTranslator(dictionary, templates, { nested: true });
  for (const [input, expected] of [
    ['《系统》第1集', '系统'], ['收藏《重生》', '重生'], ['继续观看 重生 第1集', '重生'], ['选择剧集 重生', '重生'],
    ['永久移除 系统 的剧库记录', '系统'], ['打开收藏的 美食', '美食'], ['闪婚海报', '闪婚'], ['选择 系统', '系统'],
    ['删除搜索历史：空间', '空间'], ['（页面标题：系统）', '系统'], ['红果短剧：没有完整剧名匹配，已用「霸总」补搜。', '霸总'],
    ['合并完成：重生、系统_合集.mp4', '重生、系统_合集.mp4'], ['打开失败: /Users/x/短剧/系统、重生', '/Users/x/短剧/系统、重生'],
    ['确定将《重生》移动到“美食”吗？', '美食'],
  ]) assert.ok(nested(input).includes(expected), `${input} => ${nested(input)}`);
  assert.doesNotMatch(nested('红果短剧：没有完整剧名匹配，已用「霸总」补搜。').replace('霸总', ''), /[\u4e00-\u9fff]/);
  assert.doesNotMatch(nested('搜索失败：请求超时'), /[\u4e00-\u9fff]/);
});

test('progressive calendar syncing and slice labels translate across en, zh-TW and vi', () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  const viDict = JSON.parse(readFileSync(new URL('../../i18n/vi.json', import.meta.url)));
  const viTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.vi.json', import.meta.url)));
  const translateTw = createTranslator(twDict, twTemplates);
  const translateVi = createTranslator(viDict, viTemplates, { nested: true });

  assert.equal(translate('正在同步全量排期…'), 'Syncing full schedule…');
  assert.equal(translateTw('正在同步全量排期…'), '正在同步全量排期…');
  assert.doesNotMatch(translateVi('正在同步全量排期…'), /[\u4e00-\u9fff]/);

  assert.equal(translate('显示更多（剩余 {0} 部）', [444]), 'Show more (444 remaining)');
  assert.equal(translateTw('显示更多（剩余 {0} 部）', [444]), '顯示更多（剩餘 444 部）');
  assert.doesNotMatch(translateVi('显示更多（剩余 {0} 部）', [444]), /[\u4e00-\u9fff]/);
  assert.match(translateVi('显示更多（剩余 {0} 部）', [444]), /444/);
});

test('account follows subpage and reservation auto-load labels translate across en, zh-TW and vi', () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  const viDict = JSON.parse(readFileSync(new URL('../../i18n/vi.json', import.meta.url)));
  const viTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.vi.json', import.meta.url)));
  const translateTw = createTranslator(twDict, twTemplates);
  const translateVi = createTranslator(viDict, viTemplates, { nested: true });

  for (const label of [
    '我的追更',
    '请先登录红果账号查看追更列表。',
    '正在读取追更列表…',
    '还没有追更的短剧。',
    '没有匹配的追更短剧。',
    '取消追更',
    '正在加载更多…',
  ]) {
    assert.doesNotMatch(translate(label), /[\u4e00-\u9fff]/, `en: ${label}`);
    assert.doesNotMatch(translateVi(label), /[\u4e00-\u9fff]/, `vi: ${label}`);
    assert.ok(translateTw(label).length > 0, `zh-TW: ${label}`);
  }

  assert.equal(translate('已取消追更《{0}》', ['春日来信']), 'Unfollowed “春日来信”');
  assert.equal(translateTw('已取消追更《{0}》', ['春日来信']), '已取消追更《春日来信》');
  assert.doesNotMatch(translateVi('已取消追更《{0}》', ['Spring']), /[\u4e00-\u9fff]/);

  assert.equal(translate('追更时间：{0}', ['2027-01-01']), 'Followed: 2027-01-01');
  assert.equal(translateTw('追更时间：{0}', ['2027-01-01']), '追更時間：2027-01-01');
  assert.doesNotMatch(translateVi('追更时间：{0}', ['2027-01-01']), /[\u4e00-\u9fff]/);

  assert.equal(translate('已加载全部 {0} 部预约新剧', [45]), 'Loaded all 45 upcoming dramas');
  assert.equal(translateTw('已加载全部 {0} 部预约新剧', [45]), '已載入全部 45 部預約新劇');
  assert.doesNotMatch(translateVi('已加载全部 {0} 部预约新剧', [45]), /[\u4e00-\u9fff]/);
  assert.match(translateVi('已加载全部 {0} 部预约新剧', [45]), /45/);
});

test('calendar SWR smooth-loading and anti-jump labels translate across en, zh-TW and vi', () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  const viDict = JSON.parse(readFileSync(new URL('../../i18n/vi.json', import.meta.url)));
  const viTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.vi.json', import.meta.url)));
  const translateTw = createTranslator(twDict, twTemplates);
  const translateVi = createTranslator(viDict, viTemplates, { nested: true });

  for (const label of [
    '同步中',
    '正在更新排期…',
    '正在同步该日排期…',
    '置顶查看',
    '回到顶部',
    '刷新排期失败，仍显示已缓存排期，请重试。',
  ]) {
    assert.doesNotMatch(translate(label), /[\u4e00-\u9fff]/, `en: ${label}`);
    assert.doesNotMatch(translateVi(label), /[\u4e00-\u9fff]/, `vi: ${label}`);
    assert.ok(translateTw(label).length > 0, `zh-TW: ${label}`);
  }

  assert.equal(translate('{0}+ 部', [15]), '15+ dramas');
  assert.equal(translateTw('{0}+ 部', [15]), '15+ 部');
  assert.doesNotMatch(translateVi('{0}+ 部', [15]), /[\u4e00-\u9fff]/);
  assert.match(translateVi('{0}+ 部', [15]), /15\+/);

  assert.equal(translate('已加载 {0} 个日期 · 已就绪 {1}+ 部', [15, 15]), '15 dates loaded · 15+ ready');
  assert.equal(translateTw('已加载 {0} 个日期 · 已就绪 {1}+ 部', [15, 15]), '已載入 15 個日期 · 已就緒 15+ 部');
  assert.doesNotMatch(translateVi('已加载 {0} 个日期 · 已就绪 {1}+ 部', [15, 15]), /[\u4e00-\u9fff]/);

  assert.equal(translate('已加载 {0} 个日期', [15]), '15 dates loaded');
  assert.equal(translateTw('已加载 {0} 个日期', [15]), '已載入 15 個日期');
  assert.doesNotMatch(translateVi('已加载 {0} 个日期', [15]), /[\u4e00-\u9fff]/);

  assert.equal(translate('已同步最新排期，顶部新增 {0} 部剧集', [12]), 'Schedule updated: 12 new titles added at top');
  assert.equal(translateTw('已同步最新排期，顶部新增 {0} 部剧集', [12]), '已同步最新排期，頂部新增 12 部劇集');
  assert.doesNotMatch(translateVi('已同步最新排期，顶部新增 {0} 部剧集', [12]), /[\u4e00-\u9fff]/);
  assert.match(translateVi('已同步最新排期，顶部新增 {0} 部剧集', [12]), /12/);
});

test('immersive season switcher labels translate across en, zh-TW and vi', () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  const viDict = JSON.parse(readFileSync(new URL('../../i18n/vi.json', import.meta.url)));
  const viTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.vi.json', import.meta.url)));
  const translateTw = createTranslator(twDict, twTemplates);
  const translateVi = createTranslator(viDict, viTemplates, { nested: true });

  assert.equal(translate('该季尚未上线，暂不可播放'), 'This season is not released yet and cannot be played');
  assert.equal(translateTw('该季尚未上线，暂不可播放'), '該季尚未上線，暫不可播放');
  assert.doesNotMatch(translateVi('该季尚未上线，暂不可播放'), /[\u4e00-\u9fff]/);

  assert.equal(translate('共 {0} 季', [3]), '3 seasons');
  assert.equal(translateTw('共 {0} 季', [3]), '共 3 季');
  assert.equal(translateVi('共 {0} 季', [3]), '3 mùa');

  assert.equal(translate('{0}（尚未上线，暂不可播放）', ['星海第三季']), '星海第三季 (Not released yet)');
  assert.equal(translateTw('{0}（尚未上线，暂不可播放）', ['星海第三季']), '星海第三季（尚未上線，暫不可播放）');
  assert.equal(translateVi('{0}（尚未上线，暂不可播放）', ['Star']), 'Star (Chưa phát hành)');

  assert.equal(translate('{0}（尚未上线 · {1}）', ['星海第三季', '01/10']), '星海第三季 (Upcoming · 01/10)');
  assert.equal(translateTw('{0}（尚未上线 · {1}）', ['星海第三季', '01/10']), '星海第三季（尚未上線 · 01/10）');
  assert.equal(translateVi('{0}（尚未上线 · {1}）', ['Star', '01/10']), 'Star (Sắp ra mắt · 01/10)');

  assert.equal(translate('已切换至《{0}》', ['星海第一季']), 'Switched to “星海第一季”');
  assert.equal(translateTw('已切换至《{0}》', ['星海第一季']), '已切換至《星海第一季》');
  assert.equal(translateVi('已切换至《{0}》', ['Star']), 'Đã chuyển sang “Star”');
});

test('DIY module center, presets, account cards and #334 OpenCC S2T/T2S conversion work across languages', async () => {
  const twDict = JSON.parse(readFileSync(new URL('../../i18n/zh-TW.json', import.meta.url)));
  const twTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.zh-TW.json', import.meta.url)));
  const viDict = JSON.parse(readFileSync(new URL('../../i18n/vi.json', import.meta.url)));
  const viTemplates = JSON.parse(readFileSync(new URL('../../i18n/templates.vi.json', import.meta.url)));
  const translateTw = createTranslator(twDict, twTemplates);
  const translateVi = createTranslator(viDict, viTemplates, { nested: true });

  for (const label of [
    '功能模块中心（按需 DIY）',
    '模块中心',
    '跳转功能模块中心',
    '功能模块中心',
    '侧边栏底部「收起菜单」「模块中心」「视觉风格」快捷按钮；关闭保持极简侧边栏。',
    '全功能默认',
    '极简看剧',
    '下载整理专用',
    '办公摸鱼刷剧',
    '恢复全功能默认',
    '取消点赞',
    '移动到收藏夹…',
  ]) {
    assert.doesNotMatch(translate(label), /[\u4e00-\u9fff]/, `en: ${label}`);
    assert.doesNotMatch(translateVi(label), /[\u4e00-\u9fff]/, `vi: ${label}`);
    assert.ok(translateTw(label).length > 0, `zh-TW: ${label}`);
  }

  assert.equal(translate('当前：{0} · 已开启 {1} / {2}', ['Full Default', 17, 17]), 'Current: Full Default · 17 / 17 enabled');
  assert.equal(translateTw('当前：{0} · 已开启 {1} / {2}', ['全功能預設', 17, 17]), '目前：全功能預設 · 已開啟 17 / 17');
  assert.doesNotMatch(translateVi('当前：{0} · 已开启 {1} / {2}', ['Mặc định', 17, 17]), /[\u4e00-\u9fff]/);

  const {
    convertToTraditional,
    convertToSimplified,
    ensureTraditionalConverter,
    ensureSimplifiedConverter,
    isTraditionalConverterReady,
    isSimplifiedConverterReady,
  } = await import('../../i18n/chineseConvert.mjs');
  // Lazy loading: converters are NOT eagerly loaded before first zh-TW / explicit ensure
  assert.equal(isTraditionalConverterReady(), false);
  assert.equal(isSimplifiedConverterReady(), false);
  await Promise.all([ensureTraditionalConverter(), ensureSimplifiedConverter()]);
  assert.equal(isTraditionalConverterReady(), true);
  assert.equal(isSimplifiedConverterReady(), true);
  assert.equal(convertToTraditional('七零携空间下乡，我的物资满仓传'), '七零攜空間下鄉，我的物資滿倉傳');
  assert.equal(convertToSimplified('七零攜空間下鄉，我的物資滿倉傳'), '七零携空间下乡，我的物资满仓传');
  // #334: upstream dynamic reservation notes & schedule phrases missing from static dictionary must convert cleanly via tc(t(...))
  assert.equal(convertToTraditional(translateTw('即将上线，火速预约')), '即將上線，火速預約');
  assert.equal(convertToTraditional(translateTw('近期上线，敬请期待')), '近期上線，敬請期待');
  assert.equal(convertToTraditional(translateTw('预计1月15日上线')), '預計1月15日上線');
});
test('the summary of every AI engine is translated, with and without a chosen model', () => {
  const { describeEngine, LOCAL_AGENTS, CLOUD_PROVIDERS } = createRequire(import.meta.url)('../../native/ai-engine.js');
  const read = name => JSON.parse(readFileSync(new URL(`../../i18n/${name}.json`, import.meta.url), 'utf8'));
  for (const [messages, templates] of [['en', 'templates'], ['vi', 'templates.vi']]) {
    const translate = createTranslator(read(messages), read(templates), { nested: true });
    for (const model of ['', 'some-model']) {
      for (const engine of [
        ...LOCAL_AGENTS.map(({ id }) => ({ mode: 'local-agent', agentId: id, model })),
        ...CLOUD_PROVIDERS.map(({ id }) => ({ mode: 'cloud', provider: id, model })),
      ]) {
        // Same split as engineSummaryText in DiagnosticsSettings.jsx.
        const shown = describeEngine(engine).commandSummary.split(' · ').map(part => translate(part)).join(' · ');
        assert.doesNotMatch(shown, /[\u4e00-\u9fff]/, shown);
      }
    }
  }
});
