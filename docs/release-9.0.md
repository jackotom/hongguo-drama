# 红果短剧 9.0 正式发行记录

- **公开版本**：`9.0`（内部 `9.0.0`，桌面构建 `9.0.1`）
- **冻结运行源码**：`6ea3af7be1edac4e0ddec6c6db8c1e9ee3a82179`
- **GitHub 标签**：`v9.0`（Latest，2026-12-09 公开）
- **四平台构建方式**：全部由 GitHub Actions 云端虚拟机构建并直传 Release（无本地签名与公证）：
  - Test 回归检查：Run `48229197075`
  - macOS Apple 芯片（arm64，未签名／未公证）：`Hongguo-9.0-mac-arm64.dmg`、`hongguo-downloader-9.0-mac-arm64.zip`（Run `48229255228`）
  - macOS Intel 芯片（x64，未签名／未公证）：`Hongguo-9.0-mac-x64.dmg`、`hongguo-downloader-9.0-mac-x64.zip`（Run `48229255228`）
  - Windows x64：`hongguo-downloader-9.0-win-x64-setup.exe`、`hongguo-downloader-9.0-win-x64.exe`、`hongguo-downloader-9.0-win-x64.zip`、`latest.yml`（Run `48229259521`，`build_only=true`）
  - Linux x64：`hongguo-downloader-9.0-linux-x64.AppImage`（Run `48229263928`）
  - 云端直传与总摘要校验：Run `48229867632`（18 份附件全部核对通过）

## 本轮主要变更（8.9 → 9.0）

1. **播放页关灯模式（#230，`src/App.jsx`、`src/components/Settings.jsx`、`src/components/Player.jsx`、`src/components/PlayerControls.jsx`）**：
   - 在 **设置 → 播放与缓存** 新增统一复选框风格的「播放页关灯模式」开关（`lights_off_mode`，默认关闭，勾选立即自动保存并同步）。
   - 开启后在窗口顶栏置顶按钮左侧及播放器控制条显示「关灯／开灯」按钮，关闭设置即隐藏；关灯暗幕采用 `pointer-events: none` 不拦截页面上下滚动与选集浏览，顶栏「开灯」按钮 1 秒后自动熄灭融入暗幕（鼠标悬停亮起），按 `Esc` 或点击开灯仅恢复亮灯不改动设置。
2. **缓存时后台预转码（#230，`src/native/compat-queue.js`、`main.js`、`preload.js`、`src/components/Player.jsx`）**：
   - 在 **设置 → 播放与缓存** 及播放页顶栏同步提供「缓存时后台预转码／后台转码」开关（`background_compat_transcode`，默认关闭，勾选立即生效）。
   - 新增单并发优先级队列 `createCompatQueue`，配合「缓存后续 2 集」在后台静默低线程预转后续分集为 H.264 兼容格式，切集直接秒播；前台当前集转码始终优先插队，支持复用并提权正在后台进行的同集任务（`promote-transcode-for-playback`）。
3. 补齐简/繁/英三语翻译、队列与播放器行为单元测试及全量回归验证。
