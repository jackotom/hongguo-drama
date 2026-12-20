const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { availableRelease } = require('./app-update');

const RELEASE_API_BASE = 'https://api.github.com/repos/jackotom/hongguo-drama/releases/tags';
const RELEASE_LATEST_API = 'https://api.github.com/repos/jackotom/hongguo-drama/releases/latest';
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function assertAllowedRedirect(options) {
  const protocol = String(options?.protocol || '').toLowerCase();
  const host = String(options?.hostname || options?.host || '').replace(/:\d+$/, '').toLowerCase();
  if (protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(host)) {
    throw safeError('更新下载地址跳转到不受信任域名，已取消下载。');
  }
}

function safeError(userMessage) {
  const err = new Error(userMessage);
  err.userMessage = userMessage;
  return err;
}

function resolvePortableExePath({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return '';
  const raw = String(env?.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (!raw || raw.includes('\0')) return '';
  if (!/\.exe$/i.test(raw)) return '';
  return path.win32.resolve(raw);
}

function isAllowedDownloadUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host !== 'api.github.com' && ALLOWED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

function selectPortableAsset(assets = []) {
  if (!Array.isArray(assets)) return { exeAsset: null, checksumAsset: null };
  const candidates = assets.filter((asset) => {
    const name = String(asset?.name || '');
    if (!/\.exe$/i.test(name)) return false;
    if (/setup|installer|blockmap/i.test(name)) return false;
    return isAllowedDownloadUrl(asset?.browser_download_url);
  });
  const exeAsset = candidates.find((asset) => /(便携版|portable)/i.test(String(asset?.name || '')))
    || candidates.find((asset) => /-win-x64\.exe$/i.test(String(asset?.name || '')))
    || null;
  const checksumAsset = assets.find((asset) => {
    const name = String(asset?.name || '');
    return /^(?:SHA256SUMS|WINDOWS-SHA256SUMS)\.txt$/i.test(name)
      && isAllowedDownloadUrl(asset?.browser_download_url);
  }) || null;
  return { exeAsset, checksumAsset };
}

function parseSha256ForAsset(text, assetName) {
  const target = path.basename(String(assetName || '')).toLowerCase();
  if (!target) return '';
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const candidate = path.basename(match[2].trim().replace(/\\/g, '/')).toLowerCase();
    if (candidate === target) return match[1].toLowerCase();
  }
  return '';
}

function hasPeHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(2);
    const bytes = fs.readSync(fd, header, 0, 2, 0);
    return bytes === 2 && header[0] === 0x4d && header[1] === 0x5a;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function buildWindowsReplaceScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$oldPid = [int]$env:HG_OLD_PID',
    '$target = $env:HG_TARGET_EXE',
    '$staged = $env:HG_STAGED_EXE',
    '$backup = $env:HG_BACKUP_EXE',
    '$relaunch = $env:HG_RELAUNCH',
    '$scriptSelf = $MyInvocation.MyCommand.Path',
    '$targetDir = Split-Path -Parent $target',
    'try {',
    '  for ($i = 0; $i -lt 150; $i++) {',
    '    if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { exit 1 }',
    '  if (-not (Test-Path -LiteralPath $staged)) { exit 1 }',
    '  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }',
    '  $movedOriginal = $false',
    '  try {',
    '    if (Test-Path -LiteralPath $target) {',
    '      $backupOk = $false',
    '      for ($r = 0; $r -lt 40; $r++) {',
    '        try {',
    '          Move-Item -LiteralPath $target -Destination $backup -Force',
    '          $backupOk = $true',
    '          break',
    '        } catch {',
    '          Start-Sleep -Milliseconds 250',
    '        }',
    '      }',
    '      if (-not $backupOk) { throw "Failed to move original portable exe" }',
    '      $movedOriginal = $true',
    '    }',
    '    $replaceOk = $false',
    '    for ($r = 0; $r -lt 12; $r++) {',
    '      try {',
    '        Move-Item -LiteralPath $staged -Destination $target -Force',
    '        $replaceOk = $true',
    '        break',
    '      } catch {',
    '        Start-Sleep -Milliseconds 250',
    '      }',
    '    }',
    '    if (-not $replaceOk) { throw "Failed to place new portable exe" }',
    '  } catch {',
    '    if ($movedOriginal -and (Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $target)) {',
    '      try { Move-Item -LiteralPath $backup -Destination $target -Force } catch {}',
    '    }',
    '    exit 1',
    '  }',
    '  if (Test-Path -LiteralPath $backup) {',
    '    for ($r = 0; $r -lt 8; $r++) {',
    '      try {',
    '        Remove-Item -LiteralPath $backup -Force -ErrorAction Stop',
    '        break',
    '      } catch {',
    '        Start-Sleep -Milliseconds 200',
    '      }',
    '    }',
    '  }',
    "  if ($relaunch -eq '1') {",
    '    Remove-Item Env:PORTABLE_EXECUTABLE_FILE -ErrorAction SilentlyContinue',
    '    Remove-Item Env:PORTABLE_EXECUTABLE_DIR -ErrorAction SilentlyContinue',
    '    Remove-Item Env:PORTABLE_EXECUTABLE_APP_FILENAME -ErrorAction SilentlyContinue',
    '    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '    Start-Sleep -Milliseconds 300',
    '    try {',
    '      Start-Process -FilePath $target -WorkingDirectory $targetDir',
    '    } catch {',
    '      try { Start-Process -FilePath "cmd.exe" -ArgumentList @("/c", "start", "", "/D", $targetDir, $target) -WindowStyle Hidden } catch {}',
    '    }',
    '  }',
    '} finally {',
    '  if ($scriptSelf -and (Test-Path -LiteralPath $scriptSelf)) {',
    '    Remove-Item -LiteralPath $scriptSelf -Force -ErrorAction SilentlyContinue',
    '  }',
    '}',
    '',
  ].join('\r\n');
}

