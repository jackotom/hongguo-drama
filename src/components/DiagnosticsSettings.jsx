import React, { useState } from 'react';
import { t, useLanguage } from '../i18n';
import { SOFT_BACKENDS, normalizeSoftBackend, writeHevcWebCodecsCache } from '../softwareVideo.mjs';
import { RefreshCw, Check, AlertCircle, Activity } from './icons';
import SourcePackSettings from './SourcePackSettings';
import './Settings.css';

const BACKEND_LABELS = {
  auto: '自动（WebCodecs 优先，异常回退 WASM）',
  webcodecs: '强制 WebCodecs',
  wasm: '仅 WASM 软解',
};

export default function DiagnosticsSettings({ standalone = false } = {}) {
  useLanguage();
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
    setNotice(t('软解后端已切换为：{0}', [t(BACKEND_LABELS[next])]));
  };

  const runDiagnose = async ({ preserveNotice = false } = {}) => {
    if (!api?.diagnoseLocalPlay) return;
    setBusy(true);
    if (!preserveNotice) setNotice('');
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
      setNotice(res?.success ? (res.actions || []).map((action) => t(action)).join(t('；')) : (res?.error || '修复失败'));
      await runDiagnose({ preserveNotice: true });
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
    if (report) await runDiagnose({ preserveNotice: true });
  };

  const runRelink = async () => {
    if (!api?.relinkDownloads) return;
    setBusy(true);
    try {
      const res = await api.relinkDownloads();
      if (res?.success) {
        setNotice(t('扫描 {0} 个本地视频：正常 {1}，重连 {2}，缺失 {3}', [res.scannedFiles, res.intact, res.relinked, res.missing]));
      } else {
        setNotice(res?.error || '扫描重连失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const runRotateFingerprint = async () => {
    if (!api?.rotateDeviceFingerprint) return;
    setBusy(true);
    try {
      const res = await api.rotateDeviceFingerprint();
      if (res?.success) {
        setNotice(t('已切换设备指纹为：{0}，并清空受限缓存，可直接重试播放或下载', [res.profile?.label || t('新设备')]));
      } else {
        setNotice(res?.error || '切换设备指纹失败');
      }
    } catch (error) {
      setNotice(error?.message || '切换设备指纹失败');
    } finally {
      setBusy(false);
    }
  };

  const content = (
    <div className="settings-group" style={standalone ? { borderBottom: 'none', paddingBottom: 0, marginBottom: 0 } : undefined}>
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
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => runDiagnose()}>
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
        {api?.rotateDeviceFingerprint && (
          <button type="button" className="btn btn-outline" disabled={busy} onClick={runRotateFingerprint}>
            {t('切换设备指纹')}
          </button>
        )}
      </div>

      {notice && <p className="settings-hint" role="status">{t(notice)}</p>}

      {report?.checks?.length > 0 && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          {report.summary && (
            <div
              className={`proxy-test-result ${report.overall === 'ok' ? 'ok' : report.overall === 'warn' ? 'warn' : 'fail'}`}
              role="status"
              style={{ fontWeight: 600 }}
            >
              {report.overall === 'ok' ? <Check size={15} /> : <AlertCircle size={15} />}
              <span>{t(report.summary)}</span>
            </div>
          )}
          {report.checks.map((item) => (
            <div
              key={item.id}
              className={`proxy-test-result ${item.status === 'ok' ? 'ok' : item.status === 'warn' ? 'warn' : 'fail'}`}
              style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {item.status === 'ok' ? <Check size={14} /> : <AlertCircle size={14} />}
                  <span><b>{t(item.name)}</b>：{t(item.detail)}</span>
                </div>
                {item.suggestion && (
                  <div style={{ paddingLeft: 20, fontSize: 12, opacity: 0.88 }}>
                    {t('说明 / 建议：')}{t(item.suggestion)}
                  </div>
                )}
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

  if (!standalone) return content;

  return (
    <div className="settings-container">
      <div className="settings-header">
        <Activity size={22} />
        <div>
          <h2>{t('播放诊断')}</h2>
          <p className="page-description">{t('检查本地回环代理、硬解/软解状态、FFmpeg 与本地数据库，快速排查播放与下载异常。')}</p>
        </div>
      </div>
      <section className="settings-card" aria-label={t('播放诊断')}>
        {content}
      </section>
      <SourcePackSettings />
    </div>
  );
}
