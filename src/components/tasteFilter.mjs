export function normalizeTasteTags(input) {
  const list = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，、\n\r]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const tag = String(raw || '').trim();
    if (!tag || tag.length > 24) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 30) break;
  }
  return out;
}

export function applyTasteFilter(items, { preferTags = [], blockTags = [], dislikedIds = [] } = {}) {
  const list = Array.isArray(items) ? items : [];
  const prefer = normalizeTasteTags(preferTags).map(tag => tag.toLowerCase());
  const block = normalizeTasteTags(blockTags).map(tag => tag.toLowerCase());
  const disliked = new Set((Array.isArray(dislikedIds) ? dislikedIds : []).map(id => String(id || '').trim()).filter(Boolean));
  if (!prefer.length && !block.length && !disliked.size) return list;

  const scored = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (!item || typeof item !== 'object') continue;
    const sid = String(item.series_id || item.book_id || item.id || '').trim();
    if (sid && disliked.has(sid)) continue;
    const haystack = [
      item.series_title,
      item.title,
      item.intro,
      item.series_intro,
      item.description,
      item.category,
      ...(Array.isArray(item.tags) ? item.tags : []),
    ].filter(Boolean).join(' ').toLowerCase();
    if (block.length && block.some(tag => haystack.includes(tag))) continue;
    let score = 0;
    for (const tag of prefer) {
      if (haystack.includes(tag)) score += 1;
    }
    scored.push({ item, score, index });
  }

  if (prefer.length) {
    scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  }
  return scored.map(entry => entry.item);
}
