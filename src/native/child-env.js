const path = require('node:path');

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];

function stripAppImageLibraryPaths(copy, executable) {
  const appDir = typeof copy.APPDIR === 'string' && copy.APPDIR ? path.resolve(copy.APPDIR) : '';
  if (!appDir || !executable) return;
  const resolved = path.resolve(String(executable));
  if (resolved === appDir || resolved.startsWith(`${appDir}${path.sep}`)) return;
  for (const key of ['LD_LIBRARY_PATH', 'LD_PRELOAD']) {
    const raw = copy[key];
    if (typeof raw !== 'string' || !raw) continue;
    const filtered = raw.split(path.delimiter).filter(entry => {
      if (!entry) return false;
      const item = path.resolve(entry);
      return item !== appDir && !item.startsWith(`${appDir}${path.sep}`);
    });
    if (filtered.length) copy[key] = filtered.join(path.delimiter);
    else delete copy[key];
  }
}

function localMediaEnv(env = process.env, executable = '') {
  const copy = { ...env };
  for (const key of PROXY_ENV_KEYS) delete copy[key];
  if (process.platform === 'linux') stripAppImageLibraryPaths(copy, executable);
  return copy;
}

module.exports = { localMediaEnv };
