import options from '../native/quality-options.json';

export const ONLINE_QUALITY_OPTIONS = Object.freeze(options);
// compat is a playback preference; providers and downloads use auto for H.264 priority.
export const DOWNLOAD_QUALITY_OPTIONS = Object.freeze(options.filter(value => value !== 'compat'));
export const normalizeOnlineQuality = value => ONLINE_QUALITY_OPTIONS.includes(value) ? value : 'auto';
export const normalizeSavedDownloadQuality = value => DOWNLOAD_QUALITY_OPTIONS.includes(value) ? value : 'auto';
export const sourceQuality = value => normalizeSavedDownloadQuality(value);
export const downloadQualityLabel = value => value === 'auto' ? '自动（兼容优先）' : value.toUpperCase();
export const onlineQualityLabel = (value, { mobile = false, compact = false, supported = true } = {}) => {
  if (value === 'auto') return compact ? '自动' : supported ? '自动（1080P优先）' : '由片源决定';
  if (value === 'compat') return compact ? mobile ? '兼容' : '老电脑' : mobile ? '兼容片源（H.264优先）' : '老电脑（H.264优先）';
  return value.toUpperCase();
};