function createWinPortableUpdater({
  axios,
  currentVersion,
  isEnabled,
  installBlocker,
  emit,
  env = process.env,
  pid = process.pid,
  platform = process.platform,
  quitApp = () => {},
  spawnProcess = spawn,
  relaunch = true,
  tempDir = os.tmpdir(),
} = {}) {
  let state = { supported: true, reason: '', status: 'idle', version: null, percent: 0, error: '', downloaded: false };
  let operation = null;
  let abortController = null;
  let generation = 0;
  let operationGeneration = 0;
  let stagedFile = '';
  let stagedSha256 = '';

  const getState = () => ({ ...state });
  const update = (patch) => { state = { ...state, ...patch }; emit?.(getState()); };
  const fail = (error) => ({ success: false, error, state: getState() });

  const cleanupFile = (filePath) => {
    if (!filePath) return;
    try { fs.rmSync(filePath, { force: true }); } catch {}
  };

  function cancel() {
    generation++;
    abortController?.abort();
    abortController = null;
    cleanupFile(stagedFile);
    stagedFile = '';
    stagedSha256 = '';
    update({ status: 'idle', version: null, percent: 0, error: '', downloaded: false });
    return { success: true, state: getState() };
  }

  function download(expectedVersion) {
    if (!isEnabled()) return Promise.resolve(fail('自动检测更新已关闭，请先在设置中开启。'));
    if (state.status === 'installing') return Promise.resolve(fail('正在安装更新。'));
    const targetExe = resolvePortableExePath({ platform, env });
    if (!targetExe) return Promise.resolve(fail('未检测到便携版启动路径，请前往发布页手动更新。'));
    if (operation) {
      if (operationGeneration === generation) return operation;
      const queuedGeneration = generation;
      return operation.then(() => (queuedGeneration === generation ? download(expectedVersion) : fail('更新已取消。')));
    }
    if (state.downloaded && state.version === expectedVersion && stagedFile && fs.existsSync(stagedFile)) {
      return Promise.resolve({ success: true, state: getState() });
    }

    const request = ++generation;
    operationGeneration = request;
    cleanupFile(stagedFile);
    stagedFile = '';
    stagedSha256 = '';
    const controller = new AbortController();
    abortController = controller;
    update({ status: 'checking', version: expectedVersion, percent: 0, error: '', downloaded: false });

    operation = (async () => {
      let partPath = '';
      try {
        const tag = `v${String(expectedVersion || '').replace(/^v/i, '')}`;
        const releaseReqOpts = {
          timeout: 15000,
          maxRedirects: 5,
          beforeRedirect: assertAllowedRedirect,
          signal: controller.signal,
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
        };
        let releaseRes;
        try {
          releaseRes = await axios.get(`${RELEASE_API_BASE}/${encodeURIComponent(tag)}`, releaseReqOpts);
        } catch (err) {
          if (err?.response?.status === 404 || err?.status === 404) {
            releaseRes = await axios.get(RELEASE_LATEST_API, releaseReqOpts);
          } else {
            throw err;
          }
        }
        if (request !== generation || !isEnabled()) return fail('更新已取消。');
        const release = availableRelease(releaseRes?.data, currentVersion);
        if (!release || release.version !== expectedVersion) {
          throw safeError('新版信息已变化，请重新检查更新。');
        }
        const { exeAsset, checksumAsset } = selectPortableAsset(releaseRes?.data?.assets);
        if (!exeAsset || !checksumAsset) {
          throw safeError('发布页未找到对应的 Windows 便携版或校验文件，请前往发布页手动下载。');
        }
        const checksumRes = await axios.get(checksumAsset.browser_download_url, {
          timeout: 15000,
          maxRedirects: 5,
          beforeRedirect: assertAllowedRedirect,
          responseType: 'text',
          signal: controller.signal,
          headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
        });
        if (request !== generation || !isEnabled()) return fail('更新已取消。');
        const expectedHash = parseSha256ForAsset(checksumRes?.data, exeAsset.name);
        if (!expectedHash) {
          throw safeError('未在校验清单中找到便携版摘要，已取消下载。');
        }

        const targetDir = path.dirname(targetExe);
        try {
          fs.accessSync(targetDir, fs.constants.W_OK);
        } catch {
          throw safeError('便携版所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新。');
        }
        partPath = path.join(targetDir, `.hongguo-update-${pid}-${request}.part`);
        const readyPath = path.join(targetDir, `.hongguo-update-${pid}-${request}.new.exe`);
        cleanupFile(partPath);
        cleanupFile(readyPath);

        update({ status: 'downloading', percent: 0 });
        const streamRes = await axios.get(exeAsset.browser_download_url, {
          timeout: 60000,
          maxRedirects: 5,
          beforeRedirect: assertAllowedRedirect,
          responseType: 'stream',
          signal: controller.signal,
          headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
        });
        const total = Number(streamRes?.headers?.['content-length']) || Number(exeAsset.size) || 0;
        const hash = crypto.createHash('sha256');
        let received = 0;

        await new Promise((resolve, reject) => {
          const writer = fs.createWriteStream(partPath);
          const onError = (err) => {
            writer.destroy();
            reject(err);
          };
          streamRes.data.on('data', (chunk) => {
            hash.update(chunk);
            received += chunk.length;
            if (total > 0 && request === generation && isEnabled()) {
              const percent = Math.max(0, Math.min(99, Math.floor((received / total) * 100)));
              if (percent !== state.percent) update({ percent });
            }
          });
          streamRes.data.on('error', onError);
          writer.on('error', onError);
          writer.on('finish', resolve);
          streamRes.data.pipe(writer);
        });

        if (request !== generation || !isEnabled()) {
          cleanupFile(partPath);
          return fail('更新已取消。');
        }
        const actualHash = hash.digest('hex').toLowerCase();
        if (actualHash !== expectedHash || !hasPeHeader(partPath)) {
          cleanupFile(partPath);
          throw safeError('便携版更新包校验失败，已自动清理，请重试。');
        }

        fs.renameSync(partPath, readyPath);
        partPath = '';
        stagedFile = readyPath;
        stagedSha256 = actualHash;
        update({ status: 'downloaded', percent: 100, error: '', downloaded: true });
        return { success: true, state: getState() };
      } catch (error) {
        cleanupFile(partPath);
        if (request !== generation || !isEnabled() || error?.code === 'ERR_CANCELED') {
          return fail('更新已取消。');
        }
        const message = typeof error?.userMessage === 'string' && error.userMessage
          ? error.userMessage
          : '便携版更新下载或校验失败，请检查网络或目录写入权限后重试。';
        update({ status: 'error', error: message });
        return fail(message);
      }
    })().finally(() => {
      operation = null;
      if (abortController === controller) abortController = null;
    });

    return operation;
  }

  function install() {
    if (!isEnabled() || !state.downloaded || !['downloaded', 'error'].includes(state.status)) {
      return fail('请先完成更新下载。');
    }
    const blocked = installBlocker?.();
    if (blocked) return fail(blocked);
    const targetExe = resolvePortableExePath({ platform, env });
    if (!targetExe || !stagedFile || !fs.existsSync(stagedFile) || !hasPeHeader(stagedFile)) {
      return fail('更新文件已失效，请重新下载。');
    }
    update({ status: 'installing', error: '' });
    try {
      const backupExe = `${targetExe}.old-${pid}.exe`;
      const scriptPath = path.join(tempDir, `hongguo-portable-replace-${pid}-${Date.now()}.ps1`);
      fs.writeFileSync(scriptPath, `\uFEFF${buildWindowsReplaceScript()}`, 'utf8');
      const child = spawnProcess('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', scriptPath,
      ], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...env,
          HG_OLD_PID: String(pid),
          HG_TARGET_EXE: targetExe,
          HG_STAGED_EXE: stagedFile,
          HG_BACKUP_EXE: backupExe,
          HG_RELAUNCH: relaunch ? '1' : '0',
        },
      });
      child.unref?.();
      setImmediate(() => quitApp());
      return { success: true, state: getState() };
    } catch (_) {
      update({ status: 'error', error: '无法启动便携版替换脚本，当前版本仍可使用，请重试或前往发布页手动更新。' });
      return fail(state.error);
    }
  }

  return {
    getState,
    download,
    install,
    cancel,
    _getStagedInfo: () => ({ stagedFile, stagedSha256 }),
  };
}

module.exports = {
  resolvePortableExePath,
  selectPortableAsset,
  parseSha256ForAsset,
  hasPeHeader,
  assertAllowedRedirect,
  buildWindowsReplaceScript,
  createWinPortableUpdater,
};
