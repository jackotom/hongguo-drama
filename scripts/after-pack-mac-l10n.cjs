const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// macOS 各語系對應的 App 顯示名稱（需搭配 LSHasLocalizedDisplayName 讓 Finder/Dock 生效）
const LOCALIZED_NAMES = {
  zh_TW: '紅果短劇',
  'zh-Hant': '紅果短劇',
  zh_CN: '红果短剧',
  'zh-Hans': '红果短剧',
  en: 'Hongguo Drama',
  vi: 'Hồng Quả',
};

function ensurePlistLocalization(plistPath, locales) {
  const plistBuddy = '/usr/libexec/PlistBuddy';
  // 設定 LSHasLocalizedDisplayName = true，通知 LaunchServices 與 Finder 讀取 InfoPlist.strings
  try {
    execFileSync(plistBuddy, ['-c', 'Set :LSHasLocalizedDisplayName true', plistPath], { stdio: 'ignore' });
  } catch {
    execFileSync(plistBuddy, ['-c', 'Add :LSHasLocalizedDisplayName bool true', plistPath], { stdio: 'ignore' });
  }

  // 確保 CFBundleLocalizations 包含所有支援語系
  try {
    execFileSync(plistBuddy, ['-c', 'Print :CFBundleLocalizations', plistPath], { stdio: 'ignore' });
  } catch {
    execFileSync(plistBuddy, ['-c', 'Add :CFBundleLocalizations array', plistPath], { stdio: 'ignore' });
  }
  const existing = execFileSync(plistBuddy, ['-c', 'Print :CFBundleLocalizations', plistPath], { encoding: 'utf8' });
  for (const locale of locales) {
    if (!existing.includes(locale)) {
      execFileSync(plistBuddy, ['-c', `Add :CFBundleLocalizations: string ${locale}`, plistPath], { stdio: 'ignore' });
    }
  }
}

exports.default = async function afterPackMacL10n(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const productFilename = context.packager.appInfo.productFilename;
  const appBundlePath = path.join(context.appOutDir, `${productFilename}.app`);
  const contentsPath = path.join(appBundlePath, 'Contents');
  const resourcesPath = path.join(contentsPath, 'Resources');
  const plistPath = path.join(contentsPath, 'Info.plist');

  if (!fs.existsSync(plistPath)) return;

  for (const [locale, displayName] of Object.entries(LOCALIZED_NAMES)) {
    const lprojDir = path.join(resourcesPath, `${locale}.lproj`);
    fs.mkdirSync(lprojDir, { recursive: true });
    const stringsContent = [
      `CFBundleDisplayName = "${displayName}";`,
      `CFBundleName = "${displayName}";`,
      '',
    ].join('\n');
    // UTF-16LE (含 BOM) 或 UTF-8 皆為 macOS 支援；使用 UTF-8 並搭配 LSHasLocalizedDisplayName
    fs.writeFileSync(path.join(lprojDir, 'InfoPlist.strings'), stringsContent, 'utf8');
  }

  ensurePlistLocalization(plistPath, Object.keys(LOCALIZED_NAMES));
};
