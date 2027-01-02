const RELEASES_URL = 'https://github.com/jackotom/hongguo-drama/releases';
const DOWNLOAD_PAGE_URL = 'https://jaoktom.cv/';
const R2_MIRROR_ORIGIN = 'https://pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev';
const R2_MIRROR_HOST = 'pub-92abf9eeec714f3ba82e72b12f1d1bad.r2.dev';
const R2_LATEST_MANIFEST_URL = `${R2_MIRROR_ORIGIN}/latest.json`;

function versionParts(value) {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(value || '').trim());
  if (!match) return null;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function sameReleaseVersion(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  return Boolean(a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
}

function normalizeReleaseVersion(value) {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(value || '').trim());
  if (!match) return '';
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
  if (!parts.every(Number.isSafeInteger)) return '';
  return match[3] !== undefined ? `${parts[0]}.${parts[1]}.${parts[2]}` : `${parts[0]}.${parts[1]}`;
}

function r2ReleaseTag(version) {
  const normalized = normalizeReleaseVersion(version);
  return normalized ? `v${normalized}` : '';
}

function r2ReleaseBaseUrl(version) {
  const tag = r2ReleaseTag(version);
  return tag ? `${R2_MIRROR_ORIGIN}/${tag}/` : '';
}

function extractDownloadPageVersion(html) {
  const match = /\bvar\s+VERSION\s*=\s*'(\d+\.\d+(?:\.\d+)?)'\s*;/.exec(String(html || ''));
  if (!match) return null;
  const normalized = normalizeReleaseVersion(match[1]);
  if (!normalized) return null;
  return { tag_name: `v${normalized}` };
}

function availableRelease(data, currentVersion) {
  if (!data || data.draft || data.prerelease) return null;
  const next = versionParts(data.tag_name), current = versionParts(currentVersion);
  if (!next || !current) return null;
  const difference = next.findIndex((part, i) => part !== current[i]);
  if (difference < 0 || next[difference] < current[difference]) return null;
  return {
    version: normalizeReleaseVersion(data.tag_name),
    // Never open a remote-provided URL; only this project's release page.
    url: `${RELEASES_URL}/tag/${encodeURIComponent(data.tag_name)}`,
  };
}

module.exports = {
  availableRelease,
  sameReleaseVersion,
  normalizeReleaseVersion,
  r2ReleaseTag,
  r2ReleaseBaseUrl,
  extractDownloadPageVersion,
  RELEASES_URL,
  DOWNLOAD_PAGE_URL,
  R2_MIRROR_ORIGIN,
  R2_MIRROR_HOST,
  R2_LATEST_MANIFEST_URL,
};
