import { createTranslator, formatMessage } from './translator.mjs';
import {
  convertToTraditional,
  convertToSimplified,
  ensureTraditionalConverter,
  ensureSimplifiedConverter,
  onChineseConvertReady,
} from './chineseConvert.mjs';
import { useSyncExternalStore } from 'react';
import english from './en.json';
import templates from './templates.json';
import traditionalChinese from './zh-TW.json';
import templatesTraditionalChinese from './templates.zh-TW.json';
import vietnamese from './vi.json';
import templatesVietnamese from './templates.vi.json';
import { resolveLanguage, readPreference, savePreference, LANGUAGE_KEY } from './language.mjs';

let locale = typeof navigator === 'undefined' ? '' : navigator.language;
const storage = () => window.localStorage;
let preference;
try { preference = readPreference(storage()); } catch { preference = 'system'; }
let language = resolveLanguage(preference, locale);
let convertVersion = 0;
const listeners = new Set();
onChineseConvertReady(() => {
  convertVersion += 1;
  for (const listener of listeners) listener();
});
if (language === 'zh-TW') {
  void ensureTraditionalConverter();
  void ensureSimplifiedConverter();
}
const translateEnglish = createTranslator(english, templates, { nested: true });
const translateTraditionalChinese = createTranslator(traditionalChinese, templatesTraditionalChinese);
const translateVietnamese = createTranslator(vietnamese, templatesVietnamese, { nested: true });

export function t(value, values) {
  if (language === 'en') return translateEnglish(value, values);
  if (language === 'zh-TW') return translateTraditionalChinese(value, values);
  if (language === 'vi') return translateVietnamese(value, values);
  return formatMessage(value, values);
}

/**
 * 剧集内容显示层简转繁（#334）：
 * 仅在繁体中文界面（zh-TW）下将剧名、分类标签、简介、弹幕、评论转为繁体展示；
 * 简中 / 英文 / 越南语零开销直通；绝不修改底层状态或发往平台的数据。
 */
export function tc(value) {
  if (language !== 'zh-TW' || typeof value !== 'string' || !value) return value;
  return convertToTraditional(value);
}

/**
 * 搜索关键词繁转简（#334）：
 * 将用户输入的繁体中文搜索词转为简体以匹配官方简体剧库。
 */
export function toSimplifiedSearch(value) {
  if (typeof value !== 'string' || !value) return value;
  return convertToSimplified(value);
}

/**
 * 本地剧名筛选匹配：同时支持简体原文与繁体输入（以及原文含繁/异体字）双向匹配。
 */
export function matchesDramaQuery(text, query) {
  const q = String(query || '').trim();
  if (!q) return true;
  const hay = String(text || '').toLowerCase();
  const qLower = q.toLowerCase();
  if (hay.includes(qLower)) return true;
  const simplifiedQuery = convertToSimplified(q).toLowerCase();
  if (simplifiedQuery && simplifiedQuery !== qLower && hay.includes(simplifiedQuery)) return true;
  const simplifiedHay = convertToSimplified(hay).toLowerCase();
  if (simplifiedHay && simplifiedHay !== hay && (simplifiedHay.includes(qLower) || (simplifiedQuery && simplifiedHay.includes(simplifiedQuery)))) {
    return true;
  }
  return false;
}
// Compact counts: 58.4M in English, 58,4 triệu in Vietnamese; null where Chinese units apply.
export function formatCompactCount(value) {
  if (language === 'en') return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  if (language !== 'vi') return null;
  const [unit, name] = value >= 1e9 ? [1e9, ' tỷ'] : value >= 1e6 ? [1e6, ' triệu'] : value >= 1e3 ? [1e3, ' nghìn'] : [1, ''];
  return new Intl.NumberFormat('vi', { maximumFractionDigits: 1 }).format(value / unit) + name;
}
// Sources report metrics as text with Chinese units, such as "5837万热度" or "1.2亿赞".
export function translateMetric(text) {
  const match = /^(?:热度\s*)?(\d+(?:\.\d+)?)\s*(亿|万)?\s*(热度|赞|收藏|分|人预约|人在看|在看|播放|次播放|人评分|期待|推荐)?$/.exec(String(text ?? '').trim());
  const count = match && formatCompactCount(Number(match[1]) * ({ 亿: 1e8, 万: 1e4 }[match[2]] || 1));
  if (!count) {
    const translated = t(text);
    return language === 'zh-TW' && translated === text ? tc(text) : translated;
  }
  return count + ({
    赞: t('赞'),
    收藏: t('人收藏'),
    分: t('分'),
    人预约: t('人预约'),
    人在看: t('人在看'),
    在看: t('人在看'),
    播放: t('次播放'),
    次播放: t('次播放'),
    人评分: t('人评分'),
    期待: t('期待'),
    推荐: t('人推荐'),
  }[match[3]] || '');
}
// Calendar data uses month/day; Vietnamese reads 1/5 as 1 May, so swap to day/month.
export function formatMonthDay(text) {
  const value = String(text ?? '');
  return language === 'vi' ? value.replace(/^(\d{1,2})\/(\d{1,2})(?!\/)/, '$2/$1') : value;
}
// Only translate explicit season/part labels such as "第2季" or "第二部"; leave drama subtitles untouched.
export function translateSeasonLabel(text) {
  const value = String(text ?? '').trim();
  return /^第\s*(?:\d+|[一二三四五六七八九十]+)\s*[季部]$/.test(value) ? t(value) : value;
}
export function getLanguagePreference() { return preference; }
export function getLanguage() { return language; }
function refresh() {
  language = resolveLanguage(preference, locale);
  if (language === 'zh-TW') {
    void ensureTraditionalConverter();
    void ensureSimplifiedConverter();
  }
  document.documentElement.lang = language;
  document.title = language === 'en' ? 'Hongguo Drama' : language === 'zh-TW' ? '紅果短劇' : language === 'vi' ? 'Hồng Quả' : '红果短剧';
  for (const listener of listeners) listener();
  try {
    Promise.resolve(window.electronAPI?.setInterfaceLanguage?.(language)).catch(() => {});
  } catch { /* Native menu updates must not block interface language or saved preferences. */ }
}
const APP_INFO_TIMEOUT_MS = 2000;
export async function initializeLanguage() {
  try {
    const request = window.electronAPI?.getAppInfo?.();
    if (request && typeof request.then === 'function') {
      let info;
      if (typeof setTimeout === 'function' && typeof clearTimeout === 'function') {
        let timer;
        info = await Promise.race([
          request,
          new Promise(resolve => { timer = setTimeout(() => resolve(null), APP_INFO_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(timer));
      } else {
        info = await request;
      }
      locale = info?.systemLocale || locale;
    }
  } catch { /* Browser locale remains available when the native bridge is absent. */ }
  refresh();
}
export function setLanguagePreference(value) {
  savePreference(value, storage());
  preference = value;
  refresh();
}
export function useLanguage() {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => (convertVersion ? `${language}:${preference}:${convertVersion}` : `${language}:${preference}`),
  );
}
if (typeof window !== 'undefined') {
  window.addEventListener('languagechange', () => { void initializeLanguage(); });
  window.addEventListener('storage', event => {
    if (event.key === LANGUAGE_KEY || event.key === null) { preference = readPreference(storage()); refresh(); }
  });
}
