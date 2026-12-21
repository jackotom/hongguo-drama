import { t, useLanguage } from '../i18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Globe, Link2, RefreshCw, Upload } from './icons';
import { notifyMediaSourcesChanged } from './useMediaSources';
import { waitForRequest } from './randomDramaModel.mjs';
import './CustomSources.css';

const emptyDraft = () => ({ name: '', url: '', enabled: true });

export default function CustomSources({ active = true }) {
  useLanguage();
  const [sources, setSources] = useState([]);
  const [draft, setDraft] = useState(emptyDraft);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [urlOpen, setUrlOpen] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [selectedUrls, setSelectedUrls] = useState(() => new Set());
  const [enableImported, setEnableImported] = useState(true);
  const listVersion = useRef(0);
  const testController = useRef(null);
  const mutation = useRef(false);

  const load = useCallback(async () => {
    const version = ++listVersion.current;
    setLoading(true);
    try {
      const result = await window.electronAPI.getCustomSources();
      if (version !== listVersion.current) return;
      if (!result?.success) throw new Error(result?.error || '自定义源加载失败');
      setSources(result.sources || []);
    } catch (cause) { if (version === listVersion.current) setError(cause.message || '自定义源加载失败'); }
    finally { if (version === listVersion.current) setLoading(false); }
  }, []);

  useEffect(() => {
    if (active) load();
    else { testController.current?.abort(); setBusy(current => current === 'test' ? '' : current); }
    return () => { listVersion.current++; testController.current?.abort(); };
  }, [active, load]);

  const patch = (key, value) => {
    testController.current?.abort(); setMessage(''); setError('');
    setDraft(current => ({ ...current, [key]: value }));
  };
  const edit = source => { testController.current?.abort(); setDraft({ ...source }); setDeleting(''); setMessage(''); setError(''); };
  const reset = () => { testController.current?.abort(); setDraft(emptyDraft()); setMessage(''); setError(''); };

  const applyPreview = (preview, fileName = '') => {
    setImportPreview({ ...preview, fileName });
    setSelectedUrls(new Set((preview?.items || []).map(item => item.url)));
    setEnableImported(true);
  };

  const closeImportPreview = () => {
    setImportPreview(null);
    setSelectedUrls(new Set());
  };

  const togglePasteBox = () => {
    setMessage('');
    setError('');
    setUrlOpen(false);
    setPasteOpen(current => !current);
  };

  const toggleUrlBox = () => {
    setMessage('');
    setError('');
    setPasteOpen(false);
    setUrlOpen(current => !current);
  };

  const test = async () => {
    if (busy || mutation.current) return;
    const controller = new AbortController();
    testController.current = controller;
    setBusy('test'); setMessage(''); setError('');
    try {
      const result = await waitForRequest(window.electronAPI.testCustomSource(draft), { signal: controller.signal, message: '测试超时，请检查 API 地址后重试' });
      if (controller.signal.aborted) return;
      if (!result?.success) throw new Error(result?.error || '测试失败，请检查 API 地址');
      setMessage(t('目录连接成功，返回 {0} 部。测试不代表每一集都能播放；保存后加入来源。', [result.count || 0]));
    } catch (cause) { if (!controller.signal.aborted) setError(cause.message || '来源测试失败'); }
    finally { if (!controller.signal.aborted) setBusy(''); }
  };

  const persist = async (source, kind = 'save') => {
    if (busy || mutation.current) return;
    mutation.current = true; setBusy(kind); setMessage(''); setError('');
    try {
      const result = kind === 'delete' ? await window.electronAPI.deleteCustomSource(source.id)
        : await window.electronAPI.saveCustomSource(source);
      if (!result?.success) throw new Error(result?.error || '来源配置未保存，请重试');
      notifyMediaSourcesChanged();
      if (kind === 'save' || (kind === 'delete' && draft.id === source.id)) setDraft(emptyDraft());
      setDeleting('');
      setMessage(kind === 'delete' ? '已移除来源配置，本地视频保留。' : kind === 'toggle' ? (source.enabled ? '来源已启用。' : '来源已停用。') : '来源已保存，可在搜索、发现和摇一摇中选择。');
      await load();
    } catch (cause) { setError(cause.message || '来源配置未保存，请重试'); }
    finally { mutation.current = false; setBusy(''); }
  };

  const pickImportFile = async () => {
    if (busy || mutation.current) return;
    testController.current?.abort();
    setBusy('import-read'); setMessage(''); setError('');
    try {
      const result = await window.electronAPI.pickCustomSourcesImportFile();
      if (result?.canceled) return;
      if (!result?.success) throw new Error(result?.error || '读取导入文件失败，请检查文件格式');
      setPasteOpen(false);
      setUrlOpen(false);
      applyPreview(result.preview, result.fileName || '');
    } catch (cause) {
      setError(cause.message || '读取导入文件失败，请检查文件格式');
    } finally {
      setBusy('');
    }
  };

  const previewPastedList = async () => {
    if (busy || mutation.current) return;
    if (!pasteText.trim()) { setError('请先粘贴播放源列表内容'); return; }
    testController.current?.abort();
    setBusy('import-read'); setMessage(''); setError('');
    try {
      const result = await window.electronAPI.previewCustomSourcesImport(pasteText);
      if (!result?.success) throw new Error(result?.error || '列表内容解析失败，请检查格式');
      applyPreview(result.preview, '');
    } catch (cause) {
      setError(cause.message || '列表内容解析失败，请检查格式');
    } finally {
      setBusy('');
    }
  };

  const fetchImportUrl = async () => {
    if (busy || mutation.current) return;
    if (!importUrl.trim()) { setError('请输入订阅列表的公网 HTTP 或 HTTPS 地址'); return; }
    testController.current?.abort();
    setBusy('import-url'); setMessage(''); setError('');
    try {
      const result = await window.electronAPI.fetchCustomSourcesImportUrl(importUrl.trim());
      if (!result?.success) throw new Error(result?.error || '无法拉取订阅链接，请确认公网地址可访问');
      applyPreview(result.preview, result.fileName || importUrl.trim());
    } catch (cause) {
      setError(cause.message || '无法拉取订阅链接，请确认公网地址可访问');
    } finally {
      setBusy('');
    }
  };

  const selectedItems = useMemo(() => {
    if (!importPreview?.items?.length) return [];
    return importPreview.items.filter(item => selectedUrls.has(item.url));
  }, [importPreview, selectedUrls]);

  const toggleCandidate = url => {
    setSelectedUrls(current => {
      const next = new Set(current);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const toggleAllCandidates = () => {
    const items = importPreview?.items || [];
    if (!items.length) return;
    if (selectedUrls.size === items.length) setSelectedUrls(new Set());
    else setSelectedUrls(new Set(items.map(item => item.url)));
  };

  const confirmImport = async () => {
    if (busy || mutation.current || !selectedItems.length) return;
    mutation.current = true; setBusy('import-save'); setMessage(''); setError('');
    try {
      const result = await window.electronAPI.importCustomSources({
        items: selectedItems,
        enableImported,
      });
      if (!result?.success) throw new Error(result?.error || '批量导入失败，请重试');
      notifyMediaSourcesChanged();
      closeImportPreview();
      setPasteOpen(false);
      setPasteText('');
      setUrlOpen(false);
      setImportUrl('');
      if (result.addedCount > 0) {
        if (result.duplicateCount > 0 || result.overflowCount > 0) {
          setMessage(t('已导入 {0} 个来源（跳过重复 {1} 个，超出上限忽略 {2} 个）。', [
            result.addedCount,
            result.duplicateCount || 0,
            result.overflowCount || 0,
          ]));
        } else {
          setMessage(t('已导入 {0} 个来源，可在搜索、发现和摇一摇中选择。', [result.addedCount]));
        }
      } else {
        setMessage('没有新增来源，所选来源已存在或已达到数量上限。');
      }
      await load();
    } catch (cause) {
      setError(cause.message || '批量导入失败，请重试');
    } finally {
      mutation.current = false; setBusy('');
    }
  };

  const exportSources = async () => {
    if (busy || mutation.current || !sources.length) return;
    setBusy('export'); setMessage(''); setError('');
    try {
      const result = await window.electronAPI.exportCustomSources();
      if (result?.canceled) return;
      if (!result?.success) throw new Error(result?.error || '导出播放源列表失败，请检查保存路径权限');
      setMessage(t('已导出 {0} 个来源至 {1}。文件含完整接口地址，分享前请留意是否包含私密参数。', [result.count || sources.length, result.fileName || 'hongguo-custom-sources.json']));
    } catch (cause) {
      setError(cause.message || '导出播放源列表失败，请检查保存路径权限');
    } finally {
      setBusy('');
    }
  };

  const allSelected = Boolean(importPreview?.items?.length) && selectedUrls.size === importPreview.items.length;

  return <section className="settings-card custom-sources" aria-labelledby="custom-sources-title">
    <div className="custom-sources-header">
      <div className="custom-sources-heading"><Globe size={18} /><h3 id="custom-sources-title">{t("自定义播放源")}</h3></div>
      <div className="custom-sources-toolbar">
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={pickImportFile}>
          <Upload size={14} />{t(busy === 'import-read' ? '读取中…' : '导入文件')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={toggleUrlBox}>
          <Link2 size={14} />{t(urlOpen ? '收起链接' : '订阅链接')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={togglePasteBox}>
          {t(pasteOpen ? '收起粘贴' : '粘贴导入')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy || sources.length === 0} onClick={exportSources}>
          <Download size={14} />{t(busy === 'export' ? '导出中…' : '导出列表')}
        </button>
      </div>
    </div>
    <p className="settings-hint">{t("接入你有权使用的苹果 CMS V10 接口（自动兼容 JSON / XML）。支持接口返回的 MP4 / M3U8 / WebM / FLV / TS / MKV / MOV 直链，不支持任意网页、插件或付费解锁。")}</p>

    {urlOpen && <form className="custom-source-paste-box" onSubmit={event => { event.preventDefault(); fetchImportUrl(); }}>
      <p className="settings-hint">{t("输入公网 JSON / TXT / CSV 播放源列表地址，拉取后会先预览并过滤无效或重复条目，绝不执行远程脚本。")}</p>
      <div className="custom-source-url-row">
        <input
          className="input-field"
          type="url"
          value={importUrl}
          maxLength={4096}
          disabled={!!busy}
          spellCheck={false}
          autoComplete="off"
          placeholder="https://example.com/custom-sources.json"
          onChange={event => { setImportUrl(event.target.value); setMessage(''); setError(''); }}
        />
        <button type="submit" className="btn btn-primary btn-sm" disabled={!!busy || !importUrl.trim()}>{t(busy === 'import-url' ? '拉取中…' : '拉取列表')}</button>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => setUrlOpen(false)}>{t("收起")}</button>
      </div>
    </form>}

    {pasteOpen && <div className="custom-source-paste-box">
      <p className="settings-hint">{t("支持标准 JSON、常见合集 JSON（如 api_site / sites），或每行「名称,接口地址」/ 纯接口地址（# 开头为注释）。")}</p>
      <textarea
        className="input-field custom-source-paste-input"
        rows={5}
        value={pasteText}
        disabled={!!busy}
        spellCheck={false}
        placeholder={t("示例：\n我的片库,https://example.com/api.php/provide/vod/\n备用片库|https://backup.example.com/api.php/provide/vod/")}
        onChange={event => { setPasteText(event.target.value); setMessage(''); setError(''); }}
      />
      <div className="custom-source-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !pasteText.trim()} onClick={previewPastedList}>{t(busy === 'import-read' ? '识别中…' : '识别列表')}</button>
        {pasteText && <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => setPasteText('')}>{t("清空")}</button>}
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => setPasteOpen(false)}>{t("收起")}</button>
      </div>
    </div>}

    {importPreview && <div className="custom-source-import-panel" role="region" aria-label={t("批量导入预览")}>
      <div className="custom-source-import-head">
        <strong>{importPreview.fileName ? t('导入预览：{0}', [importPreview.fileName]) : t('粘贴内容导入预览')}</strong>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={closeImportPreview}>{t("取消")}</button>
      </div>
      <div className="custom-source-import-stats">
        <span className="custom-source-stat custom-source-stat-add">{t('可新增 {0} 条', [importPreview.items.length])}</span>
        {importPreview.duplicateCount > 0 && <span className="custom-source-stat">{t('跳过重复 {0} 条', [importPreview.duplicateCount])}</span>}
        {importPreview.invalidCount > 0 && <span className="custom-source-stat custom-source-stat-warn">{t('忽略无效 {0} 条', [importPreview.invalidCount])}</span>}
        {importPreview.overflowCount > 0 && <span className="custom-source-stat custom-source-stat-warn">{t('超出上限忽略 {0} 条（最多 {1} 条）', [importPreview.overflowCount, importPreview.maxTotal])}</span>}
      </div>

      {importPreview.items.length > 0 ? <>
        <div className="custom-source-import-selectbar">
          <span>{t('已选 {0} / {1} 条', [selectedItems.length, importPreview.items.length])}</span>
          <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={toggleAllCandidates}>
            {t(allSelected ? '取消全选' : '全选')}
          </button>
        </div>
        <div className="custom-source-import-list">
          {importPreview.items.map(item => (
            <label className="custom-source-import-item" key={item.url}>
              <input type="checkbox" checked={selectedUrls.has(item.url)} disabled={!!busy} onChange={() => toggleCandidate(item.url)} />
              <span className="custom-source-import-meta">
                <span className="custom-source-import-name">
                  <strong>{item.name}</strong>
                  {item.explicitDisabled && <em>{t("原配置停用")}</em>}
                </span>
                <small>{item.url}</small>
              </span>
            </label>
          ))}
        </div>
      </> : <p className="settings-hint custom-source-import-empty">
        {importPreview.overflowCount > 0
          ? t('当前自定义源数量已达上限（最多 {0} 条），请先移除不需要的来源后再导入。', [importPreview.maxTotal])
          : importPreview.duplicateCount > 0 && importPreview.invalidCount === 0
            ? t('列表中的有效来源均已存在，无需重复导入。')
            : t('未找到可新增的有效苹果 CMS V10 公网接口。')}
      </p>}

      {importPreview.invalidSamples?.length > 0 && <details className="custom-source-import-invalid">
        <summary>{t('查看被忽略的条目原因（展示前 {0} 条）', [importPreview.invalidSamples.length])}</summary>
        <ul>
          {importPreview.invalidSamples.map((sample, index) => (
            <li key={`${sample.label}-${index}`}><strong>{sample.label}</strong>：{t(sample.reason)}</li>
          ))}
        </ul>
      </details>}

      {importPreview.items.length > 0 && <div className="custom-source-import-footer">
        <label className="custom-source-enabled">
          <input type="checkbox" checked={enableImported} disabled={!!busy} onChange={event => setEnableImported(event.target.checked)} />
          {t("导入后默认启用")}
        </label>
        <div className="custom-source-actions">
          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || selectedItems.length === 0} onClick={confirmImport}>
            {busy === 'import-save' ? t('导入中…') : t('确认导入 ({0})', [selectedItems.length])}
          </button>
        </div>
      </div>}
    </div>}

    <form onSubmit={event => { event.preventDefault(); persist(draft); }}>
      <fieldset disabled={!!busy} className="custom-source-form">
        <label>{t("来源名称")}<input className="input-field" value={draft.name} maxLength={60} required placeholder={t("例如：我的片库")} onChange={event => patch('name', event.target.value)} /></label>
        <label>{t("API 地址")}<input className="input-field" type="url" value={draft.url} maxLength={2048} required placeholder="https://example.com/api.php/provide/vod/" spellCheck={false} autoComplete="off" onChange={event => patch('url', event.target.value)} /></label>
        <label className="custom-source-enabled"><input type="checkbox" checked={draft.enabled !== false} onChange={event => patch('enabled', event.target.checked)} />{t("保存后启用")}</label>
        <div className="custom-source-actions"><button type="button" className="btn btn-outline" disabled={!draft.name.trim() || !draft.url.trim()} onClick={test}><RefreshCw size={14} />{t(busy === 'test' ? '测试中…' : '测试连接')}</button>
          <button className="btn btn-primary" type="submit">{t(busy === 'save' ? '保存中…' : draft.id ? '保存修改' : '保存来源')}</button>
          {draft.id && <button className="btn btn-outline" type="button" onClick={reset}>{t("取消编辑")}</button>}
        </div>
      </fieldset>
    </form>
    {busy === 'test' && <button className="btn btn-outline btn-sm" onClick={() => { testController.current?.abort(); setBusy(''); setMessage('已取消测试。'); }}>{t("取消测试")}</button>}
    {message && <p className="custom-source-message" role="status">{t(message)}</p>}
    {error && <div className="custom-source-error" role="alert"><p>{t(error)}</p><button className="btn btn-outline btn-sm" disabled={!!busy || loading} onClick={() => { setError(''); load(); }}>{t("重新读取配置")}</button></div>}
    <div className="custom-source-list" aria-label={t("已保存的自定义源")}>
      {loading && <p className="settings-hint" role="status">{t("正在读取来源…")}</p>}
      {!loading && sources.length === 0 && <p className="settings-hint">{t("还没有自定义源。内置来源可在上方设置。")}</p>}
      {!loading && sources.length > 0 && <p className="custom-source-list-summary">{t('已保存 {0} 个自定义源', [sources.length])}</p>}
      {sources.map(source => <div className="custom-source-row" key={source.id}>
        <div className="custom-source-info"><strong>{source.name}</strong><span>{t(source.enabled ? '已启用' : '已停用')}</span><p>{source.url}</p></div>
        <div className="custom-source-actions"><button className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => persist({ ...source, enabled: !source.enabled }, 'toggle')}>{t(source.enabled ? '停用' : '启用')}</button>
          <button className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => edit(source)}>{t("编辑")}</button>
          <button className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => setDeleting(source.id)}>{t("删除")}</button></div>
        {deleting === source.id && <div className="custom-source-delete" role="group" aria-label={t('确认删除{0}', [source.name])}><p>{t("移除「")}{source.name}{t("」配置？本地视频会保留；此来源在线播放将不可用。")}</p><button className="btn btn-danger-solid btn-sm" disabled={!!busy} onClick={() => persist(source, 'delete')}>{t("确认移除")}</button><button className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => setDeleting('')}>{t("保留来源")}</button></div>}
      </div>)}
    </div>
  </section>;
}
