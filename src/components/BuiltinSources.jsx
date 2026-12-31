import { t, useLanguage } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import { Globe } from './icons';
import useMediaSources, { notifyMediaSourcesChanged } from './useMediaSources';
import { BUILTIN_MEDIA_SOURCES } from './mediaSourcesModel.mjs';

const OVERSEAS_IDS = new Set(['reelshort', 'dramabox']);
const OVERSEAS_LOGIN_IDS = new Set(['reelshort', 'dramabox']);

export default function BuiltinSources() {
  useLanguage();
  const { sources, loading, error: loadError } = useMediaSources();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [authStatus, setAuthStatus] = useState({});
  const [authBusy, setAuthBusy] = useState('');
  const [authNotice, setAuthNotice] = useState('');
  const pending = useRef(false);
  const isDesktop = !['android', 'ios'].includes(window.electronAPI?.platform);

  useEffect(() => {
    if (!isDesktop || !window.electronAPI?.getSiteAuthStatus) return undefined;
    let active = true;
    window.electronAPI.getSiteAuthStatus().then(res => {
      if (active && res?.success && res.sites) setAuthStatus(res.sites);
    }).catch(() => {});
    const unsubscribe = window.electronAPI.onSiteAuthUpdated?.(status => {
      if (!active || !status?.siteId) return;
      setAuthStatus(prev => ({ ...prev, [status.siteId]: status }));
    });
    return () => { active = false; unsubscribe?.(); };
  }, [isDesktop]);

  const toggle = async (id, enabled) => {
    if (pending.current) return;
    pending.current = true; setSaving(true); setError('');
    try {
      const result = await window.electronAPI.setBuiltinSourceEnabled(id, enabled);
      if (!result?.success) throw new Error(result?.error || '来源开关未保存，请重试');
    } catch (cause) { setError(cause.message || '来源开关未保存，请重试'); }
    finally { pending.current = false; setSaving(false); }
  };

  const openLogin = async (id) => {
    if (!window.electronAPI?.openSiteAuthLogin || authBusy) return;
    setAuthBusy(id); setError(''); setAuthNotice('');
    try {
      const res = await window.electronAPI.openSiteAuthLogin(id);
      if (!res?.success) throw new Error(res?.error || '打开官网登录窗口失败');
      setAuthNotice('已打开官网登录窗口，请按正常流程登录；登录完成后关闭窗口即可生效。');
    } catch (cause) { setError(cause.message || '打开官网登录窗口失败'); }
    finally { setAuthBusy(''); }
  };

  const logoutSite = async (id) => {
    if (!window.electronAPI?.logoutSiteAuth || authBusy) return;
    setAuthBusy(id); setError(''); setAuthNotice('');
    try {
      const res = await window.electronAPI.logoutSiteAuth(id);
      if (!res?.success) throw new Error(res?.error || '清除登录状态失败');
      setAuthStatus(prev => ({ ...prev, [id]: { siteId: id, signedIn: false, hasSessionData: false } }));
      setAuthNotice('已清除本机保存的官网登录状态。');
    } catch (cause) { setError(cause.message || '清除登录状态失败'); }
    finally { setAuthBusy(''); }
  };

  const visibleSources = BUILTIN_MEDIA_SOURCES.filter(item => !OVERSEAS_IDS.has(item.id) || isDesktop);

  return <section className="settings-card builtin-sources" aria-labelledby="builtin-sources-title">
    <div className="custom-sources-heading"><Globe size={18} /><h3 id="builtin-sources-title">{t("内置来源")}</h3></div>
    <p className="settings-hint" id="builtin-sources-hint">{t("立即生效并自动保存。关闭后，全局搜索、发现片单、热播推荐和摇一摇不再使用该来源。红果固定开启。")}</p>
    {visibleSources.map(({ id, label }) => {
      const enabled = id === 'hongguo' || sources.some(source => source.id === id);
      const supportsAuth = isDesktop && OVERSEAS_LOGIN_IDS.has(id) && Boolean(window.electronAPI?.openSiteAuthLogin);
      const signedIn = authStatus[id]?.signedIn === true;
      const hasSessionData = authStatus[id]?.hasSessionData === true;
      const busyHere = authBusy === id;
      return <div className="builtin-source-entry" key={id}>
        <label className="builtin-source-row">
          <span>{t(label)}<em>{t(id === 'hongguo' ? '默认来源，固定开启' : enabled ? '已开启' : '已关闭')}</em></span>
          <input type="checkbox" role="switch" aria-label={t('{0}来源', [t(label).replace('短剧', '')])} aria-describedby="builtin-sources-hint" checked={enabled} disabled={id === 'hongguo' || loading || saving || !!loadError} onChange={event => toggle(id, event.target.checked)} />
        </label>
        {supportsAuth && enabled && <div className="builtin-source-auth-block">
          <div className="builtin-source-auth">
            <span className="builtin-source-auth-status">
              {t(signedIn
                ? '已保存官网登录态（仅本机隔离保存，可按本人账号权限观看）'
                : hasSessionData
                  ? '本机已保留官网会话数据（如已登录但未识别，可重新打开官网或点击右侧清除）'
                  : '未登录官网账号（当前仅提供官网公开免费集）')}
            </span>
            <span className="builtin-source-auth-actions">
              <button type="button" className="btn btn-outline btn-sm" disabled={!!authBusy} onClick={() => openLogin(id)}>
                {t(busyHere ? '打开中…' : signedIn ? '打开官网 / 切换账号' : '登录官网账号')}
              </button>
              {(signedIn || hasSessionData) && <button type="button" className="btn btn-outline btn-sm" disabled={!!authBusy} onClick={() => logoutSite(id)}>
                {t('退出并清除')}
              </button>}
            </span>
          </div>
          <div className="builtin-source-risk" role="note">
            <strong>{t("账号安全与防封号风险提示")}</strong>
            <p>
              {t("登录个人会员账号仅用于在本地正常观看您本人已开通会员/已解锁的正版视频，登录信息仅保存在本机隔离会话中，软件不接触密码也不破解付费墙。")}
              <span className="builtin-source-risk-emphasis">{t("请勿使用会员账号拼命下载、批量抓取或高频连续请求付费视频，此类行为极易触发平台风控导致封号，请勿滥用，相关账号风险需自行承担。")}</span>
            </p>
          </div>
        </div>}
      </div>;
    })}
    {isDesktop && <p className="settings-hint">{t("海外来源默认关闭，访问时会自动跟随系统代理或软件自定义代理。DramaBox 已验证真实搜索、分集和免费整集；ReelShort 仍为实验来源。")}</p>}
    {authNotice && <p className="settings-hint" role="status">{t(authNotice)}</p>}
    {saving && <p className="settings-hint" role="status">{t("正在保存…")}</p>}
    {(error || loadError) && <p className="appearance-error" role="alert">{t(error || loadError)}</p>}
    {loadError && <button type="button" className="btn btn-outline btn-sm" disabled={loading} onClick={notifyMediaSourcesChanged}>{t("重新读取来源")}</button>}
  </section>;
}
