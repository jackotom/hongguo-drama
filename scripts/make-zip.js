/**
 * make-zip.js —— 把绿色版目录打成一个「解压即用」的 zip
 *
 * 为什么不用 electron-builder 自带的 zip target：
 *   它把 75 个文件直接铺在压缩包根目录，用户「解压到当前文件夹」
 *   会把文件散落一地。这里统一套一层以产品名命名的顶层文件夹。
 *
 * 做法：把 win-unpacked 临时改名成目标文件夹名 -> 写入 portable.marker -> 压缩 -> 清理并改回来。
 *   改名是瞬时的，不用复制 400MB，也不占额外磁盘。
 *
 * 产物：默认 dist/<产品名>-<版本>-win-x64.zip（可通过 --out 自定义输出路径）
 *   └── <产品名>-<版本>/          ← 解压后就是一个完整目录，双击里面的 exe 即用
 *       ├── portable.marker       ← 启用便携资料目录（./data）与目录版应用内更新
 *       ├── 红果短剧.exe
 *       └── resources/...
 *
 * 注意（实测踩坑）：
 *   1. 在部分 Windows Node 版本上，对大 zip 调用 fs.rmSync(file, {force:true})
 *      可能异常崩溃；因此删除文件用 fs.unlinkSync，删除目录交给独立进程 PowerShell。
 *   2. GitHub Actions 英文 Windows runner 默认代码页不是 UTF-8，7-Zip 必须显式传 -mcu=on
 *      强制写入 UTF-8 文件名标志，避免繁/简中文系统解压中文目录与 exe 名乱码。
 *
 * 用法：
 *   node scripts/make-zip.js                           （默认输出 dist/<产品名>-<版本>-win-x64.zip）
 *   node scripts/make-zip.js --out <zipPath>           （指定输出路径，例如 CI 发布文件名）
 *   npm run build:zip                                  （自动先构建再打包）
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORTABLE_MARKER = 'portable.marker';
const DATA_DIR = 'data';
const PORTABLE_MARKER_TEXT = '红果短剧便携版：请保留此文件。设置与下载记录保存在同目录 data 文件夹。\n';

function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      opts.outPath = argv[++i];
    } else if (arg.startsWith('--out=')) {
      opts.outPath = arg.slice('--out='.length);
    } else if (arg === '--src' && argv[i + 1]) {
      opts.srcDir = argv[++i];
    } else if (arg.startsWith('--src=')) {
      opts.srcDir = arg.slice('--src='.length);
    } else if (arg === '--folder' && argv[i + 1]) {
      opts.folderName = argv[++i];
    } else if (arg.startsWith('--folder=')) {
      opts.folderName = arg.slice('--folder='.length);
    }
  }
  return opts;
}

function find7za({ root = ROOT, platform = process.platform, env = process.env } = {}) {
  const candidates = platform === 'win32'
    ? [
        path.join(root, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe'),
        path.join(root, 'node_modules', '7zip-bin', 'win', 'ia32', '7za.exe'),
        path.join(env.ProgramFiles || 'C:\\Program Files', '7-Zip', '7z.exe'),
        path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', '7-Zip', '7z.exe'),
      ]
    : [
        path.join(root, 'node_modules', '7zip-bin', platform === 'darwin' ? 'mac' : 'linux', process.arch === 'arm64' ? 'arm64' : 'x64', '7za'),
      ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  if (platform === 'win32') {
    for (const cmd of ['7z.exe', '7za.exe']) {
      try {
        const found = execFileSync('where.exe', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
          .split(/\r?\n/)
          .map(line => line.trim())
          .find(Boolean);
        if (found && fs.existsSync(found)) return found;
      } catch (_) {}
    }
  }
  return null;
}

/** 删除文件：用 unlinkSync（避免部分 Windows Node 版本 rmSync 异常） */
function safeUnlink(p) {
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return true;
  } catch (e) {
    console.warn('[zip] 删除文件失败：' + p + ' — ' + e.message);
    return false;
  }
}

