// Android's native bridge validates every request and redirect against its host allowlist.
function isPublicMediaUrl(value) {
  try {
    const url = new URL(value);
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
    if (host.includes(':')) {
      const v6 = host.toLowerCase();
      return !(v6 === '::' || v6 === '::1' || v6.startsWith('::ffff:')
        || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6)
        || /^2001:db8:/.test(v6));
    }
    return host.includes('.');
  } catch {
    return false;
  }
}

module.exports = {
  isPublicMediaUrl,
  webMediaRequestOptions: () => ({}),
  warmOfficialDns: () => Promise.resolve(),
};
