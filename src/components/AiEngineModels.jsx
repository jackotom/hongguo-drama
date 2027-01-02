import React, { useEffect, useId, useState } from 'react';
import { t } from '../i18n';
import { Check, ChevronDown } from './icons';

const SHORT_LIST = 5;
const MAX_RESULTS = 100;
const EFFORT_LABELS = {
  none: '不推理',
  on: '开启推理',
  minimal: '极低强度',
  low: '低强度',
  medium: '中等强度',
  high: '高强度',
  xhigh: '很高强度',
  max: '最高强度',
};
const effortLabel = level => t(EFFORT_LABELS[level]);
const effortsOf = (id, models, knownEfforts) => models.find(m => m.id === id)?.efforts || knownEfforts?.[id] || [];
// Reasoning is off by default. A model that cannot turn it off starts at its lowest level.
const pickEffort = (efforts, effort) => (efforts.includes(effort) ? effort : efforts[0] || '');

// One stop for each level of the model.
function EffortSlider({ efforts, value, onChange }) {
  const index = efforts.indexOf(value);
  return (
    <label className="ai-effort">
      <span>{t('推理强度')} <em>({effortLabel(value)})</em></span>
      <span className="ai-effort-track" style={{ '--stops': efforts.length, '--at': index }}>
        {efforts.map(level => <i key={level} aria-hidden="true" />)}
        <input
          type="range"
          min="0"
          max={efforts.length - 1}
          step="1"
          value={index}
          aria-valuetext={effortLabel(value)}
          onChange={e => onChange(efforts[Number(e.target.value)])}
        />
      </span>
    </label>
  );
}

// One button that opens a panel with the models and the effort levels of the chosen model.
function ModelPicker({ label, model, effort, models, knownEfforts, emptyLabel, onChange }) {
  const id = `ai-model-${useId().replace(/:/g, '')}`;
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');

  const listed = models.find(m => m.id === model);
  const current = listed || (model ? { id: model, label: model } : null);
  const efforts = effortsOf(model, models, knownEfforts);
  const showEffort = efforts.length > 1 && efforts.includes(effort);
  const choose = (next) => {
    const id = next?.id || '';
    onChange({ model: id, effort: pickEffort(effortsOf(id, models, knownEfforts), effort) });
  };

  const typed = query.trim();
  const needle = typed.toLowerCase();
  let rows = showAll
    ? models.filter(m => `${m.label} ${m.id}`.toLowerCase().includes(needle)).slice(0, MAX_RESULTS)
    : models.slice(0, SHORT_LIST);
  if (current && !typed && !rows.includes(listed)) rows = [current, ...rows];
  const useTyped = () => {
    if (!typed) return;
    choose(models.find(m => m.id === typed) || { id: typed });
    setQuery('');
    setShowAll(false);
  };

  const row = (value, title, description, onSelect) => (
    <label key={value} className="ai-model-row">
      <input type="radio" name={id} checked={value === model} onChange={onSelect} />
      <span>
        <strong>{title}</strong>
        {description && <small>{description}</small>}
      </span>
      {value === model && <Check size={15} />}
    </label>
  );

  return (
    <>
      <button
        type="button"
        className="input-field ai-model-trigger"
        aria-label={`${label}: ${current?.label || emptyLabel}${showEffort ? `, ${effortLabel(effort)}` : ''}`}
        aria-haspopup="dialog"
        popovertarget={id}
        style={{ anchorName: `--${id}` }}
      >
        <span>
          {current?.label || emptyLabel}
          {showEffort && <small> · {effortLabel(effort)}</small>}
        </span>
        <ChevronDown size={14} />
      </button>
      <div id={id} popover="auto" role="dialog" aria-label={label} className="ai-model-panel" style={{ positionAnchor: `--${id}` }}>
        <div className="ai-model-list" role="radiogroup" aria-label={label}>
          <p>{label}</p>
          {emptyLabel && !typed && row('', emptyLabel, '', () => choose(null))}
          {rows.map(m => row(
            m.id,
            m.label,
            [m.description ? t(m.description) : m.id !== m.label && m.id, m.loaded && t('已载入内存')].filter(Boolean).join(' · '),
            () => choose(m),
          ))}
          {showAll && typed && !models.some(m => m.id === typed) && (
            <button type="button" className="ai-model-more" onClick={useTyped}>{t('使用「{0}」', [typed])}</button>
          )}
          {!showAll && (
            <button type="button" className="ai-model-more" onClick={() => setShowAll(true)}>
              {t('更多模型')} <ChevronDown size={13} />
            </button>
          )}
        </div>
        {showAll && (
          <input
            type="text"
            className="input-field"
            autoFocus
            value={query}
            aria-label={t('搜索或输入模型名称')}
            placeholder={t('搜索或输入模型名称')}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') useTyped(); }}
          />
        )}
        {showEffort && (
          <EffortSlider efforts={efforts} value={effort} onChange={next => onChange({ model, effort: next })} />
        )}
      </div>
    </>
  );
}

