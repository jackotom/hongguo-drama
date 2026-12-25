export function formatMessage(message, values) {
  return typeof message === 'string' && values != null && typeof values === 'object'
    ? message.replace(/\{(\w+)\}/g, (placeholder, key) => (
      Object.prototype.hasOwnProperty.call(values, key) && values[key] != null
        ? String(values[key])
        : placeholder
    ))
    : message;
}

export function createTranslator(messages, templates) {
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
  return { regex: new RegExp(`^${expression}$`), ids, value, weight: key.replace(/\{\d+\}/g, '').length };
}).sort((a, b) => b.weight - a.weight);

function translate(value, values) {
  if (typeof value !== 'string' || value.length > 4096) return value;
  const key = normalize(value);
  if (values !== undefined) return formatMessage(english[key] ?? templates[value] ?? templates[key] ?? value, values);
  if (Object.hasOwn(english, key)) {
    const text = english[key];
    return (/^\s/.test(value) && !/^\s/.test(text) ? ' ' : '') + text + (/\s$/.test(value) && !/\s$/.test(text) ? ' ' : '');
  }
  for (const { regex, ids, value: translation } of patterns) {
    const match = key.match(regex);
    if (match) return translation.replace(/\{\d+\}/g, id => match[ids.indexOf(id) + 1] ?? id);
  }
  return value;
}

return translate;
}
