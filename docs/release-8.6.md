# 红果短剧 8.6 正式发行记录

- **公开版本**：`8.6`（内部 `8.6.0`，桌面构建 `8.6.1`）
- **冻结运行源码**：`49afb546db2a15e7e8c347cb97be89349f5fc9a1`
- **GitHub 标签**：`v8.6`（Latest）
- **四平台构建方式**：全部由 GitHub Actions 云端虚拟机构建并直传 Release：
  - macOS Apple 芯片（arm64，未签名／未公证）：`Hongguo-8.6-mac-arm64.dmg`、`hongguo-downloader-8.6-mac-arm64.zip`（Run `47507974853`）
  - macOS Intel 芯片（x64，未签名／未公证）：`Hongguo-8.6-mac-x64.dmg`、`hongguo-downloader-8.6-mac-x64.zip`（Run `47507974853`）
  - Windows x64：`hongguo-downloader-8.6-win-x64-setup.exe`、`hongguo-downloader-8.6-win-x64.exe`、`hongguo-downloader-8.6-win-x64.zip`、`latest.yml`（Run `47508975457`）
  - Linux x64：`hongguo-downloader-8.6-linux-x64.AppImage`（Run `47507980186`）
  - 云端直传与总摘要校验：Run `47509457754`（共 20 份附件）

## 本轮主要变更

1. 合并 [PR #225](https://github.com/jackotom/hongguo-drama/pull/225)（[@tenyi](https://github.com/tenyi)）：新增繁體中文（台灣）語系與 macOS 多語系名稱支援，并补齐 PR #226 新增文案的繁中翻译。
2. 合并 [PR #226](https://github.com/jackotom/hongguo-drama/pull/226)（[@GreenLv](https://github.com/GreenLv)，关闭 #224）：修复 macOS 播放兼容回退与 Anime4K WebGPU 资源释放问题。
3. 修复 [Issue #223](https://github.com/jackotom/hongguo-drama/issues/223)（[@SunMoonStar2000](https://github.com/SunMoonStar2000)）：Linux Wayland 会话下禁用依赖全局光标坐标的小窗自动隐身，避免界面消失无法唤回。
4. 修复发现页剧集详情抽屉与观看记录封面预览破图：统一将 `openhongguo`、签名 App 接口和旧历史记录中的 `.heic` / 签名 `fqnovelpic.com` 封面链接归一化为 Chromium 可解码公开地址，并增加前端失败兜底。
5. 发布内置紧急公告（`announcements/emergency.json`），提醒 macOS 用户若软件内自动更新失败请前往 Release 手动下载替换，并附 `xattr -cr /Applications/红果短剧.app` 打开命令。

