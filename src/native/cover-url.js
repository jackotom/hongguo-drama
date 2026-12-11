// Normalize drama cover URLs so Chromium can decode them reliably.
// Hongguo App / openhongguo APIs often return signed fqnovelpic.com HEIC URLs
// (or expiring reading-sign URLs) that Chromium cannot decode or that expire in
// saved watch history; convert verified /novel-pic/ objects to the public JPEG variant.
function normalizeCoverUrl(value) {
  const raw = String(value || '').trim();
  const text = raw.startsWith('//') ? `https:${raw}` : raw;
  if (!/^https?:\/\//i.test(text)) return '';
  try {
    const url = new URL(text);
    const isHeic = /\.heic$/i.test(url.pathname);
    const isKnownHost = /(^|\.)(fqnovelpic\.com|byteimg\.com)$/i.test(url.hostname);
    const isNovelPic = isKnownHost && url.pathname.startsWith('/novel-pic/') && url.pathname.includes('~');
    const isSignedReadingHost = /-reading-sign\.fqnovelpic\.com$/i.test(url.hostname);
    if (isNovelPic && (isHeic || isSignedReadingHost)) {
      return `https://p3-novel.byteimg.com${url.pathname.split('~', 1)[0]}~tplv-shrink:640:0.image`;
    }
    if (isHeic) return '';
    return text;
  } catch (_) {
    return /\.heic(?:\?|$)/i.test(text) ? '' : text;
  }
}

module.exports = { normalizeCoverUrl };
