# 红果短剧 8.9 正式发行记录

- **公开版本**：`8.9`（内部 `8.9.0`，桌面构建 `8.9.1`）
- **冻结运行源码**：`94f4deadb5af1d62da8afad6da2490cf84d4b434`
- **GitHub 标签**：`v8.9`（Latest，2026-12-08 公开）
- **四平台构建方式**：全部由 GitHub Actions 云端虚拟机构建并直传 Release（无本地签名与公证）：
  - Test 回归检查：Run `47990213625`
  - macOS Apple 芯片（arm64，未签名／未公证）：`Hongguo-8.9-mac-arm64.dmg`、`hongguo-downloader-8.9-mac-arm64.zip`（Run `47990251667`）
  - macOS Intel 芯片（x64，未签名／未公证）：`Hongguo-8.9-mac-x64.dmg`、`hongguo-downloader-8.9-mac-x64.zip`（Run `47990251667`）
  - Windows x64：`hongguo-downloader-8.9-win-x64-setup.exe`、`hongguo-downloader-8.9-win-x64.exe`、`hongguo-downloader-8.9-win-x64.zip`、`latest.yml`（Run `47990256403`，`build_only=true`）
  - Linux x64：`hongguo-downloader-8.9-linux-x64.AppImage`（Run `47990261511`，真实两集静音播放验收通过）
  - 云端直传与总摘要校验：Run `47990984503`（18 份附件全部核对通过）

## 本轮主要变更（8.8 → 8.9）

1. **自定义播放源批量导入与导出（#229，`src/native/custom-source-import.js`、`src/components/CustomSources.jsx`）**：
   - 支持本地文件（`.json` / `.txt` / `.csv`，打开文件句柄受限读取 ≤ 1 MB 防 TOCTOU）、公网订阅链接（强制 `Accept-Encoding: identity` + `decompress: false` + 流式 1 MB 硬限防 Gzip/流式炸弹 + SSRF 防护）与粘贴文本三种导入入口，并支持导出标准 JSON 备份（省略内部 UUID 并提醒检查私密查询参数）。
   - 兼容标准 JSON、常见合集 JSON（`api_site` / `sites`）与逐行文本／CSV 清单，自动过滤非苹果 CMS V10 爬虫／插件条目；提供卡片内预览勾选确认、增量追加与归一化 URL 去重（保留已有源 UUID 不破坏历史记录）及总数上限（100 条）保护。
2. **苹果 CMS V10 XML 自动兼容与多格式直链重封装闭环（`src/native/custom-source.js`、`src/native/hls-media.js`、`main.js`）**：
   - 新增线性时间 XML 解析器（防 ReDoS / XXE，保护 CDATA 原文不被二次实体解码），仅在 JSON 解析失败时自动回退 XML。
   - 支持直链格式扩展至 `MP4 / M3U8 / WebM / FLV / TS / MKV / MOV`；非 MP4 直链在下载、在线播放与预缓存时统一经本地 FFmpeg 无损重封装（不兼容编码时自动回退 H.264/AAC 转码）为标准 MP4，FFmpeg 全程不触网。
3. 补齐简/繁/英三语翻译、单元测试与主进程 IPC 集成回归验证。
