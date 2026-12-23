const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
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

function assertAllowedRedirectUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw safeError('更新下载地址跳转到不受信任域名，已取消下载。');
  }
  assertAllowedRedirect({ protocol: parsed.protocol, hostname: parsed.hostname });
  return parsed.toString();
}

function classifyPortableError(error) {
  if (typeof error?.userMessage === 'string' && error.userMessage) return error.userMessage;
  const code = String(error?.code || error?.cause?.code || '').toUpperCase();
  const msg = String(error?.message || '');
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) {
    return '便携版所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新。';
  }
  if (['ECONNABORTED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
    || /timeout|timed out|ERR_TIMED_OUT/i.test(msg)) {
    return '便携版更新下载超时，请检查网络或代理设置后重试。';
  }
  if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)
    || /ERR_PROXY|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TUNNEL|fetch failed/i.test(msg)) {
    return '便携版更新连接失败，请检查网络或代理设置后重试。';
  }
  return '便携版更新下载或校验失败，请检查网络或目录写入权限后重试。';
}

async function fetchWithRedirects(sessionFetch, initialUrl, {
  headers = {},
  signal,
  timeoutMs = 15000,
  maxRedirects = 5,
} = {}) {
  let currentUrl = assertAllowedRedirectUrl(initialUrl);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const hopController = new AbortController();
    let timedOut = false;
    const onAbort = () => hopController.abort();
    if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      hopController.abort();
    }, timeoutMs);
    timer.unref?.();
    let res;
    try {
      // Electron session.fetch throws "Redirect was cancelled" on 302 when redirect is 'manual'.
      res = await sessionFetch(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: hopController.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
      if (timedOut) throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT', cause: err });
      throw err;
    }
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.('location');
      try { await res.body?.cancel?.(); } catch {}
      if (!location) throw new Error(`HTTP ${res.status} without location`);
      if (hop >= maxRedirects) throw safeError('更新下载地址跳转次数过多，已取消下载。');
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertAllowedRedirectUrl(nextUrl);
      continue;
    }
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch {}
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    if (res.url) {
      try {
        assertAllowedRedirectUrl(res.url);
      } catch (err) {
        try { await res.body?.cancel?.(); } catch {}
        throw err;
      }
    }
    return res;
  }
  throw safeError('更新下载地址跳转次数过多，已取消下载。');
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

function resolveWindowsPowerShell(env = process.env) {
  const root = String(env?.SystemRoot || env?.WINDIR || '').trim();
  if (root) {
    const full = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      if (fs.existsSync(full)) return full;
    } catch {}
  }
  return 'powershell.exe';
}

function resolveWindowsCmd(env = process.env) {
  const comSpec = String(env?.ComSpec || env?.COMSPEC || '').trim();
  if (comSpec) {
    try {
      if (fs.existsSync(comSpec)) return comSpec;
    } catch {}
  }
  const root = String(env?.SystemRoot || env?.WINDIR || '').trim();
  if (root) {
    const full = path.win32.join(root, 'System32', 'cmd.exe');
    try {
      if (fs.existsSync(full)) return full;
    } catch {}
  }
  return 'cmd.exe';
}

function buildWindowsReplaceScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$oldPid = [int]$env:HG_OLD_PID',
    '$parentPid = 0',
    'if ($env:HG_PARENT_PID -match "^\\d+$") { $parentPid = [int]$env:HG_PARENT_PID }',
    '$target = $env:HG_TARGET_EXE',
    '$staged = $env:HG_STAGED_EXE',
    '$backup = $env:HG_BACKUP_EXE',
    '$relaunch = $env:HG_RELAUNCH',
    '$scriptSelf = $MyInvocation.MyCommand.Path',
    '$targetDir = Split-Path -Parent $target',
    '$targetNorm = if ($target) { $target.ToLowerInvariant() } else { "" }',
    'try {',
    '  for ($i = 0; $i -lt 300; $i++) {',
    '    if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { exit 1 }',
    '  if ($parentPid -gt 0 -and $parentPid -ne $oldPid) {',
    '    for ($i = 0; $i -lt 300; $i++) {',
    '      $p = Get-Process -Id $parentPid -ErrorAction SilentlyContinue',
    '      if (-not $p) { break }',
    '      $pPath = ""',
    '      try { $pPath = $p.Path } catch {}',
    '      if ($pPath -and $targetNorm -and $pPath.ToLowerInvariant() -ne $targetNorm) { break }',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if ($targetNorm) {',
    '    for ($i = 0; $i -lt 300; $i++) {',
    '      $holding = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '        try { $_.Path -and $_.Path.ToLowerInvariant() -eq $targetNorm } catch { $false }',
    '      })',
    '      if ($holding.Count -eq 0) { break }',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if (-not (Test-Path -LiteralPath $staged)) { exit 1 }',
    '  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }',
    '  $movedOriginal = $false',
    '  try {',
    '    if (Test-Path -LiteralPath $target) {',
    '      $backupOk = $false',
    '      for ($r = 0; $r -lt 180; $r++) {',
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
    '    for ($r = 0; $r -lt 180; $r++) {',
    '      try {',
    '        Move-Item -LiteralPath $staged -Destination $target -Force',
    '        $replaceOk = $true',
    '        break',
    '      } catch {',
    '        try {',
    '          Copy-Item -LiteralPath $staged -Destination $target -Force',
    '          Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue',
    '          $replaceOk = $true',
    '          break',
    '        } catch {',
    '          Start-Sleep -Milliseconds 250',
    '        }',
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
    '    for ($r = 0; $r -lt 10; $r++) {',
    '      try {',
    '        Remove-Item -LiteralPath $backup -Force -ErrorAction Stop',
    '        break',
    '      } catch {',
    '        Start-Sleep -Milliseconds 250',
    '      }',
    '    }',
    '  }',
    "  if ($relaunch -eq '1') {",
    '    Remove-Item Env:PORTABLE_EXECUTABLE_FILE -ErrorAction SilentlyContinue',
    '    Remove-Item Env:PORTABLE_EXECUTABLE_DIR -ErrorAction SilentlyContinue',
    '    Remove-Item Env:PORTABLE_EXECUTABLE_APP_FILENAME -ErrorAction SilentlyContinue',
    '    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    '    Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_OLD_PID -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_PARENT_PID -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_TARGET_EXE -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_TARGET_DIR -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_STAGED_EXE -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_BACKUP_EXE -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_RELAUNCH -ErrorAction SilentlyContinue',
    '    Start-Sleep -Milliseconds 500',
    '    try {',
    '      Start-Process -FilePath $target -WorkingDirectory $targetDir',
    '    } catch {',
    '      try {',
    '        Start-Process -FilePath "explorer.exe" -ArgumentList @($target)',
    '      } catch {',
    '        try { Start-Process -FilePath "cmd.exe" -ArgumentList @("/c", "start", "", "/D", $targetDir, $target) -WindowStyle Hidden } catch {}',
    '      }',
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

function buildWindowsReplaceCmdScript() {
  return [
    '@echo off',
    'setlocal EnableExtensions',
    'set /a WAIT_COUNT=0',
    ':wait_old',
    'tasklist /FI "PID eq %HG_OLD_PID%" 2>nul | find "%HG_OLD_PID%" >nul',
    'if not errorlevel 1 (',
    '  set /a WAIT_COUNT+=1',
    '  if %WAIT_COUNT% GEQ 60 goto cleanup',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait_old',
    ')',
    'if not defined HG_PARENT_PID goto wait_done',
    'if "%HG_PARENT_PID%"=="0" goto wait_done',
    'if "%HG_PARENT_PID%"=="%HG_OLD_PID%" goto wait_done',
    'set /a WAIT_PARENT=0',
    ':wait_parent',
    'tasklist /FI "PID eq %HG_PARENT_PID%" 2>nul | find "%HG_PARENT_PID%" >nul',
    'if not errorlevel 1 (',
    '  set /a WAIT_PARENT+=1',
    '  if %WAIT_PARENT% GEQ 45 goto wait_done',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait_parent',
    ')',
    ':wait_done',
    'if not exist "%HG_STAGED_EXE%" goto cleanup',
    'if exist "%HG_BACKUP_EXE%" del /f /q "%HG_BACKUP_EXE%" >nul 2>nul',
    'set MOVED_OLD=0',
    'if not exist "%HG_TARGET_EXE%" goto move_new',
    'set /a TRY_OLD=0',
    ':move_old',
    'move /y "%HG_TARGET_EXE%" "%HG_BACKUP_EXE%" >nul 2>nul',
    'if not errorlevel 1 (',
    '  set MOVED_OLD=1',
    '  goto move_new',
    ')',
    'set /a TRY_OLD+=1',
    'if %TRY_OLD% GEQ 45 goto cleanup',
    'ping -n 2 127.0.0.1 >nul',
    'goto move_old',
    ':move_new',
    'set /a TRY_NEW=0',
    ':move_new_loop',
    'move /y "%HG_STAGED_EXE%" "%HG_TARGET_EXE%" >nul 2>nul',
    'if not errorlevel 1 goto replaced',
    'copy /y "%HG_STAGED_EXE%" "%HG_TARGET_EXE%" >nul 2>nul',
    'if not errorlevel 1 (',
    '  del /f /q "%HG_STAGED_EXE%" >nul 2>nul',
    '  goto replaced',
    ')',
    'set /a TRY_NEW+=1',
    'if %TRY_NEW% GEQ 45 goto rollback',
    'ping -n 2 127.0.0.1 >nul',
    'goto move_new_loop',
    ':rollback',
    'if "%MOVED_OLD%"=="1" if exist "%HG_BACKUP_EXE%" if not exist "%HG_TARGET_EXE%" move /y "%HG_BACKUP_EXE%" "%HG_TARGET_EXE%" >nul 2>nul',
    'goto cleanup',
    ':replaced',
    'if exist "%HG_BACKUP_EXE%" del /f /q "%HG_BACKUP_EXE%" >nul 2>nul',
    'if not "%HG_RELAUNCH%"=="1" goto cleanup',
    'set "PORTABLE_EXECUTABLE_FILE="',
    'set "PORTABLE_EXECUTABLE_DIR="',
    'set "PORTABLE_EXECUTABLE_APP_FILENAME="',
    'set "ELECTRON_RUN_AS_NODE="',
    'set "NODE_OPTIONS="',
    'ping -n 2 127.0.0.1 >nul',
    'start "" /D "%HG_TARGET_DIR%" "%HG_TARGET_EXE%"',
    ':cleanup',
    'del /f /q "%~f0" >nul 2>nul',
    '',
  ].join('\r\n');
}

function createWinPortableUpdater({
  axios,
  sessionFetch = null,
  currentVersion,
  isEnabled,
  installBlocker,
  emit,
  env = process.env,
  pid = process.pid,
  ppid = process.ppid,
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
        const resolveSessionFetch = () => (typeof sessionFetch === 'function' ? sessionFetch : null);
        const activeFetch = resolveSessionFetch();
        const tag = `v${String(expectedVersion || '').replace(/^v/i, '')}`;
        const releaseHeaders = { Accept: 'application/vnd.github+json', 'User-Agent': 'Hongguo-Drama-Portable-Updater' };
        let releaseData;
        if (activeFetch) {
          let releaseRes;
          try {
            releaseRes = await fetchWithRedirects(activeFetch, `${RELEASE_API_BASE}/${encodeURIComponent(tag)}`, {
              headers: releaseHeaders,
              signal: controller.signal,
              timeoutMs: 15000,
            });
          } catch (err) {
            if (err?.status === 404) {
              releaseRes = await fetchWithRedirects(activeFetch, RELEASE_LATEST_API, {
                headers: releaseHeaders,
                signal: controller.signal,
                timeoutMs: 15000,
              });
            } else {
              throw err;
            }
          }
          releaseData = JSON.parse(await releaseRes.text());
        } else {
          const releaseReqOpts = {
            timeout: 15000,
            maxRedirects: 5,
            beforeRedirect: assertAllowedRedirect,
            signal: controller.signal,
            headers: releaseHeaders,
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
          releaseData = releaseRes?.data;
        }
        if (request !== generation || !isEnabled()) return fail('更新已取消。');
        const release = availableRelease(releaseData, currentVersion);
        if (!release || release.version !== expectedVersion) {
          throw safeError('新版信息已变化，请重新检查更新。');
        }
        const { exeAsset, checksumAsset } = selectPortableAsset(releaseData?.assets);
        if (!exeAsset || !checksumAsset) {
          throw safeError('发布页未找到对应的 Windows 便携版或校验文件，请前往发布页手动下载。');
        }
        let checksumText = '';
        if (activeFetch) {
          const checksumRes = await fetchWithRedirects(activeFetch, checksumAsset.browser_download_url, {
            headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
            signal: controller.signal,
            timeoutMs: 15000,
          });
          checksumText = await checksumRes.text();
        } else {
          const checksumRes = await axios.get(checksumAsset.browser_download_url, {
            timeout: 15000,
            maxRedirects: 5,
            beforeRedirect: assertAllowedRedirect,
            responseType: 'text',
            signal: controller.signal,
            headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
          });
          checksumText = checksumRes?.data;
        }
        if (request !== generation || !isEnabled()) return fail('更新已取消。');
        const expectedHash = parseSha256ForAsset(checksumText, exeAsset.name);
        if (!expectedHash) {
          throw safeError('未在校验清单中找到便携版摘要，已取消下载。');
        }

        const targetDir = path.dirname(targetExe);
        try {
          fs.accessSync(targetDir, fs.constants.W_OK);
        } catch {
          throw safeError('便携版所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新。');
        }
        try {
          for (const name of fs.readdirSync(targetDir)) {
            if (/^\.hongguo-update-\d+-\d+\.(?:part|new\.exe)$/i.test(name)) {
              cleanupFile(path.join(targetDir, name));
            }
          }
        } catch {}
        partPath = path.join(targetDir, `.hongguo-update-${pid}-${request}.part`);
        const readyPath = path.join(targetDir, `.hongguo-update-${pid}-${request}.new.exe`);
        cleanupFile(partPath);
        cleanupFile(readyPath);

        update({ status: 'downloading', percent: 0 });
        const hash = crypto.createHash('sha256');
        let received = 0;

        if (activeFetch) {
          const downloadRes = await fetchWithRedirects(activeFetch, exeAsset.browser_download_url, {
            headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
            signal: controller.signal,
            timeoutMs: 30000,
          });
          const total = Number(downloadRes.headers?.get?.('content-length')) || Number(exeAsset.size) || 0;
          const writer = fs.createWriteStream(partPath);
          const writerDone = new Promise((resolve, reject) => {
            writer.on('error', reject);
            writer.on('finish', resolve);
          });
          const reader = downloadRes.body?.getReader?.();
          if (!reader) {
            writer.destroy();
            throw new Error('Empty response body');
          }
          let idleTimer = null;
          let timedOut = false;
          const resetIdle = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
              timedOut = true;
              reader.cancel().catch(() => {});
            }, 60000);
            idleTimer.unref?.();
          };
          try {
            resetIdle();
            while (true) {
              if (controller.signal.aborted) throw Object.assign(new Error('更新已取消'), { code: 'ERR_CANCELED' });
              const { done, value } = await reader.read();
              if (timedOut) throw Object.assign(new Error('Download timed out'), { code: 'ETIMEDOUT' });
              if (done) break;
              resetIdle();
              const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
              hash.update(buf);
              received += buf.length;
              if (!writer.write(buf)) await once(writer, 'drain');
              if (total > 0 && request === generation && isEnabled()) {
                const percent = Math.max(0, Math.min(99, Math.floor((received / total) * 100)));
                if (percent !== state.percent) update({ percent });
              }
            }
            writer.end();
            await writerDone;
          } catch (err) {
            writer.destroy();
            try { await reader.cancel(); } catch {}
            writerDone.catch(() => {});
            throw err;
          } finally {
            clearTimeout(idleTimer);
          }
        } else {
          const streamRes = await axios.get(exeAsset.browser_download_url, {
            timeout: 60000,
            maxRedirects: 5,
            beforeRedirect: assertAllowedRedirect,
            responseType: 'stream',
            signal: controller.signal,
            headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
          });
          const total = Number(streamRes?.headers?.['content-length']) || Number(exeAsset.size) || 0;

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
        }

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
        const message = classifyPortableError(error);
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
      const targetDir = path.dirname(targetExe);
      const stamp = Date.now();
      const scriptPath = path.join(tempDir, `hongguo-portable-replace-${pid}-${stamp}.ps1`);
      fs.writeFileSync(scriptPath, `\uFEFF${buildWindowsReplaceScript()}`, 'utf8');
      const helperEnv = {
        ...env,
        HG_OLD_PID: String(pid),
        HG_PARENT_PID: Number.isInteger(ppid) && ppid > 0 && ppid !== pid ? String(ppid) : '',
        HG_TARGET_EXE: targetExe,
        HG_TARGET_DIR: targetDir,
        HG_STAGED_EXE: stagedFile,
        HG_BACKUP_EXE: backupExe,
        HG_RELAUNCH: relaunch ? '1' : '0',
      };
      const spawnOpts = {
        cwd: tempDir,
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        env: helperEnv,
      };
      let quitScheduled = false;
      const scheduleQuit = () => {
        if (quitScheduled) return;
        quitScheduled = true;
        setImmediate(() => quitApp());
      };
      const spawnCmdFallback = () => {
        cleanupFile(scriptPath);
        const cmdScriptPath = path.join(tempDir, `hongguo-portable-replace-${pid}-${stamp}.cmd`);
        try {
          fs.writeFileSync(cmdScriptPath, buildWindowsReplaceCmdScript(), 'ascii');
          const fallbackChild = spawnProcess(resolveWindowsCmd(env), ['/d', '/c', cmdScriptPath], spawnOpts);
          if (typeof fallbackChild?.once === 'function') {
            let fallbackSettled = false;
            const fallbackTimer = setTimeout(() => {
              if (!fallbackSettled) {
                fallbackSettled = true;
                scheduleQuit();
              }
            }, 150);
            fallbackTimer.unref?.();
            fallbackChild.once('spawn', () => {
              clearTimeout(fallbackTimer);
              if (!fallbackSettled) {
                fallbackSettled = true;
                scheduleQuit();
              }
            });
            fallbackChild.once('error', () => {
              clearTimeout(fallbackTimer);
              if (!fallbackSettled) {
                fallbackSettled = true;
                cleanupFile(cmdScriptPath);
                update({ status: 'error', error: '无法启动便携版替换脚本，当前版本仍可使用，请重试或前往发布页手动更新。' });
              }
            });
          } else {
            scheduleQuit();
          }
          fallbackChild?.unref?.();
        } catch (_) {
          cleanupFile(cmdScriptPath);
          update({ status: 'error', error: '无法启动便携版替换脚本，当前版本仍可使用，请重试或前往发布页手动更新。' });
        }
      };

      const child = spawnProcess(resolveWindowsPowerShell(env), [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', scriptPath,
      ], spawnOpts);
      if (typeof child?.once === 'function') {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            scheduleQuit();
          }
        }, 150);
        timer.unref?.();
        child.once('spawn', () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            scheduleQuit();
          }
        });
        child.once('error', () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            spawnCmdFallback();
          }
        });
      } else {
        scheduleQuit();
      }
      child?.unref?.();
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
  buildWindowsReplaceCmdScript,
  createWinPortableUpdater,
};
