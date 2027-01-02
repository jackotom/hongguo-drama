import React, { useEffect, useState } from 'react';
import { t } from '../i18n';

const CUSTOM = '__custom__';

export function ModelSelect({ label, value, models, emptyLabel, required = false, onChange, children }) {
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const options = value && !models.some(m => m.id === value) ? [{ id: value, label: value }, ...models] : models;
  const commit = () => {
    setTyping(false);
    if (draft.trim()) onChange(draft.trim());
  };

  return (
    <div className="ai-field">
      <label className="ai-field">
        <span>{label}</span>
        <select
          className="input-field"
          value={typing ? CUSTOM : value}
          onChange={(e) => {
            setDraft('');
            setTyping(e.target.value === CUSTOM);
            if (e.target.value !== CUSTOM) onChange(e.target.value);
          }}
        >
          {(!required || !value) && <option value="">{emptyLabel}</option>}
          {options.map(m => (
            <option key={m.id} value={m.id}>{m.loaded ? `${m.label} · ${t('已载入内存')}` : m.label}</option>
          ))}
          <option value={CUSTOM}>{t('自定义模型…')}</option>
        </select>
      </label>
      {typing && (
        <input
          type="text"
          className="input-field"
          autoFocus
          aria-label={`${label} · ${t('自定义模型名')}`}
          placeholder={t('输入模型名称，按回车保存')}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
        />
      )}
      {children}
    </div>
  );
}

// Model choices for the selected local engine.
export default function AiEngineModels({ agent, model, translationModel, onChange }) {
  const api = window.electronAPI;
  const isServer = agent.kind === 'local-api';
  const [list, setList] = useState({ status: 'loading', models: [], error: '' });
  const [loads, setLoads] = useState({}); // { [model]: { busy, error } }

  useEffect(() => {
    let active = true;
    setList({ status: 'loading', models: [], error: '' });
    setLoads({});
    if (agent.status !== 'ready' || !api?.aiListModels) return undefined;
    api.aiListModels(agent.id)
      .then((res) => {
        if (!active) return;
        setList(res?.success
          ? { status: 'ready', models: res.models, error: '' }
          : { status: 'failed', models: [], error: res?.error || '' });
      })
      .catch(err => active && setList({ status: 'failed', models: [], error: err?.message || '' }));
    return () => { active = false; };
    // `agent` is a new object after every scan, so scanning again also reloads the list.
  }, [agent]);

  const loadModel = async (id) => {
    setLoads(prev => ({ ...prev, [id]: { busy: true } }));
    const res = await api.aiLoadModel(agent.id, id).catch(err => ({ error: err?.message }));
    setLoads(prev => ({ ...prev, [id]: { error: res?.success ? '' : res?.error || t('载入模型失败') } }));
    if (res?.success) {
      setList(prev => ({ ...prev, models: prev.models.map(m => (m.id === id ? { ...m, loaded: true } : m)) }));
    }
  };

  const loadButton = (id) => {
    const installed = isServer && list.models.find(m => m.id === id);
    if (!installed || installed.loaded) return null;
    const { busy, error } = loads[id] || {};
    return (
      <>
        <button type="button" className="btn btn-outline btn-sm ai-model-load" disabled={busy} onClick={() => loadModel(id)}>
          {t(busy ? '正在载入…' : '载入内存')}
        </button>
        {error && <small className="source-order-probe-error" role="status">{t(error)}</small>}
      </>
    );
  };

  if (agent.status !== 'ready') {
    return isServer
      ? <p className="ai-model-hint">{t('{0} 未启动。请先启动它，再点击「重新检测引擎」。', [agent.name])}</p>
      : null;
  }

  let hint = '';
  if (list.status === 'loading') hint = t('正在读取模型列表…');
  else if (list.status === 'failed') hint = t('无法读取模型列表。可以选择「自定义模型…」并输入名称。');
  else if (isServer && !list.models.length) {
    hint = agent.id === 'ollama'
      ? t('还没有安装模型。请在终端运行 ollama pull <模型名>，再点击「重新检测引擎」。')
      : t('还没有下载模型。请在 {0} 中下载一个模型，再点击「重新检测引擎」。', [agent.name]);
  }

  return (
    <div className="ai-inline-drawer">
      <div className="ai-field-grid">
        <ModelSelect
          label={t('诊断模型')}
          value={model}
          models={list.models}
          emptyLabel={t(isServer ? '请选择模型' : '引擎默认')}
          required={isServer}
          onChange={next => onChange({ model: next, translationModel })}
        >
          {loadButton(model)}
        </ModelSelect>
        <ModelSelect
          label={t('翻译模型')}
          value={translationModel}
          models={list.models}
          emptyLabel={t('与诊断模型相同')}
          onChange={next => onChange({ model, translationModel: next })}
        >
          {translationModel !== model && loadButton(translationModel)}
        </ModelSelect>
      </div>
      {hint && <p className="ai-model-hint" role="status" title={list.error}>{hint}</p>}
      <p className="ai-model-hint">{t('翻译模型用于剧情简介翻译，该功能上线后生效。')}</p>
    </div>
  );
}