/** 删除目录：Windows 交给独立进程的 PowerShell，非 Windows 直接 rmSync */
function safeRemoveDir(dir, platform = process.platform) {
  if (!fs.existsSync(dir)) return true;
  try {
    if (platform === 'win32') {
      execFileSync('powershell', [
        '-NoProfile', '-Command',
        'Remove-Item -LiteralPath $env:HG_RM_DIR -Recurse -Force -ErrorAction SilentlyContinue',
      ], { stdio: 'ignore', env: { ...process.env, HG_RM_DIR: dir } });
    } else {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return !fs.existsSync(dir);
  } catch (e) {
    console.warn('[zip] 删除目录失败：' + dir + ' — ' + e.message);
    return false;
  }
}

function createArchive({ stagedDir, zipPath, folderName, parentDir, sevenZip, platform = process.platform, runExec = execFileSync }) {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  const hasTopFolder = Boolean(folderName);
  if (sevenZip) {
    console.log('[zip] 压缩中（7-Zip，UTF-8 文件名）…');
    // -mcu=on 强制使用 UTF-8 编码非 ASCII 路径，防止英文 runner 打包中文名在繁/简中文系统解压乱码
    runExec(sevenZip, ['a', '-tzip', '-mx=5', '-mcu=on', '-bso0', '-bsp0', zipPath, hasTopFolder ? folderName : '.'], {
      cwd: hasTopFolder ? parentDir : stagedDir,
      stdio: 'inherit',
    });
    return;
  }
  if (platform === 'win32') {
    console.log('[zip] 压缩中（.NET ZipFile UTF-8）…');
    runExec(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem; '
          + '[System.IO.Compression.ZipFile]::CreateFromDirectory('
          + '$env:HG_ZIP_SRC, $env:HG_ZIP_OUT, '
          + `[System.IO.Compression.CompressionLevel]::Optimal, ${hasTopFolder ? '$true' : '$false'}, [System.Text.Encoding]::UTF8)`,
      ],
      {
        stdio: 'inherit',
        env: { ...process.env, HG_ZIP_SRC: stagedDir, HG_ZIP_OUT: zipPath },
      },
    );
    return;
  }
  console.log('[zip] 压缩中（zip）…');
  runExec('zip', ['-qr', zipPath, hasTopFolder ? folderName : '.'], {
    cwd: hasTopFolder ? parentDir : stagedDir,
    stdio: 'inherit',
  });
}

