# 红果短剧 8.7 正式发行记录

- **公开版本**：`8.7`（内部 `8.7.0`，桌面构建 `8.7.1`）
- **冻结运行源码**：`92ae25018c8afcab86e4628038e8ce9459bc2597`
- **GitHub 标签**：`v8.7`（Latest）
- **四平台构建方式**：全部由 GitHub Actions 云端虚拟机构建并直传 Release（以后本项目不再执行 Apple Developer ID 签名与公证）：
  - Test 回归检查：Run `47803256023`
  - macOS Apple 芯片（arm64，未签名／未公证）：`Hongguo-8.7-mac-arm64.dmg`、`hongguo-downloader-8.7-mac-arm64.zip`（Run `47803261438`）
  - macOS Intel 芯片（x64，未签名／未公证）：`Hongguo-8.7-mac-x64.dmg`、`hongguo-downloader-8.7-mac-x64.zip`（Run `47803261438`）
  - Windows x64：`hongguo-downloader-8.7-win-x64-setup.exe`、`hongguo-downloader-8.7-win-x64.exe`、`hongguo-downloader-8.7-win-x64.zip`、`latest.yml`（Run `47806757575`，`build_only=true`；同源 `47803269289` 已通过 SDK helper 真实解析、回归检查与便携版构建，完整 NSIS 历史 `v1.80` 升级校验因历史 Release 已清理而超时未计入通过）
  - Linux x64：`hongguo-downloader-8.7-linux-x64.AppImage`（Run `47803277459`，真实两集静音播放通过）
  - 云端直传与总摘要校验：Run `47807641059`（共 18 份附件，全部 `uploaded`）

## 本轮主要变更（8.6 → 8.7）

1. **「剧评与收藏」新增「查找上一季」选项（[#228](https://github.com/jackotom/hongguo-drama/issues/228)）**：
   - `watch-history.js` 新增 `findPrequels`，同来源精确匹配基础剧名与更低季数（同时兼容无显式季号的裸剧名第一季与显式第一季），按离当前季由近到远倒序排列，过滤同名拓展、番外与无关剧集。
   - `series-search.js` 支持 `direction: 'prev'`，短剧名主搜受无关结果干扰时自动补搜缺失的紧邻上一季（如《烬九州》第一季/第1季），当前剧已在第一季时零网络请求直接提示。
   - `SequelFinder.jsx` 并列提供「查找上一季」与「查找下一季」按钮，支持自由切换方向、本地候选优先展示、提前清理定时器与缺档案自动解析首集播放；同步补齐简体中文、繁體中文（台灣）与英文翻译。
2. 修复 `scripts/windows-download-acceptance.cjs` 验收断言未包含默认首选取源 `openhongguo` 的问题。
3. 明确并固化本项目长期发行规则：不再做 Apple Developer ID 签名与公证，全部四平台统一由 GitHub Actions 云端虚拟机构建并直传发布。
