import React, { useEffect, useState } from 'react';
import { t, useLanguage, getLanguagePreference, setLanguagePreference } from '../i18n';
import { SYNOPSIS_LANGUAGES, setSynopsisPreference, useSynopsisPreferences } from './SynopsisTranslation';

function SynopsisSettings() {
  const { language, method, auto, hideButton } = useSynopsisPreferences();
  const [builtin, setBuiltin] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    window.electronAPI.getSynopsisTranslationInfo().then(info => setBuiltin(info.builtin)).catch(() => {});
  }, []);
  const save = (name, value) => {
    try { setSynopsisPreference(name, value); setError(''); }
    catch { setError('翻译设置保存失败，请重试。'); }
  };
  const offline = builtin && method !== 'ai';
  return <div className="settings-group">
    <label className="settings-label" htmlFor="synopsis-language">{t('简介翻译语言')}</label>
    <select id="synopsis-language" className="input-field select-field" value={language} onChange={event => save('language', event.target.value)}>
      <option value="">{t('与界面语言相同')}</option>
      {SYNOPSIS_LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
    </select>
    {(builtin || method === 'builtin') && <>
      <label className="settings-label mt16" htmlFor="synopsis-method">{t('简介翻译方式')}</label>
      <select id="synopsis-method" className="input-field select-field" value={method || 'builtin'}
        aria-describedby="synopsis-hint" onChange={event => save('method', event.target.value)}>
        <option value="builtin">{t('macOS 内置翻译（离线）')}</option>
        <option value="ai">{t('AI 引擎')}</option>
      </select>
    </>}
    <p className="settings-hint" id="synopsis-hint">{t(offline
      ? '翻译在本机离线完成，译文可能不够准确。'
      : '简介会发送到「AI 与 Agent 引擎」中选择的引擎。')}</p>
    <label className="proxy-switch-row synopsis-switch">
      <input type="checkbox" id="synopsis-auto" aria-label={t('自动翻译简介')} checked={auto} onChange={event => save('auto', event.target.checked ? 'on' : '')} />
      <span className="proxy-switch-text">{t('自动翻译简介')}<em>{t(offline
        ? '打开剧集详情时自动翻译，无需点击「翻译简介」。'
        : '打开剧集详情时自动翻译，无需点击「翻译简介」。每部新剧都会向 AI 引擎发送一次请求，可能产生费用。')}</em></span>
    </label>
    <label className="proxy-switch-row synopsis-switch">
      <input type="checkbox" id="synopsis-hide-button" aria-label={t('隐藏翻译按钮')} checked={hideButton} onChange={event => save('hideButton', event.target.checked ? 'on' : '')} />
      <span className="proxy-switch-text">{t('隐藏翻译按钮')}<em>{t('隐藏所有「翻译简介」按钮。自动翻译不受影响，但无法切换回原文；未开启自动翻译时，简介不会翻译。')}</em></span>
    </label>
    {error && <p role="alert" className="appearance-error">{t(error)}</p>}
  </div>;
}

export default function LanguageSettings() {
  useLanguage();
  const [error, setError] = useState('');
  return <>
  <div className="settings-group">
    <label className="settings-label" htmlFor="interface-language">{t('界面语言')}</label>
    <select id="interface-language" className="input-field select-field" value={getLanguagePreference()}
      aria-describedby="interface-language-hint" onChange={event => {
        try { setLanguagePreference(event.target.value); setError(''); }
        catch { setError('语言保存失败，请重试。'); }
      }}>
      <option value="system">{t('跟随系统')}</option>
      <option value="zh-CN">简体中文</option>
      <option value="zh-TW">繁體中文（台灣）</option>
      <option value="en">English</option>
      <option value="vi">Tiếng Việt</option>
    </select>
    <p className="settings-hint" id="interface-language-hint">{t('中文和越南语系统默认使用对应语言，其他系统默认英文。手动选择立即生效并自动保存；剧名和视频保留来源原文。')}</p>
    {error && <p role="alert" className="appearance-error">{t(error)}</p>}
  </div>
  {window.electronAPI?.translateSynopsis && <SynopsisSettings />}
  </>;
}
