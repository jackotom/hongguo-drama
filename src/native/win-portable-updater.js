const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { availableRelease } = require('./app-update');
const { PORTABLE_MARKER } = require('./portable-data');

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

function resolveFsPath(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw) return '';
  if (process.platform === 'win32') return path.win32.resolve(raw);
  return raw.startsWith('/') ? path.resolve(raw) : path.win32.resolve(raw);
}

function joinLikePath(baseDir, childName) {
  const base = String(baseDir || '');
  if (base.includes('\\') && !base.startsWith('/')) {
    return path.win32.join(base, childName);
  }
  return path.join(base, childName);
}

function resolvePortableExePath({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return '';
  const raw = String(env?.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (!raw || raw.includes('\0')) return '';
  if (!/\.exe$/i.test(raw)) return '';
  return path.win32.resolve(raw);
}

function resolvePortableDirTarget({
  platform = process.platform,
  env = process.env,
  execPath = '',
  existsSync = fs.existsSync,
} = {}) {
  if (platform !== 'win32') return null;
  if (resolvePortableExePath({ platform, env })) return null;
  const raw = String(execPath || '').trim();
  if (!raw || raw.includes('\0') || !/\.exe$/i.test(raw)) return null;
  const targetExe = path.win32.resolve(raw);
  const targetDir = path.win32.dirname(targetExe);
  // Refuse drive roots (e.g. C:\) to prevent accidental root-level directory replacement.
  if (!targetDir || path.win32.dirname(targetDir) === targetDir) return null;
  const fsExe = resolveFsPath(raw);
  const fsDir = path.dirname(fsExe);
  if (!fsDir || path.dirname(fsDir) === fsDir) return null;
  try {
    if (!existsSync(path.join(fsDir, PORTABLE_MARKER))) return null;
  } catch {
    return null;
  }
  return {
    mode: 'dir',
    targetExe,
    targetDir,
    fsExe,
    fsDir,
  };
}

function resolvePortableUpdateTarget({
  platform = process.platform,
  env = process.env,
  execPath = '',
  existsSync = fs.existsSync,
} = {}) {
  if (platform !== 'win32') return null;
  const exePath = resolvePortableExePath({ platform, env });
  if (exePath) {
    const raw = String(env?.PORTABLE_EXECUTABLE_FILE || '').trim();
    const fsExe = resolveFsPath(raw);
    return {
      mode: 'exe',
      targetExe: exePath,
      targetDir: path.win32.dirname(exePath),
      fsExe,
      fsDir: path.dirname(fsExe),
    };
  }
  return resolvePortableDirTarget({ platform, env, execPath, existsSync });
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

function selectPortableAsset(assets = [], mode = 'exe') {
  if (!Array.isArray(assets)) {
    return { asset: null, exeAsset: null, zipAsset: null, checksumAsset: null };
  }
  const checksumAsset = assets.find((asset) => {
    const name = String(asset?.name || '');
    return /^(?:SHA256SUMS|WINDOWS-SHA256SUMS)\.txt$/i.test(name)
      && isAllowedDownloadUrl(asset?.browser_download_url);
  }) || null;

  if (mode === 'dir') {
    const zipCandidates = assets.filter((asset) => {
      const name = String(asset?.name || '');
      if (!/\.zip$/i.test(name)) return false;
      if (/source|mac|darwin|linux|blockmap/i.test(name)) return false;
      return isAllowedDownloadUrl(asset?.browser_download_url);
    });
    const zipAsset = zipCandidates.find((asset) => /-win-x64\.zip$/i.test(String(asset?.name || '')))
      || zipCandidates.find((asset) => /(便携版|portable).*\.zip$/i.test(String(asset?.name || '')))
      || null;
    return { asset: zipAsset, exeAsset: null, zipAsset, checksumAsset };
  }

  const candidates = assets.filter((asset) => {
    const name = String(asset?.name || '');
    if (!/\.exe$/i.test(name)) return false;
    if (/setup|installer|blockmap/i.test(name)) return false;
    return isAllowedDownloadUrl(asset?.browser_download_url);
  });
  const exeAsset = candidates.find((asset) => /(便携版|portable)/i.test(String(asset?.name || '')))
    || candidates.find((asset) => /-win-x64\.exe$/i.test(String(asset?.name || '')))
    || null;
  return { asset: exeAsset, exeAsset, zipAsset: null, checksumAsset };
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

function hasZipHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(4);
    const bytes = fs.readSync(fd, header, 0, 4, 0);
    return bytes === 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function readZipEntryNames(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    if (stat.size < 22) return null;
    const tailLen = Math.min(stat.size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailLen) {
          eocdPos = i;
          break;
        }
      }
    }
    if (eocdPos < 0) return null;
    const totalEntries = tail.readUInt16LE(eocdPos + 10);
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      return { zip64: true, entries: [] };
    }
    if (cdSize === 0 || cdSize > 32 * 1024 * 1024 || cdOffset + cdSize > stat.size) return null;
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const entries = [];
    let pos = 0;
    while (pos + 46 <= cd.length) {
      if (cd.readUInt32LE(pos) !== 0x02014b50) return null;
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      const end = pos + 46 + nameLen + extraLen + commentLen;
      if (end > cd.length) return null;
      entries.push(cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'));
      pos = end;
    }
    if (pos !== cd.length) return null;
    return { zip64: false, entries };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function validatePortableDirZip(filePath) {
  if (!hasZipHeader(filePath)) return { ok: false, reason: 'invalid_zip' };
  const parsed = readZipEntryNames(filePath);
  if (!parsed) return { ok: false, reason: 'invalid_zip' };
  if (parsed.zip64) return { ok: true, zip64: true };
  const normalized = [];
  for (const raw of parsed.entries) {
    const clean = String(raw || '').replace(/\\/g, '/');
    if (!clean) continue;
    if (clean.startsWith('/') || clean.includes(':') || clean.includes('\0')) {
      return { ok: false, reason: 'unsafe_entry' };
    }
    const parts = clean.split('/').filter(Boolean);
    if (parts.some((part) => part === '..')) {
      return { ok: false, reason: 'unsafe_entry' };
    }
    if (parts.length > 0) normalized.push({ path: parts.join('/'), isDir: clean.endsWith('/'), parts });
  }
  if (normalized.length === 0) return { ok: false, reason: 'empty_zip' };

  const firstSegments = new Set(normalized.map((item) => item.parts[0]));
  const stripTopFolder = firstSegments.size === 1
    && normalized.some((item) => item.parts.length > 1);
  const relFiles = new Set();
  const rootExes = [];
  for (const item of normalized) {
    const relParts = stripTopFolder ? item.parts.slice(1) : item.parts;
    if (relParts.length === 0 || item.isDir) continue;
    const relPath = relParts.join('/').toLowerCase();
    if (relFiles.has(relPath)) {
      return { ok: false, reason: 'duplicate_entry' };
    }
    relFiles.add(relPath);
    if (relParts.length === 1 && /\.exe$/i.test(relParts[0])
      && !/(?:uninstall|setup|-win-x64\.exe$)/i.test(relParts[0])) {
      rootExes.push(relParts[0]);
    }
  }
  if (!relFiles.has(PORTABLE_MARKER.toLowerCase()) || !relFiles.has('resources/app.asar') || rootExes.length !== 1) {
    return { ok: false, reason: 'not_directory_portable' };
  }
  return { ok: true, exeName: rootExes[0] };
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

function buildWindowsDirReplaceScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$oldPid = [int]$env:HG_OLD_PID',
    '$targetDir = $env:HG_TARGET_DIR',
    '$targetExe = $env:HG_TARGET_EXE',
    '$stagedZip = $env:HG_STAGED_ZIP',
    '$extractDir = $env:HG_EXTRACT_DIR',
    '$backupDir = $env:HG_BACKUP_DIR',
    '$backupCommitted = if ($backupDir) { "$backupDir.ok" } else { "" }',
    '$relaunch = $env:HG_RELAUNCH',
    '$scriptSelf = $MyInvocation.MyCommand.Path',
    '$targetExeName = if ($targetExe) { Split-Path -Leaf $targetExe } else { "" }',
    '$targetDirFull = if ($targetDir) { [System.IO.Path]::GetFullPath($targetDir).TrimEnd("\\") } else { "" }',
    '$targetDirPrefix = if ($targetDirFull) { ($targetDirFull + "\\").ToLowerInvariant() } else { "" }',
    'function Remove-PathRetry([string]$p, [int]$retries = 10) {',
    '  if (-not $p -or -not (Test-Path -LiteralPath $p)) { return }',
    '  for ($r = 0; $r -lt $retries; $r++) {',
    '    try { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop; return }',
    '    catch { Start-Sleep -Milliseconds 250 }',
    '  }',
    '}',
    'function Move-PathRetry([string]$src, [string]$dst, [int]$retries = 180, [bool]$allowCopy = $false) {',
    '  for ($r = 0; $r -lt $retries; $r++) {',
    '    try {',
    '      Move-Item -LiteralPath $src -Destination $dst -Force -ErrorAction Stop',
    '      return',
    '    } catch {',
    '      if ($allowCopy) {',
    '        try {',
    '          if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force -ErrorAction SilentlyContinue }',
    '          Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force -ErrorAction Stop',
    '          Remove-Item -LiteralPath $src -Recurse -Force -ErrorAction SilentlyContinue',
    '          return',
    '        } catch {}',
    '      }',
    '      Start-Sleep -Milliseconds 250',
    '    }',
    '  }',
    '  throw "Failed to move $src -> $dst"',
    '}',
    'try {',
    '  for ($i = 0; $i -lt 300; $i++) {',
    '    if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 200',
    '  }',
    '  if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { exit 1 }',
    '  if ($targetDirPrefix) {',
    '    for ($i = 0; $i -lt 150; $i++) {',
    '      $holding = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '        try { $_.Path -and $_.Path.ToLowerInvariant().StartsWith($targetDirPrefix) } catch { $false }',
    '      })',
    '      if ($holding.Count -eq 0) { break }',
    '      Start-Sleep -Milliseconds 200',
    '    }',
    '  }',
    '  if (-not $targetDirFull -or -not (Test-Path -LiteralPath $targetDirFull -PathType Container)) { exit 1 }',
    '  if (-not $stagedZip -or -not (Test-Path -LiteralPath $stagedZip -PathType Leaf)) { exit 1 }',
    '  Remove-PathRetry $extractDir 5',
    '  Remove-PathRetry $backupDir 5',
    '  Remove-PathRetry $backupCommitted 5',
    '  [System.IO.Directory]::CreateDirectory($extractDir) | Out-Null',
    '  Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '  $extractFull = [System.IO.Path]::GetFullPath($extractDir).TrimEnd("\\")',
    '  $extractPrefix = $extractFull + "\\"',
    '  $archive = [System.IO.Compression.ZipFile]::OpenRead($stagedZip)',
    '  try {',
    '    foreach ($entry in $archive.Entries) {',
    '      $rawName = ($entry.FullName -replace "/", "\\").TrimStart("\\")',
    '      if (-not $rawName) { continue }',
    '      if ($rawName.Contains(":")) { throw "Invalid zip entry path" }',
    '      $destPath = [System.IO.Path]::GetFullPath((Join-Path $extractFull $rawName))',
    '      $isDirEntry = [string]::IsNullOrEmpty($entry.Name) -or $rawName.EndsWith("\\")',
    '      if ($isDirEntry -and $destPath.TrimEnd("\\").Equals($extractFull, [System.StringComparison]::OrdinalIgnoreCase)) { continue }',
    '      if (-not $destPath.StartsWith($extractPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {',
    '        throw "Zip entry escapes extract directory"',
    '      }',
    '      if ($isDirEntry) {',
    '        [System.IO.Directory]::CreateDirectory($destPath) | Out-Null',
    '      } else {',
    '        $destParent = [System.IO.Path]::GetDirectoryName($destPath)',
    '        if ($destParent) { [System.IO.Directory]::CreateDirectory($destParent) | Out-Null }',
    '        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)',
    '      }',
    '    }',
    '  } finally {',
    '    $archive.Dispose()',
    '  }',
    '  $topEntries = @(Get-ChildItem -LiteralPath $extractDir -Force)',
    '  if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer) {',
    '    $payloadDir = $topEntries[0].FullName',
    '  } else {',
    '    $payloadDir = $extractDir',
    '  }',
    '  $markerInPayload = Join-Path $payloadDir "portable.marker"',
    '  $asarInPayload = Join-Path $payloadDir "resources\\app.asar"',
    '  if (-not (Test-Path -LiteralPath $markerInPayload -PathType Leaf)) { throw "Update package is not a directory portable build (missing portable.marker)" }',
    '  if (-not (Test-Path -LiteralPath $asarInPayload -PathType Leaf)) { throw "Update package missing resources/app.asar" }',
    '  $payloadDataDir = Join-Path $payloadDir "data"',
    '  if (Test-Path -LiteralPath $payloadDataDir) { Remove-PathRetry $payloadDataDir 5 }',
    '  $newExePath = ""',
    '  if ($targetExeName -and (Test-Path -LiteralPath (Join-Path $payloadDir $targetExeName) -PathType Leaf)) {',
    '    $newExePath = Join-Path $payloadDir $targetExeName',
    '  } else {',
    '    $exes = @(Get-ChildItem -LiteralPath $payloadDir -File -Filter "*.exe" | Where-Object { $_.Name -notmatch "(?i)(uninstall|setup|-win-x64\\.exe$)" })',
    '    if ($exes.Count -ne 1) { throw "Update package does not contain a unique main executable" }',
    '    $newExePath = $exes[0].FullName',
    '  }',
    '  $fs = [System.IO.File]::OpenRead($newExePath)',
    '  try {',
    '    $b0 = $fs.ReadByte()',
    '    $b1 = $fs.ReadByte()',
    '    if ($b0 -ne 0x4D -or $b1 -ne 0x5A) { throw "Invalid PE executable in update package" }',
    '  } finally {',
    '    $fs.Dispose()',
    '  }',
    '  $launchExe = if ($targetExe) { $targetExe } else { Join-Path $targetDirFull (Split-Path -Leaf $newExePath) }',
    '  if ($targetExeName -and ((Split-Path -Leaf $newExePath).ToLowerInvariant() -ne $targetExeName.ToLowerInvariant())) {',
    '    Rename-Item -LiteralPath $newExePath -NewName $targetExeName -Force',
    '  }',
    '  [System.IO.Directory]::CreateDirectory($backupDir) | Out-Null',
    '  $backedUp = New-Object System.Collections.Generic.List[string]',
    '  $placed = New-Object System.Collections.Generic.List[string]',
    '  try {',
    '    $payloadItems = @(Get-ChildItem -LiteralPath $payloadDir -Force)',
    '    foreach ($item in $payloadItems) {',
    '      $name = $item.Name',
    '      if ($name.Equals("data", [System.StringComparison]::OrdinalIgnoreCase)) { continue }',
    '      if ($name -match "(?i)^\\.hongguo-update-") { continue }',
    '      $dest = Join-Path $targetDirFull $name',
    '      $bak = Join-Path $backupDir $name',
    '      if (Test-Path -LiteralPath $dest) {',
    '        Move-PathRetry $dest $bak 180 $false',
    '        $backedUp.Add($name)',
    '      }',
    '      $placed.Add($name)',
    '      Move-PathRetry $item.FullName $dest 180 $true',
    '    }',
    '  } catch {',
    '    for ($i = $placed.Count - 1; $i -ge 0; $i--) {',
    '      $name = $placed[$i]',
    '      if ($name.Equals("data", [System.StringComparison]::OrdinalIgnoreCase)) { continue }',
    '      Remove-PathRetry (Join-Path $targetDirFull $name) 10',
    '    }',
    '    for ($i = $backedUp.Count - 1; $i -ge 0; $i--) {',
    '      $name = $backedUp[$i]',
    '      $bak = Join-Path $backupDir $name',
    '      $dest = Join-Path $targetDirFull $name',
    '      if (Test-Path -LiteralPath $bak) {',
    '        if (Test-Path -LiteralPath $dest) { Remove-PathRetry $dest 10 }',
    '        if (-not (Test-Path -LiteralPath $dest)) {',
    '          try { Move-PathRetry $bak $dest 30 $true } catch {}',
    '        }',
    '      }',
    '    }',
    '    if ((Test-Path -LiteralPath $backupDir) -and @(Get-ChildItem -LiteralPath $backupDir -Force -ErrorAction SilentlyContinue).Count -eq 0) {',
    '      Remove-PathRetry $backupDir 5',
    '    }',
    '    Remove-PathRetry $extractDir 5',
    '    exit 1',
    '  }',
    '  if ($backupCommitted) { try { [System.IO.File]::WriteAllText($backupCommitted, "ok") } catch {} }',
    '  Remove-PathRetry $backupDir 10',
    '  if ($backupCommitted -and -not (Test-Path -LiteralPath $backupDir)) { Remove-PathRetry $backupCommitted 5 }',
    '  Remove-PathRetry $extractDir 10',
    '  Remove-PathRetry $stagedZip 10',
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
    '    Remove-Item Env:HG_STAGED_ZIP -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_EXTRACT_DIR -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_BACKUP_DIR -ErrorAction SilentlyContinue',
    '    Remove-Item Env:HG_RELAUNCH -ErrorAction SilentlyContinue',
    '    Start-Sleep -Milliseconds 500',
    '    try {',
    '      Start-Process -FilePath $launchExe -WorkingDirectory $targetDirFull',
    '    } catch {',
    '      try {',
    '        Start-Process -FilePath "explorer.exe" -ArgumentList @($launchExe)',
    '      } catch {',
    '        try { Start-Process -FilePath "cmd.exe" -ArgumentList @("/c", "start", "", "/D", $targetDirFull, $launchExe) -WindowStyle Hidden } catch {}',
    '      }',
    '    }',
    '  }',
    '} catch {',
    '  Remove-PathRetry $extractDir 5',
    '  exit 1',
    '} finally {',
    '  if ($scriptSelf -and (Test-Path -LiteralPath $scriptSelf)) {',
    '    Remove-Item -LiteralPath $scriptSelf -Force -ErrorAction SilentlyContinue',
    '  }',
    '}',
    '',
  ].join('\r\n');
}

function buildWindowsDirReplaceCmdScript() {
  return [
    '@echo off',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'set /a WAIT_COUNT=0',
    ':wait_old',
    'tasklist /FI "PID eq %HG_OLD_PID%" 2>nul | find "%HG_OLD_PID%" >nul',
    'if not errorlevel 1 (',
    '  set /a WAIT_COUNT+=1',
    '  if %WAIT_COUNT% GEQ 60 goto cleanup',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait_old',
    ')',
    'if not exist "%HG_STAGED_ZIP%" goto cleanup',
    'if not exist "%HG_TARGET_DIR%" goto cleanup',
    'set "TAR_EXE=%SystemRoot%\\System32\\tar.exe"',
    'if not exist "%TAR_EXE%" goto cleanup',
    'set "BACKUP_OK=%HG_BACKUP_DIR%.ok"',
    'if exist "%HG_EXTRACT_DIR%" rd /s /q "%HG_EXTRACT_DIR%" >nul 2>nul',
    'if exist "%HG_BACKUP_DIR%" rd /s /q "%HG_BACKUP_DIR%" >nul 2>nul',
    'if exist "%BACKUP_OK%" del /f /q "%BACKUP_OK%" >nul 2>nul',
    'mkdir "%HG_EXTRACT_DIR%" >nul 2>nul',
    '"%TAR_EXE%" -xf "%HG_STAGED_ZIP%" -C "%HG_EXTRACT_DIR%" >nul 2>nul',
    'if errorlevel 1 goto fail_clean',
    'set "PAYLOAD_DIR=%HG_EXTRACT_DIR%"',
    'set /a TOP_COUNT=0',
    'set "ONLY_DIR="',
    'for /f "delims=" %%I in (\'dir /b "%HG_EXTRACT_DIR%"\') do call :scan_top "%%I"',
    'if "%TOP_COUNT%"=="1" if defined ONLY_DIR set "PAYLOAD_DIR=%ONLY_DIR%"',
    'if not exist "%PAYLOAD_DIR%\\portable.marker" goto fail_clean',
    'if not exist "%PAYLOAD_DIR%\\resources\\app.asar" goto fail_clean',
    'if exist "%PAYLOAD_DIR%\\data" rd /s /q "%PAYLOAD_DIR%\\data" >nul 2>nul',
    'for %%E in ("%HG_TARGET_EXE%") do set "TARGET_EXE_NAME=%%~nxE"',
    'if defined TARGET_EXE_NAME if not exist "%PAYLOAD_DIR%\\%TARGET_EXE_NAME%" (',
    '  set /a EXE_COUNT=0',
    '  set "NEW_EXE_NAME="',
    '  for /f "delims=" %%E in (\'dir /b /a-d "%PAYLOAD_DIR%\\*.exe" 2^>nul\') do call :scan_exe "%%E"',
    '  call :maybe_rename_exe',
    ')',
    'mkdir "%HG_BACKUP_DIR%" >nul 2>nul',
    'set "PLACED_LIST=%HG_EXTRACT_DIR%\\.placed.list"',
    'type nul > "%PLACED_LIST%"',
    'set "FAILED=0"',
    'for /f "delims=" %%I in (\'dir /b "%PAYLOAD_DIR%"\') do call :dispatch_item "%%I"',
    'if not "%FAILED%"=="0" goto rollback',
    '> "%BACKUP_OK%" echo ok',
    'rd /s /q "%HG_BACKUP_DIR%" >nul 2>nul',
    'if not exist "%HG_BACKUP_DIR%" del /f /q "%BACKUP_OK%" >nul 2>nul',
    'rd /s /q "%HG_EXTRACT_DIR%" >nul 2>nul',
    'del /f /q "%HG_STAGED_ZIP%" >nul 2>nul',
    'if not "%HG_RELAUNCH%"=="1" goto cleanup',
    'set "PORTABLE_EXECUTABLE_FILE="',
    'set "PORTABLE_EXECUTABLE_DIR="',
    'set "PORTABLE_EXECUTABLE_APP_FILENAME="',
    'set "ELECTRON_RUN_AS_NODE="',
    'set "NODE_OPTIONS="',
    'ping -n 2 127.0.0.1 >nul',
    'start "" /D "%HG_TARGET_DIR%" "%HG_TARGET_EXE%"',
    'goto cleanup',
    ':scan_top',
    'set /a TOP_COUNT+=1',
    'if exist "%HG_EXTRACT_DIR%\\%~1\\*" set "ONLY_DIR=%HG_EXTRACT_DIR%\\%~1"',
    'exit /b 0',
    ':scan_exe',
    'set /a EXE_COUNT+=1',
    'set "NEW_EXE_NAME=%~1"',
    'exit /b 0',
    ':maybe_rename_exe',
    'if "%EXE_COUNT%"=="1" if defined NEW_EXE_NAME ren "%PAYLOAD_DIR%\\%NEW_EXE_NAME%" "%TARGET_EXE_NAME%" >nul 2>nul',
    'exit /b 0',
    ':dispatch_item',
    'if not "%FAILED%"=="0" exit /b 0',
    'call :replace_item "%~1"',
    'if errorlevel 1 set "FAILED=1"',
    'exit /b 0',
    ':replace_item',
    'set "ITEM=%~1"',
    'if /I "%ITEM%"=="data" exit /b 0',
    'if /I "%ITEM:~0,16%"==".hongguo-update-" exit /b 0',
    'if not exist "%HG_TARGET_DIR%\\%ITEM%" goto try_new_start',
    'set /a TRY_B=0',
    ':try_bak_loop',
    'move /y "%HG_TARGET_DIR%\\%ITEM%" "%HG_BACKUP_DIR%\\%ITEM%" >nul 2>nul',
    'if not errorlevel 1 goto try_new_start',
    'set /a TRY_B+=1',
    'if %TRY_B% GEQ 45 exit /b 1',
    'ping -n 2 127.0.0.1 >nul',
    'goto try_bak_loop',
    ':try_new_start',
    '>>"%PLACED_LIST%" echo %ITEM%',
    'set /a TRY_N=0',
    ':try_new_loop',
    'move /y "%PAYLOAD_DIR%\\%ITEM%" "%HG_TARGET_DIR%\\%ITEM%" >nul 2>nul',
    'if not errorlevel 1 exit /b 0',
    'set /a TRY_N+=1',
    'if %TRY_N% GEQ 45 exit /b 1',
    'ping -n 2 127.0.0.1 >nul',
    'goto try_new_loop',
    ':rollback',
    'if exist "%PLACED_LIST%" (',
    '  for /f "usebackq delims=" %%I in ("%PLACED_LIST%") do call :remove_placed "%%I"',
    ')',
    'for /f "delims=" %%I in (\'dir /b "%HG_BACKUP_DIR%" 2^>nul\') do call :restore_backup "%%I"',
    'rd "%HG_BACKUP_DIR%" >nul 2>nul',
    ':fail_clean',
    'if exist "%HG_EXTRACT_DIR%" rd /s /q "%HG_EXTRACT_DIR%" >nul 2>nul',
    ':cleanup',
    'del /f /q "%~f0" >nul 2>nul',
    'goto :eof',
    ':remove_placed',
    'if /I "%~1"=="data" exit /b 0',
    'if exist "%HG_TARGET_DIR%\\%~1" (',
    '  rd /s /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    '  del /f /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    ')',
    'exit /b 0',
    ':restore_backup',
    'if /I "%~1"=="data" exit /b 0',
    'if exist "%HG_TARGET_DIR%\\%~1" (',
    '  rd /s /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    '  del /f /q "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    ')',
    'move /y "%HG_BACKUP_DIR%\\%~1" "%HG_TARGET_DIR%\\%~1" >nul 2>nul',
    'exit /b 0',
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
  execPath = process.execPath,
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
  let stagedMode = '';

  const getState = () => ({ ...state });
  const update = (patch) => { state = { ...state, ...patch }; emit?.(getState()); };
  const fail = (error) => ({ success: false, error, state: getState() });

  const cleanupFile = (filePath) => {
    if (!filePath) return;
    try { fs.rmSync(filePath, { recursive: true, force: true }); } catch {}
  };

  function cancel() {
    generation++;
    abortController?.abort();
    abortController = null;
    cleanupFile(stagedFile);
    stagedFile = '';
    stagedSha256 = '';
    stagedMode = '';
    update({ status: 'idle', version: null, percent: 0, error: '', downloaded: false });
    return { success: true, state: getState() };
  }

  function download(expectedVersion) {
    if (!isEnabled()) return Promise.resolve(fail('自动检测更新已关闭，请先在设置中开启。'));
    if (state.status === 'installing') return Promise.resolve(fail('正在安装更新。'));
    const target = resolvePortableUpdateTarget({ platform, env, execPath });
    if (!target) return Promise.resolve(fail('未检测到便携版启动路径，请前往发布页手动更新。'));
    if (operation) {
      if (operationGeneration === generation) return operation;
      const queuedGeneration = generation;
      return operation.then(() => (queuedGeneration === generation ? download(expectedVersion) : fail('更新已取消。')));
    }
    if (state.downloaded && state.version === expectedVersion && stagedMode === target.mode && stagedFile && fs.existsSync(stagedFile)) {
      return Promise.resolve({ success: true, state: getState() });
    }

    const request = ++generation;
    operationGeneration = request;
    cleanupFile(stagedFile);
    stagedFile = '';
    stagedSha256 = '';
    stagedMode = '';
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
        const { asset: selectedAsset, checksumAsset } = selectPortableAsset(releaseData?.assets, target.mode);
        if (!selectedAsset || !checksumAsset) {
          throw safeError(target.mode === 'dir'
            ? '发布页未找到对应的 Windows 便携版 ZIP 或校验文件，请前往发布页手动下载。'
            : '发布页未找到对应的 Windows 便携版或校验文件，请前往发布页手动下载。');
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
        const expectedHash = parseSha256ForAsset(checksumText, selectedAsset.name);
        if (!expectedHash) {
          throw safeError('未在校验清单中找到便携版摘要，已取消下载。');
        }

        const writeDir = target.fsDir;
        try {
          fs.accessSync(writeDir, fs.constants.W_OK);
        } catch {
          throw safeError('便携版所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新。');
        }
        try {
          for (const name of fs.readdirSync(writeDir)) {
            if (/^\.hongguo-update-\d+-\d+\.(?:part|new\.exe|new\.zip)$/i.test(name)
              || /^\.hongguo-update-stage-\d+-\d+$/i.test(name)) {
              cleanupFile(path.join(writeDir, name));
              continue;
            }
            if (/^\.hongguo-update-backup-\d+-\d+$/i.test(name)) {
              const backupPath = path.join(writeDir, name);
              const markerPath = `${backupPath}.ok`;
              let removable = fs.existsSync(markerPath);
              if (!removable) {
                try {
                  removable = fs.statSync(backupPath).isDirectory() && fs.readdirSync(backupPath).length === 0;
                } catch {}
              }
              if (removable) {
                cleanupFile(backupPath);
                if (!fs.existsSync(backupPath)) cleanupFile(markerPath);
              }
            }
          }
          for (const name of fs.readdirSync(writeDir)) {
            if (/^\.hongguo-update-backup-\d+-\d+\.ok$/i.test(name)) {
              const backupPath = path.join(writeDir, name.slice(0, -3));
              if (!fs.existsSync(backupPath)) cleanupFile(path.join(writeDir, name));
            }
          }
        } catch {}
        partPath = path.join(writeDir, `.hongguo-update-${pid}-${request}.part`);
        const readyExt = target.mode === 'dir' ? 'new.zip' : 'new.exe';
        const readyPath = path.join(writeDir, `.hongguo-update-${pid}-${request}.${readyExt}`);
        cleanupFile(partPath);
        cleanupFile(readyPath);

        update({ status: 'downloading', percent: 0 });
        const hash = crypto.createHash('sha256');
        let received = 0;

        if (activeFetch) {
          const downloadRes = await fetchWithRedirects(activeFetch, selectedAsset.browser_download_url, {
            headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
            signal: controller.signal,
            timeoutMs: 30000,
          });
          const total = Number(downloadRes.headers?.get?.('content-length')) || Number(selectedAsset.size) || 0;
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
          const streamRes = await axios.get(selectedAsset.browser_download_url, {
            timeout: 60000,
            maxRedirects: 5,
            beforeRedirect: assertAllowedRedirect,
            responseType: 'stream',
            signal: controller.signal,
            headers: { 'User-Agent': 'Hongguo-Drama-Portable-Updater' },
          });
          const total = Number(streamRes?.headers?.['content-length']) || Number(selectedAsset.size) || 0;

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
        if (actualHash !== expectedHash) {
          cleanupFile(partPath);
          throw safeError('便携版更新包校验失败，已自动清理，请重试。');
        }
        if (target.mode === 'dir') {
          const zipCheck = validatePortableDirZip(partPath);
          if (!zipCheck.ok) {
            cleanupFile(partPath);
            if (zipCheck.reason === 'not_directory_portable') {
              throw safeError('该版本压缩包不是目录便携版格式，请前往发布页手动下载更新。');
            }
            throw safeError('便携版更新包校验失败，已自动清理，请重试。');
          }
        } else if (!hasPeHeader(partPath)) {
          cleanupFile(partPath);
          throw safeError('便携版更新包校验失败，已自动清理，请重试。');
        }

        fs.renameSync(partPath, readyPath);
        partPath = '';
        stagedFile = readyPath;
        stagedSha256 = actualHash;
        stagedMode = target.mode;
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
    const target = resolvePortableUpdateTarget({ platform, env, execPath });
    const packageOk = target?.mode === 'dir'
      ? validatePortableDirZip(stagedFile).ok
      : hasPeHeader(stagedFile);
    if (!target || stagedMode !== target.mode || !stagedFile || !fs.existsSync(stagedFile) || !packageOk) {
      return fail('更新文件已失效，请重新下载。');
    }
    update({ status: 'installing', error: '' });
    try {
      const stamp = Date.now();
      const isDirMode = target.mode === 'dir';
      const scriptPrefix = isDirMode ? 'hongguo-portable-dir-replace' : 'hongguo-portable-replace';
      const scriptPath = path.join(tempDir, `${scriptPrefix}-${pid}-${stamp}.ps1`);
      const psScript = isDirMode ? buildWindowsDirReplaceScript() : buildWindowsReplaceScript();
      const cmdScript = isDirMode ? buildWindowsDirReplaceCmdScript() : buildWindowsReplaceCmdScript();
      fs.writeFileSync(scriptPath, `\uFEFF${psScript}`, 'utf8');

      const stagedForHelper = joinLikePath(target.targetDir, path.basename(stagedFile));
      const helperEnv = isDirMode
        ? {
            ...env,
            HG_OLD_PID: String(pid),
            HG_TARGET_DIR: target.targetDir,
            HG_TARGET_EXE: target.targetExe,
            HG_STAGED_ZIP: stagedForHelper,
            HG_EXTRACT_DIR: joinLikePath(target.targetDir, `.hongguo-update-stage-${pid}-${stamp}`),
            HG_BACKUP_DIR: joinLikePath(target.targetDir, `.hongguo-update-backup-${pid}-${stamp}`),
            HG_RELAUNCH: relaunch ? '1' : '0',
          }
        : {
            ...env,
            HG_OLD_PID: String(pid),
            HG_PARENT_PID: Number.isInteger(ppid) && ppid > 0 && ppid !== pid ? String(ppid) : '',
            HG_TARGET_EXE: target.targetExe,
            HG_TARGET_DIR: target.targetDir,
            HG_STAGED_EXE: stagedForHelper,
            HG_BACKUP_EXE: `${target.targetExe}.old-${pid}.exe`,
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
        const cmdScriptPath = path.join(tempDir, `${scriptPrefix}-${pid}-${stamp}.cmd`);
        try {
          fs.writeFileSync(cmdScriptPath, cmdScript, 'ascii');
          const fallbackChild = spawnProcess(resolveWindowsCmd(env), ['/d', '/c', cmdScriptPath], spawnOpts);
          if (typeof fallbackChild?.once === 'function') {
            let fallbackSettled = false;
            const fallbackTimer = setTimeout(() => {
              if (!fallbackSettled) {
                fallbackSettled = true;
                scheduleQuit();
              }
            }, 1500);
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
        }, 1500);
        timer.unref?.();
        child.once('spawn', () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            scheduleQuit();
          }
        });
        child.once('exit', (code) => {
          if (!settled && code !== 0) {
            clearTimeout(timer);
            settled = true;
            spawnCmdFallback();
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
    _getStagedInfo: () => ({ stagedFile, stagedSha256, stagedMode }),
  };
}

module.exports = {
  resolvePortableExePath,
  resolvePortableDirTarget,
  resolvePortableUpdateTarget,
  selectPortableAsset,
  parseSha256ForAsset,
  hasPeHeader,
  hasZipHeader,
  readZipEntryNames,
  validatePortableDirZip,
  assertAllowedRedirect,
  buildWindowsReplaceScript,
  buildWindowsReplaceCmdScript,
  buildWindowsDirReplaceScript,
  buildWindowsDirReplaceCmdScript,
  createWinPortableUpdater,
};
