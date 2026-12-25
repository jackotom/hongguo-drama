export const LANGUAGE_KEY = 'hongguo:language';
export const LANGUAGE_OPTIONS = ['system', 'zh-CN', 'zh-TW', 'en', 'vi'];
const TRADITIONAL_CHINESE_LOCALE = /^zh(?:[-_.@](?:hant|tw|hk|mo)\b|[-_.@].*[-_.@](?:hant|tw|hk|mo)\b)/i;
export function resolveLanguage(preference, locale) {
  if (preference === 'zh-CN' || preference === 'zh-TW' || preference === 'en' || preference === 'vi') return preference;
  const normalized = String(locale || '').trim();
  if (/^vi(?:[-_.@]|$)/i.test(normalized)) return 'vi';
  if (!/^zh(?:[-_.@]|$)/i.test(normalized)) return 'en';
  return TRADITIONAL_CHINESE_LOCALE.test(normalized) ? 'zh-TW' : 'zh-CN';
}
export function systemLocale(env = {}, locale = '', platform = '') {
  return platform === 'linux' ? env.LC_ALL || env.LC_MESSAGES || env.LANG || locale : locale;
}
export function readPreference(storage) {
  try { const value = storage.getItem(LANGUAGE_KEY); return LANGUAGE_OPTIONS.includes(value) ? value : 'system'; }
  catch { return 'system'; }
}
export function savePreference(preference, storage) {
  if (!LANGUAGE_OPTIONS.includes(preference)) throw new Error('Unsupported language preference');
  storage.setItem(LANGUAGE_KEY, preference);
}