// `value` is { model, effort, translationModel, translationEffort }.
// `knownEfforts` maps model names to their documented levels, for lists that do not include levels.
// A model without known levels gets no effort choice.
export function ModelFields({ value, models, knownEfforts, emptyLabel, onChange, renderAction }) {
  const { model, effort, translationModel, translationEffort } = value;

  // Models that were not picked by hand, such as a preset, also need a level that they support.
  useEffect(() => {
    const fix = (id, level) => {
      const efforts = effortsOf(id, models, knownEfforts);
      return efforts.length ? pickEffort(efforts, level) : level;
    };
    const fixed = { effort: fix(model, effort), translationEffort: fix(translationModel, translationEffort) };
    if (fixed.effort !== effort || fixed.translationEffort !== translationEffort) onChange({ ...value, ...fixed });
  }, [models, model, effort, translationModel, translationEffort]);

  return (
    <div className="ai-field-grid">
      <div className="ai-field">
        <span>{t('诊断模型')}</span>
        <ModelPicker
          label={t('诊断模型')}
          model={model}
          effort={effort}
          models={models}
          knownEfforts={knownEfforts}
          emptyLabel={emptyLabel}
          onChange={next => onChange({ ...value, ...next })}
        />
        {renderAction?.(model)}
      </div>
      <div className="ai-field">
        <span>{t('翻译模型')}</span>
        <ModelPicker
          label={t('翻译模型')}
          model={translationModel}
          effort={translationEffort}
          models={models}
          knownEfforts={knownEfforts}
          emptyLabel={t('与诊断模型相同')}
          onChange={next => onChange({ ...value, translationModel: next.model, translationEffort: next.effort })}
        />
        {translationModel !== model && renderAction?.(translationModel)}
      </div>
    </div>
  );
}

// Model choices for the selected local engine.
export default function AiEngineModels({ agent, value, onChange }) {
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
    if (!isServer) return null;
    return (
      <p className="ai-model-hint">
        {agent.status === 'not_installed'
          ? t('未在这台电脑上找到 {0}。请先安装并启动它，再点击「重新检测引擎」。', [agent.name])
          : t('{0} 未启动。请先启动它，再点击「重新检测引擎」。', [agent.name])}
      </p>
    );
  }

  let hint = '';
  if (list.status === 'loading') hint = t('正在读取模型列表…');
  else if (list.status === 'failed') hint = t('无法读取模型列表。可以在「更多模型」中输入名称。');
  else if (isServer && !list.models.length) {
    hint = agent.id === 'ollama'
      ? t('还没有安装模型。请在终端运行 ollama pull <模型名>，再点击「重新检测引擎」。')
      : t('还没有下载模型。请在 {0} 中下载一个模型，再点击「重新检测引擎」。', [agent.name]);
  }

  return (
    <div className="ai-inline-drawer">
      <ModelFields
        value={value}
        models={list.models}
        emptyLabel={isServer ? (!value.model && t('请选择模型')) : t('引擎默认')}
        onChange={onChange}
        renderAction={loadButton}
      />
      {hint && <p className="ai-model-hint" role="status" title={list.error}>{hint}</p>}
      <p className="ai-model-hint">{t('翻译模型用于剧情简介翻译，该功能上线后生效。')}</p>
    </div>
  );
}