function makePortableZip({
  root = ROOT,
  srcDir = '',
  outPath = '',
  folderName = '',
  platform = process.platform,
  env = process.env,
  runExec = execFileSync,
  sevenZip = undefined,
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const product = (pkg.build && pkg.build.productName) || pkg.name;
  const version = pkg.version.replace(/^(\d+\.\d+)\.0$/, '$1');
  const distDir = path.join(root, 'dist');
  const src = path.resolve(srcDir || path.join(distDir, 'win-unpacked'));
  const parentDir = path.dirname(src);
  const resolvedFolderName = String(folderName || '').trim();
  if (resolvedFolderName && (resolvedFolderName === '.' || resolvedFolderName === '..'
    || /[\\/\0]/.test(resolvedFolderName))) {
    throw new Error(`无效的压缩顶层目录名：${resolvedFolderName}`);
  }
  const zipPath = path.resolve(outPath || path.join(distDir, `${product}-${version}-win-x64.zip`));
  const staged = resolvedFolderName ? path.join(parentDir, resolvedFolderName) : src;
  if (resolvedFolderName && path.resolve(staged) === path.resolve(src)) {
    throw new Error(`目标目录名不能与源目录重名：${resolvedFolderName}`);
  }
  const relToSrc = path.relative(src, zipPath);
  const relToStaged = path.relative(staged, zipPath);
  if ((relToSrc && !relToSrc.startsWith('..') && !path.isAbsolute(relToSrc))
    || (relToStaged && !relToStaged.startsWith('..') && !path.isAbsolute(relToStaged))) {
    throw new Error(`输出 ZIP 路径不能位于待压缩目录内部：${zipPath}`);
  }

  // ---- 自愈：上次若在改名后崩溃，目录名会停在目标文件夹名 ----
  if (resolvedFolderName && !fs.existsSync(src) && fs.existsSync(staged)) {
    console.log('[zip] 检测到上次异常退出遗留的目录，正在改回 win-unpacked…');
    // 移除可能残留的便携标记，避免后续安装版构建把程序误判为便携版。
    try { fs.unlinkSync(path.join(staged, PORTABLE_MARKER)); } catch (_) { /* 没有标记 */ }
    fs.renameSync(staged, src);
  }
  // 真的是重名残留（两个都在）时删掉残留目录
  if (resolvedFolderName && fs.existsSync(src) && fs.existsSync(staged)) {
    console.log('[zip] 清理重名残留目录：' + resolvedFolderName);
    if (!safeRemoveDir(staged, platform)) {
      throw new Error(`无法清理重名残留目录（可能被占用）：${staged}`);
    }
  }

  if (!fs.existsSync(src)) {
    throw new Error(`未找到 ${src}，请先执行：npx electron-builder --win --dir`);
  }

  console.log('[zip] 准备打包：' + product + ' ' + version);

  let renamed = false;
  let markerWritten = false;
  let markerCleanupFailed = false;
  try {
    if (fs.existsSync(zipPath)) {
      console.log('[zip] 删除旧的 zip…');
      if (!safeUnlink(zipPath)) throw new Error('旧 zip 删除失败（可能被占用）');
    }

    if (resolvedFolderName) {
      fs.renameSync(src, staged); // 瞬时完成
      renamed = true;
      console.log('[zip] 已将目录临时更名为 ' + resolvedFolderName);
    }

    // 运行过 win-unpacked 时可能留下 data；绝不能把个人资料打进发行 ZIP。
    if (fs.existsSync(path.join(staged, DATA_DIR))) {
      throw new Error('win-unpacked 中存在运行资料 data 目录，请先移除后再打包');
    }

    // 只有目录便携版 ZIP 带标记，程序据此把设置和下载记录保存在同目录 data 下并启用目录版应用内更新。
    fs.writeFileSync(path.join(staged, PORTABLE_MARKER), PORTABLE_MARKER_TEXT);
    markerWritten = true;

    const archiver = sevenZip === undefined ? find7za({ root, platform, env }) : sevenZip;
    createArchive({
      stagedDir: staged,
      zipPath,
      folderName: resolvedFolderName,
      parentDir,
      sevenZip: archiver,
      platform,
      runExec,
    });

    if (!fs.existsSync(zipPath)) throw new Error('压缩未生成文件');

    const size = fs.statSync(zipPath).size;
    console.log('[zip] 完成：' + zipPath);
    console.log('[zip]   大小：' + (size / 1048576).toFixed(1) + ' MB');
    console.log(resolvedFolderName
      ? '[zip]   解压后顶层文件夹：' + resolvedFolderName + '/（双击其中的 exe 即用）'
      : '[zip]   解压结构：直接铺开（无版本号顶层目录，覆盖更新可直接解压到程序目录）');
    return { zipPath, folderName: resolvedFolderName, size };
  } finally {
    // 无论成功失败都移除标记并改回目录名，避免污染后续 NSIS 安装版构建
    if (markerWritten || renamed) {
      try { fs.unlinkSync(path.join(staged, PORTABLE_MARKER)); } catch (_) { /* 标记可能未写入 */ }
      if (fs.existsSync(path.join(staged, PORTABLE_MARKER))) markerCleanupFailed = true;
    }
    if (renamed && fs.existsSync(staged) && !fs.existsSync(src)) {
      try {
        fs.renameSync(staged, src);
        console.log('[zip] 已恢复目录名为 ' + path.basename(src));
      } catch (e) {
        console.warn('[zip] 恢复目录名失败（下次运行会自动修复）：' + e.message);
      }
    }
    if (markerCleanupFailed) {
      throw new Error('无法移除 win-unpacked 中的 ' + PORTABLE_MARKER + '；后续安装版构建可能把它误判为便携版，请手动删除。');
    }
  }
}

if (require.main === module) {
  try {
    makePortableZip(parseCliArgs());
  } catch (e) {
    console.error('[zip] 打包失败：' + (e && e.message ? e.message : e));
    process.exit(1);
  }
}

module.exports = {
  PORTABLE_MARKER,
  PORTABLE_MARKER_TEXT,
  parseCliArgs,
  find7za,
  makePortableZip,
};
