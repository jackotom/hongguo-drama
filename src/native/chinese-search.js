/**
 * 主进程繁体搜剧自动转简辅助模块（#334）。
 * - 零外网依赖，懒加载 opencc-js/t2cn；
 * - 仅对含汉字的搜索关键词执行繁转简，供上游检索使用；
 * - 若简繁一致则零额外开销，若不同且简化检索为空时由调用方决定是否回退原词。
 */
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

let converter = null;
function getConverter() {
  if (!converter) {
    try {
      const OpenccT2cn = require('opencc-js/t2cn');
      const fn = OpenccT2cn?.Converter || OpenccT2cn?.default?.Converter;
      converter = typeof fn === 'function' ? fn({ from: 'tw', to: 'cn' }) : (s => s);
    } catch {
      converter = (s => s);
    }
  }
  return converter;
}

function toSimplifiedSearchKeyword(raw) {
  const original = String(raw || '').trim();
  if (!original || !CJK_RE.test(original)) {
    return { original, simplified: original, changed: false };
  }
  try {
    const simplified = String(getConverter()(original) || original).trim();
    return {
      original,
      simplified: simplified || original,
      changed: Boolean(simplified && simplified !== original),
    };
  } catch {
    return { original, simplified: original, changed: false };
  }
}

module.exports = {
  toSimplifiedSearchKeyword,
};
