# 红果短剧 8.8 正式发行记录

- **公开版本**：`8.8`（内部 `8.8.0`，桌面构建 `8.8.1`）
- **冻结运行源码**：`7b0008868fb32d4f83dc0863638b56382d3e4cfa`
- **GitHub 标签**：`v8.8`（Latest）
- **四平台构建方式**：全部由 GitHub Actions 云端虚拟机构建并直传 Release（无本地签名与公证）：
  - Test 回归检查：Run `47812500503`
  - macOS Apple 芯片（arm64，未签名／未公证）：`Hongguo-8.8-mac-arm64.dmg`、`hongguo-downloader-8.8-mac-arm64.zip`（Run `47812503430`）
  - macOS Intel 芯片（x64，未签名／未公证）：`Hongguo-8.8-mac-x64.dmg`、`hongguo-downloader-8.8-mac-x64.zip`（Run `47812503430`）
  - Windows x64：`hongguo-downloader-8.8-win-x64-setup.exe`、`hongguo-downloader-8.8-win-x64.exe`、`hongguo-downloader-8.8-win-x64.zip`、`latest.yml`（Run `47812508446`，`build_only=true`）
  - Linux x64：`hongguo-downloader-8.8-linux-x64.AppImage`（Run `47812514028`，真实两集静音播放验收通过）
  - 云端直传与总摘要校验：Run `47813512203`

## 本轮主要变更（8.7 → 8.8）

1. **新增 macOS 未签名应用内自替换更新（`src/native/mac-unsigned-updater.js`）**：
   - 自动识别当前 `.app` 是否为正式 Developer ID 签名；对未签名 / `adhoc` 签名的云端构建版，在 `electron-updater` 完成下载与 SHA512 校验后绕开 `Squirrel.Mac` 强制签名校验。
   - 在旧应用退出前于同目录暂存解压并校验唯一 `.app`、Bundle ID、目标版本、可执行文件与 CPU 架构，提前清理隔离属性。
   - 经脱离父进程的 `/bin/sh` 交接脚本等待旧 PID 退出，原子备份并替换 `.app`（失败自动回滚）、清 `xattr` 与暂存目录并自动重启新版。
   - *边界：正在运行的旧版（如 v8.6 / v8.7）尚未包含此逻辑，本次升级至 v8.8 仍需手动安装替换一次；自 v8.8 起，后续升级可在 macOS 上直接应用内一键替换重启。*
2. 完整包含 v8.7 的「剧评与收藏」新增「查找上一季」功能（#228）。
