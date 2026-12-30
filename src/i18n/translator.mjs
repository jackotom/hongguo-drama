export function formatMessage(message, values) {
  return typeof message === 'string' && values != null && typeof values === 'object'
    ? message.replace(/\{(\w+)\}/g, (placeholder, key) => (
      Object.prototype.hasOwnProperty.call(values, key) && values[key] != null
        ? String(values[key])
        : placeholder
    ))
    : message;
}

// Templates whose first slot is a drama title without 《》 around it.
const TITLE_FIRST = new Set(['继续观看 {0} 第{1}集', '继续观看 {0} 第{1}集{2}', '继续观看 {0} 第{1}集，有更新，新增{2}集', '{0} 有更新', '{0}：没有完整剧名匹配，已用「{1}」补搜。', '{0} 第{1}集', '{0} 等共 {1} 集', '详情与下载：{0}', '播放：{0}']);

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
  const titles = ids.filter(id => key.includes(`《${id}》`) || (id === '{0}' && TITLE_FIRST.has(key)));
  return { regex: new RegExp(`^${expression}$`), ids, titles, value, weight: key.replace(/\{\d+\}/g, '').length };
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
  for (const { regex, ids, titles, value: translation } of patterns) {
    const match = key.match(regex);
    if (match) return translation.replace(/\{\d+\}/g, id => {
        const captured = match[ids.indexOf(id) + 1];
        return (titles.includes(id) ? captured : translateNested(captured)) ?? id;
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
  for (const [separator, joiner] of [['；', '; '], ['、', ', '], ['：', ': ']]) {
    const translated = text.includes(separator) ? translateParts(text, separator, joiner) : null;
    if (translated) return translated;
  }
  return text;
}

return translate;
}
