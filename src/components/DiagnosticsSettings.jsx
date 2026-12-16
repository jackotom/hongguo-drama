import React, { useState } from 'react';
import { t } from '../i18n';
import { SOFT_BACKENDS, normalizeSoftBackend, writeHevcWebCodecsCache } from '../softwareVideo.mjs';
import { RefreshCw, Check, AlertCircle } from './icons';

const BACKEND_LABELS = {
  auto: '自动（WebCodecs 优先，异常回退 WASM）',
  webcodecs: '强制 WebCodecs',
  wasm: '仅 WASM 软解',
};

export default function DiagnosticsSettings() {
  const api = window.electronAPI;
  const [softBackend, setSoftBackend] = useState(() => {
    try { return normalizeSoftBackend(localStorage.getItem('hongguo.softBackend')); }
    catch { return 'auto'; }
  });
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);
  const [notice, setNotice] = useState('');

  const handleBackendChange = (value) => {
    const next = normalizeSoftBackend(value);
    setSoftBackend(next);
    try { localStorage.setItem('hongguo.softBackend', next); } catch {}
    setNotice(`软解后端已切换为：${BACKEND_LABELS[next]}`);
  };

  const runDiagnose = async () => {
    if (!api?.diagnoseLocalPlay) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await api.diagnoseLocalPlay();
      if (res?.success) setReport(res);
      else setNotice(res?.error || '诊断失败');
    } catch (error) {
      setNotice(error?.message || '诊断失败');
    } finally {
      setBusy(false);
    }
  };

  const runFixProxy = async () => {
    if (!api?.fixLoopbackProxy) return;
    setBusy(true);
    try {
      const res = await api.fixLoopbackProxy();
      setNotice(res?.success ? (res.actions || []).join('；') : (res?.error || '修复失败'));
      await runDiagnose();
    } finally {
      setBusy(false);
    }
  };

  const runFirewall = async () => {
    if (!api?.openFirewallSettings) return;
    const res = await api.openFirewallSettings();
    if (res?.message) setNotice(res.message);
  };

  const runResetHevc = async () => {
    writeHevcWebCodecsCache(null);
    try { await api?.setHevcCache?.(null); } catch {}
    setNotice('已重置 HEVC/WebCodecs 探测缓存，下次软解播放将重新探测');
    if (report) await runDiagnose();
  };

  const runRelink = async () => {
    if (!api?.relinkDownloads) return;
    setBusy(true);
    try {
      const res = await api.relinkDownloads();
      if (res?.success) {
        setNotice(`扫描 ${res.scannedFiles} 个本地视频：正常 ${res.intact}，重连 ${res.relinked}，缺失 ${res.missing}`);
      } else {
        setNotice(res?.error || '扫描重连失败');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-group">
      <span className="settings-label">{t('播放诊断、软解与下载维护')}</span>
      <div className="settings-inline-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <span>{t('软解后端')}</span>
          <select
            className="input-field"
            style={{ width: 'auto', minWidth: 220 }}
            value={softBackend}
            onChange={(e) => handleBackendChange(e.target.value)}
          >
            {SOFT_BACKENDS.map((mode) => (
              <option key={mode} value={mode}>{t(BACKEND_LABELS[mode])}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={runResetHevc}>
          {t('重置 HEVC 缓存')}
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={runDiagnose}>
          <RefreshCw size={14} />
          {t(busy ? '诊断中...' : '一键诊断')}
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={runFixProxy}>
          {t('修复回环代理')}
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={runFirewall}>
          {t('防火墙设置')}
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={runRelink}>
          {t('扫描重连下载')}
        </button>
      </div>

      {notice && <p className="settings-hint" role="status">{notice}</p>}

      {report?.checks?.length > 0 && (
        <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
          {report.checks.map((item) => (
            <div
              key={item.id}
              className={`proxy-test-result ${item.status === 'ok' ? 'ok' : 'fail'}`}
              style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {item.status === 'ok' ? <Check size={14} /> : <AlertCircle size={14} />}
                <span><b>{item.name}</b>：{item.detail}</span>
              </div>
              {item.action === 'fix-loopback-proxy' && (
                <button type="button" className="btn btn-outline" disabled={busy} onClick={runFixProxy}>
                  {t('立即修复')}
                </button>
              )}
              {item.action === 'reset-hevc-cache' && (
                <button type="button" className="btn btn-outline" disabled={busy} onClick={runResetHevc}>
                  {t('重置缓存')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
