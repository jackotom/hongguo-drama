export function formatMessage(message, values) {
  return typeof message === 'string' && values != null && typeof values === 'object'
    ? message.replace(/\{(\w+)\}/g, (placeholder, key) => (
      Object.prototype.hasOwnProperty.call(values, key) && values[key] != null
        ? String(values[key])
        : placeholder
    ))
    : message;
}

// Slots that carry a drama title, user-chosen name, search term or path. They are shown as written,
// because titles keep the source text (see LanguageSettings). Slots inside 《》 or “” are detected.
// A new template with such a slot belongs in this list.
const VERBATIM_SLOTS = new Map([
  ...[
    '继续观看 {0} 第{1}集', '继续观看 {0} 第{1}集{2}', '继续观看 {0} 第{1}集，有更新，新增{2}集', '{0} 第{1}集', '{0} · 第 {1} 集',
    '{0} 等共 {1} 集', '{0} 有更新', '详情与下载：{0}', '播放：{0}', '剧集 {0}', '收藏 {0}', '确认删除{0}', '选择 {0}', '选择剧集 {0}',
    '永久移除 {0} 的剧库记录', '打开收藏的 {0}', '{0}海报', '删除搜索历史：{0}', '（页面标题：{0}）', '回复 @{0}…', '导入预览：{0}',
    '收藏夹 {0} 读取超时', '收藏夹 {0} 分页数据无效，无法确认完整收藏', '收藏夹 {0} 读取未完成',
    '合并完成：{0}', '高清截图已保存：{0}', '复制失败，请手动选择复制邮箱：{0}', '复制失败，请手动选择复制命令：{0}',
    '{0}（尚未上线，暂不可播放）', '{0}（尚未上线 · {1}）',
  ].map(key => [key, ['{0}']]),
  ['{0}：没有完整剧名匹配，已用「{1}」补搜。', ['{1}']],
  ['已导出 {0} 个来源至 {1}。文件含完整接口地址，分享前请留意是否包含私密参数。', ['{1}']],
  ['新增 {0} 集下载，复用 {1} 集。保存目录：{2}', ['{2}']],
]);
// Splitting a path or file name on 、：； would translate parts of it.
const FILE_LIKE = /[\\/]|\.(?:mp4|mkv|json|txt|png|jpg)\b/i;

// `nested` also translates messages captured inside templates and lists joined with "；".
export function createTranslator(messages, templates, { nested = false } = {}) {
const normalize = text => text.replace(/\s+/g, ' ').trim();
// Lookups are trimmed, so keys written with surrounding spaces must be trimmed too; exact keys win.
const english = { ...messages };
for (const [key, value] of Object.entries(messages)) english[normalize(key)] ??= value;
const patterns = Object.entries(templates).map(([key, value]) => {
  const ids = [];
  const expression = normalize(key).split(/(\{\d+\})/).map(part => {
    if (/^\{\d+\}$/.test(part)) { ids.push(part); return '(.*?)'; }
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  const verbatim = ids.filter(id => key.includes(`《${id}》`) || key.includes(`“${id}”`) || VERBATIM_SLOTS.get(key)?.includes(id));
  return { regex: new RegExp(`^${expression}$`), ids, verbatim, value, weight: key.replace(/\{\d+\}/g, '').length };
}).sort((a, b) => b.weight - a.weight);

function translate(value, values) {
  if (typeof value !== 'string' || value.length > 4096) return value;
  const key = normalize(value);
  if (values !== undefined) return formatMessage(english[key] ?? templates[value] ?? templates[key] ?? value, values);
  if (Object.hasOwn(english, key)) {
    const text = english[key];
    return (/^\s/.test(value) && !/^\s/.test(text) ? ' ' : '') + text + (/\s$/.test(value) && !/\s$/.test(text) ? ' ' : '');
  }
  return translateTemplate(key) ?? ((nested && key.includes('；') && translateParts(key, '；', '; ')) || value);
}

function translateTemplate(key) {
  for (const { regex, ids, verbatim, value: translation } of patterns) {
    // Many-slot patterns backtrack badly on long repetitive text.
    if (ids.length > 3 && key.length > 500) continue;
    const match = key.match(regex);
    if (match) return translation.replace(/\{\d+\}/g, id => {
        const captured = match[ids.indexOf(id) + 1];
        return (verbatim.includes(id) ? captured : translateNested(captured)) ?? id;
      });
  }
  return undefined;
}

// Fragments such as "；共 3 集未达到 1080P" keep their separator in the dictionary key.
function translateParts(text, separator, joiner) {
  const parts = text.split(separator);
  const translated = parts.map((part, index) => {
    const direct = translateNested(part);
    if (!index || direct !== part) return direct;
    // Look up the fragment without splitting it again, otherwise unknown text would recurse forever.
    const key = separator + part;
    const fragment = Object.hasOwn(english, key) ? english[key] : translateTemplate(key);
    return fragment === undefined ? part : fragment.replace(/^[;,]\s*/, '');
  });
  return translated.some((part, index) => part !== parts[index]) ? translated.filter(Boolean).join(joiner) : null;
}

function translateNested(text) {
  if (!nested || !text || !/[\u4e00-\u9fff]/.test(text)) return text;
  const direct = translate(text);
  if (direct !== text) return direct;
  // Optional trailing fragments such as "，7 条（跳过2）" are translated one by one, only when all are known.
  const fragments = /^[，（]/.test(text) ? text.match(/，[^，（]*(?:（未生成文件）|（仅保存已获取数据）)?|（[^（）]*）/g) : null;
  if (fragments?.length > 1 && fragments.join('') === text) {
    const translated = fragments.map(part => translate(part));
    if (translated.every((part, index) => part !== fragments[index])) return translated.join('');
  }
  if (FILE_LIKE.test(text)) return text;
  for (const [separator, joiner] of [['；', '; '], ['、', ', '], ['：', ': ']]) {
    const translated = text.includes(separator) ? translateParts(text, separator, joiner) : null;
    if (translated) return translated;
  }
  return text;
}

return translate;
}
