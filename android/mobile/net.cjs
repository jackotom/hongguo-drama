const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function isIPv4(input) {
  return typeof input === 'string' && IPV4_RE.test(input);
}

function isIPv6(input) {
  if (typeof input !== 'string' || !input.includes(':')) return false;
  const clean = input.split('%')[0];
  if (!clean || /[^0-9a-fA-F:.]/.test(clean)) return false;
  const parts = clean.split('::');
  if (parts.length > 2) return false;
  const parseSide = (side, allowV4) => {
    if (!side) return 0;
    const tokens = side.split(':');
    let count = 0;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return -1;
      if (allowV4 && i === tokens.length - 1 && tok.includes('.')) {
        if (!isIPv4(tok)) return -1;
        count += 2;
      } else if (/^[0-9a-fA-F]{1,4}$/.test(tok)) {
        count += 1;
      } else {
        return -1;
      }
    }
    return count;
  };
  if (parts.length === 1) return parseSide(parts[0], true) === 8;
  const left = parseSide(parts[0], false);
  const right = parseSide(parts[1], true);
  return left >= 0 && right >= 0 && left + right < 8;
}

function isIP(input) {
  if (isIPv4(input)) return 4;
  if (isIPv6(input)) return 6;
  return 0;
}

module.exports = { isIP, isIPv4, isIPv6 };
