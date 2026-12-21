// Normalize drama cover URLs so Chromium can decode them reliably.
// Hongguo App / openhongguo APIs often return signed fqnovelpic.com HEIC URLs
// (or expiring reading-sign URLs) that Chromium cannot decode or that expire in
// saved watch history; convert verified /novel-pic/ objects to the public JPEG variant.
function isPublicImageUrl(url) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost')
    || /(^|\.)(local|internal|lan|home)$/.test(host)) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const [a, b, c] = host.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31
      || a === 192 && b === 168 || a === 192 && b === 0 && (c === 0 || c === 2)
      || a === 100 && b >= 64 && b <= 127
      || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)
      || a === 203 && b === 0 && c === 113);
  }
  if (host.includes(':')) return false;
  return host.includes('.');
}

function normalizeCoverUrl(value) {
  const raw = String(value || '').trim();
  const text = raw.startsWith('//') ? `https:${raw}` : raw;
  if (!/^https?:\/\//i.test(text)) return '';
  try {
    const url = new URL(text);
    url.username = '';
    url.password = '';
    const safe = url.href;
    if (!isPublicImageUrl(url)) return '';
    const isHeic = /\.heic$/i.test(url.pathname);
    const isKnownHost = /(^|\.)(fqnovelpic\.com|byteimg\.com)$/i.test(url.hostname);
    const isNovelPic = isKnownHost && url.pathname.startsWith('/novel-pic/') && url.pathname.includes('~');
    const isSignedReadingHost = /-reading-sign\.fqnovelpic\.com$/i.test(url.hostname);
    if (isNovelPic && (isHeic || isSignedReadingHost)) {
      return `https://p3-novel.byteimg.com${url.pathname.split('~', 1)[0]}~tplv-shrink:640:0.image`;
    }
    if (isHeic) return '';
    return safe;
  } catch (_) {
    return '';
  }
}

module.exports = { normalizeCoverUrl };
