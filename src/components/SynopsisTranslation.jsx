import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { t, tc as rawTc, getLanguage, useLanguage } from '../i18n';
const tc = v => (typeof rawTc === 'function' ? rawTc(v) : v);

export const SYNOPSIS_LANGUAGES = [
  ['en', 'English'],
  ['vi', 'Tiếng Việt'],
  ['zh-CN', '简体中文'],
  ['zh-TW', '繁體中文（台灣）'],
  ['th', 'ไทย'],
  ['id', 'Bahasa Indonesia'],
  ['es', 'Español'],
  ['pt', 'Português'],
  ['ja', '日本語'],
  ['ko', '한국어'],
];
const PREFERENCES = {
  // Empty means the interface language, or the default method of this computer.
  language: { key: 'hongguo:synopsis-language', options: SYNOPSIS_LANGUAGES.map(([code]) => code) },
  method: { key: 'hongguo:synopsis-method', options: ['builtin', 'ai'] },
  auto: { key: 'hongguo:synopsis-auto', options: ['on'] },
  hideButton: { key: 'hongguo:synopsis-hide-button', options: ['on'] },
};
// Skips the dramas that the user only passes while browsing.
const AUTO_DELAY_MS = 500;
const listeners = new Set();
export function getSynopsisPreference(name) {
  try {
    const value = window.localStorage.getItem(PREFERENCES[name].key);
    return PREFERENCES[name].options.includes(value) ? value : '';
  } catch { return ''; }
}
export function setSynopsisPreference(name, value) {
  window.localStorage.setItem(PREFERENCES[name].key, value);
  for (const listener of listeners) listener();
}
export function useSynopsisPreferences() {
  useSyncExternalStore(
    listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => Object.keys(PREFERENCES).map(getSynopsisPreference).join(),
  );
  return {
    language: getSynopsisPreference('language'),
    method: getSynopsisPreference('method'),
    auto: getSynopsisPreference('auto') === 'on',
    hideButton: getSynopsisPreference('hideButton') === 'on',
  };
}

export function needsTranslation(text, language) {
  const chinese = /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  // tc() already converts Chinese text to Traditional Chinese.
  if (language.startsWith('zh')) return !chinese;
  // The sources send either Chinese or English, so Latin text is English.
  return language !== 'en' || /[^\p{Script=Latin}\p{Script=Common}]/u.test(text);
}

// Returns the text to show and the translate button. The original text is never changed.
// A page that stays loaded while it is hidden passes auto = false, so that it sends no requests.
export function useSynopsisTranslation(source, auto = true) {
  useLanguage();
  const preferences = useSynopsisPreferences();
  const [state, setState] = useState({});
  const original = typeof source === 'string' ? source.trim() : '';
  const language = preferences.language || getLanguage();
  const key = `${language} ${preferences.method} ${preferences.auto} ${preferences.hideButton}\n${original}`;
  const current = state.key === key ? state : {};
  const translated = current.visible ? current.text : '';

  const translate = async () => {
    if (current.text) { setState({ ...current, visible: !current.visible }); return; }
    setState({ key, loading: true });
    let result;
    try {
      result = await window.electronAPI.translateSynopsis({ text: original, language, method: preferences.method });
    } catch {}
    const next = result?.success
      ? { key, text: result.text, visible: true }
      : { key, error: result?.error || '翻译失败，请重试。' };
    // Another synopsis may have been requested in the meantime.
    setState(latest => (latest.key === key ? next : latest));
  };

  const available = Boolean(original && window.electronAPI?.translateSynopsis && needsTranslation(original, language));
  const pending = available && auto && preferences.auto && state.key !== key;
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(translate, AUTO_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pending, key]);

  // An error is shown without the button too, because automatic translation can fail.
  const control = available && (!preferences.hideButton || current.error) ? (
    <div className="synopsis-translation">
      {!preferences.hideButton && <button type="button" className="btn-chip" disabled={Boolean(current.loading)} onClick={translate}>
        {t(current.loading ? '翻译中…' : current.visible ? '显示原文' : '翻译简介')}
      </button>}
      {current.error && <span role="alert">{t(current.error)}</span>}
    </div>
  ) : null;
  return { text: translated || tc(original), language: translated ? language : undefined, control };
}

export default function Synopsis({ text, className, as: Tag = 'p', auto }) {
  const synopsis = useSynopsisTranslation(text, auto);
  return <>
    <Tag className={className} lang={synopsis.language}>{synopsis.text}</Tag>
    {synopsis.control}
  </>;
}
